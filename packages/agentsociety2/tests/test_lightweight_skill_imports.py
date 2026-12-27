"""轻量技能上下文不能触发 SDK 初始化，公开导出仍保持对象身份。"""

import importlib
import os
import subprocess
import sys
from pathlib import Path

import pytest


def test_context_imports_without_model_credentials_or_heavy_dependencies(tmp_path):
    package_root = Path(__file__).resolve().parents[1]
    env = {
        "PATH": os.environ.get("PATH", ""),
        "HOME": str(tmp_path),
        "PYTHONPATH": str(package_root),
        "MEM0_TELEMETRY": "False",
        "ANONYMIZED_TELEMETRY": "False",
    }
    result = subprocess.run(
        [
            sys.executable,
            "-c",
            """
import sys
from agentsociety2.agent.base.skill_hook_context import HookContext, get_hook_context
from agentsociety2.agent.base.skill_script_context import SkillScriptContext
assert all(name not in sys.modules for name in (
    "litellm", "ray", "agentsociety2.config", "agentsociety2.agent.person",
    "agentsociety2.agent.base.skill_runtime",
))
assert HookContext.__name__ == "HookContext"
assert SkillScriptContext.__name__ == "SkillScriptContext"
""",
        ],
        cwd=tmp_path,
        env=env,
        capture_output=True,
        text=True,
        timeout=10,
        check=False,
    )
    assert result.returncode == 0, result.stderr


@pytest.mark.parametrize(
    "module_name", ["agentsociety2", "agentsociety2.agent", "agentsociety2.agent.base"]
)
def test_lazy_public_exports_keep_identity_and_discoverability(module_name):
    module = importlib.import_module(module_name)
    assert set(module.__all__) <= set(dir(module))
    for name in module.__all__:
        value = getattr(module, name)
        source = importlib.import_module(module._EXPORT_MODULES[name])
        assert value is getattr(source, name)
        assert getattr(module, name) is value
    with pytest.raises(AttributeError):
        _ = module.not_an_export


@pytest.mark.parametrize(
    "module_name,name",
    [
        ("agentsociety2.agent.base", "ReactTurn"),
        ("agentsociety2.agent.base", "TodoStateStore"),
    ],
)
def test_main_branch_public_exports_remain_available(module_name, name):
    module = importlib.import_module(module_name)
    assert name in module.__all__
    assert getattr(module, name).__name__ == name


def test_script_context_legacy_import_keeps_identity():
    from agentsociety2.agent.base.skill_runtime import SkillScriptContext as legacy
    from agentsociety2.agent.base.skill_script_context import SkillScriptContext

    assert legacy is SkillScriptContext


@pytest.mark.runtime_process
def test_ray_registry_skips_training_and_external_memory_imports(tmp_path):
    """Worker discovery must leave optional runtimes unloaded."""
    env = os.environ.copy()
    env.pop("AGENTSOCIETY_LLM_RAY_MAX_WORKERS", None)
    env["WORKSPACE_PATH"] = str(tmp_path)
    env["PYTHONPATH"] = str(Path(__file__).resolve().parents[1])
    result = subprocess.run(
        [
            sys.executable,
            "-c",
            """
import sys
from agentsociety2.config import Config
from agentsociety2.contrib import env
from agentsociety2.registry import get_registered_agent_modules, get_registered_env_modules

assert Config.LLM_RAY_MAX_WORKERS is None
environments = dict(get_registered_env_modules())
agents = dict(get_registered_agent_modules())
assert set(environments) == set(env.__all__)
assert {"SocialMediaSpace", "PublicGoodsEnv", "MobilitySpace"} <= environments.keys()
assert {"LLMDonorAgent", "PersonAgent", "PublicGoodsAgent"} <= agents.keys()
for name in ("torch", "sklearn", "mem0", "litellm", "agentsociety2.env.router_codegen"):
    assert name not in sys.modules, name

from agentsociety2.agent.runner import _resolve_agent_class
assert _resolve_agent_class("PersonAgent") is agents["PersonAgent"]
assert "litellm" not in sys.modules
assert _resolve_agent_class("VolunteerDilemmaAgent") is agents["VolunteerDilemmaAgent"]
assert "litellm" in sys.modules
assert "agentsociety2.env.router_codegen" not in sys.modules
""",
        ],
        cwd=tmp_path,
        env=env,
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    assert result.returncode == 0, result.stderr


def test_cli_help_and_validation_leave_simulation_runtime_unloaded(tmp_path):
    env = os.environ.copy()
    env["PYTHONPATH"] = str(Path(__file__).resolve().parents[1])
    env.pop("AGENTSOCIETY_LLM_API_KEY", None)
    result = subprocess.run(
        [
            sys.executable,
            "-c",
            """
import asyncio
from pathlib import Path
import sys
from agentsociety2.society import InitConfig, StepsConfig, Questionnaire, cli, workspace
from agentsociety2.skills.experiment import get_experiment_status, list_experiments

for main in (cli.main, workspace.main):
    sys.argv = ['test', '--help']
    try:
        main()
    except SystemExit as exc:
        assert exc.code == 0
    else:
        raise AssertionError("expected argparse help")

runner = cli.ExperimentRunner(Path('.'))
Path('SOCIETY_STEP.json').write_text('{}')
try:
    asyncio.run(runner.run(Path('config.json'), Path('steps.yaml')))
except SystemExit as exc:
    assert '--resume' in str(exc)
else:
    raise AssertionError("expected stale run rejection")
assert not {'litellm', 'ray', 'aiohttp', 'agentsociety2.registry',
            'agentsociety2.agent.base', 'agentsociety2.env', 'agentsociety2.skills.analysis',
            'agentsociety2.skills.literature'} & sys.modules.keys()
""",
        ],
        cwd=tmp_path,
        env=env,
        capture_output=True,
        text=True,
        check=False,
        timeout=20,
    )
    assert result.returncode == 0, result.stderr


@pytest.mark.parametrize("module_name", ["agentsociety2.society", "agentsociety2.env"])
def test_simulation_exports_keep_identity_and_discoverability(module_name):
    module = importlib.import_module(module_name)
    assert set(module.__all__) <= set(dir(module))
    for name in module.__all__:
        value = getattr(module, name)
        assert value is getattr(module, name)
    with pytest.raises(AttributeError):
        _ = module.unknown_export


def test_skill_exports_keep_module_identity():
    from agentsociety2 import skills

    assert set(skills.__all__) <= set(dir(skills))
    for name in skills.__all__:
        assert getattr(skills, name) is importlib.import_module(
            f"agentsociety2.skills.{name}"
        )
    with pytest.raises(AttributeError):
        _ = skills.unknown_export


def test_reused_worker_scopes_custom_agents_to_one_run(tmp_path, monkeypatch):
    """同一实验复用类，切换实验不得沿用上次的自定义类。"""
    from agentsociety2.agent.runner import _resolve_agent_class
    from agentsociety2.registry import ModuleRegistry, base

    monkeypatch.setattr(ModuleRegistry, "_instance", None)
    monkeypatch.setattr(base, "_registry", None)
    monkeypatch.setenv("WORKSPACE_PATH", str(tmp_path / "default"))
    monkeypatch.setitem(sys.modules, "custom_agent_CounterAgent", None)

    def write_agent(root, label):
        directory = root / "custom" / "agents"
        directory.mkdir(parents=True)
        (directory / "counter.py").write_text(
            "from agentsociety2 import PersonAgent\n"
            "class CounterAgent(PersonAgent):\n"
            f"    label = {label!r}\n",
            encoding="utf-8",
        )

    def resolve(root):
        return _resolve_agent_class("CounterAgent", str(root / "agents"))

    first, second, empty = (tmp_path / name for name in ("a", "b", "empty"))
    write_agent(first, "A")
    write_agent(second, "B")
    original = resolve(first)
    assert original.label == "A"
    assert resolve(first) is original
    assert resolve(second).label == "B"
    with pytest.raises(ValueError, match="not found in registry"):
        resolve(empty)
    assert resolve(first).label == "A"
    write_agent(tmp_path / "default", "shared")
    assert resolve(empty).label == "shared"
    assert resolve(first / "runs" / "r1").label == "A"
    nested = first / "runs" / "r2"
    write_agent(nested, "nested")
    assert resolve(nested).label == "nested"
