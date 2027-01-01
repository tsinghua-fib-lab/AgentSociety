## Choose an AI assistant

[Open the Agent gateway](command:aiSocialScientist.openClaudeCodeConfig) and enable the assistants you use under **Tools**. In **Providers**, select Claude Code, Codex or Antigravity. If you enable just one, its name appears in place of the switcher.

![Codex is using the official account. OpenRouter is saved and available through Use API temporarily.](../images/gateway-en.png)

### Use an existing account

- **Claude Code or Codex** — Follow the sign-in prompts for the selected assistant. Once your account is in use, [open AI Chat](command:aiSocialScientist.openChat). Official subscriptions connect directly without a local proxy.
- **Antigravity** — Sign in with Google and [open an Antigravity chat](command:aiSocialScientist.openAntigravityChat). Chats started with a separate Gemini API key are billed to that key.

### Try an API provider

With Codex selected as shown above, choose **Add provider**, pick a preset such as OpenRouter, enter the API key, select a model and choose **Save only**.

- **For a temporary change**, select **Use API temporarily** and pick the saved provider. Turning off the local proxy restores your previous connection. You may need to reopen an existing terminal.
- **To switch providers**, select **Switch** next to the provider. A **Use proxy** button means selecting that provider will start the local proxy for protocol conversion.

### Check usage

**Balances and limits** shows available balances and subscription quotas. [Usage Statistics](command:aiSocialScientist.showGatewayUsage) lists recorded requests and tokens by assistant. Costs estimated from API rates are separate from your subscription bill.
