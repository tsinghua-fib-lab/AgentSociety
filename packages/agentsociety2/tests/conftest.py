import os


def _ensure_llm_env_for_tests() -> None:
    # Disable telemetry before any imports
    os.environ.setdefault("MEM0_TELEMETRY", "False")
    os.environ.setdefault("ANONYMIZED_TELEMETRY", "False")

    if not (os.environ.get("AGENTSOCIETY_LLM_API_KEY") or "").strip():
        os.environ["AGENTSOCIETY_LLM_API_KEY"] = "test-key"
    if not (os.environ.get("AGENTSOCIETY_LLM_API_BASE") or "").strip():
        os.environ["AGENTSOCIETY_LLM_API_BASE"] = "https://api.openai.com/v1"
    # Perf/regression knobs must exercise the *code defaults* — drop any value
    # exported by a developer's shell for local experiments (read at import time
    # by agentsociety2.config, so this has to happen before the first import).
    os.environ.pop("AGENTSOCIETY_ENV_ACTOR_MAX_CONCURRENCY", None)
    os.environ.pop("AGENTSOCIETY_ENV_RESTORE_ALLOW_FRESH", None)


_ensure_llm_env_for_tests()


# The production router closes its workers during environment shutdown. Tests
# use a fresh event loop each time, so reap that loop's workers before teardown.
import pytest
import pytest_asyncio


@pytest_asyncio.fixture(autouse=True)
async def close_codegen_worker_pools():
    yield
    from agentsociety2.env.codegen_process import close_pools

    await close_pools()


@pytest.fixture
def make_env_router():
    """仅替换模型问答，保留真实的环境初始化和快照读写流程。"""
    from agentsociety2.env.router_base import RouterBase

    class StubRouter(RouterBase):
        async def ask(self, ctx, instruction, **kwargs):
            return ctx, ""

    def make(env_modules):
        return StubRouter(
            env_modules=env_modules,
            llm_clients_spec={"coder": object(), "default": object()},
        )

    return make


@pytest.fixture
def make_skill_runtime(tmp_path):
    """创建独立的技能目录、工作区和追踪文件。"""
    from agentsociety2.agent.base.skill_registry import SkillRegistry
    from agentsociety2.agent.base.skill_runtime import AgentSkillRuntime
    from agentsociety2.agent.base.workspace_fs import WorkspaceFS
    from agentsociety2.trace import JsonlTraceWriter, ShardedTraceWriter

    def make(*skills, agent_id=1, builtin=False):
        registry = SkillRegistry()
        if builtin:
            registry.scan_builtin()
        else:
            registry.scan_custom(tmp_path / "skills")
        runtime = AgentSkillRuntime(registry=registry)
        workspace = tmp_path / "agents" / f"agent_{agent_id:04d}"
        for name in ("state", "memory"):
            (workspace / name).mkdir(parents=True)
        runtime.bind_workspace(
            workspace_root=workspace,
            fs=WorkspaceFS(workspace),
            trace_writer=JsonlTraceWriter(
                agent_id=agent_id,
                sharded_writer=ShardedTraceWriter(tmp_path / "trace"),
            ),
        )
        if skills:
            runtime.set_visible_skills(list(skills))
        return runtime

    return make
