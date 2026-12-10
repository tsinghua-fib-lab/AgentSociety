"""登记重复实验计划，按种子执行仿真并核验整批运行清单。"""

from __future__ import annotations

import json
import os
import re
import sqlite3
import subprocess
import sys
from collections.abc import Iterator
from contextlib import closing, contextmanager
from datetime import UTC, datetime
from itertools import pairwise
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Any

import yaml

from agentsociety2.society.provenance import (
    collect_sampling_temperatures,
    configuration_sha256,
    sha256_file,
)
from agentsociety2.storage.workspace_state import atomic_write_text


def read(path: Path) -> Any:
    """从文件读取 JSON 值。

    :param path: JSON 文件路径。
    :returns: 反序列化后的内容。
    """
    return json.loads(path.read_bytes())


def write(path: Path, data: Any) -> None:
    """以 UTF-8 原子写入 JSON，拒绝非有限浮点值。

    :param path: 输出文件路径。
    :param data: 可序列化的内容。
    """
    atomic_write_text(
        path, json.dumps(data, indent=2, ensure_ascii=False, allow_nan=False) + "\n"
    )


@contextmanager
def batch_plan(
    batch: str | Path,
    config: str | Path,
    steps: str | Path,
    repetitions: int,
    seed: int,
    *,
    workspace: Path | None = None,
    max_run_attempts: int | None = None,
) -> Iterator[tuple[Path, dict[str, Any]]]:
    """在临时目录构建计划，上下文正常退出时原子发布批次。

    :param batch: 新批次的目录路径。
    :param config: AS2 初始化配置文件。
    :param steps: 仿真步骤文件。
    :param repetitions: 预先确定的独立运行次数，至少为 1。
    :param seed: 首轮种子，后续逐轮加 1，末轮须在 uint32 范围内。
    :param workspace: 子进程使用的工作区，默认取当前目录。
    :param max_run_attempts: 每个种子的累计尝试上限；默认允许手动重试。
    :yields: 临时目录和计划，调用方可在发布前冻结任务输入。
    :raises ValueError: 批次已存在，或输入与任务、种子范围不符。
    """
    if (
        type(repetitions) is not int
        or type(seed) is not int
        or repetitions < 1
        or seed < 0
        or seed + repetitions > 2**32
    ):
        raise ValueError(
            "Specify positive repetitions and distinct uint32 seeds starting at --seed."
        )
    if max_run_attempts is not None and (
        type(max_run_attempts) is not int or max_run_attempts < 1
    ):
        raise ValueError("--max-run-attempts must be positive.")
    batch = Path(batch).resolve()
    batch.parent.mkdir(parents=True, exist_ok=True)
    if batch.exists():
        raise ValueError(f"Batch already exists: {batch}")
    with TemporaryDirectory(dir=batch.parent) as staging:
        root = Path(staging) / "batch"
        root.mkdir(mode=0o700)
        inputs = {}
        for key, path in (("config", config), ("steps", steps)):
            path = Path(path)
            name = key + path.suffix.lower()
            frozen = root / name
            frozen.write_bytes(path.read_bytes())
            inputs[key] = {"file": name, "sha256": sha256_file(frozen)}
        from agentsociety2.society.models import InitConfig, StepsConfig

        config_file = root / inputs["config"]["file"]
        if config_file.suffix not in {".json", ".yaml", ".yml"}:
            raise ValueError("Config filename must end in .json, .yaml or .yml.")
        config_data = (
            read(config_file)
            if config_file.suffix == ".json"
            else yaml.safe_load(config_file.read_bytes())
        )
        steps_data = yaml.safe_load((root / inputs["steps"]["file"]).read_bytes())
        InitConfig.model_validate(config_data)
        StepsConfig.model_validate(steps_data)
        plan = {
            "schema_version": 1,
            "temperatures": collect_sampling_temperatures(),
            "registered_at": datetime.now(UTC).isoformat(),
            "configuration_sha256": configuration_sha256(
                inputs["config"]["sha256"], inputs["steps"]["sha256"]
            ),
            "inputs": inputs,
            "seeds": list(range(seed, seed + repetitions)),
            "workspace": str((workspace or Path.cwd()).resolve()),
        }
        if max_run_attempts is not None:
            plan["max_run_attempts"] = max_run_attempts
        yield root, plan
        write(root / "plan.json", plan)
        atomic_write_text(root / "plan.sha256", sha256_file(root / "plan.json") + "\n")
        root.rename(batch)


def load_plan(batch: Path) -> dict[str, Any]:
    """读取计划并核验登记时保存的 SHA-256 摘要。

    :param batch: 已登记的批次目录。
    :returns: 通过核验的计划。
    :raises ValueError: 计划版本不受支持，或计划及输入文件的摘要已变化。
    """
    if sha256_file(batch / "plan.json") != (batch / "plan.sha256").read_text().strip():
        raise ValueError("Replication plan changed since registration.")
    plan = read(batch / "plan.json")
    if not isinstance(plan, dict) or plan.get("schema_version") != 1:
        raise ValueError("Unsupported replication plan version.")
    seeds = plan.get("seeds")
    if (
        not isinstance(seeds, list)
        or not seeds
        or any(type(seed) is not int or not 0 <= seed < 2**32 for seed in seeds)
        or len(set(seeds)) != len(seeds)
    ):
        raise ValueError("The batch must register distinct uint32 seeds.")
    for item in plan["inputs"].values():
        path = batch / item["file"]
        if path.resolve().parent != batch.resolve() or path.is_symlink():
            raise ValueError("Frozen inputs must be files in the batch directory.")
        if sha256_file(path) != item["sha256"]:
            raise ValueError(f"Frozen input changed: {item['file']}")
    return plan


def verify_run(root: Path, plan: dict[str, Any], seed: int) -> dict[str, Any]:
    """核验单次运行的完成状态、种子和配置来源。

    :param root: 本次运行尝试的目录。
    :param plan: 批次登记计划，提供输入文件摘要及登记时记录的配置和角色温度。
    :param seed: 分配给本次运行的种子，同时用于核对进程的 ``PYTHONHASHSEED``。
    :returns: 可计入批次的原始运行清单。
    :raises FileNotFoundError: 缺少原始运行清单或进程状态文件。
    :raises ValueError: 运行未正常完成、存在恢复差异清单，或输入、种子及已登记的设置与计划不符。
    """
    manifest = read(root / "run_manifest.json")
    if (
        read(root / "pid.json").get("status") != "completed"
        or (
            (root / "exit.json").exists()
            and read(root / "exit.json").get("returncode") != 0
        )
        or manifest.get("schema_version") != 1
        or manifest.get("seed") != seed
        or ("temperatures" in plan and manifest["llm"].get("temperatures", {}) != plan["temperatures"])
        or (
            plan.get("configuration_sha256") is not None
            and manifest.get("configuration_sha256") != plan["configuration_sha256"]
        )
        or manifest["runtime"].get("PYTHONHASHSEED") != str(seed)
        or manifest.get("seed_applied") is not True
        or (root / "run_manifest.resume.json").exists()
        or any(
            manifest[key]["sha256"] != plan["inputs"][key]["sha256"]
            for key in ("config", "steps")
        )
    ):
        raise ValueError(f"Run completion, seed or inputs differ from plan: {root}")
    return manifest


def _attempts(slot: Path) -> list[Path]:
    return sorted(
        (
            path
            for path in slot.glob("attempt-*")
            if re.fullmatch(r"attempt-[1-9][0-9]*", path.name)
            and path.is_dir()
            and not path.is_symlink()
        ),
        key=lambda path: int(path.name[8:]),
    )


def _receipt_root(slot: Path, receipt: dict[str, Any]) -> Path:
    name = receipt.get("attempt", "")
    if not isinstance(name, str) or not re.fullmatch(r"attempt-[1-9][0-9]*", name):
        raise ValueError(f"Invalid attempt in receipt: {slot}")
    root = slot / name
    if root.is_symlink() or not root.is_dir():
        raise ValueError(f"Missing attempt directory: {root}")
    return root


def completed_runs(batch: str | Path) -> list[Path]:
    """核验全部预登记运行并按种子顺序返回目录。

    :param batch: 批次目录。
    :returns: 各个种子对应的已完成运行目录。
    :raises FileNotFoundError: 缺少完成记录、清单或输入文件。
    :raises ValueError: 摘要、种子或各轮记录的运行环境不一致。
    """
    batch = Path(batch).resolve()
    plan = load_plan(batch)
    runs = []
    first_settings = None
    for seed in plan["seeds"]:
        slot = batch / "runs" / str(seed)
        receipt = read(slot / "completed.json")
        root = _receipt_root(slot, receipt)
        manifest = verify_run(root, plan, seed)
        runtime = dict(manifest["runtime"])
        runtime.pop("PYTHONHASHSEED", None)
        settings = (
            manifest["llm"],
            manifest["execution"],
            runtime,
            manifest["workspace_git"],
        )
        if first_settings is not None and settings != first_settings:
            raise ValueError(
                f"Model, execution settings or runtime changed between replications: {root}"
            )
        first_settings = settings
        if sha256_file(root / "run_manifest.json") != receipt["manifest_sha256"]:
            raise ValueError(f"Completed run manifest changed: {root}")
        runs.append(root)
    return runs


def launch(batch: Path, root: Path, plan: dict[str, Any], seed: int) -> int:
    """在独立 Python 进程中执行一次仿真并记录退出码。

    :param batch: 存放冻结配置和步骤的批次目录。
    :param root: 存放日志与仿真产物的尝试目录。
    :param plan: 含工作区与输入文件名的计划。
    :param seed: 传给解释器哈希和仿真 SDK 的种子。
    :returns: 仿真进程的退出码。
    """
    env = dict(
        os.environ,
        PYTHONHASHSEED=str(seed),
        WORKSPACE_PATH=plan["workspace"],
        AGENTSOCIETY_WORKSPACE=plan["workspace"],
    )
    args = [
        sys.executable,
        "-m",
        "agentsociety2.society.cli",
        "--config",
        str(batch / plan["inputs"]["config"]["file"]),
        "--steps",
        str(batch / plan["inputs"]["steps"]["file"]),
        "--run-dir",
        str(root),
        "--seed",
        str(seed),
        "--fail-on-agent-errors",
    ]
    with (root / "console.log").open("w") as log:
        code = subprocess.run(
            args,
            cwd=plan["workspace"],
            env=env,
            stdout=log,
            stderr=subprocess.STDOUT,
            check=False,
        ).returncode
    write(root / "exit.json", {"returncode": code})
    return code


def recover_attempt(root: Path) -> bool:
    """在批次执行器中断后检查最近一次尝试。

    :param root: 最近一次尝试的目录。
    :returns: 可复用完成结果时为真，需重新启动仿真时为假。
    :raises ValueError: 前一次仿真进程仍在执行该目录下的任务。
    """
    exit_file = root / "exit.json"
    if exit_file.is_file():
        return read(exit_file)["returncode"] == 0
    import psutil

    pid_file = root / "pid.json"
    if pid_file.is_file():
        pid = read(pid_file)
        if pid["status"] == "completed":
            return True
        if pid["status"] != "running":
            return False
        try:
            commands = [psutil.Process(pid["pid"]).cmdline()]
        except psutil.NoSuchProcess:
            return False
    else:
        # The driver can exit after spawning the CLI but before it writes pid.json.
        commands = (proc.info["cmdline"] for proc in psutil.process_iter(["cmdline"]))
    for command in commands:
        if command and "agentsociety2.society.cli" in command and any(
            flag == "--run-dir" and value == str(root)
            for flag, value in pairwise(command)
        ):
            raise ValueError(f"Previous attempt is still running: {root}")
    return False


def batch_status(batch: Path) -> dict[str, Any]:
    """读取各个种子的最近一次尝试及已核验的完成记录。

    :param batch: 已登记的普通批次。
    :returns: 配置指纹、参数、种子、尝试目录及其状态。
    :raises ValueError: 批次或已完成轮次的内容与登记摘要不符。
    """
    plan = load_plan(batch)
    rows = []
    for seed in plan["seeds"]:
        slot = batch / "runs" / str(seed)
        attempts = _attempts(slot)
        root = attempts[-1] if attempts else None
        state = "pending"
        if (slot / "completed.json").is_file():
            receipt = read(slot / "completed.json")
            root = _receipt_root(slot, receipt)
            verify_run(root, plan, seed)
            if sha256_file(root / "run_manifest.json") != receipt["manifest_sha256"]:
                raise ValueError(f"Completed run manifest changed: {root}")
            state = "completed"
        elif root is not None:
            # 执行器尚未封存的结果只报告进程写下的状态。
            pid = read(root / "pid.json") if (root / "pid.json").is_file() else {}
            if (root / "exit.json").is_file():
                state = (
                    "awaiting_receipt"
                    if read(root / "exit.json")["returncode"] == 0
                    else "failed"
                )
            elif not pid or pid.get("status") == "running":
                try:
                    recover_attempt(root)
                except ValueError:
                    state = "running"
                else:
                    state = "interrupted"
            else:
                state = (
                    "awaiting_receipt"
                    if pid.get("status") == "completed"
                    else pid.get("status", "unconfirmed")
                )
        closure = slot / "not_run.json"
        if closure.exists():
            reason = read(closure)
            if (
                state != "pending"
                or reason["seed"] != seed
                or reason["plan_sha256"] != sha256_file(batch / "plan.json")
            ):
                raise ValueError(
                    "Missing-run receipt conflicts with the registered execution."
                )
            state = "not_run"
        rows.append(
            {
                "seed": seed,
                "status": state,
                "attempts": len(attempts),
                "run_dir": str(root) if root else None,
            }
        )
    return {
        "batch": str(batch),
        "configuration_sha256": configuration_sha256(
            plan["inputs"]["config"]["sha256"], plan["inputs"]["steps"]["sha256"]
        ),
        "parameters": plan.get("parameters", {}),
        "runs": rows,
    }


def execute(batch: str | Path) -> list[Path]:
    """依次执行尚缺的种子，为重试保留独立目录。

    :param batch: 已登记的批次目录。
    :returns: 核验成功后按登记顺序排列的全部运行目录。
    :raises sqlite3.OperationalError: 另一执行器持有该批次的写锁。
    :raises ValueError: 仿真失败、前一次尝试仍在运行，或产物核验失败。
    """
    batch = Path(batch).resolve(strict=True)
    plan = load_plan(batch)
    if "holdout" in plan:
        raise ValueError("This batch is reserved for isolated evaluation.")
    failures = []
    # A process-scoped SQLite write lock also releases after an interrupted driver.
    with closing(sqlite3.connect(batch / "execution.lock.sqlite3", timeout=0)) as lock:
        lock.execute("BEGIN IMMEDIATE")
        for seed in plan["seeds"]:
            slot = batch / "runs" / str(seed)
            slot.mkdir(parents=True, exist_ok=True)
            if (slot / "not_run.json").exists():
                failures.append(seed)
                continue
            if (slot / "completed.json").exists():
                continue
            attempts = _attempts(slot)
            latest = int(attempts[-1].name[8:]) if attempts else 0
            root = slot / f"attempt-{latest}"
            if latest == 0 or not recover_attempt(root):
                if latest >= plan.get("max_run_attempts", float("inf")):
                    failures.append(seed)
                    continue
                if "temperatures" in plan and collect_sampling_temperatures() != plan["temperatures"]:
                    raise ValueError("LLM temperatures differ from the registered batch plan.")
                root = slot / f"attempt-{latest + 1}"
                root.mkdir()
                if launch(batch, root, plan, seed) != 0:
                    failures.append(seed)
                    continue
            verify_run(root, plan, seed)
            write(
                slot / "completed.json",
                {
                    "attempt": root.name,
                    "manifest_sha256": sha256_file(root / "run_manifest.json"),
                },
            )
        if failures:
            raise ValueError(
                f"Failed seeds {failures}. See attempt console.log and rerun the batch."
            )
        return completed_runs(batch)
