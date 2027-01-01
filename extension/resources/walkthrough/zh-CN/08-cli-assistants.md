## 选择 AI 助手

[打开 Agent 网关](command:aiSocialScientist.openClaudeCodeConfig)，在 **工具管理** 中启用常用助手。回到 **供应商**，选择 Claude Code、Codex 或 Antigravity。只启用一款时会直接显示它的名称。

![Codex 正在使用官方账户，OpenRouter 已保存，右上角可临时用 API](../images/gateway-zh-CN.png)

### 已有官方账户

- **Claude Code / Codex**　按当前助手的提示登录。看到「正在使用此账户」就可以[打开 AI 对话](command:aiSocialScientist.openChat)。官方订阅直接连接，无需开启本地代理。
- **Antigravity**　使用 Google 账户登录，再[打开 Antigravity 对话](command:aiSocialScientist.openAntigravityChat)。如果单独使用 Gemini API 密钥开启对话，费用由该密钥承担。

### 想试用一个 API

以图中的 Codex 为例。点 **添加供应商**，选择 OpenRouter 等预设，填写密钥、选择模型，然后点 **仅保存**。

- **临时使用**　点 **临时用 API** 选择刚保存的供应商。关闭本地代理时恢复之前的连接。已打开的终端可能需要重新打开。
- **切换供应商**　点供应商旁的 **切换**。如果按钮显示 **代理使用**，选中时会自动开启本地代理并转换协议。

### 查看用量

**余额与额度** 显示供应商可查询的余额和订阅限额。[用量统计](command:aiSocialScientist.showGatewayUsage) 按助手显示已记录的请求和 Token。按 API 单价估算的费用不代表实际订阅扣款。
