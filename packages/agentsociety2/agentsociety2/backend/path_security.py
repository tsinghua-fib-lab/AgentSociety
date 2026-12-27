from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import zipfile
from pathlib import Path

from fastapi import HTTPException

_SAFE_SEGMENT_RE = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9_-]*$")
# Allow normal segments and single-dot hidden names (e.g. `.agentsociety`).
# Reject `.` / `..` and any segment that is only dots.
_SAFE_PATH_PART_RE = re.compile(
    r"^(?:[A-Za-z0-9_]|[.][A-Za-z0-9_])(?:[A-Za-z0-9_-]|[.][A-Za-z0-9_-])*$"
)
_ARTIFACT_NAME_RE = re.compile(
    r"^(?:[a-zA-Z0-9][a-zA-Z0-9_.-]*\.md|questionnaire_step_[0-9]+_[0-9]{8}_[0-9]{6}\.json)$"
)


def _configured_workspace_root() -> str:
    workspace_path = os.getenv("WORKSPACE_PATH", "").strip()
    if not workspace_path or "\0" in workspace_path:
        raise HTTPException(status_code=500, detail="WORKSPACE_PATH is not configured")
    return os.path.realpath(os.path.expanduser(workspace_path))


def resolve_workspace_root(workspace_path: str) -> Path:
    """核对请求路径与服务配置的工作区，解析用户目录和符号链接。

    :param workspace_path: 工作区根目录。
    :returns: 已存在的工作区绝对路径。
    :raises HTTPException: 工作区未配置、路径无效、越界或目录不存在。
    """
    requested = workspace_path.strip()
    if not requested or "\0" in requested:
        raise HTTPException(status_code=400, detail="Invalid workspace_path")
    allowed_root = _configured_workspace_root()
    requested_root = os.path.realpath(os.path.expanduser(requested))
    if requested_root != allowed_root:
        raise HTTPException(status_code=403, detail="Workspace path is not allowed")
    if not os.path.isdir(allowed_root):
        raise HTTPException(
            status_code=404, detail=f"Workspace not found: {workspace_path}"
        )
    return Path(allowed_root)


def require_safe_segment(value: str, *, field: str) -> str:
    """校验单个路径段，拒绝不符合命名规则的标识。

    :param value: 待校验的单个路径段。
    :param field: 用于错误提示的字段名。
    :returns: 通过校验的原始值。
    """
    if not _SAFE_SEGMENT_RE.fullmatch(value):
        raise HTTPException(status_code=400, detail=f"Invalid {field}: {value}")
    return value


def _ensure_under(
    base: Path | str,
    candidate: Path | str,
    *,
    detail: str = "Path escapes allowed directory",
) -> Path:
    """Resolve ``candidate``, require it stays under ``base``, and rebuild it.

    Each remaining path segment must match ``_SAFE_PATH_PART_RE`` so the
    returned path is reconstructed from allowlisted tokens, not the raw input.
    """
    base_resolved = Path(os.path.realpath(os.fspath(base)))
    target_resolved = Path(os.path.realpath(os.fspath(candidate)))
    if not target_resolved.is_relative_to(base_resolved):
        raise HTTPException(status_code=400, detail=detail)

    safe = base_resolved
    for part in target_resolved.relative_to(base_resolved).parts:
        if not _SAFE_PATH_PART_RE.fullmatch(part):
            raise HTTPException(status_code=400, detail=detail)
        safe = safe / part
    return safe


def resolve_under_root(root: Path, *parts: str) -> Path:
    """拼接路径分量并检查解析后的目标是否仍在根目录内。

    :param root: 允许访问的根目录。
    :param parts: 按顺序连接的路径分量。
    :returns: 经逐段校验的绝对路径，目标可以尚未创建。
    """
    for part in parts:
        if "\0" in part:
            raise HTTPException(status_code=400, detail="Invalid path component")
    base = Path(os.path.realpath(os.fspath(root)))
    return _ensure_under(
        base,
        Path(os.path.join(os.fspath(base), *parts)),
        detail="Path escapes workspace root",
    )


def resolve_workspace_relative(root: Path, relative: str) -> Path:
    """解析工作区内的路径并检查目录边界。

    :param root: 允许访问的根目录。
    :param relative: 相对于根目录的路径。
    :returns: 工作区内的绝对路径。
    """
    return resolve_under_root(root, relative)


def resolve_experiment_dir(
    workspace_path: str,
    hypothesis_id: str,
    experiment_id: str,
) -> Path:
    """根据假设和实验标识定位实验目录。

    :param workspace_path: 工作区根目录。
    :param hypothesis_id: 研究假设标识。
    :param experiment_id: 实验标识。
    :returns: 通过边界校验的实验路径，不检查目录是否存在。
    """
    root = resolve_workspace_root(workspace_path)
    require_safe_segment(hypothesis_id, field="hypothesis_id")
    require_safe_segment(experiment_id, field="experiment_id")
    return resolve_under_root(
        root,
        f"hypothesis_{hypothesis_id}",
        f"experiment_{experiment_id}",
    )


def resolve_experiment_db(
    workspace_path: str,
    hypothesis_id: str,
    experiment_id: str,
) -> Path:
    """查找实验运行目录中的 SQLite 数据库。

    :param workspace_path: 工作区根目录。
    :param hypothesis_id: 研究假设标识。
    :param experiment_id: 实验标识。
    :returns: 数据库文件路径。
    :raises HTTPException: 路径无效或数据库不存在。
    """
    db_path = resolve_under_root(
        resolve_experiment_dir(workspace_path, hypothesis_id, experiment_id),
        "run",
        "sqlite.db",
    )
    if not db_path.is_file():
        raise HTTPException(status_code=404, detail=f"Database not found: {db_path}")
    return db_path


def resolve_experiment_replay_dir(
    workspace_path: str,
    hypothesis_id: str,
    experiment_id: str,
) -> Path:
    """查找实验回放并确认目录中包含模式文件。

    :param workspace_path: 工作区根目录。
    :param hypothesis_id: 研究假设标识。
    :param experiment_id: 实验标识。
    :returns: 含有 ``_schema.json`` 的回放目录。
    """
    replay_dir = resolve_under_root(
        resolve_experiment_dir(workspace_path, hypothesis_id, experiment_id),
        "run",
        "replay",
    )
    if not replay_dir.is_dir():
        raise HTTPException(
            status_code=404, detail=f"Replay directory not found: {replay_dir}"
        )
    schema_path = replay_dir / "_schema.json"
    if not schema_path.is_file():
        raise HTTPException(
            status_code=404, detail=f"Replay schema not found: {schema_path}"
        )
    return replay_dir


def _unlinked_path(root: Path, *parts: str) -> Path:
    target = resolve_under_root(root, *parts)
    if target != root.joinpath(*parts):
        raise HTTPException(400, "Replication path must not contain symbolic links")
    return target


def _find_batch_directory(parent: Path, batch_name: str) -> Path:
    if parent.is_dir():
        # 批次名由研究者指定，允许空格、中文和标点，直接匹配真实目录项。
        with os.scandir(parent) as entries:
            for entry in entries:
                if entry.name == batch_name:
                    if entry.is_symlink():
                        raise HTTPException(400, "Batch must not be a symbolic link")
                    if entry.is_dir(follow_symlinks=False):
                        return Path(entry.path)
                    break
    raise HTTPException(404, "Replication batch not found")


def resolve_replication_replay_dir(
    workspace_path: str,
    hypothesis_id: str,
    experiment_id: str,
    batch_name: str,
    seed: int,
    attempt: str,
) -> Path:
    """定位实验批次内某个已登记种子的指定尝试。

    :param workspace_path: 服务配置的研究工作区根目录。
    :param hypothesis_id: 工作区中的假设编号。
    :param experiment_id: 假设下的实验编号。
    :param batch_name: 实验目录下 ``batches/`` 的直接子目录名。
    :param seed: 登记计划中的 uint32 种子。
    :param attempt: 尝试目录名，例如 ``attempt-2``。
    :returns: 含有 ``_schema.json`` 的真实回放目录。
    :raises HTTPException: 路径越界、计划损坏，或该种子、尝试或回放文件不存在。
    """
    root = resolve_workspace_root(workspace_path)
    require_safe_segment(hypothesis_id, field="hypothesis_id")
    require_safe_segment(experiment_id, field="experiment_id")
    if not 0 <= seed < 2**32 or not re.fullmatch(r"attempt-[1-9][0-9]*", attempt):
        raise HTTPException(400, "Invalid seed or attempt")
    batches = _unlinked_path(
        root,
        f"hypothesis_{hypothesis_id}",
        f"experiment_{experiment_id}",
        "batches",
    )
    batch = _find_batch_directory(batches, batch_name)
    plan_file = _unlinked_path(batch, "plan.json")
    digest_file = _unlinked_path(batch, "plan.sha256")
    if not (plan_file.is_file() and digest_file.is_file()):
        raise HTTPException(404, "Replication plan not found")
    try:
        payload = plan_file.read_bytes()
        if (
            hashlib.sha256(payload).hexdigest()
            != digest_file.read_text("ascii").strip()
        ):
            raise ValueError("Plan digest mismatch")
        plan = json.loads(payload)
        if not isinstance(plan, dict) or plan.get("schema_version") != 1:
            raise ValueError("Unsupported plan")
        seeds = plan.get("seeds")
        if not isinstance(seeds, list):
            raise ValueError("Invalid plan seeds")
    except (OSError, ValueError) as exc:
        raise HTTPException(400, "Invalid replication plan") from exc
    if seed not in seeds:
        raise HTTPException(404, "Seed is not registered in this batch")

    run_dir = _unlinked_path(batch, "runs", str(seed), attempt)
    replay_dir = _unlinked_path(run_dir, "replay")
    schema = _unlinked_path(replay_dir, "_schema.json")
    if not (replay_dir.is_dir() and schema.is_file()):
        raise HTTPException(404, "Replay not found for this attempt")
    # DuckDB 按文件模式打开分片，只允许本次尝试目录中的常规文件。
    with os.scandir(replay_dir) as entries:
        if any(
            entry.name.endswith(".jsonl") and not entry.is_file(follow_symlinks=False)
            for entry in entries
        ):
            raise HTTPException(400, "Replay shards must be regular files")
    return replay_dir


def resolve_artifact_path(
    workspace_path: str,
    hypothesis_id: str,
    experiment_id: str,
    artifact_name: str,
) -> Path:
    """定位实验产物，仅接受允许的文件名格式。

    :param workspace_path: 工作区根目录。
    :param hypothesis_id: 研究假设标识。
    :param experiment_id: 实验标识。
    :param artifact_name: 报告或问卷结果的文件名。
    :returns: 产物目录中的目标路径。
    """
    if "/" in artifact_name or "\\" in artifact_name or artifact_name in {".", ".."}:
        raise HTTPException(status_code=400, detail="Invalid artifact name")
    if not _ARTIFACT_NAME_RE.fullmatch(artifact_name):
        raise HTTPException(status_code=400, detail="Invalid artifact name")
    return resolve_under_root(
        resolve_experiment_dir(workspace_path, hypothesis_id, experiment_id),
        "run",
        "artifacts",
        artifact_name,
    )


def require_safe_skill_name(name: str) -> str:
    """校验技能目录名。

    :param name: 拟用作目录名的技能名称。
    :returns: 通过校验的技能名称。
    :raises HTTPException: 名称为空或包含不允许的字符。
    """
    if not _SAFE_SEGMENT_RE.fullmatch(name):
        raise HTTPException(status_code=400, detail="Invalid skill name")
    return name


def resolve_existing_directory(path_str: str) -> Path:
    """确认指定目录存在且位于配置的工作区内。

    :param path_str: 用户提供的文件或目录路径。
    :returns: 已解析的目录路径。
    """
    target = resolve_path_under_directory(
        resolve_workspace_root(os.getenv("WORKSPACE_PATH", "")), path_str
    )
    if not target.is_dir():
        raise HTTPException(status_code=400, detail=f"Directory not found: {path_str}")
    return target


def custom_skills_root(workspace_path: str) -> Path:
    """定位工作区的自定义技能根目录。

    :param workspace_path: 工作区根目录。
    :returns: 工作区下的 ``custom/skills`` 路径。
    """
    return resolve_under_root(
        resolve_workspace_root(workspace_path), "custom", "skills"
    )


def skill_install_dir(workspace_path: str, skill_name: str) -> Path:
    """确定安装目录，拒绝经符号链接重定向的目标。

    :param workspace_path: 工作区根目录。
    :param skill_name: 技能名称。
    :returns: 允许写入的技能目录路径。
    """
    root = custom_skills_root(workspace_path)
    name = require_safe_skill_name(skill_name)
    target = resolve_under_root(root, name)
    if target != root / name:
        raise HTTPException(400, "Skill destination must not be a symbolic link")
    return target


def resolve_skill_relative(skill_dir: Path, relative: str) -> Path:
    """在技能目录内解析文件路径。

    :param skill_dir: 已验证的技能根目录。
    :param relative: 相对于根目录的路径。
    :returns: 经边界检查的绝对路径。
    """
    return resolve_workspace_relative(skill_dir, relative)


def resolve_path_under_directory(root: Path, path_str: str) -> Path:
    """展开用户目录并校验真实路径归属。

    :param root: 允许访问的根目录。
    :param path_str: 用户提供的文件或目录路径。
    :returns: 指定根目录内的绝对路径。
    """
    if not path_str or "\0" in path_str:
        raise HTTPException(status_code=400, detail="Invalid path")
    return _ensure_under(
        root,
        Path(os.path.expanduser(path_str.strip())),
        detail="Path escapes allowed directory",
    )


def require_disjoint_copy_paths(source: Path, destination: Path) -> None:
    """检查复制操作的源与目标是否相互独立。

    :param source: 待复制的文件或目录。
    :param destination: 复制目标。
    :raises HTTPException: 两者指向同一路径或一方包含另一方。
    """
    source_path = Path(os.path.realpath(source))
    destination_path = Path(os.path.realpath(destination))
    if source_path.is_relative_to(destination_path) or destination_path.is_relative_to(
        source_path
    ):
        raise HTTPException(status_code=400, detail="Source and destination overlap")


MAX_ZIP_ENTRIES = 2000
MAX_ZIP_UNCOMPRESSED_BYTES = 128 * 1024 * 1024


def extract_zip_under(dest_dir: Path, zf: zipfile.ZipFile) -> None:
    """把 zip 解压到 ``dest_dir``，并限制条目数与解压总量。

    :param dest_dir: 解压目标目录。
    :param zf: 已打开的 zip 文件。
    :raises HTTPException: 条目数或解压总量超过上限时抛出。
    """
    dest_root = Path(os.path.realpath(os.fspath(dest_dir)))
    dest_root.mkdir(parents=True, exist_ok=True)
    infos = zf.infolist()
    if len(infos) > MAX_ZIP_ENTRIES:
        raise HTTPException(
            status_code=413,
            detail=f"Zip contains too many entries (>{MAX_ZIP_ENTRIES})",
        )
    total_uncompressed = sum(max(0, info.file_size) for info in infos)
    if total_uncompressed > MAX_ZIP_UNCOMPRESSED_BYTES:
        raise HTTPException(
            status_code=413,
            detail=(
                "Zip uncompressed size exceeds the "
                f"{MAX_ZIP_UNCOMPRESSED_BYTES}-byte limit"
            ),
        )
    for member in infos:
        target = resolve_under_root(dest_root, member.filename)
        if member.is_dir():
            target.mkdir(parents=True, exist_ok=True)
            continue
        target.parent.mkdir(parents=True, exist_ok=True)
        with zf.open(member, "r") as source, target.open("wb") as destination:
            shutil.copyfileobj(source, destination)
