"""Read the literature catalogue through a single LiteLLM Streamable HTTP session."""

from __future__ import annotations

import ipaddress
import json
import re
from typing import Any, Literal
from urllib.parse import urlsplit

import httpx2
from mcp import ClientSession, types
from mcp.client.streamable_http import streamable_http_client

from agentsociety2.config import Config

LiteratureMcpTool = Literal[
    "search",
    "status",
    "list_journals",
    "resolve_dois",
    "get_paper",
    "read",
    "search_passages",
    "find_evidence",
]
READER_TOOLS = (
    "search",
    "status",
    "list_journals",
    "resolve_dois",
    "get_paper",
    "read",
    "search_passages",
    "find_evidence",
)


def normalize_literature_mcp_url(mcp_url: str) -> str:
    """校验文献网关的 HTTPS 地址并统一根 MCP 路径的尾斜线。

    :param mcp_url: 不含凭据、查询参数和片段的网关地址。
    :returns: 通过格式检查的网关 URL。
    :raises ValueError: 协议、主机或 MCP 路径不符合要求。
    """
    url = urlsplit(mcp_url.strip())
    host = (url.hostname or "").lower().rstrip(".")
    try:
        ipaddress.ip_address(host)
        private = True
    except ValueError:
        private = host == "localhost" or host.endswith((".localhost", ".local"))
    if (
        url.scheme != "https"
        or not host
        or private
        or url.username
        or url.password
        or url.query
        or url.fragment
        or not re.fullmatch(
            r"/(?:[A-Za-z0-9._-]+/)?mcp/?|/mcp/[A-Za-z0-9._-]+/?", url.path
        )
    ):
        raise ValueError("Configure a public HTTPS LiteLLM MCP gateway URL")
    return (
        url.geturl().rstrip("/") + "/"
        if url.path.rstrip("/") == "/mcp"
        else url.geturl()
    )


def _resolve_literature_tool_name(
    tool_names: list[str], *, kind: LiteratureMcpTool
) -> str:
    if kind not in READER_TOOLS:
        raise ValueError("Unsupported literature reader operation")
    suffix = "literature_get_paper"
    prefixes = {
        n[: -len(suffix)] for n in tool_names if n == suffix or n.endswith("-" + suffix)
    }
    groups = [
        p
        for p in prefixes
        if all(p + "literature_" + k in tool_names for k in READER_TOOLS)
    ]
    if len(groups) != 1:
        raise ValueError(
            "Expected one complete eight-tool literature reader on this LiteLLM key"
        )
    return groups[0] + "literature_" + kind


async def call_literature_mcp_tool(
    *,
    kind: LiteratureMcpTool,
    arguments: dict[str, Any] | None = None,
    mcp_url: str | None = None,
    api_key: str | None = None,
    timeout: float = 120,
) -> dict[str, Any]:
    """分页发现并调用网关中的文献工具，按需提取随响应返回的 PDF。

    :param kind: 要调用的文献工具类型。
    :param arguments: 发送给工具的参数字典。
    :param mcp_url: 文献 MCP 网关地址，省略时读取配置。
    :param api_key: 网关认证密钥，省略时读取配置。
    :param timeout: HTTP 请求超时时间，单位为秒。
    :returns: 工具返回的 JSON 对象，附带 PDF 时可包含其 Base64 数据。
    :raises RuntimeError: 网关工具报告执行错误。
    :raises ValueError: 网关配置或返回数据格式无效。
    """
    url = normalize_literature_mcp_url(
        mcp_url or Config.get_literature_search_mcp_url()
    )
    key = (api_key or Config.get_literature_search_api_key()).strip()
    if not key:
        raise ValueError("Configure LITERATURE_SEARCH_API_KEY for the LiteLLM gateway")
    token = key if key.lower().startswith("bearer ") else "Bearer " + key
    headers = {"Authorization": token}
    if url.rstrip("/") == "https://llmapi.fiblab.net/mcp":
        headers["x-mcp-servers"] = "Literature"
    # A 4 MiB PDF expands to 5.34 MiB in a base64 MCP resource.
    limits = (
        {"max_sse_event_size": 8 * 1024 * 1024}
        if kind == "get_paper" and (arguments or {}).get("include_pdf")
        else {}
    )
    async with (
        httpx2.AsyncClient(
            headers=headers, timeout=timeout, follow_redirects=False
        ) as client,
        streamable_http_client(url, http_client=client, **limits) as (read, write),
        ClientSession(read, write) as session,
    ):
        await session.initialize()
        names = []
        cursors: set[str] = set()
        page = await session.list_tools()
        while True:
            names.extend(t.name for t in page.tools)
            if not page.next_cursor:
                break
            if page.next_cursor in cursors:
                raise ValueError("Repeated tool catalogue cursor")
            cursors.add(page.next_cursor)
            page = await session.list_tools(
                params=types.PaginatedRequestParams(cursor=page.next_cursor)
            )
        try:
            name = _resolve_literature_tool_name(names, kind=kind)
        except ValueError as exc:
            error = exc
        else:
            error = None
            result = await session.call_tool(name, arguments=arguments or {})
    if error is not None:
        raise error
    if result.is_error:
        raise RuntimeError(
            "MCP tool error: "
            + next((b.text[:250] for b in result.content if b.type == "text"), kind)
        )
    blocks = [block.model_dump(mode="json", by_alias=True) for block in result.content]
    data = result.structured_content
    if not isinstance(data, dict):
        text = next((b["text"] for b in blocks if b.get("type") == "text"), "")
        data = json.loads(text)
        if isinstance(data, list):
            blocks = data
            data = json.loads(
                next(b["text"] for b in blocks if b.get("type") == "text")
            )
    if not isinstance(data, dict):
        raise ValueError("Expected a literature tool JSON object")
    if kind == "get_paper" and (arguments or {}).get("include_pdf"):
        for block in blocks:
            resource = block.get("resource") or {}
            if (
                block.get("type") == "resource"
                and resource.get("mimeType") == "application/pdf"
            ):
                data["pdf_base64"] = resource.get("blob")
                break
    return data


async def call_literature_search_mcp(**kwargs: Any) -> dict[str, Any]:
    """使用文献检索工具查询远程馆藏。

    :param kwargs: 传给文献工具调用器的检索参数及连接选项。
    :returns: 检索工具返回的结构化结果。
    """
    return await call_literature_mcp_tool(kind="search", **kwargs)


def mcp_gateway_origin(mcp_url: str) -> str:
    """从校验后的网关地址提取来源。

    :param mcp_url: 文献网关的 MCP 地址。
    :returns: 仅含 HTTPS 协议、主机和可选端口的地址。
    """
    url = urlsplit(normalize_literature_mcp_url(mcp_url))
    return f"{url.scheme}://{url.netloc}"
