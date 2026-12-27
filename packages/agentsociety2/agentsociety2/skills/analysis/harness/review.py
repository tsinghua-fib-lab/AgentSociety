from __future__ import annotations

import hashlib
from pathlib import Path

from agentsociety2.skills.analysis.harness.json_io import (
    load_model_from_file,
    save_model_to_file,
)
from agentsociety2.skills.analysis.harness.models import ValidationResult
from agentsociety2.skills.analysis.harness.paths import (
    hypothesis_report_review_path,
    synthesis_report_review_path,
)
from agentsociety2.skills.analysis.harness.schemas import (
    ReportQualityReview,
    ReviewVerdict,
    SynthesisQualityReview,
)
from agentsociety2.skills.analysis.harness.validators._helpers import (
    ValidationIssue,
    blocked,
    issue,
    passed,
)

MIN_PASS_SCORE = 4
MIN_DIMENSION_SCORE = 3

REPORT_DIMENSION_KEYS: tuple[str, ...] = (
    "evidence_traceability",
    "narrative_clarity",
    "limitations_honesty",
    "bilingual_parity",
    "chart_integration",
)

SYNTHESIS_DIMENSION_KEYS = (
    "cross_hypothesis_integration",
    "tension_surfaced",
    "limitations_honesty",
    "bilingual_parity",
)


def report_content_fingerprint(presentation_dir: Path) -> str:
    """按固定顺序拼接已有的中英文 Markdown 和 HTML 报告并计算指纹。

    :param presentation_dir: 当前假设的报告发布目录。
    :returns: 内容 SHA-256 摘要的前 24 个十六进制字符。
    """
    parts: list[bytes] = []
    for name in (
        "report_zh.md",
        "report_en.md",
        "report_zh.html",
        "report_en.html",
    ):
        path = presentation_dir / name
        if path.exists():
            parts.append(path.read_bytes())
    digest = hashlib.sha256(b"".join(parts)).hexdigest()
    return digest[:24]


def synthesis_content_fingerprint(synthesis_dir: Path) -> str:
    """计算已有中英文综合报告的联合内容指纹。

    :param synthesis_dir: 跨假设综合报告的发布目录。
    :returns: 内容 SHA-256 摘要的前 24 个十六进制字符。
    """
    parts: list[bytes] = []
    for name in (
        "synthesis_report_zh.md",
        "synthesis_report_en.md",
        "synthesis_report_zh.html",
        "synthesis_report_en.html",
    ):
        path = synthesis_dir / name
        if path.exists():
            parts.append(path.read_bytes())
    return hashlib.sha256(b"".join(parts)).hexdigest()[:24]


def save_report_review(
    workspace: Path, hypothesis_id: str, review: ReportQualityReview
) -> Path:
    """将单个假设的报告质量评审保存为 JSON。

    :param workspace: 工作区根目录。
    :param hypothesis_id: 待分析的假设标识。
    :param review: 待保存的假设报告评审。
    :returns: 评审文件路径。
    """
    path = hypothesis_report_review_path(workspace, hypothesis_id)
    save_model_to_file(path, review)
    return path


def save_synthesis_review(workspace: Path, review: SynthesisQualityReview) -> Path:
    """保存跨假设报告的质量评审。

    :param workspace: 工作区根目录。
    :param review: 待保存的综合评审。
    :returns: 综合报告评审文件路径。
    """
    path = synthesis_report_review_path(workspace)
    save_model_to_file(path, review)
    return path


def load_report_review(
    workspace: Path, hypothesis_id: str
) -> ReportQualityReview | None:
    """读取单个假设的报告评审。

    :param workspace: 工作区根目录。
    :param hypothesis_id: 待分析的假设标识。
    :returns: 评审记录，文件不存在时为 None。
    """
    path = hypothesis_report_review_path(workspace, hypothesis_id)
    if not path.exists():
        return None
    return load_model_from_file(path, ReportQualityReview)


def load_synthesis_review(workspace: Path) -> SynthesisQualityReview | None:
    """读取工作区的综合报告评审。

    :param workspace: 工作区根目录。
    :returns: 评审记录，文件不存在时为 None。
    """
    path = synthesis_report_review_path(workspace)
    if not path.exists():
        return None
    return load_model_from_file(path, SynthesisQualityReview)


def validate_report_review(
    workspace: Path,
    hypothesis_id: str,
    presentation_dir: Path,
) -> ValidationResult:
    """核验报告版本、评审结论、各项得分和遗留阻塞问题。

    :param workspace: 工作区根目录。
    :param hypothesis_id: 待分析的假设标识。
    :param presentation_dir: 当前假设的报告发布目录。
    :returns: 单份报告的评审校验结果及修改建议。
    """
    issues: list[ValidationIssue] = []
    path = hypothesis_report_review_path(workspace, hypothesis_id)
    if not path.exists():
        issues.append(
            issue(
                "report_review_missing",
                phase="produce",
                message="report_review.json not found",
                fix_hint="Dispatch report-reviewer subagent, then record-report-review",
            )
        )
        return blocked(issues)

    try:
        review = load_model_from_file(path, ReportQualityReview)
    except ValueError as exc:
        issues.append(
            issue(
                "report_review_invalid",
                phase="produce",
                message=str(exc),
                fix_hint="Run `ags.py analysis payload-template --name report_review` for payload shape",
            )
        )
        return blocked(issues)

    current_fp = report_content_fingerprint(presentation_dir)
    if review.report_fingerprint != current_fp:
        issues.append(
            issue(
                "report_review_stale",
                phase="produce",
                message="Independent review is stale (reports changed after review)",
                fix_hint="Re-run report-reviewer and record-report-review",
            )
        )

    if review.verdict != ReviewVerdict.PASS:
        issues.append(
            issue(
                "report_review_not_pass",
                phase="produce",
                message=f"Reviewer verdict is {review.verdict.value}, not PASS",
                fix_hint="Address revision_instructions; re-dispatch report-producer",
            )
        )
    if review.overall_score < MIN_PASS_SCORE:
        issues.append(
            issue(
                "report_review_score_low",
                phase="produce",
                message=f"overall_score {review.overall_score} < {MIN_PASS_SCORE}",
                fix_hint="Revise reports until independent reviewer scores ≥ 4",
            )
        )
    if review.blocking_issues:
        issues.append(
            issue(
                "report_review_blocking_issues",
                phase="produce",
                message=f"{len(review.blocking_issues)} blocking issue(s) remain",
                fix_hint=(
                    review.revision_instructions[0]
                    if review.revision_instructions
                    else "Fix blocking_issues"
                ),
            )
        )
    for key in REPORT_DIMENSION_KEYS:
        score = review.dimensions.get(key)
        if score is None or score < MIN_DIMENSION_SCORE:
            issues.append(
                issue(
                    "report_review_dimension_low",
                    phase="produce",
                    message=f"Review dimension {key} missing or score < {MIN_DIMENSION_SCORE}",
                    fix_hint="Re-review after substantive report revision",
                )
            )

    if issues:
        return blocked(
            issues,
            recommended_next_step="REVISE: report-producer → report-reviewer → record-report-review",
        )
    return passed()


def validate_synthesis_review(workspace: Path, synthesis_dir: Path) -> ValidationResult:
    """检查综合评审是否对应当前版本并满足发布评分条件。

    :param workspace: 工作区根目录。
    :param synthesis_dir: 跨假设综合报告的发布目录。
    :returns: 综合报告的评审校验结果和未达标项目。
    """
    issues: list[ValidationIssue] = []
    path = synthesis_report_review_path(workspace)
    if not path.exists():
        issues.append(
            issue(
                "synthesis_review_missing",
                phase="synthesis",
                message="synthesis_review.json not found",
                fix_hint="Dispatch synthesis-reviewer, then record-synthesis-review",
            )
        )
        return blocked(issues)

    try:
        review = load_model_from_file(path, SynthesisQualityReview)
    except ValueError as exc:
        return blocked(
            [
                issue(
                    "synthesis_review_invalid",
                    phase="synthesis",
                    message=str(exc),
                )
            ]
        )

    current_fp = synthesis_content_fingerprint(synthesis_dir)
    if review.report_fingerprint != current_fp:
        issues.append(
            issue(
                "synthesis_review_stale",
                phase="synthesis",
                message="Synthesis review stale after report edits",
                fix_hint="Re-run synthesis-reviewer and record-synthesis-review",
            )
        )
    if review.verdict != ReviewVerdict.PASS or review.overall_score < MIN_PASS_SCORE:
        issues.append(
            issue(
                "synthesis_review_not_pass",
                phase="synthesis",
                message=f"verdict={review.verdict.value} score={review.overall_score}",
                fix_hint="Revise synthesis reports per revision_instructions",
            )
        )
    if review.blocking_issues:
        issues.append(
            issue(
                "synthesis_review_blocking",
                phase="synthesis",
                message="Blocking issues listed in synthesis_review.json",
            )
        )
    for key in SYNTHESIS_DIMENSION_KEYS:
        if review.dimensions.get(key, 0) < MIN_DIMENSION_SCORE:
            issues.append(
                issue(
                    "synthesis_review_dimension_low",
                    phase="synthesis",
                    message=f"Dimension {key} below bar",
                )
            )

    if issues:
        return blocked(issues)
    return passed()
