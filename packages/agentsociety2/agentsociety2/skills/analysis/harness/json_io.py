from __future__ import annotations

import json
import os
import tempfile
from pathlib import Path
from typing import Any, TypeVar

from pydantic import BaseModel, ValidationError

from agentsociety2.agent.json_utils import loads_llm_json

T = TypeVar("T", bound=BaseModel)


def atomic_write_json(path: Path, payload: Any) -> None:
    """将 JSON 写入临时文件并同步到磁盘后原子替换目标文件。

    :param path: 目标 JSON 文件路径。
    :param payload: 可序列化的数据。
    """

    path.parent.mkdir(parents=True, exist_ok=True)
    serialized = json.dumps(payload, ensure_ascii=False, indent=2, default=str)
    temp_path: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w",
            encoding="utf-8",
            dir=path.parent,
            prefix=f".{path.name}.",
            suffix=".tmp",
            delete=False,
        ) as temp_file:
            temp_file.write(serialized)
            temp_file.flush()
            os.fsync(temp_file.fileno())
            temp_path = Path(temp_file.name)
        os.replace(temp_path, path)
    finally:
        if temp_path is not None and temp_path.exists():
            temp_path.unlink()


def loads_json_text(text: str) -> Any:
    """使用统一的模型输出解析器读取 JSON 文本。

    :param text: 待解析的文本。
    :returns: 解析出的任意 JSON 值。
    :raises ValueError: 输入为空或无法解析。
    """
    if not text or not str(text).strip():
        raise ValueError("empty JSON payload")
    return loads_llm_json(text, expect="any")


def loads_json_file(path: Path) -> Any:
    """以 UTF-8 读取文件并解析 JSON。

    :param path: 输入文件路径。
    :returns: 文件中的 JSON 值。
    """
    return loads_json_text(path.read_text(encoding="utf-8"))


def load_model_from_text(text: str, model: type[T]) -> T:
    """解析文本并按给定模型校验数据。

    :param text: 包含模型数据的 JSON 文本。
    :param model: 目标模型类型。
    :returns: 校验后的模型实例。
    :raises ValueError: JSON 解析或模型校验失败。
    """
    try:
        raw = loads_json_text(text)
        return model.model_validate(raw)
    except (ValueError, ValidationError) as exc:
        raise ValueError(f"invalid JSON for {model.__name__}: {exc}") from exc


def load_model_from_file(path: Path, model: type[T]) -> T:
    """读取 JSON 文件并按给定模型校验数据。

    :param path: 保存模型数据的文件路径。
    :param model: 目标模型类型。
    :returns: 校验后的模型实例。
    :raises ValueError: 文件内容无法解析或未通过校验。
    """
    try:
        raw = loads_json_file(path)
        return model.model_validate(raw)
    except (json.JSONDecodeError, ValueError, ValidationError) as exc:
        raise ValueError(f"invalid JSON file {path}: {exc}") from exc


def save_model_to_file(path: Path, model: BaseModel) -> None:
    """以 JSON 格式保存模型字段，必要时创建父目录。

    :param path: 输出文件路径。
    :param model: 需要序列化的模型实例。
    """
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(model.model_dump(mode="json"), ensure_ascii=False, indent=2),
        encoding="utf-8",
    )


def load_dict_payload(text_or_path: str) -> dict[str, Any]:
    """从命令行文本或文件中读取 JSON 对象。

    :param text_or_path: 内联 JSON 对象或数据文件路径。
    :returns: 可作为命令参数的字典。
    :raises ValueError: 解析结果不是对象或输入无效。
    """
    stripped = str(text_or_path).lstrip()
    if stripped.startswith("{"):
        raw = loads_json_text(text_or_path)
    else:
        path = Path(text_or_path)
        try:
            is_file = path.exists() and path.is_file()
        except OSError:
            is_file = False
        raw = loads_json_file(path) if is_file else loads_json_text(text_or_path)
    if not isinstance(raw, dict):
        raise ValueError("payload must be a JSON object")
    return raw
