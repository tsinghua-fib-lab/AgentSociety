from __future__ import annotations

import argparse
import contextvars
import json
import os
import re
import sys
import traceback
from datetime import datetime
from pathlib import Path
from typing import Any

import yaml

VALID_REQUIRED = {"required", "soft_required", "optional"}
VALID_TPB_STATUS = {"supported", "weak", "missing", "contradicted"}
VALID_CHOICE = {"commit", "revise", "delay", "skip", "observe"}
TIME_RE = re.compile(r"^([01]\d|2[0-3]):([0-5]\d)$")
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
COMMAND_NAMES = {
    "init",
    "plan",
    "check",
    "current",
    "show",
    "record",
    "deviate",
    "revise",
}

DEVIATION_ACTIONS = {
    "record_only": "append change_log only; story segments unchanged",
    "local_patch": "edit the current or adjacent segment, then run check",
    "rewrite_remaining_day": "rewrite segments from the current one onward, then run check",
    "carryover": "append change_log; account for this when generating tomorrow's story",
}

FIELD_MEANINGS = {
    "story.yaml": "the daily story YAML file for one date",
    "id": "short unique segment identifier",
    "start": "segment start time in HH:MM",
    "end": "segment end time in HH:MM",
    "activity": "main behavior type, such as sleep, work, meal, commute, leisure",
    "maslow_reason": "why this segment serves a human need",
    "need": "one Maslow-style need label; custom labels are allowed",
    "reason": "short explanation",
    "risk": "what becomes unrealistic if this segment is missing",
    "required": "required, soft_required, or optional",
    "tpb_reason": "why this segment is intended and feasible",
    "want": "why the agent wants or accepts this behavior",
    "norm": "TPB social norm: why this fits role or social expectation",
    "can": "TPB control: why the agent can do this now",
    "proof": "one short sentence with profile, time, location, or observation basis",
    "choice": "commit, revise, delay, skip, or observe",
    "self_check": "post-generation Maslow and TPB review result",
    "change_log": "short event list explaining story creation or later changes",
}

TODO_STORY = """# TODO daily-guidance story.yaml
# Fill this file before daily behavior execution.
# Required top-level fields:
# story_id, date, status, segments, self_check, execution, change_log
# Run:
# python scripts/daily_guidance.py check --date YYYY-MM-DD
"""


def _reason(
    need: str, reason: str, risk: str, required: str = "required"
) -> dict[str, str]:
    """Build one Maslow reason block.

    :param need: Need label served by the segment.
    :param reason: Short explanation for the segment.
    :param risk: What becomes implausible without this segment.
    :param required: Requirement strength.
    :returns: Maslow reason dictionary."""
    return {
        "need": need,
        "reason": reason,
        "risk": risk,
        "required": required,
    }


def _tpb(proof: str, choice: str = "commit") -> dict[str, Any]:
    """Build one TPB reason block.

    :param proof: Short proof string.
    :param choice: Behavioral choice label.
    :returns: TPB reason dictionary."""
    return {
        "want": {"reason": "This keeps the day coherent.", "status": "supported"},
        "norm": {"reason": "This fits ordinary daily routines.", "status": "supported"},
        "can": {
            "reason": "The agent has the time and location context.",
            "status": "supported",
        },
        "proof": proof,
        "choice": choice,
    }


def default_story_for_date(date: str, agent_id: int = 0) -> dict[str, Any]:
    """创建满足日程校验规则的默认全天计划。

    :param date: 格式为 ``YYYY-MM-DD`` 的仿真日期。
    :param agent_id: 用于生成计划标识的智能体编号。
    :returns: 包含活动时段、自检和执行状态的日程字典。
    """
    segments = [
        {
            "id": "sleep_night",
            "start": "00:00",
            "end": "07:00",
            "activity": "sleep",
            "location_policy": "home_aoi",
            "maslow_reason": _reason(
                "physiological.rest",
                "Night sleep keeps the agent rested.",
                "The day becomes unrealistic without sleep.",
            ),
            "tpb_reason": _tpb("Night time at home supports sleep."),
        },
        {
            "id": "morning_home",
            "start": "07:00",
            "end": "08:00",
            "activity": "home activity",
            "location_policy": "home_aoi",
            "maslow_reason": _reason(
                "physiological.food",
                "Morning preparation and breakfast support the day.",
                "Skipping preparation makes later activity abrupt.",
                "soft_required",
            ),
            "tpb_reason": _tpb("Morning at home supports preparation."),
        },
        {
            "id": "commute_to_work",
            "start": "08:00",
            "end": "09:00",
            "activity": "commute",
            "location_policy": "transit",
            "maslow_reason": _reason(
                "safety.income_stability",
                "Commuting enables work participation.",
                "Work cannot start plausibly without travel.",
            ),
            "tpb_reason": _tpb("Workday profile supports commuting."),
        },
        {
            "id": "work_morning",
            "start": "09:00",
            "end": "12:00",
            "activity": "work",
            "location_policy": "work_aoi",
            "maslow_reason": _reason(
                "esteem.role_obligation",
                "Work fulfills the agent's role obligation.",
                "A working profile needs a work block.",
            ),
            "tpb_reason": _tpb("The agent has a work AOI and occupation."),
        },
        {
            "id": "lunch",
            "start": "12:00",
            "end": "13:00",
            "activity": "meal",
            "location_policy": "near_work_aoi",
            "maslow_reason": _reason(
                "physiological.food",
                "Lunch maintains energy.",
                "Skipping meals lowers plausibility.",
            ),
            "tpb_reason": _tpb("Lunch time near work supports eating."),
        },
        {
            "id": "work_afternoon",
            "start": "13:00",
            "end": "17:00",
            "activity": "work",
            "location_policy": "work_aoi",
            "maslow_reason": _reason(
                "safety.income_stability",
                "Afternoon work continues the main role.",
                "The workday would be too short without it.",
            ),
            "tpb_reason": _tpb("Afternoon work follows lunch."),
        },
        {
            "id": "commute_home",
            "start": "17:00",
            "end": "18:00",
            "activity": "commute",
            "location_policy": "transit",
            "maslow_reason": _reason(
                "safety.home_shelter",
                "Returning home supports evening shelter.",
                "The agent needs a night location.",
            ),
            "tpb_reason": _tpb("End of workday supports returning home."),
        },
        {
            "id": "evening_home",
            "start": "18:00",
            "end": "22:00",
            "activity": "home activity",
            "location_policy": "home_aoi",
            "maslow_reason": _reason(
                "recovery.leisure",
                "Evening home time supports recovery.",
                "The day lacks recovery without downtime.",
                "soft_required",
            ),
            "tpb_reason": _tpb("Evening at home supports rest and chores."),
        },
        {
            "id": "sleep_late",
            "start": "22:00",
            "end": "24:00",
            "activity": "sleep",
            "location_policy": "home_aoi",
            "maslow_reason": _reason(
                "physiological.rest",
                "Late evening sleep prepares the next day.",
                "The day would not close with rest.",
            ),
            "tpb_reason": _tpb("Night time at home supports sleep."),
        },
    ]
    return build_story_from_plan(
        {
            "story_id": f"agent_{agent_id:04d}:{date}:default",
            "date": date,
            "segments": segments,
            "self_check": {
                "maslow_result": "pass",
                "tpb_result": "pass",
                "issues": [
                    "default story generated by daily_guidance hook; agent may revise it"
                ],
            },
        }
    )


# In-process execution context (set by ``entrypoint``). These are
# ``contextvars`` so 50 agents running their hooks concurrently in one process
# each see their own workspace / emit buffer without racing on globals.
_WORKSPACE_ROOT: contextvars.ContextVar[Path | None] = contextvars.ContextVar(
    "dg_workspace_root", default=None
)
_EMIT_BUFFER: contextvars.ContextVar[list[str] | None] = contextvars.ContextVar(
    "dg_emit_buffer", default=None
)


def agent_work_dir() -> Path:
    """优先使用进程内上下文的工作区，其次取 ``AGENT_WORK_DIR``，最后使用当前目录。"""
    override = _WORKSPACE_ROOT.get()
    if override is not None:
        return override
    raw = os.environ.get("AGENT_WORK_DIR")
    return Path(raw).resolve() if raw else Path.cwd().resolve()


def parse_hook_time(value: str) -> datetime:
    """解析钩子中的 ISO 时间戳，末尾的 ``Z`` 表示 UTC。

    :param value: 仿真时间字符串。
    :raises ValueError: 时间戳格式无效。
    """
    text = value.strip()
    if text.endswith("Z"):
        text = f"{text[:-1]}+00:00"
    return datetime.fromisoformat(text)


def story_path_for_date(date: str, root: Path | None = None) -> Path:
    """定位某天的 ``story.yaml``，不创建目录。

    :param date: 日程所属的日期。
    :param root: 工作区根目录，省略时使用当前智能体的工作区。
    """
    base = root or agent_work_dir()
    return base / "state" / "daily_guidance" / date / "story.yaml"


def write_todo_file(path: Path, *, force: bool = False) -> bool:
    """创建待填写的日程文件。

    :param path: 目标文件路径。
    :param force: 是否覆盖已有日程。
    :returns: 本次是否实际写入文件。
    """
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists() and not force:
        return False
    path.write_text(TODO_STORY, encoding="utf-8")
    return True


def load_yaml(path: Path) -> Any:
    """按 UTF-8 安全加载日程 YAML。

    :param path: 日程文件路径。
    :returns: 解析结果，空文档返回 ``None``。
    """
    with path.open("r", encoding="utf-8") as file:
        return yaml.safe_load(file)


def write_yaml(path: Path, data: Any) -> None:
    """创建父目录并按原键序写入日程 YAML。

    :param path: 目标文件路径。
    :param data: 要保存的日程数据。
    """
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        yaml.safe_dump(data, allow_unicode=True, sort_keys=False),
        encoding="utf-8",
    )


def emit(payload: dict[str, Any]) -> None:
    """以 YAML 输出结果，进程内调用时写入当前调用独立的缓冲区。

    :param payload: 返回给智能体的结构化结果。
    """
    text = yaml.safe_dump(payload, allow_unicode=True, sort_keys=False)
    buffer = _EMIT_BUFFER.get()
    if buffer is not None:
        buffer.append(text)
    else:
        print(text)


def read_sim_time(root: Path | None = None) -> datetime | None:
    """从 ``AGENT.json`` 读取当前仿真时间，不使用系统时钟。

    :param root: 智能体工作区，省略时使用当前工作区。
    :returns: 仿真时间，文件不可读或时间无效时返回 ``None``。
    """
    base = root or agent_work_dir()
    agent_path = base / "AGENT.json"
    if not agent_path.is_file():
        return None
    try:
        data = json.loads(agent_path.read_text(encoding="utf-8"))
    except Exception:
        return None
    raw = data.get("current_time")
    if not isinstance(raw, str) or not raw.strip():
        return None
    try:
        return parse_hook_time(raw)
    except Exception:
        return None


def require_sim_time(root: Path, mode: str) -> datetime | None:
    """读取仿真时钟，缺失时输出命令错误。

    :param root: 智能体工作区。
    :param mode: 错误中标明的命令名。
    :returns: 仿真时间，读取失败时返回 ``None``。
    """
    sim_time = read_sim_time(root)
    if sim_time is None:
        emit(
            {
                "ok": False,
                "mode": mode,
                "reason": "could not read AGENT.json current_time",
            }
        )
    return sim_time


def validate_command_date(
    args: argparse.Namespace, root: Path, mode: str
) -> datetime | None:
    """按仿真时钟原地校正命令日期，并在 ``corrected_date`` 中记录差异。

    :param args: 待更新的命令参数。
    :param root: 智能体工作区。
    :param mode: 读取时钟失败时报告的命令名。
    :returns: 仿真时间，缺失时返回 ``None``。
    """
    sim_time = require_sim_time(root, mode)
    if sim_time is None:
        return None
    sim_date = sim_time.date().isoformat()
    date = getattr(args, "date", "")
    if date and date != sim_date:
        args.corrected_date = {"from": date, "to": sim_date}
    elif not hasattr(args, "corrected_date"):
        args.corrected_date = None
    args.date = sim_date
    return sim_time


def normalize_plan_to_sim_date(plan: dict[str, Any], sim_date: str) -> dict[str, Any]:
    """将计划日期和标识中的原日期替换为仿真日期。

    :param plan: 已通过校验的计划。
    :param sim_date: 仿真时钟对应的日期。
    :returns: 日期已校正的浅拷贝。
    """
    normalized = dict(plan)
    original_date = str(normalized.get("date", ""))
    normalized["date"] = sim_date
    story_id = normalized.get("story_id")
    if isinstance(story_id, str) and original_date and original_date != sim_date:
        normalized["story_id"] = story_id.replace(original_date, sim_date)
    return normalized


def hhmm_to_minutes(value: str) -> int | None:
    """将时刻换算为从午夜起算的分钟数。

    :param value: ``HH:MM`` 格式的时刻，允许以 ``24:00`` 表示当日结束。
    :returns: 分钟数，格式无效时返回 ``None``。
    """
    if value == "24:00":
        return 24 * 60
    match = TIME_RE.match(value or "")
    if match is None:
        return None
    return int(match.group(1)) * 60 + int(match.group(2))


def find_active_segment(
    story: dict[str, Any], now_minutes: int
) -> dict[str, Any] | None:
    """按左闭右开的时间区间查找当前活动。

    :param story: 包含活动时段的日程。
    :param now_minutes: 自午夜起经过的分钟数。
    :returns: 首个覆盖该时刻的时段，未找到时返回 ``None``。
    """
    segments = story.get("segments")
    if not isinstance(segments, list):
        return None
    for seg in segments:
        if not isinstance(seg, dict):
            continue
        start = hhmm_to_minutes(str(seg.get("start", "")))
        end = hhmm_to_minutes(str(seg.get("end", "")))
        if start is None or end is None:
            continue
        if start <= now_minutes < end:
            return seg
    return None


def infer_from_segment_id(
    existing_segments: list[Any],
    replacement_tail: list[Any],
) -> str | None:
    """用替换部分的起始时间定位原计划中需要修订的首个时段。

    :param existing_segments: 原计划的时段列表。
    :param replacement_tail: 从修订处开始的新时段列表。
    :returns: 原时段标识，无法推断时返回 ``None``。
    """
    if not replacement_tail or not isinstance(replacement_tail[0], dict):
        return None
    start = hhmm_to_minutes(str(replacement_tail[0].get("start", "")))
    if start is None:
        return None
    for segment in existing_segments:
        if not isinstance(segment, dict):
            continue
        segment_id = segment.get("id")
        segment_start = hhmm_to_minutes(str(segment.get("start", "")))
        segment_end = hhmm_to_minutes(str(segment.get("end", "")))
        if (
            isinstance(segment_id, str)
            and segment_start is not None
            and segment_end is not None
            and segment_start <= start < segment_end
        ):
            return segment_id
    return None


def as_object(data: Any, label: str, errors: list[str]) -> dict[str, Any]:
    """检查 YAML 节点是否为映射，类型错误时返回空字典以便继续校验。

    :param data: 待检查的节点。
    :param label: 节点在文档中的位置。
    :param errors: 追加校验错误的列表。
    """
    if not isinstance(data, dict):
        errors.append(f"{label} must be a YAML mapping.")
        return {}
    return data


def require_keys(
    data: dict[str, Any], keys: list[str], label: str, errors: list[str]
) -> None:
    """将缺失的必填字段逐项记入错误列表。

    :param data: 要检查的映射。
    :param keys: 必填字段名。
    :param label: 映射在文档中的位置。
    :param errors: 追加校验错误的列表。
    """
    for key in keys:
        if key not in data:
            errors.append(f"{label} missing required key: {key}")


def parse_time_minutes(value: Any, label: str, errors: list[str]) -> int | None:
    """校验时刻并换算为从午夜起算的分钟数。

    :param value: 待校验的 ``HH:MM`` 字段，允许 ``24:00``。
    :param label: 时间字段的路径。
    :param errors: 接收类型或格式错误的列表。
    :returns: 分钟数，校验失败时返回 ``None``。
    """
    if not isinstance(value, str):
        errors.append(f"{label} must be HH:MM string.")
        return None
    if value == "24:00":
        return 24 * 60
    match = TIME_RE.match(value)
    if match is None:
        errors.append(f"{label} must use HH:MM 24-hour format.")
        return None
    return int(match.group(1)) * 60 + int(match.group(2))


def minutes_to_hhmm(minutes: int) -> str:
    """将分钟数格式化为 ``HH:MM``，保留 ``24:00`` 这一日界。

    :param minutes: 自午夜起经过的分钟数。
    """
    return f"{minutes // 60:02d}:{minutes % 60:02d}"


def validate_tpb(segment: dict[str, Any], label: str, errors: list[str]) -> None:
    """校验计划行为理论中的意愿、规范、控制感及其依据和选择。

    :param segment: 含 ``tpb_reason`` 的活动时段。
    :param label: 该时段在日程中的路径。
    :param errors: 追加校验错误的列表。
    """
    tpb = as_object(segment.get("tpb_reason"), f"{label}.tpb_reason", errors)
    require_keys(
        tpb, ["want", "norm", "can", "proof", "choice"], f"{label}.tpb_reason", errors
    )

    for field in ("want", "norm", "can"):
        reason = as_object(tpb.get(field), f"{label}.tpb_reason.{field}", errors)
        require_keys(
            reason, ["reason", "status"], f"{label}.tpb_reason.{field}", errors
        )
        if reason.get("status") not in VALID_TPB_STATUS:
            errors.append(
                f"{label}.tpb_reason.{field}.status must be one of {sorted(VALID_TPB_STATUS)}."
            )

    proof = tpb.get("proof")
    if not isinstance(proof, str) or not proof.strip():
        errors.append(f"{label}.tpb_reason.proof must be a non-empty string.")

    choice = tpb.get("choice")
    if choice not in VALID_CHOICE:
        errors.append(
            f"{label}.tpb_reason.choice must be one of {sorted(VALID_CHOICE)}."
        )
    can = tpb.get("can")
    if (
        isinstance(can, dict)
        and can.get("status") == "contradicted"
        and choice == "commit"
    ):
        errors.append(f"{label} cannot commit when can.status is contradicted.")


def validate_segment(segment: Any, label: str, errors: list[str]) -> str:
    """检查单个时段的起止时间、活动内容和行为依据。

    :param segment: 原始时段数据。
    :param label: 该时段在日程中的路径。
    :param errors: 追加校验错误的列表。
    :returns: 时段标识，标识无效时返回空字符串。
    """
    data = as_object(segment, label, errors)
    require_keys(
        data,
        ["id", "start", "end", "activity", "maslow_reason", "tpb_reason"],
        label,
        errors,
    )

    segment_id = data.get("id")
    if not isinstance(segment_id, str) or not segment_id.strip():
        errors.append(f"{label}.id must be a non-empty string.")
        segment_id = ""

    start = parse_time_minutes(data.get("start"), f"{label}.start", errors)
    end = parse_time_minutes(data.get("end"), f"{label}.end", errors)
    if start is not None and end is not None and end <= start:
        errors.append(f"{label}.end must be later than {label}.start.")

    maslow = as_object(data.get("maslow_reason"), f"{label}.maslow_reason", errors)
    require_keys(
        maslow, ["need", "reason", "risk", "required"], f"{label}.maslow_reason", errors
    )
    need = maslow.get("need")
    if not isinstance(need, str) or not need.strip():
        errors.append(f"{label}.maslow_reason.need must be a non-empty string.")
    if maslow.get("required") not in VALID_REQUIRED:
        errors.append(
            f"{label}.maslow_reason.required must be one of {sorted(VALID_REQUIRED)}."
        )

    validate_tpb(data, label, errors)
    return segment_id


def validate_segments(data: Any, label: str, errors: list[str]) -> None:
    """检查时段列表是否非空、标识唯一且相邻时段首尾相接。

    :param data: 按计划顺序排列的时段。
    :param label: 时段列表的路径。
    :param errors: 追加校验错误的列表。
    """
    if not isinstance(data, list) or not data:
        errors.append(f"{label} must be a non-empty list.")
        return

    seen: set[str] = set()
    previous_end: int | None = None
    previous_id = ""
    for idx, segment in enumerate(data):
        segment_id = validate_segment(segment, f"{label}[{idx}]", errors)
        if not segment_id:
            continue
        if segment_id in seen:
            errors.append(f"{label} duplicate id: {segment_id}")
        seen.add(segment_id)
        if not isinstance(segment, dict):
            continue
        start = parse_time_minutes(segment.get("start"), f"{label}[{idx}].start", [])
        end = parse_time_minutes(segment.get("end"), f"{label}[{idx}].end", [])
        if (
            idx > 0
            and start is not None
            and previous_end is not None
            and start != previous_end
        ):
            errors.append(
                f"{label}[{idx}].start must equal previous segment end "
                f"({previous_id}.end={minutes_to_hhmm(previous_end)})."
            )
        if end is not None:
            previous_end = end
            previous_id = segment_id


def validate_execution(data: Any, errors: list[str]) -> None:
    """检查执行状态是否包含当前时段、已完成时段列表和实际时间线。

    :param data: 日程的 ``execution`` 字段。
    :param errors: 追加校验错误的列表。
    """
    execution = as_object(data, "story.yaml.execution", errors)
    require_keys(
        execution,
        ["current_segment_id", "completed_segments", "actual_timeline"],
        "story.yaml.execution",
        errors,
    )
    if not isinstance(execution.get("completed_segments"), list):
        errors.append("story.yaml.execution.completed_segments must be a list.")
    if not isinstance(execution.get("actual_timeline"), list):
        errors.append("story.yaml.execution.actual_timeline must be a list.")


def validate_change_log(data: Any, errors: list[str]) -> None:
    """逐条检查变更记录的事件标识、类型和时间。

    :param data: 日程的 ``change_log`` 字段。
    :param errors: 追加校验错误的列表。
    """
    if not isinstance(data, list):
        errors.append("story.yaml.change_log must be a list.")
        return
    for idx, item in enumerate(data):
        event = as_object(item, f"story.yaml.change_log[{idx}]", errors)
        require_keys(
            event, ["event_id", "type", "time"], f"story.yaml.change_log[{idx}]", errors
        )


def validate_ready(data: dict[str, Any], errors: list[str]) -> None:
    """检查日程是否已就绪，包括时段、执行记录、变更和自检结果。

    :param data: 解析后的整份日程。
    :param errors: 追加校验错误的列表。
    """
    if data.get("status") != "ready":
        errors.append("story.yaml.status must be ready.")
    validate_segments(data.get("segments"), "story.yaml.segments", errors)
    validate_execution(data.get("execution"), errors)
    validate_change_log(data.get("change_log"), errors)

    self_check = as_object(data.get("self_check"), "story.yaml.self_check", errors)
    require_keys(
        self_check,
        ["maslow_result", "tpb_result", "issues"],
        "story.yaml.self_check",
        errors,
    )
    if self_check.get("maslow_result") not in {"pass", "revise"}:
        errors.append("story.yaml.self_check.maslow_result must be pass or revise.")
    if self_check.get("tpb_result") not in {"pass", "revise"}:
        errors.append("story.yaml.self_check.tpb_result must be pass or revise.")
    if not isinstance(self_check.get("issues"), list):
        errors.append("story.yaml.self_check.issues must be a list.")


def check_story(path: Path) -> list[str]:
    """读取并检查日程文件。

    :param path: 日程文件或含 ``story.yaml`` 的目录。
    :returns: 文件读取、格式和内容错误，校验通过时为空列表。
    """
    errors: list[str] = []
    if path.is_dir():
        path = path / "story.yaml"
    if not path.is_file():
        return [f"story file does not exist: {path}"]

    try:
        loaded = load_yaml(path)
    except Exception as exc:
        return [f"story file is not valid YAML: {exc}"]
    if loaded is None:
        return ["story.yaml is empty; fill it with the required daily Story fields."]

    data = as_object(loaded, "story.yaml", errors)
    require_keys(
        data,
        [
            "story_id",
            "date",
            "status",
            "segments",
            "self_check",
            "execution",
            "change_log",
        ],
        "story.yaml",
        errors,
    )
    validate_ready(data, errors)
    return errors


def recommendations(errors: list[str]) -> list[dict[str, str]]:
    """根据校验错误生成供智能体修订日程的建议。

    :param errors: 日程校验错误。
    :returns: 含字段、修复动作和字段含义的建议列表。
    """
    items: list[dict[str, str]] = []
    for error in errors:
        if "story.yaml is empty" in error:
            items.append(
                {
                    "field": "story.yaml",
                    "action": "write the complete daily Story YAML for this date",
                    "meaning": FIELD_MEANINGS["story.yaml"],
                }
            )
        elif "missing required key" in error:
            field = error.rsplit(": ", 1)[-1]
            items.append(
                {
                    "field": field,
                    "action": f"add `{field}`",
                    "meaning": FIELD_MEANINGS.get(field, "required story field"),
                }
            )
        elif ".start must equal previous segment end" in error:
            items.append(
                {
                    "field": "segments[].start",
                    "action": "make each segment start equal to the previous segment end",
                    "meaning": "segments form a continuous daily timeline",
                }
            )
        elif ".end must be later" in error:
            items.append(
                {
                    "field": "segments[].end",
                    "action": "set end later than start",
                    "meaning": "each segment needs positive duration",
                }
            )
        elif "HH:MM" in error:
            items.append(
                {
                    "field": "start/end",
                    "action": "write time as HH:MM, for example 09:00; use 24:00 only for day end",
                    "meaning": "24-hour local time",
                }
            )
        elif "proof must be a non-empty string" in error:
            items.append(
                {
                    "field": "tpb_reason.proof",
                    "action": "write one short proof sentence",
                    "meaning": FIELD_MEANINGS["proof"],
                }
            )
    return items


def resolve_check_path(args: argparse.Namespace) -> Path:
    """确定待检查的日程文件。

    :param args: 检查命令参数。指定日期时优先使用工作区中对应的日程。
    """
    if args.date:
        return story_path_for_date(args.date)
    return Path(args.story_file)


def command_init(args: argparse.Namespace) -> int:
    """在工作区内创建待填写的日程。

    :param args: 初始化参数，包含日期、目标文件和覆盖选项。
    :returns: 命令退出码，目标在工作区外时为 2。
    """
    root = agent_work_dir()
    story_file = args.story_file or f"state/daily_guidance/{args.date}/story.yaml"
    output_path = (root / story_file).resolve()
    if root not in output_path.parents and output_path != root:
        print(
            yaml.safe_dump(
                {"ok": False, "errors": [f"refusing outside workspace: {output_path}"]}
            )
        )
        return 2

    created = write_todo_file(output_path, force=args.force)
    emit(
        {
            "ok": True,
            "mode": "init",
            "story_file": output_path.relative_to(root).as_posix(),
            "created": created,
            "next": f"fill story.yaml, then run check --date {args.date}",
        }
    )
    return 0


def command_check(args: argparse.Namespace) -> int:
    """输出校验结果和逐字段修订建议。

    :param args: 指定日期或日程文件的检查参数。
    :returns: 校验成功返回 0，失败返回 1。
    """
    path = resolve_check_path(args)
    errors = check_story(path)
    emit(
        {
            "ok": not errors,
            "mode": "check",
            "story_file": str(path),
            "errors": errors,
            "recommend": recommendations(errors),
        }
    )
    return 0 if not errors else 1


def _load_ready_story(date: str, root: Path) -> tuple[dict[str, Any] | None, list[str]]:
    """Load and validate a story; return (story, errors). story is None on hard failure."""
    path = story_path_for_date(date, root)
    errors = check_story(path)
    if errors:
        return None, errors
    story = load_yaml(path)
    if not isinstance(story, dict):
        return None, ["story.yaml is not a mapping"]
    return story, []


def derive_execution(story: dict[str, Any], now_minutes: int | None) -> dict[str, Any]:
    """按仿真时钟推导执行进度，并保留已记录的实际时间线和待处理偏差。

    :param story: 当前日程。
    :param now_minutes: 自午夜起经过的分钟数。缺失时不推断已完成和当前时段。
    :returns: 用于展示的执行状态，不修改原日程。
    """
    segments = story.get("segments", [])
    if not isinstance(segments, list):
        segments = []
    completed: list[str] = []
    current_id: str | None = None
    if now_minutes is not None:
        for seg in segments:
            if not isinstance(seg, dict):
                continue
            sid = seg.get("id")
            end = hhmm_to_minutes(str(seg.get("end", "")))
            start = hhmm_to_minutes(str(seg.get("start", "")))
            if end is not None and now_minutes >= end:
                if isinstance(sid, str):
                    completed.append(sid)
            elif start is not None and start <= now_minutes < (end or start):
                if isinstance(sid, str) and current_id is None:
                    current_id = sid
    stored = story.get("execution", {})
    stored = stored if isinstance(stored, dict) else {}
    return {
        "current_segment_id": current_id,
        "completed_segments": completed,
        "actual_timeline": stored.get("actual_timeline", [])
        if isinstance(stored.get("actual_timeline"), list)
        else [],
        "pending_deviation": stored.get("pending_deviation"),
    }


def validate_plan_input(payload: Any) -> tuple[dict[str, Any] | None, list[str]]:
    """校验模型提交的计划内容，执行状态和变更记录由命令生成。

    :param payload: 解码后的 JSON，至少包含 ``story_id``、``date`` 和 ``segments``。
    :returns: 计划与错误列表，校验失败时计划为 ``None``。
    """
    errors: list[str] = []
    data = as_object(payload, "plan", errors)
    if errors:
        return None, errors
    require_keys(data, ["story_id", "date", "segments"], "plan", errors)
    if (
        not isinstance(data.get("story_id"), str)
        or not str(data.get("story_id")).strip()
    ):
        errors.append("plan.story_id must be a non-empty string.")
    if not isinstance(data.get("date"), str) or not str(data.get("date")).strip():
        errors.append("plan.date must be a non-empty string (YYYY-MM-DD).")
    validate_segments(data.get("segments"), "plan.segments", errors)
    if errors:
        return None, errors
    return data, []


def build_story_from_plan(plan: dict[str, Any]) -> dict[str, Any]:
    """为有效计划补齐初始执行状态、变更记录和自检字段。

    :param plan: 已通过输入校验的计划。
    :returns: 可写入 ``story.yaml`` 的完整日程。
    """
    default_self_check = {"maslow_result": "pass", "tpb_result": "pass", "issues": []}
    self_check = plan.get("self_check")
    if not isinstance(self_check, dict):
        self_check = default_self_check
    else:
        self_check = {**default_self_check, **self_check}
        if not isinstance(self_check.get("issues"), list):
            self_check["issues"] = []
    segments = plan["segments"]
    first_id = (
        segments[0].get("id") if segments and isinstance(segments[0], dict) else None
    )
    return {
        "story_id": plan["story_id"],
        "date": plan["date"],
        "status": "ready",
        "segments": segments,
        "self_check": self_check,
        "execution": {
            "current_segment_id": first_id,
            "completed_segments": [],
            "actual_timeline": [],
            "pending_deviation": None,
        },
        "change_log": [
            {
                "event_id": "story_0001",
                "type": "story_created",
                "time": f"{plan['date']}T00:00:00",
                "reason": "plan submitted via daily_guidance.py plan",
            }
        ],
    }


def command_plan(args: argparse.Namespace) -> int:
    """校验 JSON 计划并按仿真日期保存日程。校验失败时保留原文件。

    :param args: 包含计划 JSON 的命令参数。
    :returns: 命令退出码。计划是否有效以输出中的 ``ok`` 为准。
    """
    root = agent_work_dir()
    if validate_command_date(args, root, "plan") is None:
        return 1
    if not str(args.json or "").strip():
        emit(
            {
                "ok": False,
                "mode": "plan",
                "errors": ["--json is required and must be a JSON object"],
                "recommend": [
                    {
                        "field": "--json",
                        "action": "pass a single valid JSON object",
                        "meaning": "story content as JSON, not YAML",
                    }
                ],
            }
        )
        return 0
    try:
        payload = json.loads(args.json)
    except json.JSONDecodeError as exc:
        emit(
            {
                "ok": False,
                "mode": "plan",
                "errors": [f"--json is not valid JSON: {exc}"],
                "recommend": [
                    {
                        "field": "--json",
                        "action": "pass a single valid JSON object",
                        "meaning": "story content as JSON, not YAML",
                    }
                ],
            }
        )
        return 0

    plan, errors = validate_plan_input(payload)
    if plan is None:
        emit(
            {
                "ok": False,
                "mode": "plan",
                "errors": errors,
                "recommend": recommendations(errors),
            }
        )
        return 0

    plan = normalize_plan_to_sim_date(plan, args.date)
    story = build_story_from_plan(plan)
    # Defense in depth: the synthesized story must pass the full validator.
    tmp_errors: list[str] = []
    validate_ready(story, tmp_errors)
    if tmp_errors:
        emit(
            {
                "ok": False,
                "mode": "plan",
                "errors": tmp_errors,
                "recommend": recommendations(tmp_errors),
            }
        )
        return 0

    path = story_path_for_date(args.date, root)
    write_yaml(path, story)
    result = {
        "ok": True,
        "mode": "plan",
        "story_file": path.relative_to(root).as_posix(),
        "segments": len(story["segments"]),
        "next": "execution state is derived from the clock; use current/show to read it",
    }
    if args.corrected_date:
        result["corrected_date"] = args.corrected_date
    emit(result)
    return 0


def command_current(args: argparse.Namespace) -> int:
    """报告当前仿真时间所在的活动时段。

    :param args: 查询参数，日期按仿真时钟校正。
    :returns: 查询命令的退出码。
    """
    root = agent_work_dir()
    sim_time = validate_command_date(args, root, "current")
    if sim_time is None:
        return 1
    story, errors = _load_ready_story(args.date, root)
    if story is None:
        emit(
            {
                "ok": False,
                "mode": "current",
                "errors": errors,
                "recommend": recommendations(errors),
            }
        )
        return 1

    now_minutes = sim_time.hour * 60 + sim_time.minute
    now_hhmm = minutes_to_hhmm(now_minutes)
    seg = find_active_segment(story, now_minutes)
    if seg is None:
        emit(
            {
                "ok": False,
                "mode": "current",
                "time": now_hhmm,
                "gap": True,
                "reason": f"no segment covers {now_hhmm}",
                "recommend": "use deviate --type local_patch or rewrite_remaining_day",
            }
        )
        return 1

    maslow = (
        seg.get("maslow_reason", {})
        if isinstance(seg.get("maslow_reason"), dict)
        else {}
    )
    tpb = seg.get("tpb_reason", {}) if isinstance(seg.get("tpb_reason"), dict) else {}
    emit(
        {
            "ok": True,
            "mode": "current",
            "time": now_hhmm,
            "current_segment": {
                "id": seg.get("id"),
                "activity": seg.get("activity"),
                "location_policy": seg.get("location_policy"),
                "start": seg.get("start"),
                "end": seg.get("end"),
                "maslow_need": maslow.get("need"),
                "maslow_required": maslow.get("required"),
                "tpb_choice": tpb.get("choice"),
            },
            "next_transition": seg.get("end"),
        }
    )
    return 0


def command_record(args: argparse.Namespace) -> int:
    """把本步的实际活动追加到时间线，已完成时段仍由时钟推导。

    :param args: 包含实际活动描述的记录参数。
    :returns: 记录命令的退出码。
    """
    root = agent_work_dir()
    sim_time = validate_command_date(args, root, "record")
    if sim_time is None:
        return 1
    path = story_path_for_date(args.date, root)
    if not path.is_file():
        emit({"ok": False, "mode": "record", "reason": f"story file not found: {path}"})
        return 1
    story = load_yaml(path)
    if not isinstance(story, dict):
        emit({"ok": False, "mode": "record", "reason": "story.yaml is not a mapping"})
        return 1

    now_hhmm = minutes_to_hhmm(sim_time.hour * 60 + sim_time.minute)

    execution = story.setdefault("execution", {})
    if not isinstance(execution, dict):
        execution = {}
        story["execution"] = execution
    timeline = execution.setdefault("actual_timeline", [])
    if not isinstance(timeline, list):
        timeline = []
        execution["actual_timeline"] = timeline

    entry = {
        "time": now_hhmm,
        "activity": args.activity,
        "location": args.location,
    }
    if args.note:
        entry["note"] = args.note
    for existing in reversed(timeline):
        if not isinstance(existing, dict):
            continue
        if (
            str(existing.get("time") or "") == now_hhmm
            and str(existing.get("activity") or "") == args.activity
            and str(existing.get("location") or "") == args.location
        ):
            emit(
                {
                    "ok": True,
                    "mode": "record",
                    "entry": existing,
                    "timeline_size": len(timeline),
                    "duplicate": True,
                    "next": "activity already recorded for this simulation time",
                }
            )
            return 0
    timeline.append(entry)

    write_yaml(path, story)
    emit(
        {
            "ok": True,
            "mode": "record",
            "entry": entry,
            "timeline_size": len(timeline),
            "duplicate": False,
        }
    )
    return 0


def command_deviate(args: argparse.Namespace) -> int:
    """将计划偏差及处理方式记入变更日志。

    :param args: 包含偏差类型和说明的命令参数。
    :returns: 偏差登记命令的退出码。
    """
    root = agent_work_dir()
    sim_time = validate_command_date(args, root, "deviate")
    if sim_time is None:
        return 1
    if args.type not in DEVIATION_ACTIONS:
        emit(
            {
                "ok": False,
                "mode": "deviate",
                "reason": f"--type must be one of {sorted(DEVIATION_ACTIONS)}",
            }
        )
        return 1

    path = story_path_for_date(args.date, root)
    if not path.is_file():
        emit(
            {"ok": False, "mode": "deviate", "reason": f"story file not found: {path}"}
        )
        return 1
    story = load_yaml(path)
    if not isinstance(story, dict):
        emit({"ok": False, "mode": "deviate", "reason": "story.yaml is not a mapping"})
        return 1

    stamp = sim_time.isoformat()

    change_log = story.setdefault("change_log", [])
    if not isinstance(change_log, list):
        change_log = []
        story["change_log"] = change_log
    event = {
        "event_id": f"dev_{len(change_log) + 1:04d}",
        "type": args.type,
        "time": stamp,
        "reason": args.reason,
    }
    change_log.append(event)

    # rewrite_remaining_day: drop segments after the current one and flag for refill.
    if args.type == "rewrite_remaining_day":
        execution = (
            story.get("execution", {})
            if isinstance(story.get("execution"), dict)
            else {}
        )
        current_id = execution.get("current_segment_id")
        segments = story.get("segments", [])
        if current_id and isinstance(segments, list):
            kept = []
            for s in segments:
                kept.append(s)
                if isinstance(s, dict) and s.get("id") == current_id:
                    break
            story["segments"] = kept
        story["status"] = "partial"

    write_yaml(path, story)
    emit(
        {
            "ok": True,
            "mode": "deviate",
            "event": event,
            "action_required": DEVIATION_ACTIONS[args.type],
            "status": story.get("status", "ready"),
        }
    )
    return 0


def command_revise(args: argparse.Namespace) -> int:
    """保留已规划的前半部分，替换指定时段及其后的活动，并检查时间连续性。

    :param args: 包含修订起点和新时段 JSON 的命令参数。
    :returns: 命令退出码。修订是否生效以输出中的 ``ok`` 为准。
    """
    root = agent_work_dir()
    sim_time = validate_command_date(args, root, "revise")
    if sim_time is None:
        return 1
    if not str(args.json or "").strip():
        emit(
            {
                "ok": False,
                "mode": "revise",
                "errors": ["--json is required and must be a segment object or list"],
            }
        )
        return 0
    path = story_path_for_date(args.date, root)
    if not path.is_file():
        emit({"ok": False, "mode": "revise", "reason": f"story file not found: {path}"})
        return 1
    story = load_yaml(path)
    if not isinstance(story, dict):
        emit({"ok": False, "mode": "revise", "reason": "story.yaml is not a mapping"})
        return 1

    try:
        new_tail = json.loads(args.json)
    except json.JSONDecodeError as exc:
        emit(
            {
                "ok": False,
                "mode": "revise",
                "errors": [f"--json is not valid JSON: {exc}"],
            }
        )
        return 0
    if (
        isinstance(new_tail, dict)
        and isinstance(new_tail.get("segments"), list)
        and new_tail["segments"]
    ):
        new_tail = new_tail["segments"]
    single_patch = isinstance(new_tail, dict)
    if single_patch:
        new_tail = [new_tail]
    if not isinstance(new_tail, list) or not new_tail:
        emit(
            {
                "ok": False,
                "mode": "revise",
                "errors": [
                    "--json must be a segment object or a non-empty JSON list of segments"
                ],
            }
        )
        return 0

    segments = story.get("segments", [])
    if not isinstance(segments, list):
        segments = []
    seg_ids = [s.get("id") for s in segments if isinstance(s, dict)]
    inferred_from_missing = False
    if args.from_id not in seg_ids:
        inferred_from = infer_from_segment_id(segments, new_tail)
        if inferred_from is None:
            emit(
                {
                    "ok": False,
                    "mode": "revise",
                    "reason": f"--from segment '{args.from_id}' not found",
                    "known_segments": seg_ids,
                }
            )
            return 0
        args.from_id = inferred_from
        inferred_from_missing = True

    from_index = seg_ids.index(args.from_id)
    original_segment = segments[from_index]

    # A single segment object is treated as a local patch to --from. Preserve the
    # unchanged prefix/suffix of the original segment so a small edit remains a
    # continuous full-day story.
    if (
        single_patch
        and isinstance(original_segment, dict)
        and isinstance(new_tail[0], dict)
    ):
        replacement = new_tail[0]
        patched: list[Any] = []
        orig_start = str(original_segment.get("start", ""))
        orig_end = str(original_segment.get("end", ""))
        repl_start = str(replacement.get("start", ""))
        repl_end = str(replacement.get("end", ""))
        if orig_start and repl_start and orig_start != repl_start:
            prefix = dict(original_segment)
            prefix["id"] = f"{args.from_id}_before_patch"
            prefix["end"] = repl_start
            patched.append(prefix)
        patched.append(replacement)
        if orig_end and repl_end and repl_end != orig_end:
            suffix = dict(original_segment)
            suffix["id"] = f"{args.from_id}_after_patch"
            suffix["start"] = repl_end
            patched.append(suffix)
        new_tail = patched + segments[from_index + 1 :]
    elif inferred_from_missing and isinstance(original_segment, dict):
        replacement_start = hhmm_to_minutes(str(new_tail[0].get("start", "")))
        original_start = hhmm_to_minutes(str(original_segment.get("start", "")))
        if (
            replacement_start is not None
            and original_start is not None
            and original_start < replacement_start
        ):
            prefix = dict(original_segment)
            prefix["id"] = f"{args.from_id}_before_patch"
            prefix["end"] = str(new_tail[0].get("start"))
            new_tail = [prefix, *new_tail]

    # Keep head = everything BEFORE from_id; the new tail replaces from_id onward.
    head: list[Any] = []
    for s in segments:
        if isinstance(s, dict) and s.get("id") == args.from_id:
            break
        head.append(s)
    merged = head + new_tail

    # Revalidate the full timeline before committing.
    errors: list[str] = []
    validate_segments(merged, "story.yaml.segments", errors)
    if errors:
        emit(
            {
                "ok": False,
                "mode": "revise",
                "errors": errors,
                "recommend": recommendations(errors),
            }
        )
        return 0

    story["segments"] = merged

    # Record the revision in change_log.
    stamp = sim_time.isoformat()
    change_log = story.setdefault("change_log", [])
    if not isinstance(change_log, list):
        change_log = []
        story["change_log"] = change_log
    change_log.append(
        {
            "event_id": f"rev_{len(change_log) + 1:04d}",
            "type": "rewrite_remaining_day",
            "time": stamp,
            "reason": f"revised segments from '{args.from_id}' onward",
        }
    )
    story["status"] = "ready"

    write_yaml(path, story)
    emit(
        {
            "ok": True,
            "mode": "revise",
            "from": args.from_id,
            "kept_head": len(head),
            "new_tail": len(new_tail),
            "total_segments": len(merged),
        }
    )
    return 0


def command_show(args: argparse.Namespace) -> int:
    """按仿真时钟计算当前进度，输出日程摘要。

    :param args: 要查看的日程参数。
    :returns: 查看命令的退出码。
    """
    root = agent_work_dir()
    sim_time = validate_command_date(args, root, "show")
    if sim_time is None:
        return 1
    path = story_path_for_date(args.date, root)
    if not path.is_file():
        emit({"ok": False, "mode": "show", "reason": f"story file not found: {path}"})
        return 1
    story = load_yaml(path)
    if not isinstance(story, dict):
        emit({"ok": False, "mode": "show", "reason": "story.yaml is not a mapping"})
        return 1

    now_minutes = sim_time.hour * 60 + sim_time.minute
    now_hhmm = minutes_to_hhmm(now_minutes)

    derived = derive_execution(story, now_minutes)
    segments = story.get("segments", [])
    change_log = story.get("change_log", [])
    snapshot = {
        "ok": True,
        "mode": "show",
        "story_id": story.get("story_id"),
        "status": story.get("status"),
        "current_time": now_hhmm,
        "active_segment": derived["current_segment_id"],
        "completed_count": len(derived["completed_segments"]),
        "total_segments": len(segments) if isinstance(segments, list) else 0,
        "actual_timeline_size": len(derived["actual_timeline"]),
        "change_log_size": len(change_log) if isinstance(change_log, list) else 0,
    }
    if args.format == "full":
        snapshot["segments"] = segments
        snapshot["completed_segments"] = derived["completed_segments"]
        snapshot["actual_timeline"] = derived["actual_timeline"]
        snapshot["change_log"] = change_log
    emit(snapshot)
    return 0


def _build_hook_result(root: Path, payload: dict[str, Any]) -> dict[str, Any] | None:
    """Build the pre_step hook result dict for the current sim time.

    Shared by the CLI ``command_hook_init`` and the native ``pre_step`` function
    hook. Returns None when no simulation time is available.

    :param root: Agent workspace root.
    :param payload: Lifecycle payload (``time``, ``agent_id``, ...).
    :returns: The result dict, or None when sim time is missing."""
    raw_time = payload.get("time")
    if isinstance(raw_time, str) and raw_time.strip():
        current_time = parse_hook_time(raw_time)
    else:
        sim_time = require_sim_time(root, "hook")
        if sim_time is None:
            return None
        current_time = sim_time
    date = current_time.date().isoformat()
    path = story_path_for_date(date, root)
    created = False
    if not path.exists():
        story = default_story_for_date(date, int(payload.get("agent_id") or 0))
        write_yaml(path, story)
        created = True
    errors = check_story(path)
    result: dict[str, Any] = {
        "ok": not errors,
        "skill": "daily-guidance",
        "story_file": path.relative_to(root).as_posix(),
        "date": date,
        "created": created,
    }
    if errors:
        result["errors"] = errors
        result["recommend"] = recommendations(errors)
        result["next"] = (
            f"submit a full-day story: execute daily_guidance.py plan --date {date} "
            "--json '<JSON object with story_id, date, segments>'. "
            "Pass JSON, not YAML. Do NOT include execution/change_log — the CLI derives them."
        )
        return result
    story = load_yaml(path)
    now_minutes = current_time.hour * 60 + current_time.minute
    seg = find_active_segment(story, now_minutes) if isinstance(story, dict) else None
    result["current_time"] = minutes_to_hhmm(now_minutes)
    if seg is None:
        result["active_segment"] = None
        result["note"] = (
            "no segment covers the current time; use deviate --type local_patch "
            "or revise to fill the gap"
        )
    else:
        maslow = (
            seg.get("maslow_reason", {})
            if isinstance(seg.get("maslow_reason"), dict)
            else {}
        )
        tpb = (
            seg.get("tpb_reason", {}) if isinstance(seg.get("tpb_reason"), dict) else {}
        )
        result["active_segment"] = {
            "id": seg.get("id"),
            "activity": seg.get("activity"),
            "location_policy": seg.get("location_policy"),
            "start": seg.get("start"),
            "end": seg.get("end"),
            "maslow_need": maslow.get("need"),
            "tpb_choice": tpb.get("choice"),
        }
        result["guidance"] = (
            f"Your intended activity now is '{seg.get('activity')}' "
            f"at location policy '{seg.get('location_policy')}'. "
            "Act consistently with this when moving and when answering questionnaires."
        )
    return result


def command_hook_init(args: argparse.Namespace) -> int:
    """从生命周期钩子参数生成当前时段的提示。

    :param args: 含 ``args_json`` 的钩子参数。
    :returns: 输出成功返回 0，缺少仿真时间时返回 1。
    """
    payload: dict[str, Any] = {}
    if args.args_json:
        loaded = json.loads(args.args_json)
        if isinstance(loaded, dict):
            payload = loaded
    result = _build_hook_result(agent_work_dir(), payload)
    if result is None:
        return 1
    emit(result)
    return 0


async def pre_step() -> str:
    """在仿真步开始前，通过进程内钩子读取工作区和当前时间。

    :returns: YAML 格式的日程提示，缺少仿真时间时包含错误说明。
    """
    from agentsociety2.agent.base.skill_hook_context import get_hook_context

    ctx = get_hook_context()
    result = _build_hook_result(ctx.workspace_root, ctx.payload)
    if result is None:
        return yaml.safe_dump(
            {"ok": False, "skill": "daily-guidance", "error": "no simulation time"},
            allow_unicode=True,
            sort_keys=False,
        )
    return yaml.safe_dump(result, allow_unicode=True, sort_keys=False)


def build_parser(*, include_hook_args: bool = False) -> argparse.ArgumentParser:
    """构建日程命令解析器。

    :param include_hook_args: 是否接受生命周期钩子专用的 ``--args-json``。
    :returns: 注册了日程子命令的参数解析器。
    """
    parser = argparse.ArgumentParser(
        description="Daily guidance story CLI. The agent passes content as JSON; "
        "the CLI owns YAML serialization and derives execution state from the clock."
    )
    subparsers = parser.add_subparsers(dest="cmd")

    init_parser = subparsers.add_parser("init", help="Create an empty TODO story.yaml.")
    init_parser.add_argument("--agent-id", type=int, default=0)
    init_parser.add_argument("--date", required=True)
    init_parser.add_argument("--story-file", default="")
    init_parser.add_argument("--force", action="store_true")

    plan_parser = subparsers.add_parser(
        "plan",
        help="Submit the full day's story as JSON; CLI validates and writes YAML.",
    )
    plan_parser.add_argument(
        "--date",
        default="",
        help="Compatibility field; simulation clock date is authoritative.",
    )
    plan_parser.add_argument(
        "--json",
        required=True,
        nargs="?",
        help="The story content as a JSON object: {story_id, date, segments, [self_check]}.",
    )

    check_parser = subparsers.add_parser(
        "check", help="Validate an existing story.yaml."
    )
    check_parser.add_argument(
        "story_file", nargs="?", default="state/daily_guidance/story.yaml"
    )
    check_parser.add_argument(
        "--date", default="", help="Check state/daily_guidance/YYYY-MM-DD/story.yaml."
    )

    current_parser = subparsers.add_parser(
        "current", help="Report the segment covering the current simulation time."
    )
    current_parser.add_argument(
        "--date",
        default="",
        help="Compatibility field; simulation clock date is authoritative.",
    )

    show_parser = subparsers.add_parser(
        "show", help="Compact snapshot of story state (execution derived from clock)."
    )
    show_parser.add_argument(
        "--date",
        default="",
        help="Compatibility field; simulation clock date is authoritative.",
    )
    show_parser.add_argument("--format", choices=["summary", "full"], default="summary")

    record_parser = subparsers.add_parser(
        "record",
        help="Append the real activity performed this step to actual_timeline.",
    )
    record_parser.add_argument(
        "--date",
        default="",
        help="Compatibility field; simulation clock date is authoritative.",
    )
    record_parser.add_argument("--activity", required=True)
    record_parser.add_argument("--location", required=True)
    record_parser.add_argument("--note", default="")

    deviate_parser = subparsers.add_parser(
        "deviate", help="Record a deviation in change_log."
    )
    deviate_parser.add_argument(
        "--date",
        default="",
        help="Compatibility field; simulation clock date is authoritative.",
    )
    deviate_parser.add_argument(
        "--type", required=True, choices=sorted(DEVIATION_ACTIONS)
    )
    deviate_parser.add_argument("--reason", required=True)

    revise_parser = subparsers.add_parser(
        "revise", help="Replace segments from a given id onward with new JSON segments."
    )
    revise_parser.add_argument(
        "--date",
        default="",
        help="Compatibility field; simulation clock date is authoritative.",
    )
    revise_parser.add_argument("--from", dest="from_id", required=True)
    revise_parser.add_argument(
        "--json",
        required=True,
        nargs="?",
        help="JSON list of replacement tail segments.",
    )

    if include_hook_args:
        parser.add_argument(
            "--args-json", default="", help="Lifecycle hook payload JSON."
        )
    return parser


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    """区分生命周期钩子调用和普通日程命令，解析相应参数。

    :param argv: 不含脚本名的参数，省略时读取进程命令行。
    :returns: 解析后的命令参数。
    """
    raw_argv = list(argv if argv is not None else sys.argv[1:])
    if not raw_argv or is_lifecycle_hook_argv(raw_argv):
        return build_parser(include_hook_args=True).parse_args(raw_argv)
    return build_parser().parse_args(normalize_argv(raw_argv))


def is_lifecycle_hook_argv(argv: list[str]) -> bool:
    """判断参数是否恰好符合钩子协议。

    :param argv: 不含脚本名的参数。钩子只传 ``--args-json`` 和一个值。
    """
    return len(argv) == 2 and argv[0] == "--args-json"


def normalize_argv(argv: list[str]) -> list[str]:
    """展开智能体常用的命令简写，保留钩子的原始参数。

    :param argv: 不含脚本名的原始参数。
    :returns: 供日程命令解析器使用的参数列表。
    """
    if not argv:
        return argv
    if is_lifecycle_hook_argv(argv):
        return argv
    argv = ["--json" if item == "--args-json" else item for item in argv]
    argv = [
        item
        for item in argv
        if item.strip().lower() not in {"daily_guidance", "daily-guidance"}
    ]
    if argv and DATE_RE.match(argv[0]):
        argv = ["--date", argv[0], *argv[1:]]
    argv = coalesce_option_value_argv(argv, "--note")
    argv = drop_redundant_positional_date(argv)
    argv = coalesce_json_argv(argv)
    if not argv:
        return argv
    command = argv[0] if argv[0] in COMMAND_NAMES else ""
    if not command:
        command = next((item for item in argv if item in COMMAND_NAMES), "")
    cleaned = [item for item in argv if item not in COMMAND_NAMES]
    if command:
        return [command, *cleaned]
    if "--from" in cleaned and "--json" in cleaned:
        return ["revise", *cleaned]
    if "--json" in cleaned:
        return ["plan", *cleaned]
    if "--activity" in cleaned and "--location" in cleaned:
        return ["record", *cleaned]
    if "--type" in cleaned and "--reason" in cleaned:
        return ["deviate", *cleaned]
    if "--format" in cleaned:
        return ["show", *cleaned]
    if "--date" in cleaned:
        return ["current", *cleaned]
    if cleaned[0].startswith("-"):
        return argv
    return cleaned


def coalesce_option_value_argv(argv: list[str], option: str) -> list[str]:
    """把一个选项后被拆开的自由文本合并到下一个选项之前。

    :param argv: 已规范化别名的参数列表。
    :param option: 接受自由文本的选项名。
    :returns: 合并文本后的参数列表。
    """
    if option not in argv:
        return argv
    index = argv.index(option)
    if index >= len(argv) - 2:
        return argv
    result = argv[: index + 1]
    value_parts: list[str] = []
    cursor = index + 1
    while cursor < len(argv) and not argv[cursor].startswith("--"):
        value_parts.append(argv[cursor])
        cursor += 1
    if not value_parts:
        return argv
    result.append(" ".join(value_parts))
    result.extend(argv[cursor:])
    return result


def coalesce_json_argv(argv: list[str]) -> list[str]:
    """合并 ``--json`` 后被拆开的片段，直到能解析出完整 JSON。

    :param argv: 已规范化别名的参数列表。
    :returns: 合并后的参数，找不到完整 JSON 时合并选项后的所有片段。
    """
    if "--json" not in argv:
        return argv
    json_index = argv.index("--json")
    if json_index >= len(argv) - 2:
        return argv
    prefix = argv[: json_index + 1]
    fragments = argv[json_index + 1 :]
    for end in range(1, len(fragments) + 1):
        candidate = " ".join(fragments[:end])
        try:
            json.loads(candidate)
        except Exception:
            continue
        return [*prefix, candidate, *fragments[end:]]
    return [*prefix, " ".join(fragments)]


def drop_redundant_positional_date(argv: list[str]) -> list[str]:
    """仅当末尾位置参数与 ``--date`` 的值相同时去掉重复日期。

    :param argv: 已规范化别名的参数列表。
    :returns: 去重后的参数列表。
    """
    date_index = argv.index("--date") if "--date" in argv else -1
    if (
        date_index >= 0
        and len(argv) > date_index + 2
        and DATE_RE.match(argv[-1])
        and argv[-1] == argv[date_index + 1]
    ):
        return argv[:-1]
    return argv


def dispatch(args: argparse.Namespace) -> int:
    """执行所选的日程子命令，未指定子命令时进入钩子处理流程。

    :param args: 解析后的命令参数。
    :returns: 所执行命令的退出码。
    """
    if args.cmd == "init":
        return command_init(args)
    if args.cmd == "plan":
        return command_plan(args)
    if args.cmd == "check":
        return command_check(args)
    if args.cmd == "current":
        return command_current(args)
    if args.cmd == "show":
        return command_show(args)
    if args.cmd == "record":
        return command_record(args)
    if args.cmd == "deviate":
        return command_deviate(args)
    if args.cmd == "revise":
        return command_revise(args)
    return command_hook_init(args)


def entrypoint(argv: list[str], ctx: Any) -> str:
    """在当前进程内执行技能，按调用隔离工作区和输出缓冲区。

    :param argv: 不含脚本名的命令参数。
    :param ctx: 提供 ``workspace_root`` 的技能运行上下文。
    :returns: 命令输出的 YAML 文本。
    """
    workspace_root = Path(str(ctx.workspace_root)).resolve()
    ws_token = _WORKSPACE_ROOT.set(workspace_root)
    buf_token = _EMIT_BUFFER.set([])
    try:
        args = parse_args(list(argv))
        dispatch(args)
        return "".join(_EMIT_BUFFER.get() or [])
    except SystemExit:
        return "".join(_EMIT_BUFFER.get() or [])
    except Exception:
        return yaml.safe_dump(
            {"ok": False, "error": traceback.format_exc()}, allow_unicode=True
        )
    finally:
        _EMIT_BUFFER.reset(buf_token)
        _WORKSPACE_ROOT.reset(ws_token)


def main() -> int:
    """解析进程命令行，返回日程命令的退出码。"""
    return dispatch(parse_args())


if __name__ == "__main__":
    raise SystemExit(main())
