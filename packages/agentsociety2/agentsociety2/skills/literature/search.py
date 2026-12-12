"""文献检索与工作区持久化。

通过 MCP 检索学术文献、保存 Markdown 元数据，并可选地将开放获取的
PDF 下载到工作区索引中。
"""

from __future__ import annotations

import asyncio
import json
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal
from uuid import uuid4

from litellm import AllMessageValues

from agentsociety2.config import build_client_for_role, get_model_name
from agentsociety2.logger import get_logger
from agentsociety2.skills.literature.core import search_literature
from agentsociety2.skills.literature.formatter import (
    format_article_as_markdown,
    sanitize_filename,
)
from agentsociety2.skills.literature.full_text import (
    download_open_access_pdfs,
    save_literature_index_dict,
)
from agentsociety2.skills.literature.models import LiteratureEntry, LiteratureIndex

logger = get_logger()


async def _default_acompletion(messages: list[AllMessageValues]):
    dispatcher = build_client_for_role("default")
    return await dispatcher.call(
        model=get_model_name("default"),
        messages=messages,
        stream=False,
    )


async def search_literature_and_save(
    query: str,
    workspace_path: Path,
    router: Any | None = None,
    limit: int = 10,
    year_from: int | None = None,
    year_to: int | None = None,
    sources: list[Literal["local", "arxiv", "crossref", "openalex", "doaj", "pubmed"]]
    | None = None,
    enable_multi_query: bool = False,
    download_full_text: bool = True,
) -> dict[str, Any]:
    """检索文献并将结果保存到工作区

    :param query: 检索词（支持直接提交中文问题）
    :param workspace_path: 工作区目录路径
    :param router: 可选的 litellm router；省略时使用默认的 LLM dispatcher。
    :param limit: 返回的文章数量（默认：10）
    :param year_from: 按发表年份过滤（起始）
    :param year_to: 按发表年份过滤（结束）
    :param sources: 要检索的数据源（默认：本地馆藏与 arXiv）
    :param enable_multi_query: 启用多查询模式，将复杂查询拆分为子主题
    :param download_full_text: 保存元数据后，尝试下载开放获取的 PDF

    :returns: 包含检索结果与已保存文件信息的字典
    """
    # Build call kwargs
    call_kwargs: dict[str, Any] = {
        "query": query,
    }
    if router is not None:
        call_kwargs["router"] = router
    call_kwargs["limit"] = limit
    if year_from is not None:
        call_kwargs["year_from"] = year_from
    if year_to is not None:
        call_kwargs["year_to"] = year_to
    if sources is not None:
        call_kwargs["sources"] = sources
    if enable_multi_query:
        call_kwargs["enable_multi_query"] = True

    result = await search_literature(**call_kwargs)

    if result is None:
        return {
            "success": False,
            "articles": [],
            "total": 0,
            "query": query,
            "content": f"Literature search could not complete for '{query}'.",
            "error": "Literature search failed. Check the MCP connection, credentials and search logs.",
        }

    articles = result.get("articles", [])
    total = result.get("total", len(articles))

    saved_files: list[str] = []
    full_text_stats: dict[str, int] = {}
    if articles and workspace_path:
        try:
            saved_files = await _save_literature_to_workspace(
                result,
                workspace_path,
            )
            logger.info(f"Saved {len(saved_files)} literature files to workspace")
        except Exception as e:
            logger.error(f"Failed to save literature to workspace: {e}", exc_info=True)

        if download_full_text and saved_files:
            try:
                full_text_stats = await asyncio.to_thread(
                    download_open_access_pdfs,
                    workspace_path,
                    only_without_full_text=True,
                    selected_files={
                        Path(f).relative_to(workspace_path).as_posix()
                        for f in saved_files
                    },
                )
            except Exception as e:
                logger.error(
                    "Failed to download open-access full texts: %s", e, exc_info=True
                )

    return {
        "success": True,
        "articles": articles,
        "total": total,
        "query": query,
        "saved_files": saved_files,
        "preprints": result.get("preprints", []),
        "source_status": result.get("source_status", {}),
        "full_text_stats": full_text_stats,
        "content": format_search_results(articles, total, query),
    }


async def generate_summary(
    query: str,
    articles: list,
    total: int,
    router: Any | None = None,
) -> str:
    """使用 LLM 生成摘要，引导用户进行后续步骤

    :param query: 原始检索词
    :param articles: 已找到的文章列表
    :param total: 找到的文章总数
    :param router: 可选的 LLM router；省略时使用默认的 LLM dispatcher。

    :returns: 生成的摘要文本
    """
    try:
        # Prepare article summaries for LLM context
        article_summaries = []
        for idx, article in enumerate(
            articles[:10], 1
        ):  # Use up to 10 articles for context
            title = article.get("title", "Unknown Title")
            journal = article.get("journal", "")
            abstract = article.get("abstract", "")
            doi = article.get("doi", "")
            year = article.get("year")

            article_info = f"{idx}. {title}"
            if year:
                article_info += f" ({year})"
            if journal:
                article_info += f" - {journal}"
            if abstract:
                abstract_preview = (
                    abstract[:300] + "..." if len(abstract) > 300 else abstract
                )
                article_info += f"\n   Abstract: {abstract_preview}"
            if doi:
                article_info += f"\n   DOI: {doi}"
            article_summaries.append(article_info)

        articles_text = "\n\n".join(article_summaries)

        # Create prompt for LLM
        prompt = f"""You are an AI Social Scientist assistant. A literature search has been completed for the query: "{query}"

Found {total} relevant article(s). The article files have been saved to the workspace's `papers` directory.

Here are the key articles found:
{articles_text}

Please generate a helpful summary and guidance for the user. The summary should:
1. Briefly acknowledge the search completion
2. Highlight 2-3 key themes or findings from the articles (if visible in titles/abstracts)
3. Suggest concrete next steps for the research workflow
4. Be encouraging and actionable

Format the response as markdown with clear sections. Keep it concise but informative (around 150-200 words)."""

        messages: list[AllMessageValues] = [{"role": "user", "content": prompt}]

        if router is None:
            response = await _default_acompletion(messages)
        else:
            model_name = router.model_list[0]["model_name"]
            response = await router.acompletion(
                model=model_name,
                messages=messages,
                stream=False,
            )

        # Extract content from response
        if hasattr(response, "choices") and len(response.choices) > 0:
            choice = response.choices[0]
            if hasattr(choice, "message") and hasattr(choice.message, "content"):  # type: ignore
                summary = choice.message.content or ""  # type: ignore
            else:
                summary = ""
        else:
            summary = ""

        if not summary:
            raise ValueError("Empty response from LLM")

        return summary

    except Exception as e:
        logger.error(f"Error generating summary: {e}", exc_info=True)
        raise


async def _save_literature_to_workspace(
    result: dict[str, Any],
    workspace_path: Path,
) -> list[str]:
    """将文献检索结果保存到工作区 papers 目录

    :param result: 文献检索结果字典
    :param workspace_path: 工作区目录路径

    :returns: 已保存文件路径的列表
    """
    if not workspace_path:
        logger.warning("Workspace path not set, cannot save literature files")
        return []

    papers_dir = workspace_path / "papers"
    papers_dir.mkdir(parents=True, exist_ok=True)

    index_path = papers_dir / "literature_index.json"
    now = datetime.now(UTC).isoformat()
    index = (
        LiteratureIndex.model_validate_json(index_path.read_text(encoding="utf-8"))
        if index_path.exists()
        else LiteratureIndex(entries=[], created_at=now, updated_at=now)
    )
    by_doi = {
        entry.doi.strip().casefold(): entry for entry in index.entries if entry.doi
    }
    by_title = {
        entry.title.strip().casefold(): entry for entry in index.entries if entry.title
    }
    saved_files = []
    for article in result.get("articles", []):
        title = article["title"]
        doi = (article.get("doi") or "").strip().casefold()
        title_key = title.strip().casefold()
        previous = by_doi.get(doi) or by_title.get(title_key)
        if previous and doi and previous.doi and doi != previous.doi.strip().casefold():
            previous = None
        fields = {"title", "journal", "doi", "abstract", "avg_similarity"}
        extra = {k: v for k, v in article.items() if k not in fields and v is not None}
        if previous:
            previous.extra_fields = {**(previous.extra_fields or {}), **extra}
            if doi and not previous.doi:
                previous.doi = doi
                by_doi[doi] = previous
            note = (workspace_path / previous.file_path).resolve()
            if note.is_relative_to(papers_dir.resolve()) and note.is_file():
                if str(note) not in saved_files:
                    saved_files.append(str(note))
                continue
            if previous.source == "user_upload":
                continue
        stem = sanitize_filename(title) or "paper"
        path = papers_dir / f"{stem[:140]}_{uuid4().hex[:12]}.md"
        entry = previous or LiteratureEntry(
            **{k: article[k] for k in fields if article.get(k) is not None},
            file_path=path.relative_to(workspace_path).as_posix(),
            file_type="markdown",
            source="literature_search",
            query=result.get("query"),
            saved_at=now,
            extra_fields=extra,
        )
        path.write_text(
            format_article_as_markdown(article, result.get("query", "")),
            encoding="utf-8",
        )
        entry.file_path = path.relative_to(workspace_path).as_posix()
        if not previous:
            index.entries.append(entry)
        if doi:
            by_doi[doi] = entry
        by_title[title_key] = entry
        saved_files.append(str(path))
    save_literature_index_dict(index_path, index.model_dump())
    return saved_files


def format_search_results(articles: list, total: int, query: str) -> str:
    """格式化检索结果用于展示

    :param articles: 文章字典列表
    :param total: 文章总数
    :param query: 检索词

    :returns: 用于展示的格式化字符串
    """
    if not articles:
        return f"No articles found related to '{query}'."

    content_parts = [
        f"Found {total} article(s) related to '{query}':\n",
    ]
    for idx, article in enumerate(articles[:10], 1):
        title = article.get("title", "Unknown Title")
        journal = article.get("journal", "")
        abstract = article.get("abstract", "")
        doi = article.get("doi", "")
        url = article.get("url", "")
        year = article.get("year")
        avg_sim = article.get("avg_similarity") or 0
        source = article.get("source", "")

        content_parts.append(f"{idx}. {title}")
        if year:
            content_parts.append(f"   Year: {year}")
        if journal:
            content_parts.append(f"   Journal: {journal}")
        if source:
            content_parts.append(f"   Source: {source}")
        if doi:
            # DOI 链接格式
            doi_url = f"https://doi.org/{doi}" if not doi.startswith("http") else doi
            content_parts.append(f"   DOI: [{doi}]({doi_url})")
        if url and not doi:
            # 直接 URL 链接
            content_parts.append(f"   URL: {url}")
        if avg_sim > 0:
            content_parts.append(f"   Score: {avg_sim:.3f}")
        if abstract:
            abstract_preview = (
                abstract[:200] + "..." if len(abstract) > 200 else abstract
            )
            content_parts.append(f"   Abstract: {abstract_preview}")
        content_parts.append("")

    if total > 10:
        content_parts.append(f"... {total - 10} more article(s) not shown")

    return "\n".join(content_parts)


def load_literature_index(workspace_path: Path) -> LiteratureIndex | None:
    """从工作区加载文献索引

    :param workspace_path: 工作区目录路径

    :returns: LiteratureIndex 对象；文件不存在时返回 None
    """
    json_filepath = workspace_path / "papers" / "literature_index.json"
    if not json_filepath.exists():
        return None

    try:
        with open(json_filepath, "r", encoding="utf-8") as f:
            data = json.load(f)
        return LiteratureIndex(**data)
    except Exception as e:
        logger.error(f"Failed to load literature index: {e}")
        return None
