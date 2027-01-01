## Start your first research chat

[Open AI Chat](command:aiSocialScientist.openChat) uses your preferred assistant. You can [choose a default](command:aiSocialScientist.selectAiChat) or [open Antigravity directly](command:aiSocialScientist.openAntigravityChat).

If an assistant is missing, open **Tools** in the [Agent gateway](command:aiSocialScientist.openClaudeCodeConfig). Check that it is enabled and installed in the current environment.

![Tools shows the switch, version and Open action for each assistant](../images/tools-en.png)

If the project has a research topic, try this prompt.

> Read TOPIC.md and propose one testable hypothesis. Make a table of the treatment, control, fixed conditions and measurements. Show me the plan and wait for my approval before running anything.

For the commuter example, check that only the weather changes, that fares and distances stay fixed and that the plan explains how to measure the share of bus riders.

### From research question to first draft

Your first conversation covers three stages. You define the question, develop a hypothesis with the assistant and design the experiment. Once you approve the design, you can configure the simulation, run it, analyze the results and draft a paper.

You can revisit any stage. If the logs show that fares differed between groups, for example, adjust the simulation settings and rerun the study.

![AI Social Scientist research workflow](../images/ai-social-scientist-workflow.png)

*[AgentSociety 2, Figure 9](https://arxiv.org/html/2607.11895v2#S4.F9) · [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/)*

### Pick up where you left off

Run `codex resume` in the project terminal in the same environment to select a previous chat. A new chat starts without that history. Before switching assistants, try this prompt.

> Use research-pipeline handoff to record verified work, the next action, open questions and the relevant run directory. Save confirmed project decisions such as a fixed random seed separately. Leave out credentials and chat transcripts.

In the new chat, ask the assistant to read the handoff with `where-am-i` and check which experiments are still running. Check the saved step and process status before restarting a run.

### Share with a colleague

When a project is ready to hand off, use **Export Workspace** in the sidebar. The picker shows the research question, hypotheses and experiments, literature, data, reports, project settings, and skills; existing key content is selected by default. Secrets, `.env`, virtual environments, Git history, and local IDE state (`.cursor` / `.vscode`) are not exported. With **Import Workspace**, the recipient chooses a parent folder and a new project name; the extension creates the directory without overwriting an existing project. They then enter their own model keys.

### Literature library tip

In the **Literature Library**, import a PDF or enter a DOI or arXiv ID. Use **Attach local PDF** to add a file to an existing entry, **Read catalogue text** to open a section or indexed PDF page, or select entries to copy their BibTeX citations.
