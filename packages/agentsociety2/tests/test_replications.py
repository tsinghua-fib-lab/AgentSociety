"""重复运行的登记、核验、重试与并发入口。"""

import json
import sqlite3
from contextlib import closing

import pytest

from agentsociety2.society import replications as batches


@pytest.fixture
def inputs(tmp_path):
    config = tmp_path / "config.json"
    config.write_text(
        json.dumps(
            {
                "env_modules": [{"module_type": "PrisonersDilemmaEnv"}],
                "agents": [
                    {"agent_id": 1, "agent_type": "PersonAgent", "kwargs": {"id": 1}}
                ],
            }
        )
    )
    steps = tmp_path / "steps.yaml"
    steps.write_text(
        "start_t: '2026-01-01T00:00:00'\nsteps: [{type: ask, question: hi}]\n"
    )
    return config, steps


@pytest.mark.parametrize(
    "seed,count,maximum", [(-1, 1, 2), (2**32 - 1, 2, 2), (0, 0, 1), (1, 1, 0)]
)
def test_invalid_settings_leave_no_batch(tmp_path, inputs, seed, count, maximum):
    target = tmp_path / "batch"
    with pytest.raises(ValueError):
        with batches.batch_plan(target, *inputs, count, seed, max_run_attempts=maximum):
            pass
    assert not target.exists()


def _complete_attempt(root, plan, seed):
    batches.write(root / "pid.json", {"status": "completed"})
    batches.write(
        root / "run_manifest.json",
        {
            "schema_version": 1,
            "seed": seed,
            "seed_applied": True,
            "configuration_sha256": plan["configuration_sha256"],
            **plan["inputs"],
            "runtime": {"PYTHONHASHSEED": str(seed)},
            "llm": {},
            "execution": {},
            "workspace_git": {},
        },
    )


def test_completed_seeds_are_reused_and_retries_are_bounded(
    tmp_path, inputs, monkeypatch
):
    batch = tmp_path / "pilot"
    with batches.batch_plan(batch, *inputs, 2, 0, max_run_attempts=2):
        pass
    calls = []

    def launch(batch, root, plan, seed):
        calls.append((seed, root.name))
        code = int(seed == 1)
        batches.write(root / "exit.json", {"returncode": code})
        if not code:
            _complete_attempt(root, plan, seed)
        return code

    monkeypatch.setattr(batches, "launch", launch)
    with closing(sqlite3.connect(batch / "execution.lock.sqlite3")) as lock:
        lock.execute("BEGIN IMMEDIATE")
        with pytest.raises(sqlite3.OperationalError, match="locked"):
            batches.execute(batch)
    for _ in range(3):
        with pytest.raises(ValueError, match="Failed seeds"):
            batches.execute(batch)
    assert calls == [(0, "attempt-1"), (1, "attempt-1"), (1, "attempt-2")]
    rows = batches.batch_status(batch)["runs"]
    assert [(r["status"], r["attempts"]) for r in rows] == [
        ("completed", 1),
        ("failed", 2),
    ]
    (batch / "runs/0/attempt-1/exit.json").write_text('{"returncode":1}')
    with pytest.raises(ValueError, match="completion"):
        batches.batch_status(batch)


def test_plan_uses_frozen_inputs_and_detects_changes(tmp_path, inputs):
    batch = tmp_path / "pilot"
    with batches.batch_plan(batch, *inputs, 1, 2**32 - 1):
        pass
    inputs[0].write_text("{}")
    assert batches.batch_status(batch)["runs"][0]["status"] == "pending"
    (batch / "config.json").write_text("{}")
    with pytest.raises(ValueError, match="Frozen input"):
        batches.execute(batch)


def test_recovers_completed_attempt_after_interruption(tmp_path, inputs, monkeypatch):
    batch = tmp_path / "pilot"
    with batches.batch_plan(batch, *inputs, 1, 101) as (_, plan):
        pass
    root = batch / "runs/101/attempt-1"
    root.mkdir(parents=True)
    _complete_attempt(root, plan, 101)
    monkeypatch.setattr(
        batches, "launch", lambda *args: pytest.fail("already completed")
    )
    assert batches.batch_status(batch)["runs"][0]["status"] == "awaiting_receipt"
    assert batches.execute(batch) == [root]
    assert batches.execute(batch) == [root]
    assert batches.batch_status(batch)["runs"][0]["attempts"] == 1


def test_live_attempt_before_pid_registration_is_not_restarted(
    tmp_path, inputs, monkeypatch
):
    from types import SimpleNamespace

    batch = tmp_path / "pilot"
    with batches.batch_plan(batch, *inputs, 1, 1):
        pass
    root = batch / "runs/1/attempt-1"
    root.mkdir(parents=True)
    command = ["python", "-m", "agentsociety2.society.cli", "--run-dir", str(root)]
    monkeypatch.setattr(
        "psutil.process_iter", lambda *_: [SimpleNamespace(info={"cmdline": command})]
    )
    assert batches.batch_status(batch)["runs"][0]["status"] == "running"
    with pytest.raises(ValueError, match="still running"):
        batches.execute(batch)
    assert not (root.parent / "attempt-2").exists()


def test_temperature_drift_is_rejected_before_launch(tmp_path, inputs, monkeypatch):
    batch = tmp_path / "temperature"
    monkeypatch.setenv("AGENTSOCIETY_LLM_TEMPERATURE", "0")
    monkeypatch.delenv("AGENTSOCIETY_CODER_LLM_TEMPERATURE", raising=False)
    with batches.batch_plan(batch, *inputs, 1, 42):
        pass
    assert batches.load_plan(batch)["temperatures"] == {"default": 0, "coder": 0}
    monkeypatch.setenv("AGENTSOCIETY_CODER_LLM_TEMPERATURE", "0.7")
    with pytest.raises(ValueError, match="temperatures differ"):
        batches.execute(batch)
    assert not list(batch.glob("runs/*/attempt-*"))
