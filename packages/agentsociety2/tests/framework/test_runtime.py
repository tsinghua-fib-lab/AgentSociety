import json

import pytest


def test_runtime_visible_catalog_and_skill_files(make_skill_runtime):
    runtime = make_skill_runtime(
        "built-in@daily-guidance", "built-in@memory", builtin=True
    )
    catalog = runtime.skill_catalog()

    assert {item["name"] for item in catalog} == {"daily-guidance"}
    assert "# Daily Guidance" in runtime.load_skill_doc("built-in@daily-guidance")
    assert "# Daily Guidance Examples" in runtime.read_skill_file(
        "built-in@daily-guidance",
        "references/examples.md",
    )
    assert runtime.load_skill_doc("built-in@plan") == ""


@pytest.fixture
def echo_skill(tmp_path, make_skill_runtime):
    def create(default_script=None):
        root = tmp_path / "skills" / "echo"
        script = root / (default_script or "run.py")
        script.parent.mkdir(parents=True)
        entry = f"script: {default_script}\n" if default_script else ""
        (root / "SKILL.md").write_text(
            f"---\nname: echo\ndescription: echo argv\n{entry}---\n", encoding="utf-8"
        )
        script.write_text(
            "import json, sys\n"
            "from pathlib import Path\n"
            "Path('argv.json').write_text(json.dumps(sys.argv[1:]))\n"
            "print('|'.join(sys.argv[1:]))\n",
            encoding="utf-8",
        )
        return make_skill_runtime("custom@echo")

    return create


async def test_runtime_run_skill_script_uses_explicit_script_path(echo_skill):
    runtime = echo_skill()
    result = await runtime.run_skill_script(
        "custom@echo",
        "run.py",
        ["--flag", "value"],
    )

    assert result.ok
    assert result.stdout.strip() == "--flag|value"
    assert json.loads(runtime.fs.read_text("argv.json")) == ["--flag", "value"]
    assert "--args-json" not in result.stdout

    escaped = await runtime.run_skill_script(
        "custom@echo",
        "../outside.py",
        [],
    )
    assert not escaped.ok
    assert escaped.error_type == "validation"


@pytest.mark.parametrize(
    "default_script, requested",
    [("run.py", ""), ("scripts/run.py", "run.py")],
    ids=["default", "basename"],
)
async def test_runtime_resolves_default_script(echo_skill, default_script, requested):
    runtime = echo_skill(default_script)
    result = await runtime.run_skill_script(
        "custom@echo", requested, ["--flag", "value"]
    )
    assert result.ok
    assert result.stdout.strip() == "--flag|value"


def test_runtime_infers_single_active_script_skill(echo_skill):
    runtime = echo_skill("run.py")
    runtime.set_activated_skills(["custom@echo"])

    assert runtime.infer_single_script_skill_id() == "custom@echo"


def test_runtime_resolves_exact_visible_skill_id(make_skill_runtime):
    runtime = make_skill_runtime("built-in@daily-guidance", builtin=True)

    assert (
        runtime.resolve_skill_id("built-in@daily-guidance") == "built-in@daily-guidance"
    )


def test_runtime_uses_bound_workspace_fs(make_skill_runtime, tmp_path):
    runtime = make_skill_runtime(agent_id=11, builtin=True)

    runtime.fs.write_text("state/a.json", json.dumps({"x": 1}))
    assert runtime.fs.read_text("state/a.json") == '{"x": 1}'
    assert json.loads(runtime.fs.read_text("state/a.json")) == {"x": 1}
    assert [item.path for item in runtime.fs.list("state") if not item.is_dir] == [
        "state/a.json"
    ]

    with pytest.raises(ValueError):
        runtime.fs.write_text("../escape.txt", "blocked")

    assert runtime.workspace_root() == (tmp_path / "agents/agent_0011").resolve()


@pytest.mark.asyncio
async def test_runtime_run_skill_hook_selects_hook_type(make_skill_runtime, tmp_path):
    skill_root = tmp_path / "skills" / "hooks"
    skill_root.mkdir(parents=True)
    (skill_root / "pre.py").write_text(
        "import json, os, sys\n"
        "open(os.path.join(os.environ['AGENT_WORK_DIR'], 'pre.json'),'w').write(json.dumps({'argv': sys.argv[1:], 'skill': os.environ['SKILL_ID']}))\n",
        encoding="utf-8",
    )
    (skill_root / "post.py").write_text(
        "import os, sys\nopen(os.path.join(os.environ['AGENT_WORK_DIR'], 'post.txt'),'w').write('|'.join(sys.argv[1:]))\n",
        encoding="utf-8",
    )
    (skill_root / "SKILL.md").write_text(
        "---\n"
        "name: hooks\n"
        "description: hook skill\n"
        "hooks:\n"
        "  pre_step: pre.py\n"
        "  post_step: post.py\n"
        "---\n",
        encoding="utf-8",
    )

    runtime = make_skill_runtime("custom@hooks")

    pre = await runtime.run_skill_hook("custom@hooks", "pre_step", ["--x", "1"])
    post = await runtime.run_skill_hook("custom@hooks", "post_step", [])
    missing = await runtime.run_skill_hook("custom@hooks", "unknown", [])

    assert pre.ok
    assert post.ok
    assert not missing.ok
    assert missing.error_type == "validation"
    assert json.loads(runtime.fs.read_text("pre.json")) == {
        "argv": ["--x", "1"],
        "skill": "custom@hooks",
    }
    assert runtime.fs.read_text("post.txt") == ""


@pytest.mark.asyncio
async def test_runtime_run_skill_hook_requires_visible_skill(make_skill_runtime):
    runtime = make_skill_runtime(builtin=True)

    result = await runtime.run_skill_hook("built-in@daily-guidance", "pre_step", [])

    assert not result.ok
    assert result.error_type == "validation"
    assert "not visible" in result.stderr
