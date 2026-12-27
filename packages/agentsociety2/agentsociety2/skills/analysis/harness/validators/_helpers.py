from __future__ import annotations

import re

from agentsociety2.skills.analysis.harness.models import (
    ValidationIssue,
    ValidationResult,
)


def blocked(
    issues: list[ValidationIssue],
    *,
    recommended_next_step: str = "",
) -> ValidationResult:
    """构造未通过校验的结果，缺少建议时使用首个问题的修复提示或说明。

    :param issues: 本次检查发现的问题。
    :param recommended_next_step: 优先展示的下一步操作。
    :returns: 带问题清单与后续建议的阻塞结果。
    """
    step = recommended_next_step
    if not step and issues:
        step = issues[0].fix_hint or issues[0].message
    return ValidationResult(status="BLOCKED", issues=issues, recommended_next_step=step)


def passed() -> ValidationResult:
    """生成无问题的通过结果。

    :returns: 状态为 PASS 且不含后续建议的校验结果。
    """
    return ValidationResult(status="PASS", issues=[], recommended_next_step="")


def merge_results(*results: ValidationResult) -> ValidationResult:
    """按传入顺序汇集问题，存在任何问题时判定为阻塞。

    :param results: 需要汇总的各项校验结果。
    :returns: 合并后的校验结果。
    """
    issues: list[ValidationIssue] = []
    for result in results:
        issues.extend(result.issues)
    if issues:
        return blocked(issues)
    return passed()


def issue(
    code: str,
    *,
    severity: str = "fatal",
    phase: str = "",
    message: str = "",
    fix_hint: str = "",
) -> ValidationIssue:
    """创建一条可定位到分析阶段的校验问题。

    :param code: 可供程序匹配的问题标识。
    :param severity: 问题严重程度，默认为致命。
    :param phase: 发现问题的分析阶段。
    :param message: 对问题的说明。
    :param fix_hint: 修复建议。
    :returns: 包含问题标识、严重程度和处理建议的记录。
    """
    return ValidationIssue(
        code=code,
        severity=severity,
        phase=phase,
        message=message,
        fix_hint=fix_hint,
    )


CHART_NAME_RE = re.compile(r"^chart_\d{2}_[a-z0-9_-]+\.(png|svg)$", re.IGNORECASE)
FIGURE_NAME_RE = re.compile(r"^figure_\d{2}_[a-z0-9_-]+\.(png|svg)$", re.IGNORECASE)
