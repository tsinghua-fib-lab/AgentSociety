# AI Social Scientist

[![VS Code](https://img.shields.io/badge/VS%20Code-1.95%2B-blue)](https://code.visualstudio.com/)
[![License](https://img.shields.io/badge/License-Apache%202.0-blue.svg)](LICENSE)
[![Version](https://img.shields.io/badge/version-1.11.0-informational)](package.json)

VS Code / Cursor 扩展：面向社会科学研究的 LLM 工作台，对接 [AgentSociety2](https://github.com/tsinghua-fib-lab/agentsociety) 模拟框架，并统一管理 Claude Code / Codex 的本地路由与供应商。

## AI Social Scientist 研究闭环

AI Social Scientist 将社会科学研究组织成七个可检查、可回退的阶段：研究范围界定、假设生成、实验设计、仿真配置、运行执行、结果分析与论文草拟。

![AI Social Scientist 七阶段研究工作流](resources/walkthrough/images/ai-social-scientist-workflow.png)

## 效果展示

工作区将研究问题、实验配置、运行记录和分析产物放在一起；完成核对后，可把报告与图表交给论文工具链生成草稿。

### ① 一体化科研工作台

项目树把研究工作区组织为 AI 对话、技能、环境与智能体、研究话题、文献库等条目；编辑器旁直接配置实验、查看产物。

![工作台界面布局](resources/walkthrough/images/vscode-layout-overview.png)

### ② 对话式推进研究

从侧边栏进入 AI Chat，直接描述研究目标；AI Social Scientist 围绕 `TOPIC.md` 与工作区产物推进文献检索、假设设计、实验配置与运行、分析等阶段。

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
- **配置向导** 从「快速入门」打开，按步骤核对地址和密钥、测试模型、保存到项目，再填写研究主题并检查后端。最后的「选配」可逐项引导设置 Python、文献检索、代码生成、向量模型、EasyPaper 和 Claude / Codex。已有项目也能从第一步展开「设置其他功能」。
- **插件配色**可在配置页「⋯ → 切换插件配色」中预览。上下键切换，回车应用，Esc 取消。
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

Cursor / VS Code Remote（含 **Coder**）请将扩展安装到 **Workspace（远程）** 侧，以便读取远程环境中的 `~/.codex/auth.json` 与 CLI 配置。本扩展声明 `extensionKind: workspace`。

同一机器上只保留一个版本。若升级后侧边栏仍异常，先删除旧目录再强制安装：

```bash
rm -rf ~/.local/share/code-server/extensions/tsinghua-fib-lab.ai-social-scientist-*
code-server --install-extension ai-social-scientist.vsix --force
```

然后执行 **Developer: Reload Window**。

### 本地打包

```bash
cd extension
npm ci
npm run package:check    # lint + 单测 + 构建 + 打 VSIX
code --install-extension ai-social-scientist.vsix
```

仅打包（跳过检查）：`npm run package`。

### 开发调试

```bash
cd extension
npm ci
npm run build            # 或 npm run dev（watch）
```

在 VS Code 中打开 `extension` 目录，按 `F5` 启动 Extension Development Host。

## 快速开始

1. **打开工作区文件夹**（不要只打开单个文件；Coder 上请打开项目根目录，而不是整个 `$HOME`）
2. 命令面板运行 **「AI Social Scientist: 打开配置」**
3. 打开 **配置向导**，选择连接方式并验证模型，保存到 `.env`。新项目可以接着填写研究主题、启动后端。
4. 也可运行 **「AI Social Scientist: 打开快速入门」** 查看入门指南（标题与正文随界面语言切换）
5. 需要把项目交给同事时，用侧边栏 **导出工作区** 选择关键研究内容；对方用 **导入工作区** 选择上级目录并新建项目，打开后再填写自己的密钥
6. 在配置页的 **文献 MCP** 填写网关地址和密钥，点击 **验证配置** 查看连接状态。按主题找论文可使用[文献检索技能](skills/agentsociety-literature-search/SKILL.md)；阅读章节、管理 PDF 和导出引用请打开侧边栏 **文献库**。

### 前置要求

| 依赖             | 版本                            |
| ---------------- | ------------------------------- |
| Node.js          | ^22.13.0 或 >=24（见 `.nvmrc`） |
| Python           | >= 3.11                         |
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

Claude / Codex 的供应商与 API Key 保存在扩展全局状态与 SecretStorage，不写入工作区 `.env`。

## CLI 网关（Claude / Codex）

配置页 **Claude / Codex** 区域：

1. **选择连接方式**：官方账号、第三方 API 直连，或第三方 API 经本地 Gateway
2. **添加供应商**：填写 Base URL + API Key，指定 Claude / Codex 用途；检测后自动识别协议
3. **按需开启 Gateway**：用于协议转换、用量统计、故障转移与请求整流；官方模式保持本地路由关闭
4. **同步 Codex 配置**：扩展只改写自己管理的 `config.toml` 路由字段和模型目录，不覆盖 `auth.json` 或系统凭据库中的官方登录
5. **重启 CLI**：供应商、模型目录或出站代理变化后，用页内「重启」按钮刷新终端会话

Gateway 关闭或扩展卸载时会恢复可用的直连配置；若路由状态仍为开启，下次扩展激活会自动启动 Gateway 并重新应用本地路由。Gateway 覆盖 Anthropic Messages、OpenAI Chat Completions、OpenAI Responses；详情见配置页「格式转换」提示。

Claude 的模型菜单可能同时显示 **Custom Haiku model** 和 **From gateway**。前者来自本地角色配置，后者来自网关模型列表。两个入口可以指向同一上游模型。切换某个角色不会改变其他角色，也不会重算历史请求。核对新请求时，请在 **用量与预算** 的请求明细中查看模型名称。

### 用量与预算

打开配置首页的 **用量与预算**，或在命令面板运行 **AI Social Scientist: 查看网关用量与预算**。选择日期、应用、供应商和模型后，费用、趋势和请求日志会一起更新。趋势图支持鼠标指向和键盘左右键。保留最近 10,000 条请求明细，日志显示最近 200 条匹配请求。当月预算数据单独保留，明细滚动清理后仍计入已用金额。清空会影响所有筛选范围。

费用优先采用上游上报的美元金额，包括零费用。未上报时按手动定价、已缓存的远程参考价和内置价格估算。打开 **模型定价**，添加模型并填写每百万 Token 的美元单价。未知的缓存费率留空，只有明确免费时才填 0。参考价来自 OpenRouter 和 LiteLLM，手动定价单独保存。

选择 **设置预算提醒**，按日或按月填写美元预算。插件按所在时区的自然日或自然月，合计 Claude 和 Codex 的本地已知费用。达到 80% 和 100% 时各提醒一次，单次跨过两档只提醒已达预算。点击通知可查看用量。网关请求入账后即可提醒，直连 Claude 的记录在同步会话后计入。提醒不会暂停请求。

筛选条件只影响明细和计划估算。清空记录会重置预算进度并保留设置。缺少费用数据，或旧版在升级前已清除本期部分记录时，页面会提示统计可能不全并隐藏剩余额度。要取消提醒，选择 **调整预算 → 关闭提醒**。

**计划调用** 按所选范围内可计价请求的平均费用乘以计划次数估算。比如 10 次请求中有 8 次可计价，共 2 美元，计划再调用 100 次的估算费用为 25 美元。未计价请求不参与平均，上游明确返回的零费用计入平均。若没有可计价记录，可按提示补充单价或等待用量数据。只有样本和本期预算记录完整时才提示预计超出的金额。

订阅额度和余额请在供应商设置中单独查询，最终收费以供应商账单为准。

## 开发命令

| 场景                 | 命令                    |
| -------------------- | ----------------------- |
| 安装依赖             | `npm ci`                |
| 检查（lint+测+构建） | `npm run check`         |
| 生产构建             | `npm run build`         |
| 开发 watch           | `npm run dev`           |
| 清理重建             | `npm run rebuild`       |
| 打包 VSIX            | `npm run package`       |
| 检查后打包           | `npm run package:check` |
| Lint                 | `npm run lint`          |
| 类型检查与全部 Node 单测 | `npm run test:gateway`  |

更完整的模块说明见 [开发指南](docs/DEVELOPMENT.md)。发版与变更记录见 [CHANGELOG](CHANGELOG.md)。

## 故障排除

| 现象                                                   | 处理                                                                                                                            |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| 侧边栏 `no data provider` / 扩展一直 **Activating...** | 确认已打开**文件夹**；删除重复旧版扩展后 Reload；在 `.env` 设置 `PYTHON_PATH` 避免激活时阻塞式 Python 探测                      |
| Codex catalog 仍是旧格式（含 `built by OpenAI`）       | 扩展激活后，在配置页点击 **Codex「刷新配置」**；或确认 `~/.codex/agentsociety-model-catalog.json` 含 `supported_reasoning_levels` |
| Codex 官方登录检测不到                                 | 扩展须运行在远程工作区；配置页「检测路径」应指向当前环境的 `~/.codex/auth.json`                                                 |
| 后端连不上                                             | 检查状态栏 Backend、工作区 `.env` 的 `BACKEND_HOST` / `BACKEND_PORT`，或「查看日志」                                            |
| Extension Development Host 读错 `.env`                 | 确认调试窗口打开的是正确工作区根目录                                                                                            |

## 相关链接

- [AgentSociety 仓库](https://github.com/tsinghua-fib-lab/agentsociety)
- [问题反馈](https://github.com/tsinghua-fib-lab/agentsociety/issues)
- [变更记录](CHANGELOG.md)
- [开发指南](docs/DEVELOPMENT.md)
- [贡献指南](https://github.com/tsinghua-fib-lab/agentsociety/blob/main/CONTRIBUTING.md)
- [用户文档（agentsociety2）](https://agentsociety2.readthedocs.io/)

## 许可证

本扩展与 AgentSociety 主仓库一致，采用 [Apache License 2.0](LICENSE)。
