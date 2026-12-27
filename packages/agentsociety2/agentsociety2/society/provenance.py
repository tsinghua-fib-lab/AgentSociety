"""运行 provenance 清单。

一次仿真是否可复现，取决于运行时的代码、配置、依赖与模型信息是否能被
重建。本模块在实验启动时写一份 ``run_manifest.json`` ，记录种子、配置与
steps 的内容哈希、代码版本、依赖锁哈希以及 LLM 配置（不含密钥）。resume
时不会覆盖原始清单，而是把漂移后的清单写到 ``run_manifest.resume.json`` 。
"""

from __future__ import annotations

import hashlib
import json
import os
import platform
import random
import subprocess
import sys
from datetime import UTC, datetime
from importlib.metadata import PackageNotFoundError, version
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Any
from urllib.parse import urlsplit

from agentsociety2.storage.workspace_state import atomic_write_text

MANIFEST_SCHEMA_VERSION = 1


def sha256_file(path: Path) -> str:
    """计算文件内容的 SHA-256。

    :param path: 待哈希文件路径。
    :returns: 十六进制摘要。
    """
    digest = hashlib.sha256()
    with Path(path).open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def configuration_sha256(config_hash: str, steps_hash: str) -> str:
    """计算同一配置与步骤组合共用的指纹。

    :param config_hash: 初始化配置文件的 SHA-256。
    :param steps_hash: 步骤文件的 SHA-256。
    :returns: 两个二进制摘要按配置、步骤顺序拼接后的 SHA-256。
    """
    return hashlib.sha256(
        bytes.fromhex(config_hash) + bytes.fromhex(steps_hash)
    ).hexdigest()


def _find_repo_root(start: Path) -> Path | None:
    """向上查找包含 ``.git`` 的仓库根目录。

    :param start: 起始路径。
    :returns: 仓库根目录；不在 git 仓库内时返回 ``None`` 。
    """
    current = Path(start).resolve()
    for candidate in (current, *current.parents):
        if (candidate / ".git").exists():
            return candidate
    return None


def _run_git(repo: Path, *args: str) -> str | None:
    """执行只读 git 命令。

    :param repo: 仓库根目录。
    :param args: git 子命令与参数。
    :returns: 去掉首尾空白的标准输出；失败时返回 ``None`` 。
    """
    try:
        result = subprocess.run(
            ["git", *args],
            cwd=repo,
            capture_output=True,
            text=True,
            timeout=10,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    if result.returncode != 0:
        return None
    return result.stdout.strip()


def collect_git_provenance(start: Path) -> dict[str, Any]:
    """收集代码版本信息。

    :param start: 用于定位仓库的起始路径。
    :returns: ``commit`` / ``dirty`` / ``root`` 字段。
    """
    repo = _find_repo_root(start)
    if repo is None:
        return {"commit": None, "dirty": None, "root": None}
    status = _run_git(repo, "status", "--porcelain")
    return {
        "commit": _run_git(repo, "rev-parse", "HEAD"),
        "dirty": None if status is None else bool(status),
        "root": str(repo),
    }


def collect_sampling_temperatures() -> dict[str, float]:
    """收集批次计划和运行清单中用于核对的请求温度。

    :returns: 角色名到温度的映射，包括 Coder 继承的温度。未指定温度的角色省略，显式零值保留。"""
    from agentsociety2.config.config import get_llm_sampling_params

    temperatures = {}
    for role in ("default", "coder"):
        params = get_llm_sampling_params(role)
        if "temperature" in params:
            temperatures[role] = params["temperature"]
    return temperatures


def _public_origin(url: str | None) -> str | None:
    # Paths, userinfo, query strings and arbitrary extra-body values may contain credentials.
    try:
        endpoint = urlsplit(url or "")
        host = endpoint.hostname if endpoint.scheme in {"http", "https"} else None
        if host and ":" in host:
            host = f"[{host}]"
        port = endpoint.port
        origin = f"{endpoint.scheme}://{host}" if host else None
        if origin and port is not None:
            origin += f":{port}"
    except ValueError:
        return None
    return origin


def collect_llm_provenance() -> dict[str, Any]:
    """收集 LLM 配置（不含任何密钥）。

    :returns: 模型、接口类型与推理控制字段。
    """
    from agentsociety2.config import Config
    from agentsociety2.config.config import get_llm_api_type, get_llm_thinking

    roles = {}
    for role, endpoint in (
        ("default", Config.LLM_API_BASE),
        ("coder", Config.CODER_LLM_API_BASE),
    ):
        settings = get_llm_thinking(role)
        roles[role] = {
            "api_type": get_llm_api_type(role),
            "api_base": _public_origin(endpoint),
            "policy": settings["policy"],
            "format": settings.get("format"),
            "reasoning_effort": settings["reasoning_effort"],
            "extra_body_configured": bool(settings["extra_body"]),
        }
    temperatures = collect_sampling_temperatures()
    return {
        **({"temperatures": temperatures} if temperatures else {}),
        "model": Config.LLM_MODEL,
        "coder_model": Config.CODER_LLM_MODEL,
        "embedding_model": Config.EMBEDDING_MODEL,
        "api_base": roles["default"]["api_base"],
        "api_type": roles["default"]["api_type"],
        "coder_api_type": roles["coder"]["api_type"],
        "roles": roles,
        "thinking": Config.LLM_THINKING,
        "reasoning_effort": Config.LLM_REASONING_EFFORT,
        "extra_body_configured": bool(Config.LLM_EXTRA_BODY),
    }


def collect_runtime_provenance(start: Path) -> dict[str, Any]:
    """收集解释器、平台、包版本与依赖锁指纹。

    :param start: 用于定位 agentsociety2 代码仓库的起始路径（通常是包文件）。
    :returns: 运行时 provenance 字段。
    """
    import agentsociety2

    source = Path(start).resolve()
    # 用 SDK 源码布局定位锁文件。源码归档可以不含 .git，安装包也不应
    # 继承虚拟环境所在项目的锁文件或版本信息。
    root = next(
        (
            parent
            for parent in source.parents
            if source.is_relative_to(parent / "packages/agentsociety2/agentsociety2")
            and (parent / "pyproject.toml").is_file()
        ),
        None,
    )
    git = (
        collect_git_provenance(root)
        if root and (root / ".git").exists()
        else {"commit": None, "dirty": None, "root": None}
    )
    lock = root / "uv.lock" if root else None
    package = Path(agentsociety2.__file__).resolve().parent
    digest = hashlib.sha256()
    for path in sorted(package.rglob("*")):
        if path.suffix in {".py", ".md", ".yaml", ".yml"} and path.is_file():
            digest.update(path.relative_to(package).as_posix().encode() + b"\0")
            digest.update(bytes.fromhex(sha256_file(path)))
    versions = {}
    for name in ("litellm", "ray", "numpy"):
        try:
            versions[name] = version(name)
        except PackageNotFoundError:
            versions[name] = None
    return {
        "python": sys.version.split()[0],
        "python_implementation": platform.python_implementation(),
        "platform": platform.platform(),
        "agentsociety2_version": getattr(agentsociety2, "__version__", None),
        "git": git,
        "sdk_source_sha256": digest.hexdigest(),
        "package_versions": versions,
        "dependency_lock": {
            "path": str(lock) if lock and lock.is_file() else None,
            "sha256": sha256_file(lock) if lock and lock.is_file() else None,
        },
        "PYTHONHASHSEED": os.getenv("PYTHONHASHSEED"),
    }


def apply_seed(seed: int) -> None:
    """把种子应用到 Python 与 numpy 的全局随机源。

    :param seed: 非负整数种子。
    """
    os.environ["AGENTSOCIETY_SEED"] = str(seed)
    _seed_generators(seed)


def _seed_generators(seed: int) -> None:
    random.seed(seed)
    try:
        import numpy as np
    except ImportError:  # pragma: no cover - numpy 为可选依赖
        return
    np.random.seed(seed % (2**32))


def apply_seed_from_env(*task_identity: object) -> int | None:
    """在 Ray task/actor 进程内按 ``AGENTSOCIETY_SEED`` 重新播种。

    :returns: 应用的种子；未配置或非法时返回 ``None`` 。
    """
    raw = os.getenv("AGENTSOCIETY_SEED", "").strip()
    if not raw:
        return None
    try:
        seed = int(raw)
    except ValueError:
        return None
    if task_identity:
        key = json.dumps([seed, *task_identity], separators=(",", ":")).encode()
        seed = int.from_bytes(hashlib.sha256(key).digest()[:8], "big")
    _seed_generators(seed)
    return seed


def _input_record(
    path: Path, name: str, raw: bytes, run_dir: Path | None
) -> dict[str, str]:
    digest = hashlib.sha256(raw).hexdigest()
    record = {"path": str(path.resolve()), "sha256": digest}
    if run_dir is not None:
        relative = Path("input_snapshots") / (f"{name}-{digest}{path.suffix.lower()}")
        dest = run_dir / relative
        dest.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        ignore = dest.parent / ".gitignore"
        if not ignore.exists():
            atomic_write_text(ignore, "*\n")
        if not dest.exists() or sha256_file(dest) != digest:
            with TemporaryDirectory(dir=dest.parent) as staging:
                tmp = Path(staging) / "input"
                tmp.touch(mode=0o600)
                tmp.write_bytes(raw)
                os.replace(tmp, dest)
        record["snapshot"] = relative.as_posix()
    return record


def build_run_manifest(
    config_path: Path,
    steps_path: Path,
    *,
    seed: int | None,
    batch_size: int | None,
    replay_disabled: bool,
    experiment_id: str | None,
    input_bytes: tuple[bytes, bytes] | None = None,
    run_dir: Path | None = None,
) -> dict[str, Any]:
    """构建一次运行的 provenance 清单。

    :param config_path: ``init_config.json`` 路径。
    :param steps_path: ``steps.yaml`` 路径。
    :param seed: 用户提供的随机种子。
    :param batch_size: 每批 agent 数。
    :param replay_disabled: 是否禁用 replay。
    :param experiment_id: 实验 ID。
    :param input_bytes: CLI 实际解析的配置与步骤原文，省略时读取两个源文件。
    :param run_dir: 保存输入副本的运行目录。
    :returns: 可序列化的清单字典。
    """
    from agentsociety2.config import Config

    config_bytes, steps_bytes = (
        input_bytes
        if input_bytes is not None
        else (config_path.read_bytes(), steps_path.read_bytes())
    )
    config = _input_record(config_path, "config", config_bytes, run_dir)
    steps = _input_record(steps_path, "steps", steps_bytes, run_dir)
    return {
        "configuration_sha256": configuration_sha256(config["sha256"], steps["sha256"]),
        "schema_version": MANIFEST_SCHEMA_VERSION,
        "created_at": datetime.now(UTC).isoformat(),
        "experiment_id": experiment_id,
        "seed": seed,
        "seed_applied": seed is not None,
        "config": config,
        "steps": steps,
        "runtime": collect_runtime_provenance(Path(__file__).resolve()),
        "workspace_git": collect_git_provenance(Path(config_path).resolve().parent),
        "llm": collect_llm_provenance(),
        "execution": {
            "batch_size": batch_size if batch_size is not None else Config.BATCH_SIZE,
            "replay_disabled": replay_disabled,
            "ray_worker_limit": Config.LLM_RAY_MAX_WORKERS,
            "code_exec_backend": Config.CODE_EXEC_BACKEND,
            "code_exec_timeout": Config.CODE_EXEC_TIMEOUT,
            "code_exec_memory_mib": Config.CODE_EXEC_MEMORY_MIB,
        },
    }


def write_run_manifest(
    run_dir: Path, manifest: dict[str, Any], *, resume: bool
) -> Path:
    """写出运行清单，resume 时保留原始清单。

    :param run_dir: 运行目录。
    :param manifest: ``build_run_manifest()`` 的产物。
    :param resume: 从检查点恢复时传入真值。函数会比较配置文件和步骤文件的摘要，以及种子、模型和执行设置。
    :returns: 首次运行或恢复设置一致时返回 ``run_manifest.json`` 的路径。
        设置有变化时保留原始清单，差异写入 ``run_manifest.resume.json`` 并返回其路径。
    """
    run_dir = Path(run_dir)
    run_dir.mkdir(parents=True, exist_ok=True)
    primary = run_dir / "run_manifest.json"
    text = json.dumps(manifest, ensure_ascii=False, indent=2, sort_keys=True)

    if not resume or not primary.exists():
        atomic_write_text(primary, text)
        return primary

    previous = json.loads(primary.read_text(encoding="utf-8"))
    same_config = (
        previous.get("config", {}).get("sha256") == manifest["config"]["sha256"]
    )
    same_steps = previous.get("steps", {}).get("sha256") == manifest["steps"]["sha256"]
    # Existing v1 receipts refer to the original bytes. Only compare newly added
    # fields if the original manifest could actually observe them.
    old_llm = previous.get("llm", {})
    new_llm = dict(manifest.get("llm", {}))
    if "roles" not in old_llm:
        new_llm.pop("roles", None)
        for key in ("api_type", "coder_api_type"):
            if key in old_llm and old_llm[key] is None:
                new_llm[key] = None
    old_execution = previous.get("execution", {})
    new_execution = dict(manifest.get("execution", {}))
    if "ray_worker_limit" not in old_execution:
        new_execution.pop("ray_worker_limit", None)
    changed_settings = [
        key
        for key, old, new in (
            ("seed", previous.get("seed"), manifest.get("seed")),
            ("llm", old_llm, new_llm),
            ("execution", old_execution, new_execution),
        )
        if old != new
    ]
    old_runtime = previous.get("runtime", {})
    if any(
        key in old_runtime and old_runtime[key] != manifest.get("runtime", {}).get(key)
        for key in ("sdk_source_sha256", "package_versions")
    ):
        changed_settings.append("runtime")
    if same_config and same_steps and not changed_settings:
        return primary

    resumed = run_dir / "run_manifest.resume.json"
    manifest = dict(manifest)
    manifest["resume_of"] = {
        "config_sha256": previous.get("config", {}).get("sha256"),
        "steps_sha256": previous.get("steps", {}).get("sha256"),
        "same_config": same_config,
        "same_steps": same_steps,
        "changed_settings": changed_settings,
    }
    atomic_write_text(
        resumed, json.dumps(manifest, ensure_ascii=False, indent=2, sort_keys=True)
    )
    return resumed
