# AI Social Scientist

[![VS Code](https://img.shields.io/badge/VS%20Code-1.95%2B-blue)](https://code.visualstudio.com/)
[![License](https://img.shields.io/badge/License-Apache%202.0-blue.svg)](LICENSE)
[![Version](https://img.shields.io/badge/version-1.11.0-informational)](package.json)

VS Code / Cursor 扩展：面向社会科学研究的 LLM 工作台，对接 [AgentSociety2](https://github.com/tsinghua-fib-lab/agentsociety) 模拟框架，管理 Claude Code、Codex 和 Antigravity CLI。

## AI Social Scientist 研究闭环

AI Social Scientist 将社会科学研究组织成七个可检查、可回退的阶段：研究范围界定、假设生成、实验设计、仿真配置、运行执行、结果分析与论文草拟。

![AI Social Scientist 七阶段研究工作流](resources/walkthrough/images/ai-social-scientist-workflow.png)

## 效果展示

工作区将研究问题、实验配置、运行记录和分析产物放在一起；完成核对后，可把报告与图表交给论文工具链生成草稿。

### ① 一体化科研工作台

项目树把研究工作区组织为 AI 对话、技能、环境与智能体、研究话题、文献库等条目；编辑器旁直接配置实验、查看产物。

![工作台界面布局](resources/walkthrough/images/vscode-layout-overview.png)

### ② 对话式推进研究

在「Agent 网关 → 工具管理」启用常用助手。点击侧边栏的「AI 对话」打开会话，右键可选择默认助手。也可以在命令面板运行「打开 Antigravity 对话」。

在对话中描述研究目标，AI Social Scientist 围绕 `TOPIC.md` 与工作区产物推进文献检索、假设设计、实验配置与运行、分析等阶段。

![启动 AI Social Scientist 对话](resources/readme/ai-social-scientist.gif)

### ③ 按时间步检查仿真回放

回放视图按时间步展示 Agent 与环境状态，支持播放、调速、拖动时间轴及原始数据查看；可用字段由实验记录的数据集决定。

同一配置需要重复运行时，右键实验并选择“创建重复实验”，填写批次名、起始种子和重复次数。可以先保存计划，再从批次的右键菜单运行。展开批次即可按种子查看结果。打开某个种子的回放，时间线、人物和数据表都来自所选尝试；运行失败时可打开该次日志。

以下是同一实验的一次普通运行和一个重复批次。重试沿用原种子，另存一次尝试。批次按登记种子统计完成数。

```text
hypothesis_1/experiment_1/
├── init/                            # 实验配置和步骤
├── run/replay/                      # 普通运行的回放
└── batches/pilot/
    ├── plan.json                    # 配置摘要与登记种子，和冻结输入一同保存
    └── runs/101/
        ├── attempt-1/               # 首次尝试的日志及已写出的产物
        ├── attempt-2/replay/        # 同一种子再次运行的回放
        └── completed.json           # 指明本次计入完成的尝试
```

### ④ 技能市场与工具生态

统一的技能卡片管理 Agent 运行时技能与 Claude 技能；MCP 市场可从官方 Registry、GitHub 注册源浏览并安装工具服务。

<details>
<summary>Agent 运行时技能：仿真参与者的行为能力</summary>

![Agent 运行时技能](resources/walkthrough/images/agent-skills.png)

*运行时页显示仿真智能体可用的技能。*

</details>

<details>
<summary>Claude 技能目录：Claude Code / Codex 研究技能</summary>

![Claude 技能目录](resources/walkthrough/images/claude-skills.png)

*点击“同步到工作区”安装 Claude 技能模板。*

</details>

<details>
<summary>MCP 市场：外部注册源浏览与添加</summary>

</details>

### 更多演示

工作区初始化与供应商路由的完整操作动图按需查看：

| 场景 | 展示内容 | 动图 |
|------|----------|------|
| **创建可执行研究工作区** | 保存配置后初始化研究目录与主题；假设、实验和分析产物在后续流程生成 | [查看工作区初始化演示](resources/readme/research-workspace.gif) |
| **官方登录与第三方 Gateway** | 管理官方 Claude / Codex 登录、第三方 API 直连与本地 Gateway 路由 | [查看供应商路由演示](resources/readme/provider-routing.gif) |

## 功能概览

- **研究工作区**：项目树、文献索引、假设与实验目录、技能管理
- **分享工作区**：选择研究问题、实验、数据、报告和技能生成分享包；导入时新建项目目录且不覆盖已有内容（不含密钥、`.env`、本地 IDE 状态）
- **配置向导** 从「快速入门」打开。只用 Claude Code、Codex 或 Antigravity 时，点「只配置 AI 助手」直接进入网关。配置仿真时，选择「继续使用当前连接」会复用已填写的地址和密钥。验证仍有效时，核对模型、地址和协议后即可保存。新连接需要先验证，再保存到项目。最后的「选配」可逐项引导设置 Python、文献检索、代码生成、向量模型、EasyPaper 和 AI 助手。已有项目也能从第一步展开「设置其他功能」。
- **插件配色**可在配置页「⋯ → 切换插件配色」中预览。点击预设或色块取色，也可以输入六位 HEX 色值。「应用配色」保存到用户设置，Esc 取消。高对比度模式跟随编辑器。
- **文献库**：用 DOI 或 arXiv 编号查找题录，给已有笔记关联本地 PDF，阅读馆藏章节或 PDF 页，按所选文献导出 BibTeX
- **技能市场**：统一技能卡片；Agent 技能与 Claude 技能安装、版本管理，支持 GitHub / GitLab / Gitee 技能源；MCP 市场支持外部注册源浏览、MCP 导入（Claude / Codex / 文件 / 粘贴）与授权入口管理
- **本地 AI Gateway**：Anthropic Messages / OpenAI Chat / Responses 协议转换、用量统计、故障转移、请求整流
- **Claude Code / Codex**：共享供应商池；官方订阅支持 CLI 登录与 Codex 设备登录；供应商余额 / 额度查询；Codex 模型目录自动写入 `~/.codex/agentsociety-model-catalog.json`
- **EasyPaper**：为多智能体论文生成系统配置 LLM / VLM，生成工作区 `easypaper_config.yaml`
- **回放与分析**：实验回放 Webview、分析 harness 状态、论文评审与论文产物查看器
- **内置研究技能**：文献检索、假设、实验配置与运行、分析，以及论文评审（`agentsociety-paper-review`）与研究管线（`agentsociety-research-pipeline`）等技能
- **数据预览** 在项目树单击 JSON、JSONL、YAML、CSV 或 TSV 文件，也可在资源管理器右键选择“预览数据文件”。表格支持分页、排序和跨页复制搜索结果。
- **专用查看器** 支持实验步骤、运行状态、文献索引和论文评审，界面可切换中英文。

## 安装

### 从 GitHub Release（推荐）

发版标签 `agentsociety2-v*` 的 [GitHub Release](https://github.com/tsinghua-fib-lab/agentsociety/releases) 会附带 `ai-social-scientist.vsix`：

```bash
code --install-extension ai-social-scientist.vsix
# 或 Cursor / code-server：Extensions → Install from VSIX…
```

在 VS Code Remote、Cursor 远程窗口或 Coder 中，将扩展安装到工作区一侧。CLI、登录状态和会话记录都来自运行扩展的主机或容器。多人共用同一系统账号时，请勿登录个人订阅。

在 code-server 中更新现有安装，可运行 `code-server --install-extension ai-social-scientist.vsix --force`，然后执行 **Developer: Reload Window**。

### 本地打包

```bash
cd extension
npm ci
npm run package:check    # lint + 单测 + 构建 + 打 VSIX
code --install-extension ai-social-scientist.vsix
```

仅打包（跳过检查）：`npm run package`。

开发调试、单项测试和打包流程见[开发指南](docs/DEVELOPMENT.md)。

## 快速开始

1. **打开工作区文件夹**（不要只打开单个文件；Coder 上请打开项目根目录，而不是整个 `$HOME`）
2. 命令面板运行 **「AI Social Scientist: 打开配置」**
3. 打开 **配置向导**。只用对话时，点 **只配置 AI 助手**，登录后打开 AI 对话。要运行仿真时，验证模型并保存到 `.env`，再填写研究主题、启动后端。
4. 运行 **「AI Social Scientist: 打开快速入门」** 查看向导、供应商和工具管理的操作示例。文字和截图随界面语言切换。
5. 需要把项目交给同事时，用侧边栏 **导出工作区** 选择关键研究内容；对方用 **导入工作区** 选择上级目录并新建项目，打开后再填写自己的密钥
6. 在配置页的 **文献 MCP** 填写网关地址和密钥，点击 **验证配置** 查看连接状态。按主题找论文可使用[文献检索技能](skills/agentsociety-literature-search/SKILL.md)；阅读章节、管理 PDF 和导出引用请打开侧边栏 **文献库**。

### 前置要求

| 依赖             | 版本                            |
| ---------------- | ------------------------------- |
| Node.js          | ^22.13.0 或 >=24（见 `.nvmrc`） |
| Python（仿真后端） | 3.11.5 至 3.13                 |
| uv               | 推荐（AgentSociety2）           |
| VS Code / Cursor | >= 1.95.0                       |

### 工作区 `.env`（常见项）

| 变量                                                                                | 说明                                                          |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `AGENTSOCIETY_LLM_API_KEY` / `AGENTSOCIETY_LLM_API_BASE` / `AGENTSOCIETY_LLM_MODEL` | 仿真默认 LLM                                                  |
| `AGENTSOCIETY_LLM_API_TYPE`                                                         | 接口协议 `openai`（Chat Completions）/ `anthropic`（可选）    |
| `AGENTSOCIETY_LLM_THINKING`                                                         | 推理开关 `on` / `off`（可选；留空 = 不发送该参数，行为不变）   |
| `AGENTSOCIETY_LLM_REASONING_EFFORT`                                                 | 推理力度（可选；留空 = 不发送该参数）                         |
| `AGENTSOCIETY_LLM_TEMPERATURE` / `AGENTSOCIETY_CODER_LLM_TEMPERATURE` | 生成请求温度，留空使用服务端默认值，Coder 留空继承默认角色。配置页的“采样与推理设置”可修改并验证。 |
| `AGENTSOCIETY_LLM_THINKING_FORMAT`                                                  | 推理控制字段名（可选；留空 = 不发送该参数）                   |
| `AGENTSOCIETY_LLM_EXTRA_BODY`                                                       | 附加请求体 JSON（可选；留空 = 不发送该参数）                  |
| `LITERATURE_SEARCH_MCP_URL` | 文献读者网关，默认 `https://llmapi.fiblab.net/mcp/` |
| `LITERATURE_SEARCH_API_KEY`                                                         | 获准访问 `Literature` 八项读者工具的 LiteLLM 虚拟密钥                                              |
| `PYTHON_PATH`                                                                       | Python 解释器（可自动检测；Coder 上建议显式设置以加快激活）   |
| `BACKEND_HOST`                                                                      | 后端地址（默认 `127.0.0.1`）                                  |
| `BACKEND_PORT`                                                                      | 本地后端端口                                                  |

供应商配置保存在扩展全局状态中，API Key 由 SecretStorage 保存。两者都不会写入工作区 `.env`。

## Agent 网关

在 **工具管理** 启用常用助手。只启用一款时，**供应商** 直接显示它的配置。Claude Code 和 Codex 共用供应商列表，各自保存当前选择。Antigravity 单独使用 Google 账户或 Gemini API 密钥。

### 选择连接方式

| 想做什么 | 操作 |
| --- | --- |
| 使用官方订阅 | 在 Claude Code 或 Codex 中登录，点 **使用此账户**。订阅直接连接官方服务，无需协议转换。 |
| 临时换用 API | **添加供应商**，选择预设、填写密钥和模型，点 **仅保存**。再从 **临时用 API** 选择它。关闭该助手的 **本地代理** 后自动恢复原连接。如果你在其他地方切换了连接，插件会保留你的选择。已有终端可能需要重新打开。 |
| 切换供应商 | 在供应商行点 **切换**，或运行命令 **切换 Agent 供应商**。如果按钮显示 **代理使用**，选中时会自动开启本地代理并转换协议。 |
| 使用 Antigravity | 选择 **登录 Google**，再打开对话。**用密钥开启对话** 只在这次会话中使用所选 Gemini API 密钥，按 API 单独计费。 |

OpenRouter、Vercel AI Gateway 和硅基流动预设会按助手填写地址和协议。Magpie 和 LiteLLM 需要填写自己的网关地址。保存前请核对地址。切换后，已打开的终端可能需要重启才能读取新配置。

本地代理可为 Claude Code 和 Codex 的 API 请求设置备用线路。遇到连接失败、超时或上游服务故障时，插件按顺序尝试备用供应商。认证失败、余额不足、拒绝访问或限流时停止请求。

同步 Codex 配置时，扩展只改写自己管理的 `config.toml` 路由字段和模型目录，保留官方登录。扩展正常退出时恢复直连配置。下次启动时，如果代理开关仍开启且连接配置没有被手动更改，扩展会重新启用代理。

### 用量与预算

- **余额与额度** 查询供应商返回的余额、密钥限额或订阅额度。OpenRouter 密钥没有消费上限时显示已用金额，Vercel AI Gateway 显示团队余额和累计支出。
- **用量统计** 按助手、日期、供应商和模型筛选本地记录。刷新会补录同一环境中的 Claude Code 和 Codex 会话。Antigravity 通过状态栏记录由插件新开的会话增量，已有自定义状态栏时跳过采集。
- **模型定价** 优先采用上游上报的金额，零费用也计入。Fiblab 网关按人民币单独计价。美元估算依次使用手动单价、OpenRouter 或 LiteLLM 的参考价、内置单价。未知缓存费率留空，明确免费时填 0。订阅估算仅供参考，实际收费以供应商账单为准。
- **计划调用** 按所选请求中可计价的平均费用估算。结果同时含人民币和美元时，先按供应商筛选。趋势图可分别查看两种币种。
- **设置预算提醒** 按插件所在时区的自然日或自然月统计全部助手的已知美元费用。筛选条件不影响预算，人民币费用不折算。达到 80% 和 100% 时提醒，超出预算仍可使用。要取消提醒，选择 **调整预算 → 关闭提醒**。

命令面板中的 **查看网关用量与预算** 可直接打开统计页。插件保留最近 10,000 条明细，请求日志显示最近 200 条匹配记录。当月预算单独保留。清空记录会清除所有筛选范围的数据并重置预算进度，保留预算设置。

详细步骤见[CLI 网关配置](https://agentsociety2.readthedocs.io/zh-cn/latest/user_guide/cli-gateway.html)。

## 故障排除

| 现象 | 处理 |
| --- | --- |
| 侧边栏显示 `no data provider` | 确认当前窗口打开了项目文件夹，扩展已安装在对应环境，再运行 **Developer: Reload Window**。 |
| 找不到 Codex 官方登录 | 在插件所在的主机或容器运行 `codex login status`，确认 CLI 和编辑器使用同一系统用户，再刷新登录状态。 |
| 切换后仍在用旧模型 | 在当前助手页点 **刷新配置**，新开会话，在请求明细中核对模型名。Claude 菜单中的 **Custom Haiku model** 和 **From gateway** 可能指向同一个模型。 |
| 看不到直连用量 | 核对助手是否启用、会话是否在同一环境中生成，再刷新 **用量统计**。Antigravity 只能采集插件新开且未占用自定义状态栏的会话。 |
| 后端无法连接 | 检查当前工作区的 `.env`、`BACKEND_HOST` 和 `BACKEND_PORT`，从状态栏 Backend 菜单查看日志。 |

## 相关链接

- [AgentSociety 仓库](https://github.com/tsinghua-fib-lab/agentsociety)
- [问题反馈](https://github.com/tsinghua-fib-lab/agentsociety/issues)
- [变更记录](CHANGELOG.md)
- [开发指南](docs/DEVELOPMENT.md)
- [贡献指南](https://github.com/tsinghua-fib-lab/agentsociety/blob/main/CONTRIBUTING.md)
- [用户文档（agentsociety2）](https://agentsociety2.readthedocs.io/)

## 许可证

本扩展与 AgentSociety 主仓库一致，采用 [Apache License 2.0](LICENSE)。
