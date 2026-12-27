---
name: agentsociety-run-experiment
description: Use when experiment configuration already exists and a simulation run needs to be started, monitored, or stopped.
---

# Run Experiment

Manage experiment execution using the AgentSociety2 CLI: start, monitor, and stop simulation runs.

## When to Use

- `init_config.json` and `steps.yaml` exist and the user wants to start a simulation
- User wants to check experiment status or view logs
- User wants to stop a running experiment

**Do NOT use when:**
- Configuration files do not exist yet (use **experiment-config** skill)
- User wants to analyze results (use **analysis** skill)

## Quick Reference

Run commands from the workspace root through `.agentsociety/bin/ags.py`.

| Action | Command |
|--------|---------|
| Start | `$PYTHON_PATH .agentsociety/bin/ags.py run-experiment start --hypothesis-id ID --experiment-id ID` |
| Status | `$PYTHON_PATH .agentsociety/bin/ags.py run-experiment status --hypothesis-id ID --experiment-id ID` |
| Stop | `$PYTHON_PATH .agentsociety/bin/ags.py run-experiment stop --hypothesis-id ID --experiment-id ID` |
| List | `$PYTHON_PATH .agentsociety/bin/ags.py run-experiment list` |

Use the Python interpreter from `.env`. See `CLAUDE.md` for setup.

## Workflow

```dot
digraph run_experiment_flow {
    rankdir=LR;
    node [shape=box, style=filled, fillcolor="#E8F4FD"];
    check [label="confirm init_config.json\nand steps.yaml"];
    start [label="start"];
    status [label="status / logs"];
    done [label="run/replay/_schema.json\nand artifacts present"];
    stop [label="stop"];
    fix [label="inspect logs\nand revise config"];

    check -> start -> status;
    status -> done [label="completed"];
    status -> stop [label="user stops"];
    status -> fix [label="failed"];
    fix -> check;
}
```

## CLI Arguments (`.agentsociety/bin/ags.py run-experiment ...`)

| Argument | Required | Default | Description |
|----------|----------|---------|-------------|
| `action` | Yes | - | `start`, `stop`, `status`, `list` |
| `--hypothesis-id` | Yes (except list) | - | Hypothesis ID |
| `--experiment-id` | Yes (except list) | - | Experiment ID |
| `--workspace` | No | `.` | Workspace root path |
| `--foreground` | No | `false` | Block the current terminal instead of the default background execution |
| `--init-config` | No | `init/init_config.json` | Override config path |
| `--steps` | No | `init/steps.yaml` | Override steps path |
| `--run-id` | No | `run` | Run directory name |
| `--json` | No | `false` | JSON output (status, list) |
| `--resume` | No | `false` | Resume an interrupted run from `run_dir/SOCIETY.json` + `SOCIETY_STEP.json` (restores the clock, module state and completed-step cursor; unfinished steps run again) |

## Start Experiment

```bash
$PYTHON_PATH .agentsociety/bin/ags.py run-experiment start --hypothesis-id 1 --experiment-id 1
```

The script auto-resolves paths from `hypothesis_{id}/experiment_{id}/` structure.
By default, `start` launches the experiment in the background, writes logs to `run/stdout.log` and `run/stderr.log`, and keeps `run/pid.json` after completion so the extension can show final status.

### Repeated runs

To run the same configuration with independent seeds, keep one named batch under the experiment’s `batches/` directory. From the workspace root:

```bash
exp=hypothesis_1/experiment_1
batch="$exp/batches/pilot"
"$PYTHON_PATH" .agentsociety/bin/ags.py run-experiment plan-batch --batch "$batch" \
  --init-config "$exp/init/init_config.json" --steps "$exp/init/steps.yaml" --seed 101 --repetitions 3
"$PYTHON_PATH" .agentsociety/bin/ags.py run-experiment run-batch --batch "$batch"
"$PYTHON_PATH" .agentsociety/bin/ags.py run-experiment batch-status --batch "$batch"
```

The plan freezes the inputs and registers seeds 101–103. Running the same batch again reuses completed seeds and records new attempts for unfinished ones. Use `batch-status` to find the accepted attempt’s `run_dir`, then read its `console.log`, `artifacts/` and `replay/`. Each invocation starts at most one fresh attempt per unfinished seed. Set `--max-run-attempts` when planning to cap the total attempts per seed. Keep the registered seed count as the denominator and report failed seeds and their attempts separately. A retry of one seed contributes at most one result.

The plan snapshots the two input files. Keep external datasets, custom modules and model settings fixed across seeds. `--repetitions` counts simulation runs. `--batch-size` on a single run controls how many agents share one Ray task.

### Foreground Mode

Use `--foreground` only when you explicitly want to block the current terminal session:

```bash
$PYTHON_PATH .agentsociety/bin/ags.py run-experiment start --hypothesis-id 1 --experiment-id 1 --foreground
```

### Advanced: Direct CLI

For cases requiring full control (custom log file, manual background execution):

```bash
$PYTHON_PATH -m agentsociety2.society.cli \
    --config hypothesis_1/experiment_1/init/init_config.json \
    --steps hypothesis_1/experiment_1/init/steps.yaml \
    --run-dir hypothesis_1/experiment_1/run \
    --experiment-id "1_1" \
    --log-file hypothesis_1/experiment_1/run/stdout.log &
```

### Batch Size & Concurrency (large runs)

- `--batch-size` (env `AGENTSOCIETY_BATCH_SIZE`, default 256): agents per `step_agent_batch` Ray Task.
- Each tick submits ⌈N / batch_size⌉ tasks. Ray detects available CPUs including container quotas unless `AGENTSOCIETY_LLM_RAY_MAX_WORKERS` sets a budget.
- Agents within a batch already run concurrently. Start short experiments with the default. For longer runs, compare smaller batches using steady ticks, startup time, memory and rate limits. Keep the batch size fixed when reproducing a seeded run.
- Local clients adapt from `AGENTSOCIETY_LLM_RAY_CONCURRENCY` (default 16). Set `AGENTSOCIETY_SHARED_LLM_QUOTA` to a positive integer to cap in-flight calls across processes sharing a quota file. This does not enforce requests per second.

## Common Mistakes

| Mistake | Fix |
|---------|-----|
| Running direct CLI in background without `--log-file` | Always add `--log-file PATH` when using `&` |
| Wrong Python interpreter | Use `PYTHON_PATH` from `.env` |
| Missing `AGENTSOCIETY_LLM_API_KEY` | Set required env vars in `.env` (see CLAUDE.md) |
| Editing config after `run` started | Stop experiment first, edit, then restart |
| Killing with `kill -9` | Use `kill -TERM` for graceful shutdown |

## Pipeline Position

**Predecessors:** experiment-config (completed `check` action)
**Successors:** analysis
**Required Sub-Skills:** None

## Output Files

| File | Description |
|------|-------------|
| `run/replay/` | Replay dataset directory (`_schema.json` + sharded JSONL files) |
| `run/stdout.log` | Standard output |
| `run/stderr.log` | Standard error |
| `run/pid.json` | Process ID and final status (auto-created, retained after completion) |
| `run/artifacts/` | Step execution artifacts |
| `run/SOCIETY.json` | Society checkpoint (agent specs, env module types+kwargs, steps_hash) — written once at init, used by `--resume` |
| `run/SOCIETY_STEP.json` | Per-step society state (clock, step_count, completed_step_count) — written every step, used by `--resume` |
| `run/env/<module_type>/state/ENV_STATE.json` | Each env module's dynamic-state checkpoint — written every step, used by `--resume` |

## Resume Interrupted Run

If an experiment is interrupted (crash, `stop`, OOM), append `--resume` to continue from the last
completed step:

```bash
$PYTHON_PATH .agentsociety/bin/ags.py run-experiment start --hypothesis-id 1 --experiment-id 1 --resume
```

Resume reads `SOCIETY.json` + `SOCIETY_STEP.json` to restore the society clock/step-count and each env
module's `ENV_STATE.json` (via `EnvBase.restore`), then skips every completed top-level step, including questions, interventions and questionnaires. A partially completed `run` continues from its saved simulation tick. Only env
modules that implement `to_workspace`/`restore` survive a restart (see the
`agentsociety-create-env-module` skill). If `steps.yaml` changed since the checkpoint, a drift warning is
logged. Works with both `--foreground` and background modes.

## Monitoring

```bash
# Check status (recommended)
$PYTHON .agentsociety/bin/ags.py run-experiment status --hypothesis-id 1 --experiment-id 1

# Follow logs in real time
tail -f hypothesis_1/experiment_1/run/stdout.log

# Stop a running experiment (recommended)
$PYTHON .agentsociety/bin/ags.py run-experiment stop --hypothesis-id 1 --experiment-id 1
```

## Troubleshooting

### Environment Validation

The CLI validates required environment variables before execution. Missing variables cause early exit with clear error messages.

### Connection Errors

`litellm.InternalServerError: Connection error` -- verify API endpoint is reachable, API key is valid, and model name is correct.

## Hard Constraints

- **Default `start` mode is background execution with persisted logs and `pid.json`.**
- **When using the direct CLI in background, `--log-file` is NOT optional.** Without it, verbose logs are lost and there is no way to diagnose failures.
- Environment variables (`AGENTSOCIETY_LLM_API_KEY`, `AGENTSOCIETY_LLM_API_BASE`, `AGENTSOCIETY_LLM_MODEL`) must be set. See `CLAUDE.md` for full configuration reference.
- For paired runs, set `AGENTSOCIETY_LLM_TEMPERATURE` before `plan-batch`. An empty value uses the provider default. The coder role inherits it unless `AGENTSOCIETY_CODER_LLM_TEMPERATURE` is set. Register a separate batch for each temperature and reuse the same seed range. The seed controls local randomness.

## Programmatic API

See [`references/programmatic-api.md`](references/programmatic-api.md) for the async Python API for starting, stopping, and querying experiments programmatically.

## Progress Tracking

After starting an experiment:
```bash
$PYTHON .agentsociety/bin/ags.py research-pipeline update-stage run_experiment in_progress
```

After experiment completes (`run/replay/_schema.json` exists):
```bash
$PYTHON .agentsociety/bin/ags.py research-pipeline update-stage run_experiment completed
```

If the experiment fails:
```bash
$PYTHON .agentsociety/bin/ags.py research-pipeline update-stage run_experiment failed --error "error message"
```
