## 选择连接方式

[打开配置向导](command:aiSocialScientist.openSetupWizard)。已打开的向导会停在上次操作的位置。

![向导首页，推荐配置和手动配置下方是「只配置 AI 助手」](../images/setup-zh-CN.png)

- **只用助手对话**　点「只配置 AI 助手」直接进入 [Agent 网关](command:aiSocialScientist.openClaudeCodeConfig)。无需填写仿真密钥或启动后端。
- **第一次配置仿真**　点「一键导入推荐配置」，授权后核对勾选项。向导默认选择网关、仿真与检索和 EasyPaper。需要切换 Claude Code 或 Codex 时，再勾选对应工具。
- **自备 API 密钥**　点「手动配置」，选择服务商并填写同一地域的地址和密钥。自定义地址按服务商说明选 OpenAI Chat Completions 或 Anthropic Messages。

填写完毕后点 **下一步，选模型**。获取列表不会发送测试消息。

### 项目已有连接

点 **继续使用当前连接**。验证仍有效时，直接核对并保存。未验证时，先选模型并发送测试消息。要修改地址或密钥，可以返回上一步。
