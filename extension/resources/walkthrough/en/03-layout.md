## Meet the Layout

Click **AI Social Scientist** in the activity bar to open the project tree. The table lists the main entry points.

![Workbench overview](../images/vscode-layout-overview.png)

| Name | What it does |
|------|--------------|
| **Activity Bar** | Switch Explorer, Search, Git, Extensions, AI Social Scientist, and other views. |
| **AI Social Scientist sidebar** | Project tree: AI Chat, skill management (Runtime / Claude / Market / MCP), environments & agents, research topic (`TOPIC.md`), literature, user data, datasets, custom modules. |
| **Editor** | Config pages, Markdown, experiment files, Claude Code, replay, and more; idle view shows useful shortcuts. |
| **AI Chat** | Chat surface: select an available model, describe a task and attach file context. The exact panel depends on the installed client. |
| **Status Bar** | Git, diagnostics, backend port (e.g. `8001`), active model; click to manage backend and gateway. |
| **Accounts / Settings** | Bottom of the activity bar: account sync and VS Code settings, keybindings, themes. |
| **Title bar / breadcrumbs** | Current path and layout controls; quick access to chat or panel layout. |

### A human-steered research workspace

The interface implements the paper's **Interactive Research Environment (IRE)**: the researcher keeps high-level control over questions, assumptions, interventions, and interpretation, while the AI Social Scientist carries out lower-level operations across files, agents, artifacts, simulation, and experiment execution.

![Human-steered IRE: high-level researcher guidance and low-level AI Social Scientist execution](../images/agentsociety2-human-steered-ire.png)

*Conceptual architecture adapted from Figure 4 of the [AgentSociety 2 paper](https://arxiv.org/abs/2607.11895). Human guidance determines the question and review points; tool operations update workspace files and experiments.*

### Work in the project tree

- **Read or edit**. Click `TOPIC.md` for a preview or right-click and choose **Open Source File** to edit. Tables support sorting, search and copying across pages.
- **Edit an experiment**. Open its initialization file and expand an environment module. A participant’s ID and name share a row. The trash button removes that pair. Review your changes before saving.
- **Find missing files**. Refresh the tree. Check Explorer for hidden files and caches.
- **Find actions**. The sidebar **…** menu opens Quick Start and imports or exports workspaces. Use Settings for models and the Skills entry at the top of the tree for skills.

[Preview data file](command:aiSocialScientist.previewDataFile) · [Export workspace](command:aiSocialScientist.exportWorkspaceZip)

### Typical folders

```
workspace-root/
├── TOPIC.md
├── papers/          # Literature
├── datasets/        # Datasets
├── user_data/       # User data
├── custom/          # Custom modules and agent skills
├── .claude/skills/  # Claude / Codex skills
├── .agentsociety/   # Project settings and workflow state
├── hypothesis_*/    # Hypotheses and experiments
├── presentation/    # Analysis reports and assets
├── synthesis/       # Cross-hypothesis synthesis
└── paper/           # Paper workspace
```

### Inspect repeated runs

Under **Research topic → Hypothesis → Experiment**, use the experiment’s context menu to create a group of repeated runs. Enter a name, first seed and repetition count. Three runs starting at 101 use seeds 101, 102 and 103. **Single run** opens the independent run for this experiment. Multiple replication groups share one folder. Each group shows its completed and registered seed counts. The overview counts single runs separately. Expand a seed to see its own results, even when its questionnaire has the same filename as the single run’s questionnaire.

Open step results or replay from the run. A single step output opens directly. Failed runs show the log first when available. Earlier attempts are grouped under their seed, which counts at most once. Right-click a seed and choose **View Run Details** for its status, start time and duration. The end time appears once recorded. To inspect another attempt, right-click it under the seed’s attempt history. Use **Reveal in Explorer** on a run or seed to inspect its manifest, model usage and input snapshots.

Hover over a group to see its registered temperatures. Right-click it and select **View group settings** to inspect the seeds, temperatures and input digests in `plan.json`. Continuing a group uses its frozen inputs and reuses verified results. To compare temperatures, create another group with the same seeds.

```text
experiment_1/
├── init/                         Editable experiment inputs
├── run/                          Single-run results
└── batches/pilot/                Repeated runs in the pilot group
    ├── plan.json                 Group settings
    ├── config.json, steps.yaml   Inputs frozen at registration
    └── runs/101/attempt-1/       First attempt for seed 101
```

[Open Sidebar](command:projectStructureView.focus)
