"""查询可用的智能体类和环境模块。

为配置编辑器提供内置模块与工作区自定义模块的元数据。模块发现与注册由 :class:`agentsociety2.registry.ModuleRegistry` 提供；HTTP 路径和参数见运行中后端的 Swagger 文档。
"""

from typing import Annotated

from fastapi import APIRouter, Query
from typing_extensions import TypedDict

from agentsociety2.backend.services.module_catalog import ModuleInfo, module_catalog

router = APIRouter(prefix="/api/v1/modules", tags=["modules"])
_IncludeCustom = Annotated[bool, Query(description="是否加载并返回自定义模块")]


class AgentCatalog(TypedDict):
    """按注册名索引的智能体类及其数量。"""

    success: bool
    agents: dict[str, ModuleInfo]
    count: int


class EnvironmentCatalog(TypedDict):
    """按注册名索引的环境模块及其数量。"""

    success: bool
    modules: dict[str, ModuleInfo]
    count: int


class ModuleCatalog(TypedDict):
    """同一请求返回的智能体与环境模块目录。"""

    success: bool
    agents: dict[str, ModuleInfo]
    agent_count: int
    env_modules: dict[str, ModuleInfo]
    env_module_count: int


@router.get("/agent_classes")
async def get_agent_classes(include_custom: _IncludeCustom = True) -> AgentCatalog:
    """查询智能体类及初始化说明。

    :param include_custom: 为假时只读取内置类，不扫描工作区。
    :returns: 智能体目录和类数量。
    """
    agents = await module_catalog("agent", include_custom=include_custom)
    return {"success": True, "agents": agents, "count": len(agents)}


@router.get("/env_module_classes")
async def get_env_module_classes(
    include_custom: _IncludeCustom = True,
) -> EnvironmentCatalog:
    """查询环境模块及初始化说明。

    :param include_custom: 为假时只读取内置类，不扫描工作区。
    :returns: 环境模块目录和类数量。
    """
    modules = await module_catalog("env_module", include_custom=include_custom)
    return {"success": True, "modules": modules, "count": len(modules)}


@router.get("/all")
async def get_all_modules(include_custom: _IncludeCustom = True) -> ModuleCatalog:
    """一次读取智能体和环境模块目录。

    :param include_custom: 为假时只读取内置类，不扫描工作区。
    :returns: 两类目录及各自的数量。
    """
    agents = await module_catalog("agent", include_custom=include_custom)
    envs = await module_catalog("env_module", include_custom=include_custom)
    return {
        "success": True,
        "agents": agents,
        "agent_count": len(agents),
        "env_modules": envs,
        "env_module_count": len(envs),
    }
