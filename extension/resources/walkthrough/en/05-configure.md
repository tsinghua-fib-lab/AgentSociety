## Connect your first model

Open a project folder in VS Code, then open [Settings](command:aiSocialScientist.openConfigPage). The setup wizard appears in Overview on first use. Reopen it from **⋯ → Open setup wizard**.

1. **Connect**. Keep your current connection, import settings from AgentSociety Web, or choose **Configure manually**.
2. **API key**. For manual setup, choose your provider, confirm the API URL and paste the key. The wizard fetches models on the next step.
3. **Test model**. Select a chat model or type its ID and press Enter. **Send test message** may incur a small charge. You can review a verified connection directly.
4. **Save**. Review the model and URL before saving. The project’s `.env` contains your key. Keep it private. If the project has a research topic and the backend is stopped, you can choose **Save and Start Backend**.
5. **Start**. In a new project, enter a research topic and press Enter to create `TOPIC.md` and research folders. You can start the backend later.

Web import saves the provider and fills in the forms. Select **Apply to Claude Code** or **Apply to Codex** only if you want to change that tool’s connection.

Expand **Set up other features** in the first step for literature search, code generation, embeddings, Python, EasyPaper or Claude / Codex. Follow the highlighted controls. Returning to the wizard does not save changes.

### Choose a color theme

Select **⋯ → Select Extension Color Theme** in Settings. Preview with the arrow keys, press Enter to apply or Esc to cancel. The extension saves your choice in user settings. High contrast mode always follows the editor.

### Model options

Open **Simulation model → Sampling and reasoning settings** to adjust reasoning, API protocol and the reasoning control format. The default mode omits the reasoning parameter from requests.

Code generation uses the simulation model by default. To use another model, go to **Models & runtime → Coder → Configure separately**.

In **Simulation LLM**, expand **Sampling and reasoning settings** to set the request temperature. A value of `0` sends zero. Leave the **Coder** temperature blank to inherit the simulation setting. To use the provider default, clear both temperatures and remove any `temperature` in the active JSON request body.

### Required fields

| Field | Meaning | Example |
|-------|---------|---------|
| **API Key** | Provider secret | `sk-...` |
| **API Base** | Service URL | `https://api.openai.com/v1` |

Fiblab users can pick the **Fiblab LLM API** preset (`https://llmapi.fiblab.net/v1`). **Validate**, then **Save**.

### Keep the three connection layers separate

| Layer | Controls | Does not control |
|-------|----------|------------------|
| **Simulation LLM** | AgentSociety simulation and backend model calls; saved in workspace `.env` | Claude Code / Codex provider routing |
| **CLI provider / local Gateway** | Direct or gateway-routed Claude Code / Codex model traffic | Simulation LLM settings |
| **Outbound proxy** | Network egress for the Gateway and newly restarted Codex terminals, including login started in that terminal | Provider selection or local Gateway routing |

The outbound proxy is not the local Gateway. With Codex Gateway routing **off**, official Codex model traffic does not pass through the AgentSociety Gateway. If an outbound proxy is configured and Codex is restarted from this page, the new terminal inherits proxy environment variables; the browser opened for sign-in follows its own system/browser network settings.

### Backend

The backend is a local FastAPI service used by skill management, module discovery, replay APIs, and docs. Without it, you can still edit config, browse the tree, or run experiments via CLI / Claude Code.

| Entry | Action |
|-------|--------|
| Status bar | AI Social Scientist status → Start / Restart / Show Logs |
| Config page | The **Save and Start Backend** button in the page header |
| Command Palette | `Start Backend` |
| Setup wizard | Step 5 |

Default port is usually `localhost:8001`. Restart after changing `.env`.

[Open Config](command:aiSocialScientist.openConfigPage) · [Start Backend](command:aiSocialScientist.startBackend) · [Show Logs](command:aiSocialScientist.showBackendLogs)
