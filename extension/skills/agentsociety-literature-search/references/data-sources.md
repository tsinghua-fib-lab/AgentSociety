# 来源与引用核对

默认查询本地馆藏，并单列 arXiv 预印本。只查馆藏时用 `--source local`。可以重复指定 `--source` 选择 local、arxiv、crossref、openalex、doaj 或 pubmed。各来源都通过 LiteLLM 查询；来源超时或限流时，其他来源仍可能有结果。

引用前先看材料状态。题录命中可以确认论文身份；`get_paper` 给出章节目录和已索引 PDF 页数；`read` 可以按证据位置核对原句。记录 DOI 或馆藏 ID，以及 `source`、`number` 和 `offset`，以便复查。
