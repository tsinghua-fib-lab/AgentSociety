"""重复回放按实验、批次、种子和尝试读取独立的产物。"""

import hashlib
import json
from pathlib import Path
from urllib.parse import quote

import pytest
from fastapi.testclient import TestClient

from agentsociety2.backend.app import app

_BASE = "/api/v1/replay/1/2"
_REPLICATION = _BASE + "/replications/baseline.v2"


@pytest.fixture
def client(tmp_path):
    with TestClient(app, base_url="http://127.0.0.1") as client:
        client.params = {"workspace_path": str(tmp_path)}
        yield client


@pytest.fixture
def batch(tmp_path, monkeypatch):
    monkeypatch.setenv("WORKSPACE_PATH", str(tmp_path))
    batch = tmp_path / "hypothesis_1/experiment_2/batches/baseline.v2"
    batch.mkdir(parents=True)
    plan = json.dumps(
        {"schema_version": 1, "workspace": "/previous/location", "seeds": [7, 8]}
    ).encode()
    (batch / "plan.json").write_bytes(plan)
    (batch / "plan.sha256").write_text(hashlib.sha256(plan).hexdigest() + "\n")
    return batch


def _write_replay(run: Path, step: int):
    replay = run / "replay"
    replay.mkdir(parents=True)
    dataset = {
        "kind": "entity_snapshot",
        "capabilities": ["agent_snapshot"],
        "entity_key": "agent_id",
        "step_key": "step",
        "time_key": "t",
        "columns": [
            {"name": "agent_id", "type": "INTEGER"},
            {"name": "step", "type": "INTEGER"},
            {"name": "t", "type": "TIMESTAMP"},
        ],
    }
    (replay / "_schema.json").write_text(json.dumps({"datasets": {"state": dataset}}))
    row = {"agent_id": step, "step": step, "t": "2026-01-01T00:00:00"}
    (replay / "state.00.jsonl").write_text(json.dumps(row) + "\n")
    (run / "pid.json").write_text(json.dumps({"step_count": step}))


def test_each_endpoint_reads_the_selected_attempt(batch, client):
    _write_replay(batch.parent.parent / "run", 3)
    _write_replay(batch / "runs/7/attempt-1", 4)
    _write_replay(batch / "runs/7/attempt-2", 5)
    _write_replay(batch / "runs/8/attempt-1", 6)

    def fetch(prefix, suffix):
        response = client.get(prefix + suffix)
        assert response.status_code == 200, response.text
        return response.json()

    for prefix, step in [
        (_BASE, 3),
        (_REPLICATION + "/7/attempt-1", 4),
        (_REPLICATION + "/7/attempt-2", 5),
        (_REPLICATION + "/8/attempt-1", 6),
    ]:
        assert fetch(prefix, "/info")["pid_step_count"] == step
        assert fetch(prefix, "/timeline")[0]["step"] == step
    chosen = _REPLICATION + "/7/attempt-2"
    assert fetch(chosen, "/datasets")["datasets"][0]["dataset_id"] == "state"
    assert fetch(chosen, "/datasets/state")["entity_key"] == "agent_id"
    assert fetch(chosen, "/datasets/state/rows")["rows"][0]["step"] == 5
    assert (
        fetch(chosen, "/panel-schema")["primary_agent_state_dataset_id"] == "state"
    )
    assert fetch(chosen, "/steps/5/bundle")["positions"][0]["agent_id"] == 5
    assert fetch(chosen, "/agents/profiles")[0]["id"] == 5


@pytest.mark.parametrize(
    ("path", "status"),
    [
        (_REPLICATION + "/9/attempt-1", 404),
        (_REPLICATION + "/7/attempt-2", 404),
        (_REPLICATION + "/7/run", 400),
    ],
)
def test_unavailable_selection_never_falls_back_to_another_run(
    batch, client, path, status
):
    _write_replay(batch.parent.parent / "run", 3)
    _write_replay(batch / "runs/7/attempt-1", 4)
    _write_replay(batch / "runs/9/attempt-1", 6)
    response = client.get(path + "/info")
    assert response.status_code == status


@pytest.mark.parametrize(
    "entry",
    [
        ".",
        "plan.json",
        "plan.sha256",
        "runs",
        "runs/7",
        "runs/7/attempt-1",
        "runs/7/attempt-1/replay",
        "runs/7/attempt-1/replay/_schema.json",
        "runs/7/attempt-1/replay/state.00.jsonl",
        "runs/7/attempt-1/pid.json",
    ],
)
def test_replication_artifacts_cannot_redirect_reads(batch, tmp_path, client, entry):
    _write_replay(batch / "runs/7/attempt-1", 4)
    original = batch / entry
    moved = tmp_path / "sibling"
    original.rename(moved)
    original.symlink_to(moved, target_is_directory=moved.is_dir())
    assert client.get(_REPLICATION + "/7/attempt-1/info").status_code == 400


def test_changed_registration_is_rejected(batch, client):
    _write_replay(batch / "runs/7/attempt-1", 4)
    (batch / "plan.json").write_text('{"schema_version":1,"seeds":[7]}')
    assert client.get(_REPLICATION + "/7/attempt-1/info").status_code == 400


def test_batch_names_are_literal_for_http_and_shard_queries(batch, client):
    batch = batch.rename(batch.parent / "条件 [ab]*")
    _write_replay(batch / "runs/7/attempt-1", 7)
    # 名称若交给 DuckDB 作为 glob，便会误读这组记录。
    _write_replay(batch.parent / "条件 a-extra/runs/7/attempt-1", 99)
    url = (
        _BASE + "/replications/" + quote(batch.name, safe="") + "/7/attempt-1/timeline"
    )
    result = client.get(url)
    assert result.status_code == 200, result.text
    assert [point["step"] for point in result.json()] == [7]
