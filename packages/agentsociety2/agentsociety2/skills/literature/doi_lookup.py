"""Resolve workspace references through the configured LiteLLM reader."""

from __future__ import annotations

import asyncio
import re
from dataclasses import dataclass
from pathlib import Path

_DOI_URL_RE = re.compile(
    r"(?i)^(?:https?://(?:dx\.)?doi\.org/|doi:\s*)?(10\.\d{4,9}/[-._;()/:A-Z0-9]+)$"
)
_ARXIV_RE = re.compile(
    r"(?i)^(?:https?://(?:www\.)?arxiv\.org/(?:abs|pdf)/|arxiv:\s*)?"
    r"(\d{4}\.\d{4,5})(?:v\d+)?(?:\.pdf)?$"
)

# Best-effort scan of PDF bytes for embedded DOI / arXiv ids (no PDF parser dep).
_PDF_DOI_RE = re.compile(rb"(?i)(?:doi[:\s]*)?(10\.\d{4,9}/[-._;()/:A-Z0-9]+)")
_PDF_ARXIV_RE = re.compile(
    rb"(?i)(?:arxiv\.org/(?:abs|pdf)/|arxiv[:\s]+)(\d{4}\.\d{4,5})(?:v\d+)?"
)


def extract_identifier_from_pdf(
    path: Path,
    *,
    max_bytes: int = 512_000,
) -> str | None:
    """扫描 PDF 开头以明文字节形式内嵌的 DOI 或 arXiv 编号。

    学术 PDF 中这类字符串通常未经压缩。返回第一个可信的标识符；
    未找到时返回 ``None`` 。无需依赖 PDF 解析库。
    """
    data = Path(path).read_bytes()[:max_bytes]
    for match in _PDF_DOI_RE.finditer(data):
        raw = match.group(1).decode("ascii", errors="ignore").rstrip(".,;)")
        try:
            return normalize_doi(raw)
        except ValueError:
            continue
    for match in _PDF_ARXIV_RE.finditer(data):
        raw = match.group(1).decode("ascii", errors="ignore")
        try:
            return normalize_arxiv_id(raw)
        except ValueError:
            continue
    return None


@dataclass(frozen=True)
class BibliographicRecord:
    """公共元数据查询返回的规范化书目字段。"""

    identifier: str
    id_type: str
    title: str
    authors: tuple[str, ...]
    year: int | None
    venue: str | None
    doi: str | None
    url: str | None
    abstract: str | None
    cite_key: str


def normalize_doi(raw: str) -> str:
    """去除 URL/doi: 前缀，返回裸 DOI 字符串。"""
    text = raw.strip()
    match = _DOI_URL_RE.match(text)
    if not match:
        raise ValueError(f"Not a DOI: {raw!r}")
    return match.group(1)


def normalize_arxiv_id(raw: str) -> str:
    """去除 arXiv URL/前缀，返回 ``YYYY.NNNNN`` （不含版本号）。"""
    text = raw.strip()
    match = _ARXIV_RE.match(text)
    if not match:
        raise ValueError(f"Not an arXiv id: {raw!r}")
    return match.group(1)


def classify_identifier(raw: str) -> tuple[str, str]:
    """识别标识符类型，返回 ``(id_type, normalized_id)`` ，类型为 ``doi`` 或 ``arxiv`` 。"""
    text = raw.strip()
    if not text:
        raise ValueError("Empty identifier")
    doi_match = _DOI_URL_RE.match(text)
    if doi_match:
        return "doi", doi_match.group(1)
    arxiv_match = _ARXIV_RE.match(text)
    if arxiv_match:
        return "arxiv", arxiv_match.group(1)
    raise ValueError(f"Unsupported identifier: {raw!r}")


def _cite_key(
    authors: tuple[str, ...], year: int | None, title: str, fallback: str
) -> str:
    last = "anon"
    if authors:
        last = authors[0].split()[-1]
    last = re.sub(r"[^A-Za-z0-9]", "", last).lower() or "anon"
    year_part = str(year) if year else "nd"
    title_token = re.sub(r"[^A-Za-z0-9]+", "", title.split()[0] if title else "")[
        :12
    ].lower()
    title_token = title_token or "item"
    return f"{last}{year_part}{title_token}"[:64] or fallback


def _gateway_record(kind: str, identifier: str, timeout: float) -> BibliographicRecord:
    from agentsociety2.skills.literature.mcp_client import call_literature_mcp_tool

    async def resolve():
        if kind == "doi":
            local = await call_literature_mcp_tool(
                kind="resolve_dois", arguments={"dois": [identifier]}, timeout=timeout
            )
            row = local["results"][0]
            if row["status"] == "matched" and len(row["matches"]) == 1:
                return await call_literature_mcp_tool(
                    kind="get_paper",
                    arguments={"paper_id": row["matches"][0]["paper_id"]},
                    timeout=timeout,
                )
            if row["status"] == "ambiguous":
                raise ValueError("Multiple catalogue records match this DOI")
        result = await call_literature_mcp_tool(
            kind="search",
            arguments={
                "query": identifier,
                "sources": ["arxiv"] if kind == "arxiv" else ["crossref", "openalex"],
                "limit": 5,
            },
            timeout=timeout,
        )
        for item in [*result.get("results", []), *result.get("preprints", [])]:
            if (
                kind == "doi"
                and (item.get("doi") or "").casefold() == identifier.casefold()
            ):
                return item
            if kind == "arxiv":
                for value in (item.get("url"), item.get("id"), item.get("doi")):
                    normalized = (
                        str(value or "").lower().removeprefix("10.48550/arxiv.")
                    )
                    match = _ARXIV_RE.fullmatch(normalized)
                    if match and match[1] == identifier:
                        return item
        unavailable = [
            f"{name}: {state['status']}"
            for name, state in result.get("sources", {}).items()
            if state.get("status") and state["status"] != "ok"
        ]
        if unavailable:
            raise ValueError(
                "Literature source unavailable ("
                + ", ".join(unavailable)
                + "); retry later"
            )
        raise ValueError(f"Gateway found no exact match for {identifier}")

    try:
        item = asyncio.run(resolve())
    except (ExceptionGroup, RuntimeError) as exc:
        raise ValueError("Literature gateway lookup failed") from exc
    authors = tuple(item.get("authors") or [])
    title = item["title"]
    year = item.get("year")
    return BibliographicRecord(
        identifier=identifier,
        id_type=kind,
        title=title,
        authors=authors,
        year=year,
        venue=item.get("journal") or ("arXiv" if kind == "arxiv" else None),
        doi=item.get("doi"),
        url=f"https://arxiv.org/abs/{identifier}"
        if kind == "arxiv"
        else item.get("url"),
        abstract=item.get("abstract"),
        cite_key=_cite_key(authors, year, title, identifier),
    )


def lookup_arxiv(arxiv_id: str, *, timeout: float = 20.0) -> BibliographicRecord:
    """规范化 arXiv 标识并通过文献网关精确查询。

    :param arxiv_id: 待查询的 arXiv 标识。
    :param timeout: 查询超时时间，单位为秒。
    :returns: 网关返回的文献著录记录。
    """
    return _gateway_record("arxiv", normalize_arxiv_id(arxiv_id), timeout)


def lookup_doi(doi: str, *, timeout: float = 20.0) -> BibliographicRecord:
    """按 DOI 查询文献著录信息，arXiv DOI 转交对应的预印本查询。

    :param doi: 需要规范化并查询的 DOI。
    :param timeout: 查询超时时间，单位为秒。
    :returns: 与标识匹配的文献著录记录。
    """
    bare = normalize_doi(doi)
    if bare.lower().startswith("10.48550/arxiv."):
        return lookup_arxiv(bare.split(".", 2)[-1], timeout=timeout)
    return _gateway_record("doi", bare, timeout)


def lookup_identifier(raw: str, *, timeout: float = 20.0) -> BibliographicRecord:
    """对 ``raw`` 进行分类，并通过 LiteLLM 文献读者工具精确查询。"""
    id_type, normalized = classify_identifier(raw)
    if id_type == "doi":
        return lookup_doi(normalized, timeout=timeout)
    return lookup_arxiv(normalized, timeout=timeout)


def record_to_bibtex(record: BibliographicRecord) -> str:
    """渲染一个最小化的 BibTeX ``@article`` / ``@misc`` 条目。"""
    entry_type = "article" if record.id_type == "doi" and record.venue else "misc"
    authors = " and ".join(record.authors) if record.authors else "Unknown"

    def esc(value: str) -> str:
        return value.replace("{", "\\{").replace("}", "\\}")

    lines = [f"@{entry_type}{{{record.cite_key},"]
    lines.append(f"  title = {{{esc(record.title)}}},")
    lines.append(f"  author = {{{esc(authors)}}},")
    if record.year is not None:
        lines.append(f"  year = {{{record.year}}},")
    if record.venue:
        field = "journal" if entry_type == "article" else "howpublished"
        lines.append(f"  {field} = {{{esc(record.venue)}}},")
    if record.doi:
        lines.append(f"  doi = {{{esc(record.doi)}}},")
    if record.url:
        lines.append(f"  url = {{{esc(record.url)}}},")
    lines.append("}")
    return "\n".join(lines)
