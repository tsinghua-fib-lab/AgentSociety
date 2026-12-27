"""Compatibility helpers for custom environment modules."""

from __future__ import annotations

import inspect
import os
from pathlib import Path
from typing import Any

from agentsociety2.agent.base import AgentBase
from agentsociety2.backend.services.custom.models import (
    CompatibilityIssue,
    ScanDiagnostic,
)
from agentsociety2.env.base import EnvBase

ENV_COMPATIBILITY_RULES = [
    "最终自定义环境模块必须落在 custom/envs/*.py。",
    "类定义必须在目标文件内，不能只做 re-export。",
    "环境类必须继承 EnvBase，注册 key 保持 class_name。",
    "至少提供一个合法 @tool 方法。",
    "必须实现 step()，并且默认支持无参实例化 cls()。",
    "description() 必须可调用且返回非空短说明。",
    "init_description() 必须可调用且返回非空初始化参数说明。",
    "若模块需要观察能力，应通过 readonly 的 kind='observe' 工具提供。",
]

AGENT_COMPATIBILITY_RULES = [
    "最终自定义 agent 必须落在 custom/agents/*.py。",
    "类定义必须在目标文件内，不能只做 re-export。",
    "Agent 类必须继承 AgentBase，注册 key 保持 class_name。",
    "必须实现三个抽象方法：to_workspace、ask、step（均为 async）。",
    "构造函数必须无参（cls() 可实例化），真实初始化在 restore() 中完成。",
    "description() 必须可调用且返回非空短说明。",
    "init_description() 必须可调用且返回非空初始化参数说明。",
]


def ensure_relative_to_workspace(workspace_path: Path, target_path: Path | str) -> str:
    """将目标路径转换为工作区相对路径。

    :param workspace_path: 工作区根目录。
    :param target_path: 待转换的目标路径。
    :returns: 解析符号链接后的相对路径。
    :raises ValueError: 目标位于工作区之外。
    """

    root = Path(os.path.realpath(workspace_path))
    target = Path(os.path.realpath(target_path))
    try:
        return str(target.relative_to(root))
    except ValueError as exc:
        raise ValueError("Target path escapes workspace") from exc


def get_registered_tool_names(obj: Any) -> list[str]:
    """读取已注册的工具。

    :param obj: 提供工具注册表的类或实例。
    :returns: 按注册顺序排列的工具名。
    """

    tools = getattr(obj, "_registered_tools", {}) or {}
    return list(tools.keys())


def is_no_arg_constructible(cls: type[Any]) -> tuple[bool, list[str]]:
    """通过签名判断能否无参构造实例，不调用构造器。

    :param cls: 待检查的类。
    :returns: 能否无参构造及所有必填参数名。
    """

    signature = inspect.signature(cls)
    required_params: list[str] = []
    for parameter in signature.parameters.values():
        if parameter.kind in (
            inspect.Parameter.VAR_POSITIONAL,
            inspect.Parameter.VAR_KEYWORD,
        ):
            continue
        if parameter.default is inspect.Parameter.empty:
            required_params.append(parameter.name)
    return not required_params, required_params


def overrides_base_method(
    cls: type[Any], base_cls: type[Any], method_name: str
) -> bool:
    """静态比较类与基类的同名属性，避免触发描述符。

    :param cls: 待检查的类。
    :param base_cls: 用于比较的基类。
    :param method_name: 方法名。
    :returns: 是否能找到不同于基类实现的方法。
    """

    cls_method = inspect.getattr_static(cls, method_name, None)
    base_method = inspect.getattr_static(base_cls, method_name, None)
    return cls_method is not None and cls_method is not base_method


def _description_issues(cls: type[Any]) -> list[CompatibilityIssue]:
    """检查智能体和环境共用的文本描述契约。"""
    issues = []
    for method in ("description", "init_description"):
        try:
            value = getattr(cls, method)()
        except Exception as exc:
            code = f"{method}_error"
            reason = f"调用失败: {exc}"
        else:
            if isinstance(value, str) and value.strip():
                continue
            code = f"empty_{method}"
            reason = "必须返回非空字符串"
        issues.append(
            CompatibilityIssue(
                code=code,
                check=method,
                message=f"{cls.__name__} 的 {method}() {reason}",
            )
        )
    return issues


def build_env_scan_diagnostic(
    *,
    workspace_path: Path,
    module_path: str,
    file_path: Path,
    cls: type[Any],
) -> ScanDiagnostic:
    """检查环境类的步进方法、工具注册与构造要求。

    :param workspace_path: 工作区根目录。
    :param module_path: 模块的 Python 导入路径。
    :param file_path: 被扫描的源文件路径。
    :param cls: 待检查的类。
    :returns: 环境类的兼容性诊断。
    """

    issues: list[CompatibilityIssue] = []
    tool_names = get_registered_tool_names(cls)
    has_step = overrides_base_method(cls, EnvBase, "step")
    is_no_arg, required_params = is_no_arg_constructible(cls)

    if not has_step:
        issues.append(
            CompatibilityIssue(
                code="missing_step",
                check="step_method",
                message=f"{cls.__name__} 缺少 step() 方法",
            )
        )

    if not tool_names:
        issues.append(
            CompatibilityIssue(
                code="missing_tools",
                check="registered_tools",
                message=f"{cls.__name__} 没有注册任何 @tool 方法",
            )
        )

    if not is_no_arg:
        issues.append(
            CompatibilityIssue(
                code="non_default_constructor",
                check="default_constructor",
                message=(
                    f"{cls.__name__} 不能直接通过 cls() 实例化，"
                    f"缺少默认值的参数: {required_params}"
                ),
                details={"required_parameters": required_params},
            )
        )

    issues.extend(_description_issues(cls))

    accepted = not any(issue.severity == "error" for issue in issues)
    return ScanDiagnostic(
        module_kind="env_module",
        module_path=module_path,
        file_path=str(file_path),
        class_name=cls.__name__,
        accepted=accepted,
        issues=issues,
        metadata={
            "tool_names": tool_names,
            "tool_count": len(tool_names),
            "has_step": has_step,
            "default_constructible": is_no_arg,
            "type": cls.__name__,
            "class_name": cls.__name__,
            "workspace_module_path": ensure_relative_to_workspace(
                workspace_path, file_path
            ),
        },
    )


def build_agent_scan_diagnostic(
    *,
    workspace_path: Path,
    module_path: str,
    file_path: Path,
    cls: type[Any],
) -> ScanDiagnostic:
    """检查智能体的工作区写入、问答、步进与构造要求。

    :param workspace_path: 工作区根目录。
    :param module_path: 模块的 Python 导入路径。
    :param file_path: 被扫描的源文件路径。
    :param cls: 待检查的类。
    :returns: 智能体类的兼容性诊断。
    """

    issues: list[CompatibilityIssue] = []
    has_to_workspace = overrides_base_method(cls, AgentBase, "to_workspace")
    has_ask = overrides_base_method(cls, AgentBase, "ask")
    has_step = overrides_base_method(cls, AgentBase, "step")
    is_no_arg, required_params = is_no_arg_constructible(cls)

    for name, present in (
        ("to_workspace", has_to_workspace),
        ("ask", has_ask),
        ("step", has_step),
    ):
        if not present:
            issues.append(
                CompatibilityIssue(
                    code=f"missing_{name}",
                    check=f"{name}_method",
                    message=(
                        f"{cls.__name__} 缺少 {name}() 抽象方法实现"
                        "（AgentBase 的三个必需抽象方法：to_workspace/ask/step）"
                    ),
                )
            )

    if not is_no_arg:
        issues.append(
            CompatibilityIssue(
                code="non_default_constructor",
                check="default_constructor",
                message=(
                    f"{cls.__name__} 不能直接通过 cls() 实例化，"
                    f"缺少默认值的参数: {required_params}（agent 构造必须无参，"
                    "真实初始化在 restore() 中完成）"
                ),
                details={"required_parameters": required_params},
            )
        )

    issues.extend(_description_issues(cls))

    accepted = not any(issue.severity == "error" for issue in issues)
    return ScanDiagnostic(
        module_kind="agent",
        module_path=module_path,
        file_path=str(file_path),
        class_name=cls.__name__,
        accepted=accepted,
        issues=issues,
        metadata={
            "has_to_workspace": has_to_workspace,
            "has_ask": has_ask,
            "has_step": has_step,
            "default_constructible": is_no_arg,
            "type": cls.__name__,
            "class_name": cls.__name__,
            "workspace_module_path": ensure_relative_to_workspace(
                workspace_path, file_path
            ),
        },
    )


def build_import_error_diagnostic(
    *,
    module_kind: str,
    file_path: Path,
    module_path: str,
    error: Exception,
) -> ScanDiagnostic:
    """将导入异常转换为扫描结果，便于定位出错模块。

    :param module_kind: 待检查的模块种类。
    :param file_path: 被扫描的源文件路径。
    :param module_path: 模块的 Python 导入路径。
    :param error: 导入模块时捕获的异常。
    :returns: 包含导入错误的诊断记录。
    """

    return ScanDiagnostic(
        module_kind=module_kind,  # type: ignore[arg-type]
        module_path=module_path,
        file_path=str(file_path),
        accepted=False,
        issues=[
            CompatibilityIssue(
                code="import_error",
                check="import",
                message=f"{file_path.name} 导入失败: {error}",
            )
        ],
        metadata={},
    )
