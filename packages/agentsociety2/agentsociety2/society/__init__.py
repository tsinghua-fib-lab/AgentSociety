"""社会模拟模块 - 提供多 Agent 模拟的核心编排功能。

本模块包含：

**AgentSociety** — 主模拟编排器：

- 管理 Agent 和 Environment 的生命周期
- 执行模拟步骤（tick-by-tick）
- 协调 Agent 与环境的交互
- 管理环境 replay writer，并协调 agent workspace 生命周期

**AgentSocietyHelper** — 计划执行助手：

- 处理外部问题和干预
- 提供便捷的 ask/intervene 接口

**配置模型**：

- ``InitConfig``: 初始化配置（Agent、Env、LLM 配置等）
- ``StepsConfig``: 步骤配置（Ask/Intervene/Run 操作序列）
- ``AgentConfig``: Agent 配置
- ``EnvModuleConfig``: 环境模块配置

使用示例::

    from pathlib import Path

    import yaml
    from agentsociety2.society import InitConfig, StepsConfig

    config = InitConfig.model_validate_json(Path("config.json").read_bytes())
    steps = StepsConfig.model_validate(yaml.safe_load(Path("steps.yaml").read_bytes()))
"""

from importlib import import_module
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from .helper import AgentSocietyHelper
    from .models import (
        AgentConfig,
        AskStep,
        EnvModuleConfig,
        InitConfig,
        InterveneStep,
        QuestionItem,
        QuestionnaireStep,
        RunStep,
        StepsConfig,
        StepUnion,
    )
    from .questionnaire import (
        AgentQuestionnaireResult,
        Questionnaire,
        QuestionnaireAnswer,
        QuestionnaireResponse,
    )
    from .society import AgentSociety

__all__ = [
    "AgentConfig",
    "AgentQuestionnaireResult",
    "AgentSociety",
    "AgentSocietyHelper",
    "AskStep",
    "EnvModuleConfig",
    "InitConfig",
    "InterveneStep",
    "QuestionItem",
    "Questionnaire",
    "QuestionnaireAnswer",
    "QuestionnaireResponse",
    "QuestionnaireStep",
    "RunStep",
    "StepUnion",
    "StepsConfig",
]

_IMPLEMENTATIONS = {
    "AgentSociety": ".society",
    "AgentSocietyHelper": ".helper",
    "AgentQuestionnaireResult": ".questionnaire",
    "Questionnaire": ".questionnaire",
    "QuestionnaireAnswer": ".questionnaire",
    "QuestionnaireResponse": ".questionnaire",
}


def __getattr__(name: str):
    """仅在使用相应接口时加载问卷或仿真运行时。

    :param name: 模块公开名称。
    :returns: 实现模块中的同一对象。
    """
    if name not in __all__:
        raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
    module = import_module(_IMPLEMENTATIONS.get(name, ".models"), __name__)
    value = getattr(module, name)
    globals()[name] = value
    return value


def __dir__() -> list[str]:
    """列出已加载的属性和可按需加载的接口。"""
    return sorted(set(globals()) | set(__all__))
