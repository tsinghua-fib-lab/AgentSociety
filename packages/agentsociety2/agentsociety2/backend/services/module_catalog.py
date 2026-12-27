"""为模块目录和自定义模块接口生成相同的类说明。"""

import asyncio
from typing import Annotated, Literal

from pydantic import Field
from typing_extensions import TypedDict

from agentsociety2.registry import get_registry
from agentsociety2.registry.modules import describe_module


class ModuleInfo(TypedDict):
    """已注册模块的目录条目。"""

    type: Annotated[str, Field(description="模块在注册表中的标识。")]
    class_name: Annotated[str, Field(description="Python 类名。")]
    description: Annotated[str, Field(description="模块的用途。")]
    init_description: Annotated[str, Field(description="初始化参数说明。")]
    is_custom: Annotated[bool, Field(description="是否来自工作区的自定义模块。")]


async def module_catalog(
    kind: Literal["agent", "env_module"],
    *,
    include_custom: bool = True,
    custom_only: bool = False,
) -> dict[str, ModuleInfo]:
    """读取指定种类的模块，按注册名索引。

    :param kind: 智能体或环境模块。
    :param include_custom: 是否加载并列出工作区模块。
    :param custom_only: 是否跳过内置类的描述生成。
    :returns: 注册名到类说明的映射。
    """

    def collect() -> dict[str, ModuleInfo]:
        registry = get_registry()
        entries = (
            registry.list_agent_modules(include_custom=include_custom)
            if kind == "agent"
            else registry.list_env_modules(include_custom=include_custom)
        )
        return {
            name: describe_module(
                name,
                cls,
                fallback=f"{cls.__name__}: {cls.__doc__ or 'No description available'}",
            )
            for name, cls in entries
            if not custom_only or getattr(cls, "_is_custom", False)
        }

    # 发现模块和生成说明都可能执行工作区 Python 代码。
    return await asyncio.to_thread(collect)
