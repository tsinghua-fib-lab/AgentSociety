"""为文献索引条目下载开放获取的全文 PDF。

PDF 下载到 ``papers/full_texts/`` ，路径记录在
``papers/literature_index.json`` 的 ``extra_fields.full_text`` 下。
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import json
import re
import sys
from datetime import UTC, datetime
from io import BytesIO
from pathlib import Path
from tempfile import NamedTemporaryFile
from typing import Any, Literal

from agentsociety2.logger import get_logger
from agentsociety2.skills.literature.attachments import store_pdf
from agentsociety2.skills.literature.mcp_client import call_literature_mcp_tool

logger = get_logger()

FullTextOutcome = Literal["downloaded", "no_candidate", "failed", "skipped"]


class FullTextDownloadError(Exception):
    """候选 URL 未返回有效 PDF 时抛出。"""


def load_literature_index_dict(workspace: Path) -> tuple[Path, dict[str, Any]]:
    """从工作区加载 ``papers/literature_index.json`` 。

    :param workspace: 工作区根目录。
    :returns: 索引文件路径与解析后的 JSON 对象组成的元组。
    :raises FileNotFoundError: 索引文件缺失时抛出。
    :raises ValueError: 文件不是合法 JSON 时抛出。
    """
    index_path = workspace / "papers" / "literature_index.json"
    if not index_path.exists():
        raise FileNotFoundError(f"Literature index not found: {index_path}")
    try:
        return index_path, json.loads(index_path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        raise ValueError(f"Invalid JSON in {index_path}: {exc}") from exc


def save_literature_index_dict(index_path: Path, data: dict[str, Any]) -> None:
    """写入文献索引，并将 ``updated_at`` 设为当前 UTC 时间。

    :param index_path: ``literature_index.json`` 的路径。
    :param data: 待序列化的索引文档。
    """
    data["updated_at"] = datetime.now(UTC).isoformat()
    with NamedTemporaryFile(
        "w", dir=index_path.parent, encoding="utf-8", delete=False
    ) as tmp:
        path = Path(tmp.name)
        try:
            json.dump(data, tmp, ensure_ascii=False, indent=2)
            tmp.write("\n")
            tmp.close()
            path.replace(index_path)
        finally:
            path.unlink(missing_ok=True)


def index_entries(data: dict[str, Any]) -> list[dict[str, Any]]:
    """返回索引文档中的 ``entries`` 数组。

    :param data: 解析后的文献索引 JSON。
    :returns: 条目字典列表。
    :raises ValueError: ``entries`` 缺失或不是列表时抛出。
    """
    entries = data.get("entries", [])
    if not isinstance(entries, list):
        raise ValueError("literature_index.json has no valid entries array")
    return entries


def pick_index_entry(data: dict[str, Any], entry_number: int) -> dict[str, Any]:
    """按 1 起始的序号选取单个索引条目。

    :param data: 解析后的文献索引 JSON。
    :param entry_number: 1 起始的条目序号（CLI 约定）。
    :returns: 该位置上的条目字典。
    :raises IndexError: ``entry_number`` 超出范围时抛出。
    :raises TypeError: 条目不是对象时抛出。
    """
    entries = index_entries(data)
    if entry_number < 1 or entry_number > len(entries):
        raise IndexError(
            f"Entry {entry_number} is out of range; index has {len(entries)} entries"
        )
    entry = entries[entry_number - 1]
    if not isinstance(entry, dict):
        raise TypeError(f"Entry {entry_number} is not an object")
    return entry


def entry_extra_fields(entry: dict[str, Any]) -> dict[str, Any]:
    """返回条目上的 ``extra_fields`` ，不存在时创建空字典。

    :param entry: 文献索引条目。
    :returns: 挂在 ``entry`` 上的可变 ``extra_fields`` 字典。
    """
    extra = entry.get("extra_fields")
    if not isinstance(extra, dict):
        extra = {}
        entry["extra_fields"] = extra
    return extra


def nested_dict(parent: dict[str, Any], key: str) -> dict[str, Any]:
    """返回 ``parent`` 上的嵌套字典值；缺失或类型不符时返回空字典。"""
    value = parent.get(key)
    return value if isinstance(value, dict) else {}


def safe_pdf_stem(entry: dict[str, Any]) -> str:
    """为全文 PDF 文件构造文件系统安全的主文件名。

    :param entry: 文献索引条目。
    :returns: 由 ``file_path`` 或清理后的 ``title`` 得到的主文件名。
    """
    file_path = entry.get("file_path")
    if isinstance(file_path, str) and file_path:
        return Path(file_path).stem
    title = entry.get("title") or "full_text"
    stem = re.sub(r'[<>:"/\\|?*\s]+', "_", str(title)).strip("_")
    return stem[:100] or "full_text"


def safe_output_name(output_name: str | None, entry: dict[str, Any]) -> str:
    """把用户提供的文件名规范化为 ``papers/full_texts/`` 下的纯文件名。

    :param output_name: 可选的用户文件名。
    :param entry: 文献索引条目。
    :returns: 不含目录分隔符的安全文件名。
    """
    candidate = (output_name or "").strip()
    if candidate:
        basename = Path(candidate).name
        if basename in {"", ".", ".."} or basename != candidate:
            raise ValueError(f"Invalid output_name: {output_name!r}")
        if not basename.lower().endswith(".pdf"):
            basename = f"{basename}.pdf"
        return basename
    return f"{safe_pdf_stem(entry)}.pdf"


def relative_workspace_path(workspace: Path, target: Path) -> str:
    """解析路径并转换为相对工作区的 POSIX 路径。

    :param workspace: 工作区根目录。
    :param target: 工作区内的文件或目录。
    :returns: 使用正斜线分隔的相对路径字符串。
    :raises ValueError: 解析后的目标位于工作区外。
    """
    return target.resolve().relative_to(workspace.resolve()).as_posix()


def record_full_text(
    entry: dict[str, Any],
    *,
    status: str,
    file_path: str | None = None,
    source_url: str | None = None,
    reason: str | None = None,
) -> None:
    """更新索引条目上的 ``extra_fields.full_text`` 。

    :param entry: 文献索引条目（原地修改）。
    :param status: 结果状态（如 ``downloaded`` 、``failed`` 、``no_candidate`` ）。
    :param file_path: PDF 相对于工作区的路径（如有）。
    :param source_url: 下载成功时使用的 URL。
    :param reason: 人类可读的失败或跳过原因。
    """
    info: dict[str, Any] = {
        "status": status,
        "updated_at": datetime.now(UTC).isoformat(),
    }
    if file_path:
        info["file_path"] = file_path
    if source_url:
        info["source_url"] = source_url
    if reason:
        info["reason"] = reason
    entry_extra_fields(entry)["full_text"] = info


def full_text_status(entry: dict[str, Any]) -> str:
    """返回 ``extra_fields.full_text`` 中的 ``status`` 字段，缺失时返回空字符串。

    :param entry: 文献索引条目。
    :returns: 形如 ``downloaded`` 或 ``failed`` 的状态字符串。
    """
    full_text = nested_dict(nested_dict(entry, "extra_fields"), "full_text")
    return str(full_text.get("status", ""))


def download_entry_pdf(
    workspace_path: Path,
    entry: dict[str, Any],
    *,
    output_name: str | None = None,
    skip_if_downloaded: bool = True,
) -> FullTextOutcome:
    """尝试为单个索引条目下载开放获取的 PDF。

    :param workspace_path: 工作区根目录。
    :param entry: 文献索引条目（无论成败都会原地修改）。
    :param output_name: ``papers/full_texts/`` 下的可选文件名。
    :param skip_if_downloaded: 为真时，状态已是 ``downloaded`` 则跳过。
    :returns: ``downloaded`` 、``skipped`` 、``no_candidate`` 或 ``failed`` 之一。
    """
    previous = nested_dict(entry_extra_fields(entry), "full_text")
    existing = previous.get("file_path")
    if (
        previous.get("status") == "downloaded"
        and isinstance(existing, str)
        and existing
    ):
        local_pdf = (workspace_path / existing).resolve()
        if local_pdf.is_relative_to(workspace_path.resolve()) and local_pdf.is_file():
            if not output_name:
                return "skipped"
            with local_pdf.open("rb") as pdf:
                target = store_pdf(
                    workspace_path, safe_output_name(output_name, entry), pdf
                )
            previous["file_path"] = relative_workspace_path(workspace_path, target)
            return "downloaded"

    extra = entry_extra_fields(entry)
    identifier = extra.get("paper_id") or entry.get("doi")
    if not identifier or (skip_if_downloaded and extra.get("has_pdf") is False):
        record_full_text(
            entry, status="no_candidate", reason="No catalogue PDF for this entry"
        )
        return "no_candidate"
    try:
        detail = asyncio.run(
            call_literature_mcp_tool(
                kind="get_paper",
                arguments={"paper_id": identifier, "include_pdf": True},
            )
        )
        blob = detail.get("pdf_base64")
        if not blob:
            reason = (
                "Use Read catalogue text to open a PDF page or section"
                if detail.get("pdf_pages") or detail.get("contents")
                else "No downloadable catalogue attachment for this entry"
            )
            record_full_text(entry, status="no_candidate", reason=reason)
            return "no_candidate"
        if len(blob) > 4 * ((4 * 1024 * 1024 + 2) // 3):
            raise FullTextDownloadError("Attachment exceeds the reader's 4 MiB limit")
        content = base64.b64decode(blob, validate=True)
        if len(content) > 4 * 1024 * 1024:
            raise FullTextDownloadError("Attachment exceeds the reader's 4 MiB limit")
        target = store_pdf(
            workspace_path, safe_output_name(output_name, entry), BytesIO(content)
        )
    except (
        ExceptionGroup,
        RuntimeError,
        ValueError,
        OSError,
        FullTextDownloadError,
    ) as exc:
        record_full_text(entry, status="failed", reason=str(exc)[:250])
        return "failed"
    record_full_text(
        entry,
        status="downloaded",
        file_path=relative_workspace_path(workspace_path, target),
        source_url=detail.get("pdf_resource_uri"),
    )
    return "downloaded"


def download_open_access_pdfs(
    workspace_path: Path,
    *,
    only_without_full_text: bool = True,
    selected_files: set[str] | None = None,
) -> dict[str, int]:
    """为工作区索引中的所有条目下载开放获取的 PDF。

    :param workspace_path: 工作区根目录。
    :param only_without_full_text: 跳过已标记为 ``downloaded`` 的条目。
    :returns: 按结果统计的计数：``downloaded`` 、``failed`` 、``no_candidate`` 、``skipped`` 。
    """
    index_path, data = load_literature_index_dict(workspace_path)
    stats = {"downloaded": 0, "failed": 0, "no_candidate": 0, "skipped": 0}

    for entry in index_entries(data):
        if not isinstance(entry, dict):
            continue
        if selected_files is not None and entry.get("file_path") not in selected_files:
            continue

        outcome = download_entry_pdf(
            workspace_path,
            entry,
            skip_if_downloaded=only_without_full_text,
        )
        stats[outcome] += 1

    save_literature_index_dict(index_path, data)
    logger.info(
        "Full-text download finished: downloaded=%s failed=%s no_candidate=%s skipped=%s",
        stats["downloaded"],
        stats["failed"],
        stats["no_candidate"],
        stats["skipped"],
    )
    return stats


def is_enrichable(entry: dict[str, Any]) -> bool:
    """判断条目是否下载失败且尚未标记为已人工补充。

    :param entry: 文献索引条目。
    :returns: 状态为 ``failed`` 或 ``no_candidate`` 且 ``enriched`` 为假时返回 ``True`` 。
    """
    full_text = nested_dict(nested_dict(entry, "extra_fields"), "full_text")
    status = full_text.get("status", "")
    enriched = full_text.get("enriched", False)
    return status in ("failed", "no_candidate") and not enriched


def command_candidates(args: argparse.Namespace) -> int:
    """列出指定条目或全部文献的馆藏标识及本地 PDF 状态。

    :param args: 工作区路径及可选的条目序号，序号从 1 开始。
    :returns: 打印完成时返回退出码 0。
    """
    _, data = load_literature_index_dict(args.workspace)
    entries = index_entries(data)
    selected = [args.entry] if args.entry else list(range(1, len(entries) + 1))
    for number in selected:
        entry = pick_index_entry(data, number)
        print(f"\n[{number}] {entry.get('title', 'Untitled')}")
        extra = entry_extra_fields(entry)
        print(
            "  Catalogue identifier:",
            extra.get("paper_id") or entry.get("doi") or "unknown",
        )
        print("  Local PDF:", extra.get("has_pdf", "unknown"))
    return 0


def command_download(args: argparse.Namespace) -> int:
    """尝试下载选中文献的 PDF 并保存索引状态。

    :param args: 工作区、条目序号及可选输出文件名。
    :returns: 成功或跳过为 0，下载失败为 1，无候选为 2。
    """
    index_path, data = load_literature_index_dict(args.workspace)
    entry = pick_index_entry(data, args.entry)
    outcome = download_entry_pdf(
        args.workspace,
        entry,
        output_name=args.output_name,
        skip_if_downloaded=False,
    )
    if outcome == "skipped":
        print(
            f"PDF already saved: {entry_extra_fields(entry)['full_text']['file_path']}"
        )
        return 0
    save_literature_index_dict(index_path, data)
    if outcome == "downloaded":
        rel = entry_extra_fields(entry)["full_text"]["file_path"]
        print(f"Downloaded PDF: {rel}")
        print(f"Updated index: {index_path}")
        return 0
    if outcome == "no_candidate":
        print(entry_extra_fields(entry)["full_text"]["reason"])
        return 2
    print("No PDF could be downloaded. Index marked as failed.")
    reason = entry_extra_fields(entry).get("full_text", {}).get("reason", "")
    if reason:
        print(reason)
    return 1


def register_pdf(
    workspace: Path,
    entry: dict[str, Any],
    source: Path,
    *,
    output_name: str | None = None,
    source_url: str | None = None,
) -> str:
    """将本地 PDF 登记到文献条目中，由调用方保存索引。

    :param workspace: 工作区根目录。
    :param entry: 要原地更新全文状态的文献条目。
    :param source: 待登记的本地 PDF 文件。
    :param output_name: 目标文件名，未指定时可复用全文目录中的原文件。
    :param source_url: 记录到条目中的来源地址。
    :returns: 登记文件相对工作区的路径。
    :raises ValueError: 文件格式或 PDF 签名不符合要求。
    """
    source = source.expanduser().resolve()
    if source.suffix.lower() != ".pdf":
        raise ValueError("Expected a local PDF file")
    directory = (workspace / "papers" / "full_texts").resolve()
    with source.open("rb") as pdf:
        if source.is_relative_to(directory) and output_name is None:
            if pdf.read(5) != b"%PDF-":
                raise ValueError("The selected file has no PDF signature")
            target = source
        else:
            target = store_pdf(workspace, safe_output_name(output_name, entry), pdf)
    rel = relative_workspace_path(workspace, target)
    record_full_text(entry, status="downloaded", file_path=rel, source_url=source_url)
    return rel


def command_register(args: argparse.Namespace) -> int:
    """登记本地 PDF 并将更新后的条目写回索引。

    :param args: 工作区、条目序号、源文件及可选的名称和来源地址。
    :returns: 登记成功时返回退出码 0。
    :raises SystemExit: 无法读取或登记指定文件。
    """
    index_path, data = load_literature_index_dict(args.workspace)
    entry = pick_index_entry(data, args.entry)
    try:
        rel = register_pdf(
            args.workspace,
            entry,
            args.file,
            output_name=args.output_name,
            source_url=args.source_url,
        )
    except (OSError, ValueError) as exc:
        raise SystemExit(str(exc)) from exc
    save_literature_index_dict(index_path, data)
    print(f"Registered PDF: {rel}")
    print(f"Updated index: {index_path}")
    return 0


def command_mark(args: argparse.Namespace) -> int:
    """更新并保存单条文献的全文状态。

    :param args: 工作区、条目序号、状态、来源地址及原因。
    :returns: 更新成功时返回退出码 0。
    """
    index_path, data = load_literature_index_dict(args.workspace)
    entry = pick_index_entry(data, args.entry)
    record_full_text(
        entry,
        status=args.status,
        source_url=args.source_url,
        reason=args.reason,
    )
    save_literature_index_dict(index_path, data)
    print(f"Marked entry {args.entry} as {args.status}")
    print(f"Updated index: {index_path}")
    return 0


def command_enrich(args: argparse.Namespace) -> int:
    """预览可补充的文献，或记录指定条目已完成补充的时间。

    :param args: 工作区、预览开关及要标记的条目序号。
    :returns: 预览或标记成功为 0，缺少操作参数为 1。
    """
    index_path, data = load_literature_index_dict(args.workspace)
    entries = index_entries(data)

    if args.dry_run:
        found = []
        for i, entry in enumerate(entries, 1):
            if is_enrichable(entry):
                title = entry.get("title", "Untitled")
                ft = nested_dict(nested_dict(entry, "extra_fields"), "full_text")
                status = ft.get("status", "")
                reason = ft.get("reason", "")
                found.append(i)
                print(f"[{i}] {title} (status: {status})")
                if reason:
                    print(f"     Reason: {reason[:120]}")
        if not found:
            print("No enrichable entries found.")
        else:
            print(f"\n{len(found)} enrichable entry/entries: {found}")
        return 0

    if args.entry:
        entry = pick_index_entry(data, args.entry)
        extra = entry_extra_fields(entry)
        full_text = nested_dict(extra, "full_text")
        full_text["enriched"] = True
        full_text["enriched_at"] = datetime.now(UTC).isoformat()
        extra["full_text"] = full_text
        save_literature_index_dict(index_path, data)
        print(f"Marked entry {args.entry} as enriched")
        print(f"Updated index: {index_path}")
        return 0

    print(
        "Provide --entry N to mark an entry as enriched, or --dry-run to list enrichable entries."
    )
    return 1


def build_parser() -> argparse.ArgumentParser:
    """注册全文候选查询、下载、登记和状态维护等子命令。

    :returns: 绑定了各子命令处理函数的参数解析器。
    """
    parser = argparse.ArgumentParser(description="Manage literature full-text PDFs")
    parser.add_argument(
        "--workspace", type=Path, default=Path("."), help="Workspace path"
    )
    subparsers = parser.add_subparsers(dest="command", required=True)

    candidates = subparsers.add_parser(
        "candidates", help="List catalogue identifiers and PDF availability"
    )
    candidates.add_argument("--entry", type=int, help="1-based literature entry number")
    candidates.set_defaults(func=command_candidates)

    download = subparsers.add_parser(
        "download", help="Download an open PDF and update index"
    )
    download.add_argument(
        "--entry", type=int, required=True, help="1-based literature entry number"
    )

    download.add_argument(
        "--output-name", help="Filename to use under papers/full_texts/"
    )
    download.set_defaults(func=command_download)

    register = subparsers.add_parser("register", help="Register an existing local PDF")
    register.add_argument(
        "--entry", type=int, required=True, help="1-based literature entry number"
    )
    register.add_argument("--file", type=Path, required=True, help="PDF path")
    register.add_argument("--source-url", help="Original URL, if known")
    register.add_argument(
        "--output-name",
        help="Filename if the PDF must be copied into papers/full_texts/",
    )
    register.set_defaults(func=command_register)

    mark = subparsers.add_parser("mark", help="Record full-text status without a PDF")
    mark.add_argument(
        "--entry", type=int, required=True, help="1-based literature entry number"
    )
    mark.add_argument("--status", choices=["no_candidate", "failed"], required=True)
    mark.add_argument("--reason", help="Human-readable reason")
    mark.add_argument("--source-url", help="Candidate URL, if relevant")
    mark.set_defaults(func=command_mark)

    enrich = subparsers.add_parser(
        "enrich",
        help="List or mark entries whose notes were manually supplemented (no PDF)",
    )
    enrich.add_argument(
        "--entry", type=int, help="1-based literature entry number to mark as enriched"
    )
    enrich.add_argument(
        "--dry-run",
        action="store_true",
        help="List entries that can be enriched (do not modify)",
    )
    enrich.set_defaults(func=command_enrich)

    return parser


def main(argv: list[str] | None = None) -> int:
    """解析工作区路径并分发文献全文命令。

    :param argv: 不含程序名的命令行参数，省略时读取进程参数。
    :returns: 所选子命令的退出码。
    """
    parser = build_parser()
    args = parser.parse_args(argv)
    args.workspace = args.workspace.expanduser().resolve()
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())
