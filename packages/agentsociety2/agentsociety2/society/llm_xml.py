"""LLM XML response parsing for society helpers.

Uses ``elemental-xenon`` to repair malformed XML from models, then converts
elements into plain Python values. Preferred over JSON for structured plan /
answer payloads (nested args, lists, free-form text).
"""

from __future__ import annotations

import xml.etree.ElementTree as ET
from typing import Any

from xenon import TrustLevel, repair_xml_safe


class XmlParseError(ValueError):
    """Raised when an LLM XML payload cannot be repaired or parsed."""

    def __init__(self, message: str, *, raw_content: str | None = None) -> None:
        """保留解析失败时的文本，便于定位格式问题。

        :param message: 失败原因。
        :param raw_content: 发生错误的原文或修复后的 XML。
        """
        super().__init__(message)
        self.raw_content = raw_content


def extract_xml(content: str) -> str:
    """从模型回复或 Markdown 代码块中提取 XML 片段。

    :param content: 模型回复原文。
    :returns: 候选 XML，找不到起始标签时返回空字符串。
    """
    raw = (content or "").strip()
    if not raw:
        return ""
    if raw.startswith("<"):
        return raw
    if "```" not in raw:
        # Tolerate prose before the root tag.
        idx = raw.find("<")
        return raw[idx:] if idx >= 0 else ""
    for part in raw.split("```"):
        s = part.strip()
        if s.lower().startswith("xml"):
            s = s[3:].strip()
        if s.startswith("<"):
            return s
    idx = raw.find("<")
    return raw[idx:] if idx >= 0 else ""


def parse_xml_root(content: str) -> ET.Element:
    """提取模型生成的 XML，按不可信输入修复后解析。

    :param content: 可能带有说明文字或代码围栏的模型回复。
    :returns: 解析出的根元素。
    :raises XmlParseError: 没有 XML 内容或修复后仍无法解析。
    """
    xml_str = extract_xml(content)
    if not xml_str:
        raise XmlParseError("No XML content extracted", raw_content=content)
    repaired = repair_xml_safe(xml_str, trust=TrustLevel.UNTRUSTED)
    try:
        return ET.fromstring(repaired)
    except ET.ParseError as exc:
        raise XmlParseError(
            f"XML parse failed after repair: {exc}", raw_content=repaired
        ) from exc


def element_to_value(el: ET.Element) -> Any:
    """递归转换 XML 元素，将布尔文本、重复标签和嵌套字段转换为 Python 值。

    :param el: 要转换的元素。
    :returns: 字符串、布尔值、列表或字典。
    """
    children = list(el)
    if not children:
        text = (el.text or "").strip()
        lowered = text.lower()
        if lowered in {"true", "false"}:
            return lowered == "true"
        return text

    tags = [c.tag for c in children]
    if len(set(tags)) == 1 and (len(children) > 1 or tags[0] == "item"):
        values = [element_to_value(c) for c in children]
        if tags[0] == "item":
            return values if len(values) > 1 else values[0]
        return values

    result: dict[str, Any] = {}
    for child in children:
        val = element_to_value(child)
        if child.tag == "item":
            # Bare <item> under a typed parent should already be handled above;
            # keep last-write behavior if mixed illegally.
            result.setdefault("item", [])
            if not isinstance(result["item"], list):
                result["item"] = [result["item"]]
            result["item"].append(val)
            continue
        if child.tag in result:
            existing = result[child.tag]
            if not isinstance(existing, list):
                result[child.tag] = [existing]
            result[child.tag].append(val)
        else:
            result[child.tag] = val

    # Unwrap sole {"item": ...} wrappers produced by list fields.
    if set(result.keys()) == {"item"}:
        return result["item"]
    return result


def parse_xml_object(content: str, *, root_tag: str) -> dict[str, Any]:
    """在回复中定位指定标签，将它的直接子元素转换为字段。

    :param content: 模型回复原文。
    :param root_tag: 对象对应的标签名，也可位于文档根元素之下。
    :returns: 以子标签名为键的字典。
    :raises XmlParseError: XML 无法解析或找不到指定标签。
    """
    root = parse_xml_root(content)
    node = root if root.tag == root_tag else root.find(root_tag)
    if node is None:
        node = root.find(f".//{root_tag}")
    if node is None:
        raise XmlParseError(f"Root tag <{root_tag}> not found", raw_content=content)
    data = {child.tag: element_to_value(child) for child in list(node)}
    if not isinstance(data, dict):
        raise XmlParseError(f"Expected object under <{root_tag}>", raw_content=content)
    return data


def normalize_steps(raw_steps: Any) -> list[dict[str, Any]]:
    """统一单步、步骤列表和嵌套 ``step`` 标签的表示。

    :param raw_steps: 从 XML 转换得到的步骤数据。
    :returns: 按原始顺序排列的步骤字典列表，无有效步骤时为空。
    """
    if raw_steps is None:
        return []
    if isinstance(raw_steps, dict):
        if "step" in raw_steps:
            return normalize_steps(raw_steps["step"])
        return [raw_steps]
    if isinstance(raw_steps, list):
        out: list[dict[str, Any]] = []
        for item in raw_steps:
            if isinstance(item, dict):
                if set(item.keys()) == {"step"}:
                    out.extend(normalize_steps(item["step"]))
                else:
                    out.append(item)
        return out
    return []


def normalize_args(raw_args: Any) -> dict[str, Any]:
    """将步骤参数转换为独立字典。

    :param raw_args: 从步骤中读取的 ``args``。
    :returns: 参数的浅拷贝，缺失或空字符串时返回空字典。
    :raises XmlParseError: 非空参数不是字典。
    """
    if raw_args is None or raw_args == "":
        return {}
    if isinstance(raw_args, dict):
        return dict(raw_args)
    raise XmlParseError(f"args must be an object, got {type(raw_args).__name__}")
