"""模块注册中心（agent/env 的集中注册与惰性发现）。"""

from __future__ import annotations

import inspect
import os
import threading
from importlib import import_module
from pathlib import Path
from typing import Any, Self, TypeVar, cast

from agentsociety2.agent.base import AgentBase
from agentsociety2.env.base import EnvBase
from agentsociety2.logger import get_logger

logger = get_logger()

_Module = TypeVar("_Module")


class ModuleRegistry:
    """agent 与环境模块的集中注册中心（单例）。

    支持两类来源：

    - 内置模块：来自 ``agentsociety2.contrib`` 与内置 agent（例如 PersonAgent）
    - 自定义模块：来自 workspace 的 ``custom/`` 目录

    默认启用惰性加载：只有在第一次访问 registry 内容时才触发发现与注册。
    """

    _instance: ModuleRegistry | None = None
    _instance_lock = threading.Lock()

    def __new__(cls) -> Self:
        with cls._instance_lock:
            if cls._instance is None:
                cls._instance = super().__new__(cls)
                cls._instance._initialized = False
            return cast(Self, cls._instance)

    def __init__(self):
        """首次构造时初始化注册表、线程锁和惰性加载状态。"""
        with self._instance_lock:
            if self._initialized:
                return
            self._initialized = True
            self._env_modules: dict[str, type[EnvBase]] = {}
            self._agent_modules: dict[str, type[AgentBase]] = {}
            self._workspace_path: Path | None = None
            self._worker_run: tuple[Path, Path | None] | None = None
            # Ray workers are reused across batches; guard lazy discovery and
            # workspace switches so concurrent tasks cannot interleave
            # half-loaded registries.
            self._lock = threading.RLock()

            # Lazy loading flags
            self._builtin_loaded: bool = False
            self._custom_loaded: bool = False
            self._lazy_enabled: bool = True  # Can be disabled to force eager loading

        logger.info("ModuleRegistry initialized (lazy loading enabled)")

    def _ensure_builtin_loaded(self) -> None:
        """确保内置模块已加载（惰性加载触发点）。"""
        if not self._lazy_enabled:
            return
        if self._builtin_loaded:
            return

        modules = import_module("agentsociety2.registry.modules")
        modules.discover_and_register_builtin_modules(self)
        self._builtin_loaded = True

    def _ensure_custom_loaded(self) -> None:
        """确保自定义模块已加载（惰性加载触发点）。"""
        if not self._lazy_enabled:
            return
        if self._custom_loaded:
            return

        workspace_path = self._resolve_workspace_path()
        if workspace_path is None:
            # No workspace set, nothing to load
            self._custom_loaded = True
            return

        modules = import_module("agentsociety2.registry.modules")
        modules.scan_and_register_custom_modules(workspace_path, self)
        self._custom_loaded = True

    def _ensure_loaded(self) -> None:
        """确保内置与自定义模块都已加载（惰性加载触发点）。"""
        with self._lock:
            self._ensure_builtin_loaded()
            self._ensure_custom_loaded()

    @property
    def env_modules(self) -> dict[str, type[EnvBase]]:
        """返回已注册环境模块映射，并在访问时触发惰性加载。"""
        self._ensure_loaded()
        return self._env_modules.copy()

    @property
    def agent_modules(self) -> dict[str, type[AgentBase]]:
        """返回已注册 agent 映射，并在访问时触发惰性加载。"""
        self._ensure_loaded()
        return self._agent_modules.copy()

    def register_env_module(
        self, module_type: str, module_class: type[EnvBase], is_custom: bool = False
    ) -> None:
        """注册环境模块。

        :param module_type: type identifier（例如 ``simple_social_space`` ）。
        :param module_class: 环境模块类。
        :param is_custom: 是否为自定义模块。
        """
        self._register_module(self._env_modules, module_type, module_class, is_custom)

    def register_agent_module(
        self, agent_type: str, agent_class: type[AgentBase], is_custom: bool = False
    ) -> None:
        """注册 agent。

        :param agent_type: type identifier（例如 ``person_agent`` ）。
        :param agent_class: agent 类。
        :param is_custom: 是否为自定义 agent。
        """
        self._register_module(self._agent_modules, agent_type, agent_class, is_custom)

    def _register_module(
        self,
        modules: dict[str, type[_Module]],
        key: str,
        cls: type[_Module],
        is_custom: bool,
    ) -> None:
        with self._lock:
            if is_custom:
                self._ensure_builtin_loaded()
                previous = modules.get(key)
                if previous is not None and not getattr(previous, "_is_custom", False):
                    raise ValueError(
                        f"Custom module '{key}' conflicts with a built-in module"
                    )
            elif key in modules:
                return
            modules[key] = cls
        logger.debug("Registered module %s -> %s", key, cls.__name__)

    @staticmethod
    def _normalize_module_key(key: str) -> str:
        """把模块标识归一化为大小写/分隔符不敏感的形式。

        :param key: 原始模块标识。
        :returns: 仅保留字母数字的小写字符串。
        """
        return "".join(ch for ch in str(key).lower() if ch.isalnum())

    def _lookup_module(self, modules: dict[str, type], module_type: str) -> type | None:
        """先精确匹配，再按归一化标识匹配。

        :param modules: 已注册模块映射。
        :param module_type: 用户提供的模块标识。
        :returns: 匹配到的模块类；未找到或存在歧义时返回 ``None`` 。
        """
        key = self._resolve_module_key(modules, module_type)
        return modules[key] if key is not None else None

    def _resolve_module_key(
        self, modules: dict[str, type], module_type: str
    ) -> str | None:
        """把模块标识解析为注册表中的规范键。

        :param modules: 已注册模块映射。
        :param module_type: 用户提供的模块标识。
        :returns: 规范键；未找到或存在歧义时返回 ``None`` 。
        """
        if module_type in modules:
            return module_type
        wanted = self._normalize_module_key(module_type)
        matches = [key for key in modules if self._normalize_module_key(key) == wanted]
        return matches[0] if len(matches) == 1 else None

    def resolve_env_module_key(self, module_type: str) -> str | None:
        """把环境模块标识解析为规范注册键。

        :param module_type: 用户提供的模块标识。
        :returns: 规范键；未找到或存在歧义时返回 ``None`` 。
        """
        self._ensure_loaded()
        with self._lock:
            return self._resolve_module_key(self._env_modules, module_type)

    def resolve_agent_module_key(self, agent_type: str) -> str | None:
        """把 agent 模块标识解析为规范注册键。

        :param agent_type: 用户提供的模块标识。
        :returns: 规范键；未找到或存在歧义时返回 ``None`` 。
        """
        self._ensure_loaded()
        with self._lock:
            return self._resolve_module_key(self._agent_modules, agent_type)

    def get_env_module(self, module_type: str) -> type[EnvBase] | None:
        """按 type 获取环境模块类（会触发惰性加载）。

        除精确类名外，也接受 ``snake_case`` 等归一化形式
        （``simple_social_space`` ↔ ``SimpleSocialSpace``）。

        :param module_type: type identifier。
        :returns: 环境模块类；未找到返回 ``None`` 。
        """
        self._ensure_loaded()
        with self._lock:
            return self._lookup_module(self._env_modules, module_type)

    def get_agent_module(self, agent_type: str) -> type[AgentBase] | None:
        """按 type 获取 agent 类（会触发惰性加载）。

        除精确类名外，也接受 ``snake_case`` 等归一化形式
        （``person_agent`` ↔ ``PersonAgent``）。

        :param agent_type: type identifier。
        :returns: agent 类；未找到返回 ``None`` 。
        """
        self._ensure_loaded()
        with self._lock:
            return self._lookup_module(self._agent_modules, agent_type)

    def bind_run(self, run_dir: Path) -> None:
        """绑定最近的自定义模块工作区，驱动进程和 Ray 任务使用同一规则。

        :param run_dir: 实验目录，优先使用本目录及祖先中最近的 custom 目录。
        """
        run_dir = run_dir.resolve()
        root = next(
            (p for p in (run_dir, *run_dir.parents) if (p / "custom").is_dir()),
            None,
        )
        with self._lock:
            if self._worker_run != (run_dir, root):
                self.clear_custom_modules()
                self._workspace_path = root
            self._ensure_loaded()
            self._worker_run = (run_dir, root)

    def get_run_agent_module(
        self, agent_type: str, run_dir: Path
    ) -> type[AgentBase] | None:
        """在同一把锁下切换 Ray 任务的实验目录并查找智能体。

        :param agent_type: 注册名或归一化名称。
        :param run_dir: 实验目录。
        :returns: 当前实验可用的类，未注册时返回 None。
        """
        with self._lock:
            self.bind_run(run_dir)
            return self._lookup_module(self._agent_modules, agent_type)

    def _list_modules(
        self, modules: dict[str, type[_Module]], include_custom: bool
    ) -> list[tuple[str, type[_Module]]]:
        """只查询内置类时不扫描工作区，也不返回先前注册的自定义类。"""
        with self._lock:
            self._ensure_builtin_loaded()
            if include_custom:
                self._ensure_custom_loaded()
                return list(modules.items())
            return [
                (name, cls)
                for name, cls in modules.items()
                if not getattr(cls, "_is_custom", False)
            ]

    def list_env_modules(
        self, *, include_custom: bool = True
    ) -> list[tuple[str, type[EnvBase]]]:
        """返回已注册环境模块列表，并在访问时触发惰性加载。

        :param include_custom: 是否发现并列出工作区自定义模块。
        """
        return self._list_modules(self._env_modules, include_custom)

    def list_agent_modules(
        self, *, include_custom: bool = True
    ) -> list[tuple[str, type[AgentBase]]]:
        """返回已注册 agent 列表，并在访问时触发惰性加载。

        :param include_custom: 是否发现并列出工作区自定义模块。
        """
        return self._list_modules(self._agent_modules, include_custom)

    def set_workspace(self, workspace_path: Path) -> None:
        """设置 workspace 路径（用于 custom 模块发现）。

        :param workspace_path: workspace 目录。
        """
        with self._lock:
            self._worker_run = None
            self._workspace_path = Path(workspace_path).expanduser().resolve()
            # Reset custom loaded flag so modules will be discovered on next access
            self._custom_loaded = False
        logger.debug(f"Registry workspace set to: {self._workspace_path}")

    def _resolve_workspace_path(self) -> Path | None:
        """返回用于 custom 模块发现的 workspace 路径；若无法推断则返回 ``None`` 。"""

        if self._workspace_path is not None:
            return self._workspace_path

        env_workspace = os.getenv("WORKSPACE_PATH")
        if env_workspace:
            self._workspace_path = Path(env_workspace).expanduser().resolve()
            logger.debug(
                f"Registry workspace inferred from WORKSPACE_PATH: {self._workspace_path}"
            )
            return self._workspace_path

        cwd = Path.cwd().resolve()
        candidates = [cwd, *cwd.parents]
        for candidate in candidates:
            if (candidate / "custom" / "envs").exists() or (
                candidate / "custom" / "agents"
            ).exists():
                self._workspace_path = candidate
                logger.debug(
                    f"Registry workspace inferred from cwd: {self._workspace_path}"
                )
                return self._workspace_path

        return None

    def load_builtin_modules(self) -> None:
        """主动加载内置模块（禁用惰性等待）。"""
        self._ensure_builtin_loaded()

    def load_custom_modules(self) -> None:
        """主动加载自定义模块（禁用惰性等待）。"""
        self._ensure_custom_loaded()

    def load_all_modules(self) -> None:
        """主动加载全部模块（内置 + 自定义）。"""
        self._ensure_loaded()

    def clear_custom_modules(self) -> None:
        """清除 registry 中所有 custom 模块。"""
        with self._lock:
            for modules in (self._env_modules, self._agent_modules):
                for key, cls in list(modules.items()):
                    if getattr(cls, "_is_custom", False):
                        del modules[key]
            self._custom_loaded = False

    def get_module_info(self, module_type: str, kind: str) -> dict[str, Any]:
        """获取模块信息（会触发惰性加载）。

        :param module_type: type identifier。
        :param kind: ``env_module`` 或 ``agent`` 。
        :returns: 模块信息字典（含参数签名、描述、是否 custom 等）。
        """
        self._ensure_builtin_loaded()

        if kind == "env_module":
            cls = self.get_env_module(module_type)
        else:
            cls = self.get_agent_module(module_type)

        if cls is None:
            return {
                "success": False,
                "error": f"Module '{module_type}' not found",
            }

        from .modules import describe_module

        # Get constructor signature
        params = {}
        try:
            sig = inspect.signature(cls.__init__)
            for name, param in list(sig.parameters.items())[1:]:  # Skip 'self'
                params[name] = {
                    "annotation": (
                        str(param.annotation)
                        if param.annotation != inspect.Parameter.empty
                        else "Any"
                    ),
                    "default": (
                        str(param.default)
                        if param.default != inspect.Parameter.empty
                        else None
                    ),
                    "kind": str(param.kind),
                }
        except Exception:
            logger.debug("Failed to inspect signature for tool", exc_info=True)

        return {
            "success": True,
            **describe_module(module_type, cls, fallback=cls.__name__),
            "parameters": params,
        }


# Global registry instance
_registry: ModuleRegistry | None = None


def get_registry() -> ModuleRegistry:
    """:returns: 全局 :class:`~agentsociety2.registry.base.ModuleRegistry` 单例。"""
    global _registry
    if _registry is None:
        _registry = ModuleRegistry()
    return _registry
