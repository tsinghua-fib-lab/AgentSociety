# 获取可用原文

| 手头的材料 | 操作 |
| --- | --- |
| 题录有 DOI 或馆藏 ID | `get_paper` 返回章节目录（`contents`）、已索引 PDF 页数（`pdf_pages`）和附件状态。 |
| 需要原文或核对引用 | 在文献库点「阅读馆藏正文」，选章节或页码。命令行用 `read`，传馆藏 ID、`source=section` 或 `page` 和从 1 开始的 `number`。返回 `next_offset` 时用它续读。 |
| 需要保存 PDF | 「保存馆藏 PDF」通过 LiteLLM 取得不超过 4 MiB 的馆藏附件。文件保存在 `papers/full_texts/`。只有页文本或章节时，用阅读按钮；只有题录时，可打开来源页面。 |
| 手头已有 PDF | 导入到当前工作区；为已有笔记补附件，可点「关联本地 PDF」，也可运行下方命令。共享馆藏的八项工具均为只读。 |

```bash
python .agentsociety/bin/ags.py literature-full-text register --entry 1 --file ./paper.pdf
```

需要向共享馆藏推荐论文时，可从文献库导出所选论文的 BibTeX，将 DOI 与开放来源交给馆员审核。导入工作区和共享收录是两次独立操作。
