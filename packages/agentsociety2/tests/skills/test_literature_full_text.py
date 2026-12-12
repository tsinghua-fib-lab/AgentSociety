"""Tests for automatic open-access PDF download after literature search."""

import base64
import json
from pathlib import Path
from typing import Any
from unittest.mock import patch

import pytest

from agentsociety2.skills.literature.full_text import (
    download_entry_pdf,
    download_open_access_pdfs,
    entry_extra_fields,
    nested_dict,
    safe_output_name,
)
from agentsociety2.skills.literature.search import search_literature_and_save


@pytest.mark.asyncio
async def test_search_literature_and_save_downloads_open_access(
    monkeypatch, tmp_path: Path
):
    async def fake_search_literature(**kwargs):
        return {
            "query": kwargs["query"],
            "articles": [
                {
                    "title": "Agent Societies in Simulation",
                    "abstract": "Abstract",
                    "paper_id": "catalogue-id",
                    "url": "https://arxiv.org/abs/2601.00001",
                    "avg_similarity": 0.9,
                }
            ],
            "total": 1,
        }

    monkeypatch.setattr(
        "agentsociety2.skills.literature.search.search_literature",
        fake_search_literature,
    )

    pdf_bytes = b"%PDF-1.4 auto"
    with patch(
        "agentsociety2.skills.literature.full_text.call_literature_mcp_tool",
        return_value={
            "has_pdf": True,
            "pdf_base64": base64.b64encode(pdf_bytes).decode(),
        },
    ):
        result = await search_literature_and_save(
            query="agent societies",
            workspace_path=tmp_path,
            router=object(),
        )

    assert result["success"] is True
    assert result["full_text_stats"]["downloaded"] == 1

    index: dict[str, Any] = json.loads(
        (tmp_path / "papers" / "literature_index.json").read_text(encoding="utf-8")
    )
    entry0: dict[str, Any] = index["entries"][0]
    full_text = nested_dict(entry_extra_fields(entry0), "full_text")
    assert full_text["status"] == "downloaded"
    assert (tmp_path / full_text["file_path"]).read_bytes() == pdf_bytes

    stats = download_open_access_pdfs(tmp_path)
    assert stats["skipped"] == 1
    assert stats["downloaded"] == 0


def test_safe_output_name_rejects_traversal() -> None:
    with pytest.raises(ValueError):
        safe_output_name("../escape.pdf", {})
    assert safe_output_name("paper.pdf", {}) == "paper.pdf"


def test_manual_pdf_retry_rechecks_an_old_negative_flag(tmp_path):
    entry = {
        "title": "Paper",
        "doi": "10.1000/test",
        "extra_fields": {"has_pdf": False},
    }
    pdf = base64.b64encode(b"%PDF-1.4 updated").decode()
    with patch(
        "agentsociety2.skills.literature.full_text.call_literature_mcp_tool",
        return_value={"pdf_base64": pdf},
    ) as gateway:
        assert download_entry_pdf(tmp_path, entry) == "no_candidate"
        gateway.assert_not_called()
        assert (
            download_entry_pdf(tmp_path, entry, skip_if_downloaded=False)
            == "downloaded"
        )
        assert (
            download_entry_pdf(tmp_path, entry, skip_if_downloaded=False) == "skipped"
        )
        gateway.assert_awaited_once()


@pytest.mark.parametrize(
    "url", ["https://example.org/paper.pdf", "http://localhost/paper.pdf"]
)
def test_url_only_entry_never_fetches_attachment(tmp_path, url):
    entry = {"title": "Reference", "extra_fields": {"pdf_url": url}}
    with (
        patch("socket.getaddrinfo") as dns,
        patch(
            "agentsociety2.skills.literature.full_text.call_literature_mcp_tool"
        ) as gateway,
    ):
        assert download_entry_pdf(tmp_path, entry) == "no_candidate"
    dns.assert_not_called()
    gateway.assert_not_called()
