"""实验运行清单、恢复记录与随机种子的可复现性。"""

import json
import os
import random

from agentsociety2.society.provenance import build_run_manifest, write_run_manifest


def test_resume_manifest_records_changed_seed_with_identical_inputs(tmp_path):
    manifest = {"config": {"sha256": "a"}, "steps": {"sha256": "b"}, "seed": 1}
    primary = write_run_manifest(tmp_path, manifest, resume=False)
    resumed = write_run_manifest(tmp_path, {**manifest, "seed": 2}, resume=True)
    assert resumed != primary
    assert json.loads(primary.read_text())["seed"] == 1
    assert json.loads(resumed.read_text())["resume_of"]["changed_settings"] == ["seed"]


def test_worker_random_streams_are_repeatable_and_distinct(monkeypatch):
    from agentsociety2.society.provenance import apply_seed_from_env

    monkeypatch.setenv("AGENTSOCIETY_SEED", "7")

    def draw(tick, agent_ids):
        apply_seed_from_env("step", "ExampleAgent", tick, agent_ids)
        return random.random()

    first = draw(1, [0, 1])
    assert first == draw(1, [0, 1])
    assert len({first, draw(2, [0, 1]), draw(1, [2, 3])}) == 3
    assert os.environ["AGENTSOCIETY_SEED"] == "7"


def test_shared_run_manifest_records_only_public_llm_settings(monkeypatch):
    from agentsociety2.config import Config
    from agentsociety2.society.provenance import collect_llm_provenance

    monkeypatch.setattr(
        Config,
        "LLM_API_BASE",
        "https://user:sample@localhost:8443/private?token=sample",
    )
    monkeypatch.setattr(Config, "LLM_EXTRA_BODY", '{"custom_header":"private-value"}')
    llm = collect_llm_provenance()
    assert llm["api_base"] == "https://localhost:8443"
    assert llm["extra_body_configured"] is True
    assert "sample" not in json.dumps(llm) and "private-value" not in json.dumps(llm)


def test_input_snapshot_matches_parsed_bytes_across_resume(tmp_path):
    import hashlib
    import subprocess

    config = tmp_path / "config.json"
    steps = tmp_path / "steps.yaml"
    raw = (b"{}\r\n", b"# original\r\nsteps: []\r\n")
    config.write_bytes(b'{"edited": true}')
    steps.write_bytes(b"steps: []\n")
    run = tmp_path / "run"
    kwargs = {
        "seed": 19,
        "batch_size": 2,
        "replay_disabled": False,
        "experiment_id": None,
        "run_dir": run,
    }
    initial = build_run_manifest(config, steps, input_bytes=raw, **kwargs)
    primary = write_run_manifest(run, initial, resume=False)
    first = primary.read_bytes()
    saved = json.loads(first)
    assert saved["seed"] == 19
    assert saved["runtime"]["agentsociety2_version"]
    assert saved["runtime"]["dependency_lock"]["sha256"]
    assert "workspace_git" in saved
    subprocess.run(["git", "init", "-q", tmp_path], check=True)
    for key, content in zip(("config", "steps"), raw, strict=True):
        snapshot = run / initial[key]["snapshot"]
        assert snapshot.read_bytes() == content
        assert saved[key]["sha256"] == hashlib.sha256(content).hexdigest()
        subprocess.run(
            ["git", "check-ignore", "--quiet", snapshot], cwd=tmp_path, check=True
        )
    config.write_bytes(raw[0])
    second = build_run_manifest(config, steps, **kwargs)
    resumed = write_run_manifest(run, second, resume=True)
    assert resumed.name == "run_manifest.resume.json"
    assert primary.read_bytes() == first
    assert (run / initial["config"]["snapshot"]).read_bytes() == raw[0]
    assert (run / second["steps"]["snapshot"]).read_bytes() == steps.read_bytes()


def test_source_archive_uses_its_lock_without_inheriting_parent_git(tmp_path):
    import hashlib

    from agentsociety2.society.provenance import collect_runtime_provenance

    (tmp_path / ".git").mkdir()
    (tmp_path / "uv.lock").write_bytes(b"outer lock")
    archive = tmp_path / "source"
    package = archive / "packages" / "agentsociety2" / "agentsociety2"
    package.mkdir(parents=True)
    (archive / "pyproject.toml").touch()
    lock = archive / "uv.lock"
    lock.write_bytes(b"archive lock")
    runtime = collect_runtime_provenance(package / "__init__.py")
    assert runtime["git"] == {"commit": None, "dirty": None, "root": None}
    assert runtime["dependency_lock"] == {
        "path": str(lock),
        "sha256": hashlib.sha256(lock.read_bytes()).hexdigest(),
    }


def test_wheel_inside_workspace_has_its_own_provenance(tmp_path):
    from agentsociety2.society.provenance import collect_runtime_provenance

    (tmp_path / ".git").mkdir()
    (tmp_path / "uv.lock").write_text("unrelated workspace")
    package = tmp_path / ".venv/lib/site-packages/agentsociety2"
    runtime = collect_runtime_provenance(package / "__init__.py")
    assert runtime["git"] == {"commit": None, "dirty": None, "root": None}
    assert runtime["dependency_lock"]["sha256"] is None
    assert len(runtime["sdk_source_sha256"]) == 64
    assert runtime["package_versions"]["litellm"]


def test_role_settings_and_legacy_resume(tmp_path, monkeypatch):
    from agentsociety2.config import Config
    from agentsociety2.society.provenance import collect_llm_provenance

    monkeypatch.setenv("AGENTSOCIETY_CODER_LLM_API_TYPE", "anthropic")
    monkeypatch.setenv("AGENTSOCIETY_CODER_LLM_THINKING", "on")
    monkeypatch.setenv("AGENTSOCIETY_CODER_LLM_THINKING_FORMAT", "thinking")
    monkeypatch.setenv(
        "AGENTSOCIETY_CODER_LLM_EXTRA_BODY", '{"secret_key":"never-save-this"}'
    )
    monkeypatch.setattr(
        Config, "CODER_LLM_API_BASE", "https://u:never-save-this@example.org/private"
    )
    llm = collect_llm_provenance()
    role = llm["roles"]["coder"]
    assert (role["api_base"], role["api_type"], role["policy"], role["format"]) == (
        "https://example.org",
        "anthropic",
        "on",
        "thinking",
    )
    assert "never-save-this" not in json.dumps(llm)
    current = {
        "config": {"sha256": "a"},
        "steps": {"sha256": "b"},
        "llm": llm,
        "runtime": {"sdk_source_sha256": "abc"},
        "execution": {"ray_worker_limit": 2},
    }
    old_llm = dict(llm, api_type=None, coder_api_type=None)
    del old_llm["roles"]
    path = write_run_manifest(
        tmp_path,
        {**current, "llm": old_llm, "runtime": {}, "execution": {}},
        resume=False,
    )
    assert write_run_manifest(tmp_path, current, resume=True) == path
    write_run_manifest(tmp_path, current, resume=False)
    monkeypatch.setenv("AGENTSOCIETY_CODER_LLM_THINKING", "off")
    resumed = write_run_manifest(
        tmp_path,
        {
            **current,
            "llm": collect_llm_provenance(),
            "runtime": {"sdk_source_sha256": "def"},
        },
        resume=True,
    )
    assert json.loads(resumed.read_bytes())["resume_of"]["changed_settings"] == [
        "llm",
        "runtime",
    ]
