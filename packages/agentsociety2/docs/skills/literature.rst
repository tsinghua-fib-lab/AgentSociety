文献检索与假设
==============

.. _skills-literature-3:

.. _skills-literature-5:

文献检索
~~~~~~~~

在工作区配置 LiteLLM 文献读者虚拟密钥，扩展通过共享网关选择 ``Literature``，验证其八项工具并显示可检索馆藏数。

.. code-block:: text

   LITERATURE_SEARCH_MCP_URL=https://llmapi.fiblab.net/mcp/
   LITERATURE_SEARCH_API_KEY=<虚拟密钥>

.. code-block:: bash

   python .agentsociety/bin/ags.py literature-search "负面词汇如何影响新闻点击率" --source local --limit 5
   python .agentsociety/bin/ags.py literature-search --tool get_paper --arguments '{"paper_id":"10.1038/s41562-023-01538-4"}'

文献服务提供八个只读工具。下面列的是工具名；在 LiteLLM 的调用列表中，它们带有 ``Literature-`` 前缀。

.. list-table::
   :header-rows: 1
   :widths: 40 60

   * - 工具
     - 何时使用
   * - ``literature_search``
     - 按研究问题、题名、作者或 DOI 找论文，生成待读清单。
   * - ``literature_list_journals``
     - 查看馆藏期刊及其收录数量，确定期刊筛选条件。
   * - ``literature_resolve_dois``
     - 一次核对 1 至 50 个 DOI，查看馆藏匹配、材料状态和引用信息。
   * - ``literature_get_paper``
     - 查看一篇论文的题录、章节目录、PDF 页数与可用附件。
   * - ``literature_read``
     - 按章节或 PDF 页码读取原文，可用字符偏移续读。
   * - ``literature_search_passages``
     - 跨论文检索与问题相关的原文段落。
   * - ``literature_find_evidence``
     - 在指定论文中查找支持某项说法的原句，再回读上下文。
   * - ``literature_status``
     - 检查馆藏规模、检索来源及索引状态。

默认检索馆藏，并单列 arXiv 预印本。筛选题录时加 ``--no-pdf``，只查本馆时加 ``--source local``。结果与引用笔记保存在工作区 ``papers/``。

**本地馆藏**。截至 2026-12-12，服务有 35,457 条读者可见的去重记录。图中 26 本期刊分属 6 个学科，按刊计数合计 35,458 条。

.. raw:: html

   <div class="holdings-map">
     <iframe
       class="holdings-map-frame"
       src="../_static/images/literature_holdings_map.html"
       title="Local holdings by discipline and journal"
       loading="lazy"></iframe>
   </div>

**核对原句**。跨论文查段落用 ``search_passages``；在一篇论文中查证据用 ``find_evidence``。把返回的馆藏 ID、章节或页码和字符偏移传给 ``read``，可回到引用位置。

**获取原文**。``get_paper`` 列出已有章节、PDF 页数和附件状态。馆藏有不超过 4 MiB 的 PDF 时，可以通过同一网关保存原件；较大的 PDF 可阅读已提取的页文本。工作区的附件管理与引用导出见 :doc:`/user_guide/research-project`。

.. _skills-literature-4:

假设技能 (hypothesis)
~~~~~~~~~~~~~~~~~~~~~

.. figure:: /_static/images/hypothesis_workflow.svg
   :alt: 从文献证据到可检验假设
   :width: 90%
   :align: center
   :class: doc-figure

   从文献证据到可检验假设

检索文献后整理依据，生成假设并写入 ``HYPOTHESIS.md``，再进入实验设计。

.. code-block:: python

   from pathlib import Path
   from agentsociety2.skills.hypothesis import add_hypothesis, get_hypothesis, list_hypotheses

   # 添加假设
   add_hypothesis(
       workspace_path=Path("./workspace"),
       hypothesis_data={
           "hypothesis": {
               "description": "网络密度越高，信息传播速度越快",
               "rationale": "高密度网络提供更多传播路径",
           },
           "groups": [
               {
                   "name": "high_density",
                   "group_type": "treatment",
                   "description": "高密度网络",
               }
           ],
       },
   )

   # 列出假设
   hypotheses = list_hypotheses(workspace_path=Path("./workspace"))
