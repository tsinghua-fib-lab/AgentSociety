"""Workspace-contract tests for :class:`AgentBase` / :class:`PersonAgent`.

CI is intentionally hermetic: tests here must not call real LLM providers.
"""

from __future__ import annotations

import json
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace

import pytest

from agentsociety2.agent import PersonAgent
from agentsociety2.agent.base import skill_registry
from agentsociety2.contrib.env.mobility_space.environment import MobilitySpace

PROFILE = {
    "id": 1,
    "name": "Alice",
    "age": 28,
    "personality": "friendly, curious, and optimistic",
    "bio": "A software engineer who loves hiking, reading sci-fi, and cooking.",
    "location": "San Francisco",
}
CONFIG = {"max_react_turns": 3, "enable_memory": True, "enable_todo_list": True}


class _StubLLM:
    model_name = "stub-default-model"


def _stub_proxy(run_dir: Path):
    """Minimal ServiceProxy for hermetic tests (no LLM/env calls)."""
    default = _StubLLM()
    return SimpleNamespace(
        env=None,
        llm=SimpleNamespace(coder=default, default=default, embedding=None),
        trace=None,
        replay=None,
        run_dir=run_dir,
    )


async def test_workspace_roundtrip_unit(tmp_path):
    """create → from → to → fresh from restores all state (no step, no LLM)."""
    run_dir = tmp_path / "run"
    ws = run_dir / "agents" / "agent_0001"
    proxy = _stub_proxy(run_dir)

    # create writes config.json + AGENT.json + state/ + memory/
    PersonAgent.create(ws, PROFILE, CONFIG)
    assert (ws / "config.json").exists()
    assert (ws / "AGENT.json").exists()

    # first load
    a1 = await PersonAgent.from_workspace(ws, proxy)
    assert a1.id == 1
    assert a1.name == "Alice"
    assert a1._step_count == 0
    assert a1._max_react_turns == 3  # config restored
    assert a1.get_profile()["location"] == "San Francisco"

    # simulate work: mutate dynamic state, persist
    a1._step_count = 5
    a1._current_time = datetime(2026, 6, 16, 12, 0, 0)
    a1._initialized_at = "2026-06-16T08:00:00"
    await a1.to_workspace(ws)

    # FRESH instance (≈ new process) must restore persisted dynamic state
    a2 = await PersonAgent.from_workspace(ws, proxy)
    assert a2._step_count == 5, "step_count not restored across instances"
    assert a2._current_time == datetime(2026, 6, 16, 12, 0, 0)
    assert a2._initialized_at == "2026-06-16T08:00:00"
    assert a2.name == "Alice"
    assert a2._max_react_turns == 3  # config still intact (write-once)


MOBILITY = "env:MobilitySpace@mobility"
GUIDANCE = "built-in@daily-guidance"


def _mobility_services(tmp_path):
    import inspect

    skill_root = Path(inspect.getfile(MobilitySpace)).parent / "agent_skills"
    env = SimpleNamespace(
        run_dir=tmp_path,
        env_modules=[],
        env_skill_dirs=[("MobilitySpace", str(skill_root))],
    )
    return SimpleNamespace(
        env=env,
        llm=SimpleNamespace(default=SimpleNamespace(model_name="owned-test")),
        trace=None,
        replay=None,
    )


def _create_workspace(tmp_path):
    ws = tmp_path / "agents/agent_0001"
    PersonAgent.create(
        ws,
        {"id": 1, "name": "Ari"},
        {
            "enable_memory": False,
            "enable_todo_list": False,
            "default_activated_skill_ids": [GUIDANCE],
        },
    )
    return ws


async def test_person_restore_reads_one_consistent_metadata_snapshot(
    tmp_path, monkeypatch
):
    ws = _create_workspace(tmp_path)
    path = ws / "AGENT.json"
    metadata = json.loads(path.read_text(encoding="utf-8"))
    metadata["world_description"] = "A riverside town."
    path.write_text(json.dumps(metadata), encoding="utf-8")
    reads = []
    original = Path.read_text

    def track_read(file, *args, **kwargs):
        if file == path:
            reads.append(file)
        return original(file, *args, **kwargs)

    monkeypatch.setattr(Path, "read_text", track_read)
    agent = await PersonAgent.from_workspace(ws, _mobility_services(tmp_path))
    assert agent._world_description == "A riverside town."
    assert reads == [path]


@pytest.mark.parametrize("cold_worker", [False, True])
async def test_activated_env_skill_survives_repeated_real_workspace_restore(
    tmp_path, monkeypatch, cold_worker
):
    monkeypatch.setattr(skill_registry, "_registry", None)
    ws = _create_workspace(tmp_path)
    proxy = _mobility_services(tmp_path)
    agent = await PersonAgent.from_workspace(ws, proxy)
    assert agent.skill_runtime.activate_skill("mobility")[0]
    expected = {GUIDANCE, MOBILITY}
    assert agent.skill_runtime.activated_skill_ids() == expected
    for _ in range(3):
        await agent.to_workspace(ws)
        if cold_worker:
            monkeypatch.setattr(skill_registry, "_registry", None)
        agent = await PersonAgent.from_workspace(ws, proxy)
        assert agent.skill_runtime.activated_skill_ids() == expected


async def test_restore_respects_newly_disabled_and_explicitly_deactivated_skills(
    tmp_path, monkeypatch
):
    monkeypatch.setattr(skill_registry, "_registry", None)
    ws = _create_workspace(tmp_path)
    proxy = _mobility_services(tmp_path)
    agent = await PersonAgent.from_workspace(ws, proxy)
    agent.skill_runtime.activate_skill("mobility")
    await agent.to_workspace(ws)
    config = json.loads((ws / "config.json").read_text())
    config["disabled_skill_ids"] = [MOBILITY]
    (ws / "config.json").write_text(json.dumps(config))
    monkeypatch.setattr(skill_registry, "_registry", None)
    restored = await PersonAgent.from_workspace(ws, proxy)
    assert MOBILITY not in restored.skill_runtime.visible_skill_ids()
    assert restored.skill_runtime.activated_skill_ids() == {GUIDANCE}
    # Re-enable visibility; a saved non-active skill remains non-active.
    config["disabled_skill_ids"] = []
    (ws / "config.json").write_text(json.dumps(config))
    await restored.to_workspace(ws)
    monkeypatch.setattr(skill_registry, "_registry", None)
    restored = await PersonAgent.from_workspace(ws, proxy)
    assert MOBILITY in restored.skill_runtime.visible_skill_ids()
    assert restored.skill_runtime.activated_skill_ids() == {GUIDANCE}
