from __future__ import annotations

from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import yaml

from agentsociety2.skills.analysis.harness.json_io import load_model_from_file
from agentsociety2.skills.analysis.harness.models import (
    AnalysisPlan,
    ClaimsDocument,
    HypothesisAnalysisState,
    MemoryIndex,
    ReflectionReport,
    ReflectionReview,
    SynthesisAnalysisState,
    UserFeedback,
)
from agentsociety2.skills.analysis.harness.paths import (
    hypothesis_claims_path,
    hypothesis_feedback_path,
    hypothesis_plan_path,
    hypothesis_reflection_path,
    hypothesis_reflection_review_path,
    hypothesis_state_path,
    memory_index_path,
    synthesis_feedback_path,
    synthesis_reflection_path,
    synthesis_reflection_review_path,
    synthesis_state_path,
)


def _load_yaml(path: Path, model: type) -> Any:
    if not path.exists():
        return model()
    raw = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    return model.model_validate(raw)


def _save_yaml(path: Path, obj: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = obj.model_dump(mode="json")
    path.write_text(
        yaml.safe_dump(payload, sort_keys=False, allow_unicode=True),
        encoding="utf-8",
    )


def load_hypothesis_state(
    workspace: Path, hypothesis_id: str
) -> HypothesisAnalysisState:
    """从 YAML 恢复假设分析进度，缺失标识时补入当前假设。

    :param workspace: 工作区根目录。
    :param hypothesis_id: 待分析的假设标识。
    :returns: 已保存或初始化的阶段状态。
    """
    state = _load_yaml(
        hypothesis_state_path(workspace, hypothesis_id), HypothesisAnalysisState
    )
    if not state.hypothesis_id:
        state.hypothesis_id = hypothesis_id
    return state


def save_hypothesis_state(
    workspace: Path,
    hypothesis_id: str,
    state: HypothesisAnalysisState,
) -> None:
    """刷新更新时间并保存假设分析进度。

    :param workspace: 工作区根目录。
    :param hypothesis_id: 待分析的假设标识。
    :param state: 包含阶段检查点和产物的状态。
    """
    state.updated_at = datetime.now(UTC)
    _save_yaml(hypothesis_state_path(workspace, hypothesis_id), state)


def load_plan(workspace: Path, hypothesis_id: str) -> AnalysisPlan:
    """从假设目录加载分析计划。

    :param workspace: 工作区根目录。
    :param hypothesis_id: 待分析的假设标识。
    :returns: 已保存的计划，文件不存在时使用默认计划。
    """
    return _load_yaml(hypothesis_plan_path(workspace, hypothesis_id), AnalysisPlan)


def save_plan(workspace: Path, hypothesis_id: str, plan: AnalysisPlan) -> None:
    """将分析计划写入对应假设的 YAML 文件。

    :param workspace: 工作区根目录。
    :param hypothesis_id: 待分析的假设标识。
    :param plan: 待保存的分析计划。
    """
    _save_yaml(hypothesis_plan_path(workspace, hypothesis_id), plan)


def load_claims(workspace: Path, hypothesis_id: str) -> ClaimsDocument:
    """读取结论集并补齐缺失的假设标识。

    :param workspace: 工作区根目录。
    :param hypothesis_id: 待分析的假设标识。
    :returns: 当前假设的结论文档，文件不存在时结论列表为空。
    """
    path = hypothesis_claims_path(workspace, hypothesis_id)
    if not path.exists():
        return ClaimsDocument(hypothesis_id=hypothesis_id, claims=[])
    doc = load_model_from_file(path, ClaimsDocument)
    if not doc.hypothesis_id:
        doc.hypothesis_id = hypothesis_id
    return doc


def save_claims(workspace: Path, hypothesis_id: str, doc: ClaimsDocument) -> None:
    """将文档的假设标识设为当前值并保存结论集。

    :param workspace: 工作区根目录。
    :param hypothesis_id: 待分析的假设标识。
    :param doc: 要写入 JSON 的结论文档。
    """
    import json

    path = hypothesis_claims_path(workspace, hypothesis_id)
    path.parent.mkdir(parents=True, exist_ok=True)
    doc.hypothesis_id = hypothesis_id
    path.write_text(
        json.dumps(doc.model_dump(mode="json"), ensure_ascii=False, indent=2),
        encoding="utf-8",
    )


def parse_payload_dict(payload: str) -> dict[str, Any]:
    """解析来自内联文本或文件的命令参数。

    :param payload: 参数文本或文件路径。
    :returns: 解析出的 JSON 对象。
    """
    from agentsociety2.skills.analysis.harness.json_io import load_dict_payload

    return load_dict_payload(payload)


def load_synthesis_state(workspace: Path) -> SynthesisAnalysisState:
    """读取跨假设分析进度。

    :param workspace: 工作区根目录。
    :returns: 已保存或初始化的综合状态。
    """
    return _load_yaml(synthesis_state_path(workspace), SynthesisAnalysisState)


def save_synthesis_state(workspace: Path, state: SynthesisAnalysisState) -> None:
    """刷新更新时间并将综合分析状态写入 YAML。

    :param workspace: 工作区根目录。
    :param state: 待保存的跨假设分析进度。
    """
    state.updated_at = datetime.now(UTC)
    _save_yaml(synthesis_state_path(workspace), state)


def resolve_synthesis_scope(
    workspace: Path, state: SynthesisAnalysisState | None = None
) -> list[str]:
    """优先使用已配置的综合范围，否则从发布目录推断，使预检与综合校验采用相同范围。

    :param workspace: 工作区根目录。
    :param state: 已加载的综合状态，省略时从工作区读取。
    :returns: 假设标识列表，显式配置保留原顺序，从目录推断时按标识排序。
    """
    state = state or load_synthesis_state(workspace)
    if state.synthesis_scope_hypothesis_ids:
        return list(state.synthesis_scope_hypothesis_ids)
    pres_root = workspace / "presentation"
    if not pres_root.is_dir():
        return []
    return sorted(
        child.name.replace("hypothesis_", "", 1)
        for child in pres_root.iterdir()
        if child.is_dir() and child.name.startswith("hypothesis_")
    )


def load_reflection(
    workspace: Path, hypothesis_id: str | None = None
) -> ReflectionReport:
    """读取指定范围的复盘报告。

    :param workspace: 工作区根目录。
    :param hypothesis_id: 假设标识，传入 None 时使用工作区范围。
    :returns: 已保存的复盘，文件不存在时按来源初始化。
    """
    path = (
        synthesis_reflection_path(workspace)
        if hypothesis_id is None
        else hypothesis_reflection_path(workspace, hypothesis_id)
    )
    if not path.exists():
        return ReflectionReport(
            source="synthesis" if hypothesis_id is None else "hypothesis",
            hypothesis_id=hypothesis_id or "",
        )
    return load_model_from_file(path, ReflectionReport)


def save_reflection(
    workspace: Path,
    reflection: ReflectionReport,
    hypothesis_id: str | None = None,
) -> Path:
    """将复盘报告保存到对应的假设或综合复盘文件。

    :param workspace: 工作区根目录。
    :param reflection: 待保存的复盘报告。
    :param hypothesis_id: 假设标识，传入 None 时使用工作区范围。
    :returns: 写入的复盘文件路径。
    """
    path = (
        synthesis_reflection_path(workspace)
        if hypothesis_id is None
        else hypothesis_reflection_path(workspace, hypothesis_id)
    )
    from agentsociety2.skills.analysis.harness.json_io import save_model_to_file

    save_model_to_file(path, reflection)
    return path


def load_feedback(workspace: Path, hypothesis_id: str | None = None) -> UserFeedback:
    """读取指定范围内的用户反馈。

    :param workspace: 工作区根目录。
    :param hypothesis_id: 假设标识，传入 None 时使用工作区范围。
    :returns: 已记录的反馈，尚无文件时返回初始反馈对象。
    """
    path = (
        synthesis_feedback_path(workspace)
        if hypothesis_id is None
        else hypothesis_feedback_path(workspace, hypothesis_id)
    )
    if not path.exists():
        return UserFeedback(
            hypothesis_id=hypothesis_id or "",
        )
    return load_model_from_file(path, UserFeedback)


def save_feedback(
    workspace: Path,
    feedback: UserFeedback,
    hypothesis_id: str | None = None,
) -> Path:
    """按假设或综合分析范围保存反馈。

    :param workspace: 工作区根目录。
    :param feedback: 待保存的用户反馈。
    :param hypothesis_id: 假设标识，传入 None 时使用工作区范围。
    :returns: 反馈文件路径。
    """
    path = (
        synthesis_feedback_path(workspace)
        if hypothesis_id is None
        else hypothesis_feedback_path(workspace, hypothesis_id)
    )
    from agentsociety2.skills.analysis.harness.json_io import save_model_to_file

    save_model_to_file(path, feedback)
    return path


def load_reflection_review(
    workspace: Path, hypothesis_id: str | None = None
) -> ReflectionReview:
    """读取复盘评审意见。

    :param workspace: 工作区根目录。
    :param hypothesis_id: 假设标识，传入 None 时使用工作区范围。
    :returns: 评审记录，尚无文件时返回默认评审对象。
    """
    path = (
        synthesis_reflection_review_path(workspace)
        if hypothesis_id is None
        else hypothesis_reflection_review_path(workspace, hypothesis_id)
    )
    if not path.exists():
        return ReflectionReview()
    return load_model_from_file(path, ReflectionReview)


def save_reflection_review(
    workspace: Path,
    review: ReflectionReview,
    hypothesis_id: str | None = None,
) -> Path:
    """将复盘评审与对应范围的复盘报告分开保存。

    :param workspace: 工作区根目录。
    :param review: 待保存的复盘评审。
    :param hypothesis_id: 假设标识，传入 None 时使用工作区范围。
    :returns: 复盘评审文件路径。
    """
    path = (
        synthesis_reflection_review_path(workspace)
        if hypothesis_id is None
        else hypothesis_reflection_review_path(workspace, hypothesis_id)
    )
    from agentsociety2.skills.analysis.harness.json_io import save_model_to_file

    save_model_to_file(path, review)
    return path


def load_memory_index(workspace: Path) -> MemoryIndex:
    """加载分析经验的索引。

    :param workspace: 工作区根目录。
    :returns: 已保存或初始化的记忆索引。
    """
    return _load_yaml(memory_index_path(workspace), MemoryIndex)


def save_memory_index(workspace: Path, index: MemoryIndex) -> None:
    """将分析经验索引写入工作区的记忆目录。

    :param workspace: 工作区根目录。
    :param index: 待持久化的记忆索引。
    """
    index.updated_at = datetime.now(UTC)
    _save_yaml(memory_index_path(workspace), index)


def merge_plan_payload(plan: AnalysisPlan, payload: dict[str, Any]) -> AnalysisPlan:
    """用给定字段覆盖原计划并重新校验。

    :param plan: 作为基础的原分析计划。
    :param payload: 待替换的顶层计划字段。
    :returns: 校验后的新计划。
    """
    merged = plan.model_dump()
    merged.update({k: v for k, v in payload.items() if v is not None})
    return AnalysisPlan.model_validate(merged)
