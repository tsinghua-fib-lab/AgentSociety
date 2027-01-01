# AI Social Scientist 扩展开发指南

面向扩展开发者。安装、登录、选择供应商和查看费用见[使用说明](../README.md#agent-网关)。以下命令默认在 `extension/` 目录运行。

## 开发环境设置

使用 [`.nvmrc`](../.nvmrc) 指定的 Node.js 版本。扩展要求 VS Code 1.95 或更高版本。运行仿真后端还需按[开发环境说明](../../CONTRIBUTING.md#development-setup)准备 Python 和 uv。

```bash
npm ci
npm run build
```

在 VS Code 中打开 `extension/`，按 F5 启动 Extension Development Host。调试窗口打开单独的测试工作区，避免把插件仓库当作研究项目。修改 Webview 时运行 `npm run dev`，重新打开页面查看结果。只改宿主代码可运行 `npm run watch`，再重载调试窗口。

| 操作 | 命令 |
| --- | --- |
| 检查宿主和 Webview 类型，编译宿主 | `npm run check-types` |
| 检查类型并打包宿主 | `npm run compile` |
| 仅打包 Webview | `npm run build-webview` |
| 预览清理范围 | `npm run clean:dry-run` |
| 清理后重新构建 | `npm run rebuild` |

### 测试与检查

```bash
npm run check
npm run docs:check-assets
```

`npm run check` 依次运行 ESLint、类型检查、全部 `test/*.test.js` 和生产构建。`npm run test:gateway` 也会跑全部 Node 单测。只复测一组功能时，先用 `npm run check-types` 更新 `out/` 中的代码，再选择对应测试。

| 检查项 | 命令 |
| --- | --- |
| 客户端选择、协议转换与故障转移 | `node --test test/agentHub.test.js test/gateway.test.js test/gatewayRouting.test.js` |
| 直连恢复、会话采集与计费 | `node --test test/cliFiles.test.js test/usageSummary.test.js test/usagePersistence.test.js` |
| 工作区归档与恢复 | `node --test test/workspaceShare.test.js` |

Webview 交互测试单独运行。先在仓库的 `frontend/` 目录执行 `npm ci` 并准备 Playwright Chromium。已安装 Chromium 时可用 `CHROMIUM_EXECUTABLE_PATH` 指定可执行文件。回到 `extension/` 运行以下命令，已有最新构建时可跳过第一步。

```bash
npm run build-webview
node --test test/webviewViews.browser.cjs
```

### 文档配图维护

中英文快速入门正文位于 [`resources/walkthrough/`](../resources/walkthrough/)。步骤和完成事件由 [`package.json`](../package.json) 的 `contributes.walkthroughs` 定义，标题和操作链接在 `package.nls*.json` 中。更新时核对两种语言的按钮名称、命令和跳转目标。

向导、供应商和工具管理的截图使用构建后的页面和模拟数据。截图前检查账号、主机名、密钥和工作区路径。`npm run docs:check-assets` 离线检查本地文件链接、缺失配图和闲置素材。修改 SDK 用户指南时同步更新英文翻译，并在仓库根目录运行 `make ci-docs-build`。

README 长动图由公开镜像托管。`.vscodeignore` 将 `resources/readme/` 排除在 VSIX 外，打包时按 `vsce.baseImagesUrl` 和 `vsce.baseContentUrl` 重写相对链接。已发布的 1.8.1 版仍引用 `resources/walkthrough/images/gif/init-01-workspace.gif` 至 `init-04-cli-finish.gif`，请保留这四个历史地址。新增素材在公开镜像可用后，已安装扩展的 README 才能加载它们。

## 项目结构

[`src/extension.ts`](../src/extension.ts) 注册命令、视图和服务。[`webpack.config.js`](../webpack.config.js) 定义宿主和各个 Webview 的入口。宿主产物位于 `dist/extension.js`，页面产物位于 `out/webview/`。仓库根目录的 `frontend/` 是独立应用。

| 功能 | 从哪里开始 |
| --- | --- |
| 项目树、研究主题、假设和实验 | [projectStructureProvider.ts](../src/projectStructureProvider.ts)、[projectTree/](../src/projectTree/)、[workspaceManager.ts](../src/workspaceManager.ts) |
| 配置向导、连接验证、工作区 `.env` | [configPageViewProvider.ts](../src/configPageViewProvider.ts)、[ConfigPageApp.tsx](../src/webview/configPage/ConfigPageApp.tsx)、[envManager.ts](../src/envManager.ts) |
| AI 对话、助手启用名单 | [aiChatInvoker.ts](../src/aiChatInvoker.ts)、[agentTools.ts](../src/aiCli/agentTools.ts) |
| 技能市场、MCP 和工作区技能 | [skillMarketplaceProvider.ts](../src/skillMarketplaceProvider.ts)、[skillMarketplace/](../src/skillMarketplace/)、[bundledSkillManager.ts](../src/bundledSkillManager.ts) |
| 仿真配置、预填参数、回放 | [simSettingsEditorProvider.ts](../src/simSettingsEditorProvider.ts)、[prefillParamsViewProvider.ts](../src/prefillParamsViewProvider.ts)、[replayWebviewProvider.ts](../src/replayWebviewProvider.ts) |
| 结构化数据、文献、分析状态 | [structuredDataViewer.ts](../src/structuredDataViewer.ts)、[literatureIndexViewer.ts](../src/literatureIndexViewer.ts)、[analysisHarnessStatusViewer.ts](../src/analysisHarnessStatusViewer.ts) |

运行时技能由后端注册，工作区自定义技能位于 `custom/skills/`。对话助手使用的技能安装在 `.claude/skills/`。排查技能未加载时，先核对安装目标、工作区目录和对应的注册或启用状态。

## Agent 网关

### 选择供应商与恢复直连

- `aiSocialScientist.openClaudeCodeConfig` 打开供应商页。若所有助手均已停用，页面会先打开工具管理。`aiSocialScientist.switchGatewayProvider` 打开命令面板中的供应商列表。
- [providerSetup.ts](../src/aiCli/providerSetup.ts) 的 `needsTranslation` 判断所选接口是否需要转换。设置页、命令面板和宿主共用这项判断。官方订阅直接连接。Claude Code 使用 OpenAI 兼容接口、Codex 使用 Chat Completions 时需要转换。
- [aiCliGatewayManager.ts](../src/services/aiCliGatewayManager.ts) 串行处理代理开关、供应商切换和导入。`changeRoute` 保存原直连选择，`applyGatewayChange` 在写入失败时回滚。启动时分别恢复两个助手，避免一个配置文件异常阻断另一个助手。
- [Claude Code](../src/services/claudeCodeSettings.ts) 和 [Codex](../src/services/codexSettings.ts) 分别记录原配置及代理写入值。关闭代理只还原仍由当前连接管理的字段，保留外部切换和后续编辑。Codex 按 TOML 语法节点定位配置，跳过其他表和注释。读取失败时保留备份，修复文件后可重试。
- 供应商元数据和密钥分别保存在扩展全局状态与 SecretStorage。仿真连接使用工作区 `.env`。测试登录和切换时使用独立用户目录及模拟凭据，核对 Codex 的 `auth.json`、Claude 的其他设置及用户手动修改的配置。

### 请求与费用

[aiCliGateway.ts](../src/services/aiCliGateway.ts) 负责本地转发和流式响应。遇到请求中断，先查看 `AI CLI Gateway` 输出通道和最近请求路径，核对状态码、重试和首个事件。已经向客户端转发的流不能重放。

1. [sessionUsage.ts](../src/services/sessionUsage.ts) 按助手读取本地增量。Codex 跳过本地网关已记录的会话，Antigravity 使用插件新开会话的状态栏计数。
2. [gatewayUsageTracker.ts](../src/services/gatewayUsageTracker.ts) 匹配代理和 Claude 会话记录。会话补齐 Token 时保留原请求的计费时间、来源和上报金额。[gatewayUsageHistory.ts](../src/services/gatewayUsageHistory.ts) 保存最近 10,000 条明细及当月预算所需的汇总。
3. [gatewayRemotePricing.ts](../src/services/gatewayRemotePricing.ts) 读取参考价。[gatewayUsageSummary.ts](../src/shared/gatewayUsageSummary.ts) 按请求来源分别核算美元和人民币。缺失的人民币单价保持未知，上游明确上报的零费用仍计入均价。[gatewayBudget.ts](../src/shared/gatewayBudget.ts) 在对账完成后只统计美元费用。

`aiSocialScientist.showGatewayUsage` 打开用量页。复测时使用同名模型、不同上游、跨日补录和价格接口离线的样本，核对请求明细、趋势图、计划调用和预算提醒。

## React Webview 开发

页面用 React、Ant Design 和 TypeScript 编写。[共享组件](../src/webview/components/)、[主题](../src/webview/theme.ts) 与[语言资源](../src/webview/i18n/)在各入口间复用。新增页面时同时注册 webpack 入口和宿主加载路径，核对 VSIX 内的脚本和静态资源。

页面通过 `vscode.postMessage` 发送明确的操作名，宿主在 `onDidReceiveMessage` 中分发。文件访问、凭据和后端请求由宿主处理。例如配置页发送 `openBackendDocs`，宿主执行 `aiSocialScientist.openApiDocs`。接收异步结果时要核对当前选择，避免过期响应覆盖新配置。组件卸载时移除消息监听器。

使用 `useVscodeTheme` 提供的调色板。复查浅色、深色、高对比度、窄栏和长标签。配置表单还需检查分页、切换助手和查询失败后草稿是否保留。

## 后端开发

[backendManager.ts](../src/services/backendManager.ts) 管理进程、健康检查和状态栏，[apiClient.ts](../src/apiClient.ts) 负责 HTTP 通信。排查连接时先检查当前工作区 `.env` 中的 `BACKEND_HOST` 和 `BACKEND_PORT`，再查看 `AI Social Scientist Backend` 输出通道。

- 从扩展启动后端时，端口占用可能触发重新分配。手动启动的服务要与工作区配置一致，可通过 `/health` 确认。
- 状态栏使用 `aiSocialScientist.backendStatusMenu`，程序调用 `aiSocialScientist.getBackendStatus` 可获取结构化状态。
- 配置页的 **打开 API 文档** 通过宿主解析可访问的地址。远程环境需要保留端口映射后的路径前缀。

从仓库根目录启动独立服务可运行 `uv run --package agentsociety2 python -m agentsociety2.backend.run`。默认地址为 `http://127.0.0.1:8001`。接口和示例见[后端 HTTP 文档](../../packages/agentsociety2/docs/api/http.rst)，当前服务的接口以 `/docs` 为准。修改接口后在仓库根目录执行 `make check-api-types`。

## 工作区分享包

[workspaceExportManifest.ts](../src/services/workspaceExportManifest.ts) 定义清单格式、选择分组与排除规则。[workspaceArchiveIo.ts](../src/services/workspaceArchiveIo.ts) 通过 Python 子进程处理 ZIP，使用扩展解析到的解释器。

1. [导出](../src/services/workspaceExportManager.ts) 默认选择研究内容和助手配置。其他顶层文件及外部会话记录需单独选择。导出会排除 `.env`、常见凭据文件、本机 IDE 状态和依赖目录。分享前仍需检查研究数据和会话内容。符号链接只复制允许范围内的目标内容，并跳过循环。
2. `_agentsociety/export-manifest.json` 记录 `contentHash`。计算时按相对路径和文件 SHA-256 生成排序后的清单，再对清单求 SHA-256。目录、清单本身和 `_agentsociety/SHARE.md` 不参与计算。哈希可用于检查内容一致性，不能证明来源。
3. [导入](../src/services/workspaceImportManager.ts) 先读取清单并要求目标目录不存在。解压到同一父目录的临时目录后，再核对工作区名、清单和文件哈希，过滤排除项并移除分享元数据。成功后重命名到目标路径，失败或取消时清理临时目录。
4. 归档限制为 100,000 个条目、单文件 4 GiB、总解压大小 8 GiB，预检清单上限 1 MiB。拒绝越界路径、加密条目和损坏的 ZIP。导入时不执行包内脚本，也不安装依赖。

## 打包发布

```bash
npm run package:check
code --install-extension ai-social-scientist.vsix
```

`npm run package` 会执行预发布构建。安装后运行 **Developer: Reload Window**，在目标环境检查命令、快速入门和 Webview。打包范围见 [`.vscodeignore`](../.vscodeignore)。

日常维护记录在根目录 [CHANGELOG.md](../../CHANGELOG.md) 的 `Unreleased`。正式发布时再按[贡献指南](../../CONTRIBUTING.md#changelog-and-versions)核对版本、标签和发布产物。
