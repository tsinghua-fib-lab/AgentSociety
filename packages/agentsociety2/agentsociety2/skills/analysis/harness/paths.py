from __future__ import annotations

from pathlib import Path

from agentsociety2.skills.analysis.harness.layout import (
    FILE_CLAIMS,
    FILE_PLAN,
    FILE_STATE,
    hypothesis_harness_dir,
    synthesis_harness_dir,
)

hypothesis_analysis_dir = hypothesis_harness_dir


def hypothesis_state_path(workspace: Path, hypothesis_id: str) -> Path:
    """定位假设分析的阶段状态。

    :param workspace: 工作区根目录。
    :param hypothesis_id: 待分析的假设标识。
    :returns: 该假设分析目录下的 state.yaml 路径。
    """
    return hypothesis_harness_dir(workspace, hypothesis_id) / FILE_STATE


def hypothesis_plan_path(workspace: Path, hypothesis_id: str) -> Path:
    """定位假设的分析计划。

    :param workspace: 工作区根目录。
    :param hypothesis_id: 待分析的假设标识。
    :returns: 该假设分析目录下的 analysis_plan.yaml 路径。
    """
    return hypothesis_harness_dir(workspace, hypothesis_id) / FILE_PLAN


def hypothesis_claims_path(workspace: Path, hypothesis_id: str) -> Path:
    """定位假设的结论及证据记录。

    :param workspace: 工作区根目录。
    :param hypothesis_id: 待分析的假设标识。
    :returns: 该假设分析目录下的 claims.json 路径。
    """
    return hypothesis_harness_dir(workspace, hypothesis_id) / FILE_CLAIMS


def synthesis_analysis_dir(workspace: Path) -> Path:
    """定位存放跨假设分析记录的位置。

    :param workspace: 工作区根目录。
    :returns: 工作区隐藏目录中的 synthesis 子目录。
    """
    return synthesis_harness_dir(workspace)


def synthesis_state_path(workspace: Path) -> Path:
    """定位综合分析的工作流状态。

    :param workspace: 工作区根目录。
    :returns: 综合分析目录下的 state.yaml 路径。
    """
    return synthesis_harness_dir(workspace) / FILE_STATE


def analysis_runs_dir(workspace: Path) -> Path:
    """定位分析操作的运行回执目录。

    :param workspace: 工作区根目录。
    :returns: 分析工作目录下的 runs 子目录。
    """
    return workspace.resolve() / ".agentsociety" / "analysis" / "runs"


def analysis_locks_dir(workspace: Path) -> Path:
    """定位分析操作的进程锁目录。

    :param workspace: 工作区根目录。
    :returns: 分析工作目录下的 locks 子目录。
    """
    return workspace.resolve() / ".agentsociety" / "analysis" / "locks"


def analysis_operation_lock_path(workspace: Path, execution_key: str) -> Path:
    """校验执行键并构造对应的锁文件路径。

    :param workspace: 工作区根目录。
    :param execution_key: 由 64 位小写十六进制字符组成的执行键。
    :returns: 以执行键命名的 .lock 文件路径。
    :raises ValueError: 执行键长度或字符不符合要求。
    """
    if len(execution_key) != 64 or any(
        char not in "0123456789abcdef" for char in execution_key
    ):
        raise ValueError(f"invalid analysis execution key: {execution_key}")
    return analysis_locks_dir(workspace) / f"{execution_key}.lock"


def analysis_run_path(workspace: Path, run_id: str) -> Path:
    """校验运行标识并定位操作回执。

    :param workspace: 工作区根目录。
    :param run_id: 由小写字母、数字、下划线和连字符组成的标识。
    :returns: 以运行标识命名的 JSON 文件路径。
    :raises ValueError: 标识为空或含不允许的字符。
    """
    if not run_id or any(
        char not in "abcdefghijklmnopqrstuvwxyz0123456789_-" for char in run_id
    ):
        raise ValueError(f"invalid analysis run id: {run_id}")
    return analysis_runs_dir(workspace) / f"{run_id}.json"


def hypothesis_report_review_path(workspace: Path, hypothesis_id: str) -> Path:
    """定位假设报告的质量评审记录。

    :param workspace: 工作区根目录。
    :param hypothesis_id: 待分析的假设标识。
    :returns: 假设分析目录下的 report_review.json 路径。
    """
    return hypothesis_harness_dir(workspace, hypothesis_id) / "report_review.json"


def hypothesis_prepare_manifest_path(workspace: Path, hypothesis_id: str) -> Path:
    """定位发布准备步骤及产物指纹清单。

    :param workspace: 工作区根目录。
    :param hypothesis_id: 待分析的假设标识。
    :returns: 假设分析目录下的 prepare_produce_manifest.json 路径。
    """
    return (
        hypothesis_harness_dir(workspace, hypothesis_id)
        / "prepare_produce_manifest.json"
    )


def synthesis_report_review_path(workspace: Path) -> Path:
    """定位综合报告的质量评审记录。

    :param workspace: 工作区根目录。
    :returns: 综合分析目录下的 synthesis_review.json 路径。
    """
    return synthesis_harness_dir(workspace) / "synthesis_review.json"


def memory_dir(workspace: Path) -> Path:
    """定位项目长期经验的存储位置。

    :param workspace: 工作区根目录。
    :returns: 工作区下的 .agentsociety/memory 目录。
    """
    return workspace / ".agentsociety" / "memory"


def reflection_dir(workspace: Path) -> Path:
    """定位复盘、反馈和复盘评审记录的存储位置。

    :param workspace: 工作区根目录。
    :returns: 记忆目录下的 reflections 子目录。
    """
    return memory_dir(workspace) / "reflections"


def hypothesis_reflection_path(workspace: Path, hypothesis_id: str) -> Path:
    """定位单个假设的复盘报告。

    :param workspace: 工作区根目录。
    :param hypothesis_id: 待分析的假设标识。
    :returns: 按假设标识命名的复盘 JSON 路径。
    """
    return reflection_dir(workspace) / f"hypothesis_{hypothesis_id}.json"


def synthesis_reflection_path(workspace: Path) -> Path:
    """定位综合分析复盘报告。

    :param workspace: 工作区根目录。
    :returns: 复盘目录下的 synthesis.json 路径。
    """
    return reflection_dir(workspace) / "synthesis.json"


def hypothesis_feedback_path(workspace: Path, hypothesis_id: str) -> Path:
    """定位针对单个假设的用户反馈。

    :param workspace: 工作区根目录。
    :param hypothesis_id: 待分析的假设标识。
    :returns: 该假设对应的反馈 JSON 路径。
    """
    return reflection_dir(workspace) / f"hypothesis_{hypothesis_id}_feedback.json"


def synthesis_feedback_path(workspace: Path) -> Path:
    """定位综合分析收到的用户反馈。

    :param workspace: 工作区根目录。
    :returns: 复盘目录下的 synthesis_feedback.json 路径。
    """
    return reflection_dir(workspace) / "synthesis_feedback.json"


def hypothesis_reflection_review_path(workspace: Path, hypothesis_id: str) -> Path:
    """定位单个假设的复盘评审记录。

    :param workspace: 工作区根目录。
    :param hypothesis_id: 待分析的假设标识。
    :returns: 复盘目录中与该假设对应的评审 JSON 路径。
    """
    return reflection_dir(workspace) / f"hypothesis_{hypothesis_id}_review.json"


def synthesis_reflection_review_path(workspace: Path) -> Path:
    """定位综合分析的复盘评审记录。

    :param workspace: 工作区根目录。
    :returns: 复盘目录下的 synthesis_review.json 路径。
    """
    return reflection_dir(workspace) / "synthesis_review.json"


def memory_index_path(workspace: Path) -> Path:
    """定位可复用经验的索引。

    :param workspace: 工作区根目录。
    :returns: 记忆目录下的 memory_index.yaml 路径。
    """
    return memory_dir(workspace) / "memory_index.yaml"


def project_lessons_path(workspace: Path) -> Path:
    """定位按行记录的项目经验。

    :param workspace: 工作区根目录。
    :returns: 记忆目录下的 project_lessons.jsonl 路径。
    """
    return memory_dir(workspace) / "project_lessons.jsonl"


def method_recipes_dir(workspace: Path) -> Path:
    """定位可复用的分析方法库。

    :param workspace: 工作区根目录。
    :returns: 记忆目录下的 method_recipes 子目录。
    """
    return memory_dir(workspace) / "method_recipes"
