---
name: agentsociety-literature-search
description: 通过 LiteLLM 查询期刊和预印本文献，按 DOI 定位论文，回读章节或 PDF 页核验证据，并把引用保存到 AgentSociety 工作区。
---

# 文献检索

在插件配置页的「文献 MCP」填写网关 `https://llmapi.fiblab.net/mcp/` 和有 `Literature` 权限的 LiteLLM 虚拟密钥，保存并验证。工作区对应的变量是 `LITERATURE_SEARCH_MCP_URL` 和 `LITERATURE_SEARCH_API_KEY`。验证成功会显示状态工具全名和可检索记录数。

在研究工作区用配置的 Python 执行：

```bash
python .agentsociety/bin/ags.py literature-search --tool status
python .agentsociety/bin/ags.py literature-search "人机反馈如何放大判断偏差" --source local --limit 5 --no-pdf
python .agentsociety/bin/ags.py literature-search --tool find_evidence --arguments '{"paper_id":"10.1038/s41562-024-02077-2","query":"participants","limit":2}'
```

1. 用 `search` 直接提交中文或英文研究问题。默认返回馆藏并单列 arXiv 预印本。已知期刊可用 `list_journals` 核对刊名；已有 DOI 列表可用 `resolve_dois` 批量核对。[来源及证据字段](references/data-sources.md)
2. 用 `get_paper` 查看材料与章节目录。跨篇找证据用 `search_passages`，篇内查找用 `find_evidence`。引用前用 `read` 按结果给出的 paper_id、source、number、offset 回读；超长段落用 next_offset 继续。
3. 搜索会在 `papers/` 写入笔记和索引。省略 `--no-pdf` 时会尝试保存馆藏附件。在文献库点击「阅读馆藏正文」可选章节或已索引的 PDF 页；「保存馆藏 PDF」会保存可传输的原件。[全文与附件](references/full-text-retrieval.md)

只有主动使用 `--summary` 或 `--multi-query` 时才需要另配语言模型。
