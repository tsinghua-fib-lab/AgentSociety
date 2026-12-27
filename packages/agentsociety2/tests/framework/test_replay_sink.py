"""Tests for the distributed append-only replay sink.

Replay writes go to sharded JSONL files (``<table>.<shard>.jsonl``) via
``os.write(O_APPEND)`` with an ``flock`` guard per shard so rows of any size
survive concurrent writers. Schema/dataset metadata is merged into a
``_schema.json`` sidecar.
"""

import json
import multiprocessing as mp
from datetime import datetime
from pathlib import Path

from agentsociety2.storage import ReplayWriter
from agentsociety2.storage.replay_metadata import ReplayDatasetSpec
from agentsociety2.storage.replay_proxy import ReplayProxy
from agentsociety2.storage.replay_sink import _NUM_SHARDS, ReplaySink, build_replay_sink
from agentsociety2.storage.table_schema import ColumnDef, TableSchema


def _read_table(replay_dir: Path, table: str) -> list[dict]:
    rows = []
    for path in sorted(replay_dir.glob(f"{table}.*.jsonl")):
        for line in path.read_text(encoding="utf-8").splitlines():
            if line.strip():
                rows.append(json.loads(line))
    return rows


async def test_write_appends_and_normalizes(tmp_path):
    sink = ReplaySink(tmp_path)
    await sink.write(
        "t",
        {"id": 1, "when": datetime(2020, 1, 1, 12, 0, 0), "blob": {"a": 1}},
    )
    await sink.write("t", {"id": 2, "when": datetime(2021, 1, 1)})
    await sink.close()

    rows = sorted(_read_table(tmp_path, "t"), key=lambda r: r["id"])
    assert [r["id"] for r in rows] == [1, 2]
    assert rows[0]["when"] == "2020-01-01T12:00:00"  # datetime -> ISO
    assert json.loads(rows[0]["blob"]) == {"a": 1}  # dict -> JSON string


async def test_write_batch(tmp_path):
    sink = ReplaySink(tmp_path)
    await sink.write_batch("t", [{"id": i} for i in range(50)])
    await sink.close()
    rows = _read_table(tmp_path, "t")
    assert sorted(r["id"] for r in rows) == list(range(50))


async def test_disabled_is_noop(tmp_path):
    sink = ReplaySink(tmp_path, enabled=False)
    await sink.write("t", {"id": 1})
    await sink.close()
    assert list(tmp_path.glob("*.jsonl")) == []


async def test_schema_sidecar_registers_table_and_dataset(tmp_path):
    sink = ReplaySink(tmp_path)
    schema = TableSchema(
        name="core_agent_profile",
        columns=[
            ColumnDef("id", "INTEGER", nullable=False),
            ColumnDef("name", "TEXT"),
        ],
        primary_key=["id"],
    )
    spec = ReplayDatasetSpec(
        dataset_id="core.agent_profile",
        table_name="core_agent_profile",
        module_name="AgentSociety",
        kind="entity_static",
        entity_key="id",
        default_order=["id"],
        capabilities=["agent_profile"],
    )
    await sink.register_table(schema)
    await sink.register_dataset(spec, schema.columns)
    await sink.close()

    catalog = json.loads((tmp_path / "_schema.json").read_text())
    assert catalog["tables"]["core_agent_profile"]["primary_key"] == ["id"]
    ds = catalog["datasets"]["core.agent_profile"]
    assert ds["entity_key"] == "id"
    assert ds["capabilities"] == ["agent_profile"]
    assert [c["name"] for c in ds["columns"]] == ["id", "name"]


async def test_schema_merge_is_idempotent(tmp_path):
    for suffix, kind in [(1, "entity_static"), (2, "event_stream")]:
        sink = ReplaySink(tmp_path)
        await sink.register_dataset(
            ReplayDatasetSpec(
                dataset_id=f"d{suffix}",
                table_name=f"t{suffix}",
                module_name="m",
                kind=kind,
            ),
            [ColumnDef("id", "INTEGER")],
        )
        await sink.close()

    catalog = json.loads((tmp_path / "_schema.json").read_text())
    assert set(catalog["datasets"]) == {"d1", "d2"}


async def test_proxy_disabled_and_no_dir(tmp_path):
    assert build_replay_sink(ReplayProxy(replay_dir=None)) is None
    assert (
        build_replay_sink(ReplayProxy(replay_dir=str(tmp_path), enabled=False)) is None
    )
    proxy = ReplayProxy(replay_dir=str(tmp_path), enabled=False)
    await proxy.write("t", {"id": 1})  # no-op, no files
    assert list(tmp_path.glob("*.jsonl")) == []


def _worker_write(replay_dir: str, table: str, n: int):
    import asyncio

    async def write_rows():
        sink = ReplaySink(replay_dir)
        for i in range(n):
            await sink.write(
                table, {"id": i, "payload": "X" * 60000 if i % 10 == 0 else "ok"}
            )
        await sink.close()

    asyncio.run(write_rows())


def test_concurrent_multi_process_large_rows_no_corruption(tmp_path):
    """N processes append to the same table (incl. 60KB rows) — flock keeps
    every line intact, no interleaving."""
    NW, N = 8, 300
    ctx = mp.get_context("spawn")
    procs = [
        ctx.Process(target=_worker_write, args=(str(tmp_path), "t", N))
        for _ in range(NW)
    ]
    for p in procs:
        p.start()
    try:
        for p in procs:
            p.join(timeout=60)
            assert p.exitcode == 0, f"Replay writer {p.pid} did not exit successfully"
    finally:
        for p in procs:
            if p.is_alive():
                p.terminate()
                p.join(timeout=10)

    rows = _read_table(tmp_path, "t")
    expected = NW * N
    assert len(rows) == expected  # no lost/corrupted lines
    # every row parses and the big payloads survived at full length
    big_rows = [r for r in rows if len(r.get("payload", "")) > 10]
    assert big_rows and all(r["payload"] == "X" * 60000 for r in big_rows)
    # sharding is bounded
    assert len(list(tmp_path.glob("t.*.jsonl"))) <= _NUM_SHARDS


async def test_replay_writer_init_creates_replay_dir_for_legacy_db_path(tmp_path):
    db_path = tmp_path / "nested" / "sqlite.db"
    writer = ReplayWriter(db_path)
    await writer.init()
    assert db_path.with_suffix("").is_dir()
    await writer.close()
    await writer.close()


async def test_replay_writer_legacy_db_path_writes_jsonl(tmp_path):
    db_path = tmp_path / "sqlite.db"
    writer = ReplayWriter(db_path)
    await writer.write("events", {"id": 1})
    await writer.close()
    assert _read_table(db_path.with_suffix(""), "events") == [{"id": 1}]
