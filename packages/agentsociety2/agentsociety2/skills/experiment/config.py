"""Experiment configuration utilities

Functions for reading and validating experiment configurations.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from agentsociety2.logger import get_logger

logger = get_logger()


def read_hypothesis_info(hyp_dir: Path) -> str | None:
    """以 UTF-8 读取假设目录中的 HYPOTHESIS.md。

    :param hyp_dir: 假设根目录。
    :returns: 假设说明原文，文件不存在时为 None。
    """
    hyp_md = hyp_dir / "HYPOTHESIS.md"
    if hyp_md.exists():
        return hyp_md.read_text(encoding="utf-8")
    return None


def read_experiment_info(exp_dir: Path) -> str | None:
    """读取实验目录中的 EXPERIMENT.md。

    :param exp_dir: 实验根目录。
    :returns: 实验说明原文，文件不存在时为 None。
    """
    exp_md = exp_dir / "EXPERIMENT.md"
    if exp_md.exists():
        return exp_md.read_text(encoding="utf-8")
    return None


def read_sim_settings(hyp_dir: Path) -> dict[str, Any]:
    """加载假设级的 SIM_SETTINGS.json。

    :param hyp_dir: 假设根目录。
    :returns: 仿真设置，文件不存在或读取失败时为空字典。
    """
    sim_settings_file = hyp_dir / "SIM_SETTINGS.json"
    if sim_settings_file.exists():
        try:
            return json.loads(sim_settings_file.read_text(encoding="utf-8"))
        except Exception as e:
            logger.error(f"Failed to parse SIM_SETTINGS.json: {e}")
    return {}


def read_init_config(exp_dir: Path) -> dict[str, Any] | None:
    """加载实验初始化目录下的 init_config.json。

    :param exp_dir: 包含 init 子目录的实验根目录。
    :returns: 初始化配置，文件不存在或读取失败时为 None。
    """
    init_config_file = exp_dir / "init" / "init_config.json"
    if init_config_file.exists():
        try:
            return json.loads(init_config_file.read_text(encoding="utf-8"))
        except Exception as e:
            logger.error(f"Failed to parse init_config.json: {e}")
    return None


def _safe_segment(value: str, label: str) -> str:
    """Validate a single path segment used in experiment paths.

    :param value: Raw id.
    :param label: Field name for diagnostics.
    :returns: The unchanged safe id.
    :raises ValueError: Empty, dotted, absolute, or separator-containing id.
    """
    text = str(value)
    if (
        not text
        or text in {".", ".."}
        or "/" in text
        or "\\" in text
        or "\0" in text
    ):
        raise ValueError(f"Invalid {label}: {value!r}")
    return text


def get_experiment_paths(
    workspace_path: Path,
    hypothesis_id: str,
    experiment_id: str,
    run_id: str = "run",
) -> dict[str, Path]:
    """根据假设、实验和运行标识构造配置、日志及进程记录路径。

    :param workspace_path: 包含各假设目录的工作区路径。
    :param hypothesis_id: 待分析的假设标识。
    :param experiment_id: 实验标识。
    :param run_id: 实验输出子目录名，不得指向 init 目录或符号链接。
    :returns: 逻辑名称到目录和文件路径的映射。
    :raises ValueError: 任一标识不符合目录命名要求或运行目录不可用。
    """
    hypothesis_id = _safe_segment(hypothesis_id, "hypothesis_id")
    experiment_id = _safe_segment(experiment_id, "experiment_id")
    hyp_dir = workspace_path / f"hypothesis_{hypothesis_id}"
    exp_dir = hyp_dir / f"experiment_{experiment_id}"
    init_dir = exp_dir / "init"
    run_dir = exp_dir / _safe_segment(run_id, "run_id")
    if run_dir == init_dir or run_dir.is_symlink():
        raise ValueError(f"Invalid run_id for experiment output: {run_id!r}")

    return {
        "workspace": workspace_path,
        "hypothesis": hyp_dir,
        "experiment": exp_dir,
        "init": init_dir,
        "run": run_dir,
        "hypothesis_md": hyp_dir / "HYPOTHESIS.md",
        "experiment_md": exp_dir / "EXPERIMENT.md",
        "sim_settings": hyp_dir / "SIM_SETTINGS.json",
        "init_config": init_dir / "init_config.json",
        "steps": init_dir / "steps.yaml",
        "config_params": init_dir / "config_params.py",
        "pid_file": run_dir / "pid.json",
        "stdout_log": run_dir / "stdout.log",
        "stderr_log": run_dir / "stderr.log",
    }


def validate_experiment_exists(
    workspace_path: Path,
    hypothesis_id: str,
    experiment_id: str,
) -> dict[str, Any]:
    """依次确认假设和实验路径存在。

    :param workspace_path: 包含各假设目录的工作区路径。
    :param hypothesis_id: 待分析的假设标识。
    :param experiment_id: 实验标识。
    :returns: 校验状态及各路径字符串，失败时包含原因。
    """
    paths = get_experiment_paths(workspace_path, hypothesis_id, experiment_id)

    if not paths["hypothesis"].exists():
        return {
            "valid": False,
            "error": "Hypothesis not found",
            "content": f"Hypothesis directory not found: {paths['hypothesis']}",
        }

    if not paths["experiment"].exists():
        return {
            "valid": False,
            "error": "Experiment not found",
            "content": f"Experiment directory not found: {paths['experiment']}",
        }

    return {
        "valid": True,
        "paths": {k: str(v) for k, v in paths.items()},
    }
