from collections.abc import Awaitable
from inspect import signature
from typing import Any, Literal, TypeVar, overload

from google.protobuf.json_format import MessageToDict, ParseDict
from google.protobuf.message import Message

__all__ = ["async_parse", "dict2pb", "parse", "pb2dict"]

T = TypeVar("T", bound=Message)

# protobuf 5 起，输出默认字段的选项改名。每个进程只探测一次。
_DEFAULT_FIELDS = (
    {"always_print_fields_with_no_presence": True}
    if "always_print_fields_with_no_presence" in signature(MessageToDict).parameters
    else {"including_default_value_fields": True}
)


@overload
def parse(res: T, dict_return: Literal[True]) -> dict[str, Any]: ...


@overload
def parse(res: T, dict_return: Literal[False]) -> T: ...


def parse(res: T, dict_return: bool) -> dict[str, Any] | T:
    """按需将 protobuf 消息转为字典。

    :param res: 待处理的消息。
    :param dict_return: 是否需要字典。
    :returns: 转换结果或原消息。
    """
    return pb2dict(res) if dict_return else res


async def async_parse(res: Awaitable[T], dict_return: bool) -> dict[str, Any] | T:
    """等待 protobuf 消息并按需转换。

    :param res: 返回消息的可等待对象。
    :param dict_return: 是否需要字典。
    :returns: 转换结果或原消息。
    """
    message = await res
    return pb2dict(message) if dict_return else message


def pb2dict(pb: Message) -> dict[str, Any]:
    """保留原字段名、枚举数值和无显式存在性字段的默认值。

    :param pb: 待转换的 protobuf 消息。
    :returns: 消息对应的字典。
    """
    return MessageToDict(
        pb,
        preserving_proto_field_name=True,
        use_integers_for_enums=True,
        **_DEFAULT_FIELDS,
    )


def dict2pb(d: dict, pb: T) -> T:
    """将字典解析到指定消息，忽略未识别的字段。

    :param d: 待解析的字典。
    :param pb: 接收解析结果的消息。
    :returns: 写入后的消息。
    """
    return ParseDict(d, pb, ignore_unknown_fields=True)
