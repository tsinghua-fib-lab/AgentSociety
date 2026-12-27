from __future__ import annotations

import filecmp
import re
import shutil
from pathlib import Path

from agentsociety2.skills.analysis.chart_export import ensure_brand_icon

MD_ASSET_REF_RE = re.compile(
    r"!\[[^\]]*\]\((?:\./)?(?:assets|charts)/([^)]+)\)"
)
HTML_ASSET_REF_RE = re.compile(
    r"""<img[^>]*\ssrc=["'](?:\./)?(?:assets|charts)/([^"']+)["']""",
    re.IGNORECASE,
)
CHARTS_PATH_IN_BODY_RE = re.compile(
    r"""(?:\]\(|src=["'])(?:\./)?(charts/[^"')]+)"""
)
DATA_REF_IN_BODY_RE = re.compile(
    r"""(?:\]\(|(?:src|href)=["'])(?:\./)?(data/[^"')]+)"""
)


def referenced_asset_names(presentation_dir: Path) -> set[str]:
    """提取中英文 Markdown 和 HTML 报告引用的静态资源。

    :param presentation_dir: 当前假设的报告发布目录。
    :returns: 去重后的资源文件名集合。
    """
    names: set[str] = set()
    for fname in (
        "report_zh.md",
        "report_en.md",
        "report_zh.html",
        "report_en.html",
    ):
        path = presentation_dir / fname
        if not path.is_file():
            continue
        text = path.read_text(encoding="utf-8", errors="replace")
        names |= set(MD_ASSET_REF_RE.findall(text))
        names |= set(HTML_ASSET_REF_RE.findall(text))
    return names


def charts_path_refs_in_reports(presentation_dir: Path) -> list[str]:
    """查找报告中直接指向图表工作目录的引用。

    :param presentation_dir: 当前假设的报告发布目录。
    :returns: 报告正文中的 charts 路径列表。
    """
    found: list[str] = []
    for fname in (
        "report_zh.md",
        "report_en.md",
        "report_zh.html",
        "report_en.html",
    ):
        path = presentation_dir / fname
        if not path.is_file():
            continue
        text = path.read_text(encoding="utf-8", errors="replace")
        found.extend(CHARTS_PATH_IN_BODY_RE.findall(text))
    return found


def data_path_refs_in_reports(presentation_dir: Path) -> list[str]:
    """提取报告中指向数据目录的链接。

    :param presentation_dir: 当前假设的报告发布目录。
    :returns: 以 data/ 开头的相对路径列表。
    """
    found: list[str] = []
    for fname in (
        "report_zh.md",
        "report_en.md",
        "report_zh.html",
        "report_en.html",
    ):
        path = presentation_dir / fname
        if not path.is_file():
            continue
        text = path.read_text(encoding="utf-8", errors="replace")
        found.extend(DATA_REF_IN_BODY_RE.findall(text))
    return found


def sync_report_assets_from_reports(presentation_dir: Path) -> dict:
    """从图表目录复制报告引用的文件到静态资源目录。

    :param presentation_dir: 当前假设的报告发布目录。
    :returns: 已复制和未找到的文件及目标目录。
    """
    presentation_dir = presentation_dir.resolve()
    charts_dir = presentation_dir / "charts"
    assets_dir = presentation_dir / "assets"
    assets_dir.mkdir(parents=True, exist_ok=True)
    ensure_brand_icon(assets_dir)

    copied: list[str] = []
    missing: list[str] = []

    for name in sorted(referenced_asset_names(presentation_dir)):
        dest = assets_dir / name
        src = charts_dir / name
        if src.is_file():
            if not dest.is_file() or not filecmp.cmp(src, dest, shallow=False):
                dest.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(src, dest)
                copied.append(name)
            continue
        if dest.is_file():
            continue
        missing.append(name)

    return {
        "copied": copied,
        "missing": missing,
        "assets_dir": str(assets_dir),
    }
