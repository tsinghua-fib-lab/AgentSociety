## 开始第一次研究对话

[打开 AI 对话](command:aiSocialScientist.openChat) 会使用默认助手。也可以[选择默认对话助手](command:aiSocialScientist.selectAiChat)，或者单独[打开 Antigravity 对话](command:aiSocialScientist.openAntigravityChat)。

如果找不到助手，在 [Agent 网关](command:aiSocialScientist.openClaudeCodeConfig) 的 **工具管理** 中检查开关和安装状态。这里只显示当前运行环境的版本。

![工具管理，按行启用、检查版本或打开助手](../images/tools-zh-CN.png)

项目已有研究主题时，可以从这段话开始。

> 阅读 TOPIC.md，提出一个可以验证的假设。用表格列出实验组、对照组、保持不变的条件和要记录的指标。先给我看方案，等我确认后再运行。

以通勤问题为例，检查两组是否只改变了天气、票价和距离是否一致，以及助手如何计算乘公交的人数占比。如果缺少必要信息，请先补充研究问题。

### 从研究问题到论文初稿

这次对话涵盖了研究流程的前三步。你和助手一起界定问题、提出假设、设计实验。确认方案后，再配置仿真、运行实验、分析结果，最后起草论文。

每一步都可以回头检查。比如，发现两组通勤者的票价不同，就可以修改仿真配置，重新运行实验。

![AI Social Scientist 研究工作流](../images/ai-social-scientist-workflow.png)

*[AgentSociety 2 论文，图 9](https://arxiv.org/html/2607.11895v2#S4.F9) · [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/)*

### 下次怎么接着做

在同一环境的项目终端运行 `codex resume`，选择原对话。新对话没有原聊天记录。换助手前，可以发这句话：

> 请用 research-pipeline handoff 保存已完成的工作、下一步、待确认事项和相关实验目录。把我确认过、后续还要沿用的决定单独记下，例如固定随机种子。不要写入密钥或聊天记录。

在新对话里说「读取项目交接，先告诉我实验跑到了哪一步，有没有还在运行的任务」。助手会通过 `where-am-i` 查看进度。实验中断时先核对运行状态和检查点，避免重复启动。

### 分享给同事

研究告一段落后，可在侧边栏用 **导出工作区** 打包项目。研究问题、假设与实验、文献、数据、报告、项目设置和技能都会出现在选择列表中，已有的关键内容默认勾选；密钥、`.env`、虚拟环境、Git 历史以及本地 IDE 状态（`.cursor` / `.vscode`）不会导出。对方用 **导入工作区** 选择保存位置和新项目名，扩展会新建目录且不会覆盖已有项目。导入后需要自己填写模型密钥。

### 文献库小提示

在侧边栏 **文献库** 导入 PDF 或输入 DOI、arXiv 编号。已有笔记可点「关联本地 PDF」补上原件。阅读馆藏章节或 PDF 页时点「阅读馆藏正文」；需要引用时勾选条目并复制 BibTeX。
