"""代码生成式 Router 实现通过代码生成的方式调用环境模块中的@tool标记的接口

架构说明:
- AskContext: 一次ask调用所需的所有状态
- 观察者模式: 流程结束后统一将 context 交给所有 observer 记录
- 管道-过滤器: 整体流程通过 PipelineStage 串联
- 责任链: Code 获取通过 CodeProvider 链实现 (PredefinedCode -> Cache -> LLM)
- CodeStage: 单阶段完成代码获取 + 验证 + 执行
"""

import ast
import asyncio
import base64
import hashlib
import hmac
import inspect
import json
import marshal
import os
import pickle
import re
import threading
import time
import types
from contextlib import contextmanager, nullcontext
from dataclasses import dataclass, field
from datetime import datetime
from functools import lru_cache
from pathlib import Path
from typing import TYPE_CHECKING, Any, ClassVar, Optional, Protocol

if TYPE_CHECKING:
    from agentsociety2.storage import ReplayWriter

try:  # POSIX-only; Windows falls back to no cross-process lock.
    import fcntl
except ImportError:  # pragma: no cover - Windows
    fcntl = None  # type: ignore[assignment]

import faiss
import numpy as np
from litellm import AllMessageValues, aembedding

from agentsociety2.config import Config
from agentsociety2.env.base import EnvBase
from agentsociety2.env.router_base import RouterBase
from agentsociety2.logger import get_logger

__all__ = ["AskContext", "CodeGenRouter"]


@dataclass
class CacheStats:
    """缓存统计信息"""

    request_count: int = 0  # 总请求次数
    predefined_hit_count: int = 0  # 预定义指令命中次数（observe/statistics）
    cache_hit_count: int = 0  # 缓存命中次数
    cache_miss_count: int = 0  # 缓存未命中次数
    total_input_tokens: int = 0  # 总输入token数
    total_output_tokens: int = 0  # 总输出token数
    code_execution_success_count: int = 0  # 代码执行成功次数
    code_execution_failure_count: int = 0  # 代码执行失败次数
    total_code_retry_count: int = 0  # 总代码重试次数

    @property
    def cache_hit_rate(self) -> float:
        """缓存命中率"""
        total = self.cache_hit_count + self.cache_miss_count
        return self.cache_hit_count / total if total > 0 else 0.0

    @property
    def code_execution_success_rate(self) -> float:
        """代码执行成功率"""
        total = self.code_execution_success_count + self.code_execution_failure_count
        return self.code_execution_success_count / total if total > 0 else 0.0

    @property
    def avg_input_tokens(self) -> float:
        """平均输入token数"""
        return (
            self.total_input_tokens / self.request_count
            if self.request_count > 0
            else 0.0
        )

    @property
    def avg_output_tokens(self) -> float:
        """平均输出token数"""
        return (
            self.total_output_tokens / self.request_count
            if self.request_count > 0
            else 0.0
        )

    @property
    def avg_retry_count(self) -> float:
        """平均代码重试次数"""
        return (
            self.total_code_retry_count / self.request_count
            if self.request_count > 0
            else 0.0
        )

    def to_dict(self) -> dict[str, float | int]:
        """导出可序列化的统计快照(供落盘与归档)。

        :returns: 全部计数字段与派生比率。
        """
        return {
            "request_count": self.request_count,
            "predefined_hit_count": self.predefined_hit_count,
            "cache_hit_count": self.cache_hit_count,
            "cache_miss_count": self.cache_miss_count,
            "cache_hit_rate": round(self.cache_hit_rate, 4),
            "total_input_tokens": self.total_input_tokens,
            "total_output_tokens": self.total_output_tokens,
            "avg_input_tokens": round(self.avg_input_tokens, 1),
            "avg_output_tokens": round(self.avg_output_tokens, 1),
            "code_execution_success_count": self.code_execution_success_count,
            "code_execution_failure_count": self.code_execution_failure_count,
            "code_execution_success_rate": round(self.code_execution_success_rate, 4),
            "total_code_retry_count": self.total_code_retry_count,
            "avg_retry_count": round(self.avg_retry_count, 3),
        }


@dataclass
class CacheEntry:
    """缓存条目"""

    instruction_template: str  # 模板指令
    # 创建该条目那次调用传入的变量键快照：既非模板需要哪些键，也非代码实际
    # 读取哪些键。缓存复用判定首选 _code_variable_reads（代码必读键），
    # 仅当代码无法静态分析时才退回以该快照做保守子集检查。
    variable_keys: tuple[str, ...]
    variable_types: dict[str, str]  # 变量类型字典 {key: type_name}
    code: str  # 生成的代码
    embedding: np.ndarray | None = None  # 指令的embedding（用于相似度计算）
    env_class_type: str = ""  # 接入的env module classes指纹，仅一致时才能使用
    entry_id: int | None = None  # 数据库中的条目ID（持久化时使用）
    success_count: int = 0  # 成功执行次数
    failure_count: int = 0  # 失败执行次数
    last_used: datetime = field(default_factory=datetime.now)  # 最后使用时间
    created_at: datetime = field(default_factory=datetime.now)  # 创建时间

    @property
    def total_usage(self) -> int:
        """总使用次数"""
        return self.success_count + self.failure_count

    @property
    def success_rate(self) -> float:
        """成功率"""
        total = self.success_count + self.failure_count
        return self.success_count / total if total > 0 else 0.0


# ═══════════════════════════════════════════════════════════
# Template cache reuse criterion: what the code actually reads
# ═══════════════════════════════════════════════════════════

# _code_variable_reads 结果按代码文本缓存：dedup 路径会整段覆盖 entry.code，
# 按内容做键天然自失效；纯 CPU、仅事件循环内同步调用，无需加锁。
_code_reads_memo: dict[str, frozenset[str] | None] = {}
_CODE_READS_MEMO_MAX = 8192


class _ExecutionGuards(ast.NodeTransformer):
    """Instrument generated Python; environment tools stay on their owner loop.

    These guards bound Python loops and restrict reflection inside numerical
    workers. Environment tools execute on their original owner event loop.
    """

    def __init__(self, is_async: bool) -> None:
        self.is_async = is_async

    def _check(self) -> ast.Expr:
        call = ast.Call(
            func=ast.Name(id="__check_deadline__", ctx=ast.Load()), args=[], keywords=[]
        )
        if self.is_async:
            call.func.id = "__async_check_deadline__"
            return ast.Expr(value=ast.Await(value=call))
        return ast.Expr(value=call)

    def visit_Attribute(self, node: ast.Attribute) -> ast.AST:
        self.generic_visit(node)
        if isinstance(node.ctx, ast.Load):
            return ast.copy_location(
                ast.Call(
                    func=ast.Name(id="__safe_getattr__", ctx=ast.Load()),
                    args=[node.value, ast.Constant(value=node.attr)],
                    keywords=[],
                ),
                node,
            )
        return node

    def _visit_function(self, node: ast.AST, is_async: bool) -> ast.AST:
        previous = self.is_async
        self.is_async = is_async
        self.generic_visit(node)
        # Preserve a function docstring if present.
        offset = int(
            bool(
                node.body
                and isinstance(node.body[0], ast.Expr)
                and isinstance(node.body[0].value, ast.Constant)
                and isinstance(node.body[0].value.value, str)
            )
        )
        node.body.insert(offset, self._check())
        self.is_async = previous
        return node

    def visit_FunctionDef(self, node: ast.FunctionDef) -> ast.AST:
        return self._visit_function(node, False)

    def visit_AsyncFunctionDef(self, node: ast.AsyncFunctionDef) -> ast.AST:
        return self._visit_function(node, True)

    def visit_For(self, node: ast.For) -> ast.AST:
        self.generic_visit(node)
        node.body.insert(0, self._check())
        return node

    visit_While = visit_For
    visit_AsyncFor = visit_For

    def visit_comprehension(self, node: ast.comprehension) -> ast.AST:
        self.generic_visit(node)
        node.iter = ast.Call(
            func=ast.Name(
                id="__deadline_aiter__" if node.is_async else "__deadline_iter__",
                ctx=ast.Load(),
            ),
            args=[node.iter],
            keywords=[],
        )
        return node


@dataclass(frozen=True)
class _PreparedExecution:
    """Immutable program preparation; no request state or deadline is retained."""

    plan: tuple | None = None
    program: str | None = None
    program_key: str = ""
    is_async: bool = False
    error: str = ""

    @property
    def accepted(self):
        return self.plan is not None or self.program is not None


def _execution_policy(router: "CodeGenRouter | type[CodeGenRouter]") -> tuple[Any, ...]:
    # Mutable deployment/test policy changes must invalidate prior validation.
    return (
        frozenset(router.ALLOWED_BUILTINS),
        frozenset(router.ALLOWED_MODULES),
        frozenset(router.DANGEROUS_MODULES),
        frozenset(router.FORBIDDEN_AST_NODES),
        Config.CODE_EXEC_BACKEND,
        CodeStage._validate_code_safety.__code__,
        CodeStage._validate_code_safety,
    )


@lru_cache(maxsize=128)
def _prepare_execution_cached(code: str, policy: tuple[Any, ...]) -> _PreparedExecution:
    validator = policy[-1]
    # The validator and cache key share this immutable policy snapshot.
    snapshot = types.SimpleNamespace(
        ALLOWED_BUILTINS=policy[0],
        ALLOWED_MODULES=policy[1],
        DANGEROUS_MODULES=policy[2],
        FORBIDDEN_AST_NODES=policy[3],
    )
    safe, reason = validator(snapshot, code)
    if not safe:
        return _PreparedExecution(error=reason)
    tree = ast.parse(code)
    from agentsociety2.env.codegen_plan import compile_plan

    plan = (
        compile_plan(tree, snapshot.ALLOWED_BUILTINS)
        if policy[4] == "process"
        else None
    )
    if plan is not None:
        return _PreparedExecution(plan=plan)
    is_async = any(
        isinstance(node, (ast.Await, ast.AsyncFor, ast.AsyncWith))
        for node in ast.walk(tree)
    )
    tree = _ExecutionGuards(is_async).visit(tree)
    if is_async:
        function = ast.AsyncFunctionDef(
            name="_generated_main",
            args=ast.arguments(
                posonlyargs=[], args=[], kwonlyargs=[], kw_defaults=[], defaults=[]
            ),
            body=tree.body,
            decorator_list=[],
        )
        tree = ast.Module(body=[function], type_ignores=[])
    compiled = compile(
        ast.fix_missing_locations(tree),
        "<generated_async>" if is_async else "<generated>",
        "exec",
    )
    wire = marshal.dumps(compiled)
    return _PreparedExecution(
        program=base64.b64encode(wire).decode("ascii"),
        program_key=hashlib.sha256(wire).hexdigest(),
        is_async=is_async,
    )


def _prepare_execution(
    code: str, router: "CodeGenRouter | type[CodeGenRouter]"
) -> _PreparedExecution:
    try:
        if (
            len(code) > 1024 * 1024
            or len(code.encode("utf-8", errors="surrogatepass")) > 1024 * 1024
        ):
            return _PreparedExecution(error="Generated source exceeds 1 MiB")
        policy = _execution_policy(router)
        # Bound both entry count and retained source bytes. Large programs still
        # receive the same checks, but are not retained in the process-wide cache.
        if (
            len(code) > 65536
            or len(code.encode("utf-8", errors="surrogatepass")) > 65536
        ):
            return _prepare_execution_cached.__wrapped__(code, policy)
        return _prepare_execution_cached(code, policy)
    except Exception as exc:
        # Resource failures are request-local errors, not cached static verdicts.
        return _PreparedExecution(error=f"Code preparation failed: {exc}")


def _is_variables_mapping_expr(node: ast.AST | None, aliases: set[str]) -> bool:
    """node 是否（直接或经别名）指向 ``ctx['variables']`` 映射本身。"""
    if isinstance(node, ast.Name):
        return node.id in aliases
    if isinstance(node, ast.Subscript):
        return (
            isinstance(node.value, ast.Name)
            and node.value.id == "ctx"
            and isinstance(node.slice, ast.Constant)
            and node.slice.value == "variables"
        )
    if isinstance(node, ast.Call):
        return (
            isinstance(node.func, ast.Attribute)
            and node.func.attr == "get"
            and isinstance(node.func.value, ast.Name)
            and node.func.value.id == "ctx"
            and bool(node.args)
            and isinstance(node.args[0], ast.Constant)
            and node.args[0].value == "variables"
        )
    return False


def _compute_code_variable_reads(code: str) -> frozenset[str] | None:
    try:
        tree = ast.parse(code)
    except SyntaxError:
        return None

    # 第一遍：收集指向 variables 映射的别名（含链式别名 w = v），迭代到不
    # 动点；出现无法跟踪的绑定（元组/属性目标、别名改绑）即整体不可分析。
    assigns = [n for n in ast.walk(tree) if isinstance(n, (ast.Assign, ast.AnnAssign))]
    aliases: set[str] = set()
    while True:
        grew = False
        for node in assigns:
            value = node.value
            targets = node.targets if isinstance(node, ast.Assign) else [node.target]
            for target in targets:
                alias_val = _is_variables_mapping_expr(value, aliases) or (
                    isinstance(value, ast.Name) and value.id in aliases
                )
                if isinstance(target, ast.Name):
                    if alias_val and target.id not in aliases:
                        aliases.add(target.id)
                        grew = True
                    elif target.id in aliases and not alias_val:
                        return None  # 别名被改绑到其他对象，后续读取无法判定
                elif alias_val:
                    return None  # 映射逃逸到属性/元组等目标，无法跟踪
        if not grew:
            break

    # 第二遍：对映射的每种使用都必须能静态判定——常量下标计入必读键；
    # .get 带默认值语义、缺键不抛错，不计入；其余任何形态（动态下标、
    # .items()、传参、迭代等）一律整体判为不可分析。
    required: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Subscript) and _is_variables_mapping_expr(
            node.value, aliases
        ):
            sl = node.slice
            if isinstance(sl, ast.Constant) and isinstance(sl.value, str):
                required.add(sl.value)
            else:
                return None  # 动态键
            continue
        if (
            isinstance(node, ast.Attribute)
            and node.attr == "get"
            and _is_variables_mapping_expr(node.value, aliases)
        ):
            continue
        if isinstance(node, (ast.Assign, ast.AnnAssign)) and _is_variables_mapping_expr(
            node.value, aliases
        ):
            continue
        for child in ast.iter_child_nodes(node):
            if _is_variables_mapping_expr(child, aliases):
                return None
    return frozenset(required)


def _code_variable_reads(code: str) -> frozenset[str] | None:
    """静态提取代码必读的 ``ctx['variables']`` 键。

    返回 ``None`` 表示代码以无法静态分析的形态使用了 variables（动态下标、迭代、别名逃逸等），调用方需退回保守判据。
    """
    if code in _code_reads_memo:
        return _code_reads_memo[code]
    result = _compute_code_variable_reads(code)
    if len(_code_reads_memo) >= _CODE_READS_MEMO_MAX:
        _code_reads_memo.clear()
    _code_reads_memo[code] = result
    return result


def _entry_usable_with(entry: CacheEntry, current_keys: set[str]) -> bool:
    """缓存条目的代码能否在当前这组 variables 下复用。

    首选“代码必读变量 ⊆ 当前变量”（多带的无关键不构成障碍，缺必读键才否决）；代码不可静态分析时退回“``variable_keys`` ⊆ 当前变量”的保守旧判据。
    """
    reads = _code_variable_reads(entry.code)
    if reads is None:
        return set(entry.variable_keys) <= current_keys
    return reads <= current_keys


# ═══════════════════════════════════════════════════════════
# AST guard: ensure LLM-generated code awaits async tool calls
# ═══════════════════════════════════════════════════════════


def _collect_async_tool_names(router: "CodeGenRouter") -> set[str]:
    """收集所有 env 模块中 async ``@tool`` 方法的方法名。

    供 :func:`_ensure_await_async_calls` 判断 LLM 生成代码中哪些调用需要 ``await`` 。
    """
    names: set[str] = set()
    for module in router._modules.values():
        for entry in getattr(module, "_llm_tools", []):
            name = entry.get("function", {}).get("name", "")
            if not name:
                continue
            fn = getattr(module, name, None)
            if fn is not None and inspect.iscoroutinefunction(fn):
                names.add(name)
    return names


class _EnsureAwaitTransformer(ast.NodeTransformer):
    """把对已知 async 函数的调用包进 ``Await`` 节点。

    若 LLM 忘记在 async 工具调用前加 ``await``(如
    ``person = get_person(agent_id)``),本 transformer 会在 AST 层面把它改写成 ``person = await get_person(agent_id)``——不用正则、无误报。

    已 await 的调用保持原样(``visit_Await`` 跳过直接子级 Call,但仍会访问其参数,以处理嵌套的未 await 调用)。
    """

    def __init__(self, async_names: set[str]) -> None:
        self._async_names = async_names

    def _targets_async(self, node: ast.Call) -> bool:
        func = node.func
        if isinstance(func, ast.Attribute) and func.attr in self._async_names:
            return True
        return bool(isinstance(func, ast.Name) and func.id in self._async_names)

    def visit_Await(self, node: ast.Await) -> Any:
        """不访问被 await 的 Call 本身(防止二次包裹)。

        但一定要访问其 args/kwargs(嵌套调用可能需要 await)。
        """
        if isinstance(node.value, ast.Call):
            call = node.value
            call.args = [self.visit(arg) for arg in call.args]
            for kw in call.keywords:
                kw.value = self.visit(kw.value)
        return node

    def visit_Call(self, node: ast.Call) -> Any:
        self.generic_visit(node)  # nested calls in args first
        if self._targets_async(node):
            return ast.Await(value=node)
        return node


def _ensure_await_async_calls(code: str, async_names: set[str]) -> str:
    """对生成代码做 AST 变换,使 async 工具调用带上 ``await`` 。

    多层防护(Layer 1):
    - 解析代码 → AST。
    - 把每个未 await 的 async 工具 Call 包进 Await 节点。
    - unparse 回源码。

    Layer 2-3(已存在):
    - ``clean_coroutines_from_results`` 捕获 results 中的 coroutine。
    - 执行失败时的错误反馈重试。

    解析出错(SyntaxError)时回退为原始代码。
    """
    if not async_names:
        return code
    try:
        tree = ast.parse(code)
        tree = _EnsureAwaitTransformer(async_names).visit(tree)
        ast.fix_missing_locations(tree)
        return ast.unparse(tree)
    except SyntaxError:
        return code


OBSERVE_INSTRUCTION = (
    "Generate code that calls every available observe tool for this agent, "
    "extracting the agent id (agent_id / id / person_id) from ctx. After "
    "collecting the results, print a concise natural-language summary of the "
    "agent's current situation (status, location, ongoing activity/event, and "
    "anything notable) as complete sentences — this summary is shown to the "
    "agent verbatim. Also store the raw results in results['observations']."
)
STATISTICS_INSTRUCTION = "Collect environment statistics by calling all available statistics tools. Store all statistics results in results['statistics']."


_TemplateKey = tuple[str, bool, frozenset[tuple[str, type]]]


@dataclass
class AskContext:
    """
    一次ask调用所需的完整状态，在管道各阶段之间传递。
    """

    # === 输入 ===
    ctx: dict
    instruction: str
    readonly: bool
    template_mode: bool

    # === 预处理后 ===
    variables: dict = field(default_factory=dict)
    instruction_stripped: str = ""
    is_observe_or_statistics: bool = False
    resolved_instruction: str = ""  # <observe>/<statistics> 解析后的实际指令

    # === Code 获取 (责任链) ===
    code: str | None = None
    cache_entry: Optional["CacheEntry"] = None
    cache_miss_reason: str | None = None
    template_fill_key: _TemplateKey | None = None
    code_source: str | None = None  # "predefined" | "cache" | "llm" | "builtin"
    normalized_from: str | None = None  # 归一层命中的语义类(未命中/关闭为 None)

    # === LLM 重试状态 ===
    retry_count: int = 0
    previous_code: str | None = None
    previous_errors: list[str] = field(default_factory=list)
    codegen_error: str | None = None  # 输出截断等不可用语法重试修复的错误
    dialog_history: list[AllMessageValues] = field(default_factory=list)

    # === 执行结果 ===
    execution_result: dict[str, Any] | None = None
    execution_attempted: bool = False  # 是否尝试过执行代码（供 observer 统计）
    success_data: dict[str, Any] | None = (
        None  # 成功时的 {ctx, instruction, results, process_text, status, error, code}
    )

    # === 输出 ===
    final_answer: str = ""
    results: dict = field(default_factory=dict)
    early_return: tuple[dict, str] | None = None  # 非 None 表示提前返回，不再继续管道
    token_usage_responses: list[dict[str, int]] = field(
        default_factory=list
    )  # 每次 LLM 调用的 token 使用，供 observer 统计

    def __post_init__(self):
        self.instruction_stripped = self.instruction.strip()
        self.is_observe_or_statistics = self.instruction_stripped in (
            "<observe>",
            "<statistics>",
        )
        self.variables = self.ctx.get("variables", {})
        self.resolved_instruction = self.instruction
        if self.instruction_stripped == "<observe>":
            self.resolved_instruction = OBSERVE_INSTRUCTION
        elif self.instruction_stripped == "<statistics>":
            self.resolved_instruction = STATISTICS_INSTRUCTION


def _get_debug_info(description: str = "") -> str:
    """获取当前文件、行号和阶段描述的调试信息"""
    frame = inspect.currentframe()
    if frame and frame.f_back:
        caller_frame = frame.f_back
        filename = os.path.basename(caller_frame.f_code.co_filename)
        lineno = caller_frame.f_lineno
        return f"[{filename}:{lineno}] {description}"
    return description


async def clean_coroutines_from_results(results: dict) -> dict:
    """递归检查 results 中的未 await 的 coroutine 并 await 获取其值。供 CodeStage 使用。"""
    visited: set[int] = set()

    async def clean_value(value: Any) -> Any:
        if inspect.iscoroutine(value):
            try:
                return await value
            except Exception as e:
                get_logger().warning(f"Failed to await coroutine: {e!s}")
                return f"<unawaited_coroutine: {type(value).__name__}>"
        elif isinstance(value, dict):
            obj_id = id(value)
            if obj_id in visited:
                return "<circular_reference>"
            visited.add(obj_id)
            try:
                return {k: await clean_value(v) for k, v in value.items()}
            finally:
                visited.remove(obj_id)
        elif isinstance(value, (list, tuple)):
            obj_id = id(value)
            if obj_id in visited:
                return "<circular_reference>"
            visited.add(obj_id)
            try:
                cleaned = [await clean_value(item) for item in value]
                return cleaned if isinstance(value, list) else tuple(cleaned)
            finally:
                visited.remove(obj_id)
        return value

    return await clean_value(results)


def _get_env_class_type_key(env_modules: list) -> str:
    """根据 env module classes 生成可读的标识字符串。相同 env 配置（模块类型和名称）产生相同 key，用于缓存隔离。返回 human-readable 的 JSON，便于直接查看缓存内容。"""
    keys = []
    for m in env_modules:
        cls = m.__class__
        full_name = f"{cls.__module__}.{cls.__qualname__}"
        keys.append((m.name, full_name))
    return json.dumps(sorted(keys), sort_keys=True, ensure_ascii=False)


def _strip_code_fence(text: str) -> str:
    stripped = text.strip()
    if "```" not in stripped:
        return stripped
    # Valid Python can contain Markdown as string data. Preserve that program.
    try:
        ast.parse(stripped)
        return stripped
    except SyntaxError:
        pass
    opening = re.search(
        r"(?im)^[ \t]*```(?:python|py)[ \t]*\r?\n|\A```[ \t]*\r?\n", stripped
    )
    if opening is None:
        return stripped
    body = stripped[opening.end() :]
    closing = re.search(r"(?m)^[ \t]*```[ \t]*\r?$", body)
    return (body[: closing.start()] if closing else body).strip()


def _compact_results_text(results: dict[str, Any]) -> str:
    try:
        return json.dumps(
            results, ensure_ascii=False, separators=(",", ":"), default=str
        )
    except TypeError:
        return str(results)


def _build_deterministic_final_answer(
    router: "CodeGenRouter", success_data: dict[str, Any]
) -> str:
    time_tag = f"[{router.t.strftime('%A')}, {router.t.strftime('%Y-%m-%d %H:%M:%S')}]"
    status = success_data.get("status", "unknown")
    results = success_data.get("results", {})
    reason = results.get("reason") or success_data.get("error")
    process_text = _strip_code_fence(success_data.get("process_text", ""))

    if status in {"fail", "error"} and reason:
        body = str(reason).strip()
    elif process_text and process_text != "无输出":
        body = process_text
    elif reason:
        body = str(reason).strip()
    else:
        body = _compact_results_text(results)

    return f"{time_tag} {body}" if body else time_tag


#: 缓存帧魔数(4 字节)——旧格式(裸 pickle)无此前缀,首载即弃。
_CACHE_MAGIC = b"AS2C"
_CACHE_SECRET_FILE = os.path.join(os.path.expanduser("~"), ".agentsociety_cache_secret")


def _cache_secret() -> bytes:
    """取本机缓存签名密钥(惰性生成,0600 权限)。

    :returns: 32 字节密钥。
    """
    from agentsociety2.cache_integrity import cache_secret

    return cache_secret(_CACHE_SECRET_FILE)


class TemplateCacheDB:
    """持久化模板缓存，支持跨运行共用。使用 pickle 文件存储，FAISS 进行 embedding 相似度搜索。缓存按 ``env_class_type`` 隔离，仅 env 类型一致时才能命中。"""

    def __init__(
        self,
        cache_path: str,
        embedding_dims: int,
        max_size_per_env: int = 1000,
    ):
        """设置模板缓存文件和各环境的容量，创建父目录。

        :param cache_path: 缓存文件路径。
        :param embedding_dims: 指令向量的维度。
        :param max_size_per_env: 每种环境组合保留的模板数上限。
        """
        self._cache_path = cache_path
        self._embedding_dims = embedding_dims
        self._max_size_per_env = max_size_per_env
        self._lock_path = f"{cache_path}.lock"
        os.makedirs(os.path.dirname(cache_path), exist_ok=True)

    @contextmanager
    def _locked(self):
        """跨进程串行化缓存的 read-modify-write。

        模板缓存默认位于用户 HOME、被多个 env-router actor/实验共享；没有
        文件锁时并发写入会互相覆盖条目。

        :returns: 上下文管理器；POSIX 下持有 ``flock``，其他平台退化为进程内。
        """
        if fcntl is None:
            self._process_lock = getattr(self, "_process_lock", threading.Lock())
            with self._process_lock:
                yield
            return
        fd = os.open(self._lock_path, os.O_RDWR | os.O_CREAT, 0o600)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX)
            yield
        finally:
            fcntl.flock(fd, fcntl.LOCK_UN)
            os.close(fd)

    def _load_data(self) -> dict:
        """从带完整性校验的缓存文件加载数据。

        反序列化 pickle 等价于执行任意代码——缓存文件若被篡改即 RCE
        入口(bandit B301,2026-10-19 安全审计)。改用 HMAC 帧格式:
        ``MAGIC + hmac_sha256(payload) + payload``;签名不匹配即拒绝加载(视为损坏,回退空缓存),密钥为安装期生成的本机随机密钥。旧格式(裸 pickle)首次加载即弃,重建新格式缓存。
        """
        if not os.path.exists(self._cache_path):
            return {"next_id": 1, "by_env": {}}
        try:
            raw = Path(self._cache_path).read_bytes()
            if not raw.startswith(_CACHE_MAGIC) or len(raw) < 36:
                get_logger().warning(
                    "Template cache has legacy/corrupt format; rebuilding"
                )
                return {"next_id": 1, "by_env": {}}
            digest = hmac.new(_cache_secret(), raw[36:], hashlib.sha256).digest()
            if not hmac.compare_digest(digest, raw[4:36]):
                get_logger().warning(
                    "Template cache integrity check failed; refusing to load"
                )
                return {"next_id": 1, "by_env": {}}
            return pickle.loads(raw[36:])
        except Exception as e:
            get_logger().warning(f"Failed to load cache from {self._cache_path}: {e}")
            return {"next_id": 1, "by_env": {}}

    def _save_data(self, data: dict) -> None:
        """以 HMAC 完整性帧保存缓存数据。

        :param data: 待持久化的缓存 dict。
        :returns: 无返回值。
        """
        payload = pickle.dumps(data, protocol=pickle.HIGHEST_PROTOCOL)
        frame = (
            _CACHE_MAGIC
            + hmac.new(_cache_secret(), payload, hashlib.sha256).digest()
            + payload
        )
        tmp = f"{self._cache_path}.{os.getpid()}.{time.time_ns()}.tmp"
        with open(tmp, "wb") as f:
            f.write(frame)
        os.replace(tmp, self._cache_path)

    def load_entries(
        self, env_class_type: str
    ) -> tuple[list[CacheEntry], Optional["faiss.Index"], list[int]]:
        """加载指定 ``env_class_type`` 的缓存条目并构建 FAISS 索引。
        :returns: (entries, ``faiss_index``, ``faiss_entry_indices``)
        """
        data = self._load_data()
        raw = data.get("by_env", {}).get(env_class_type, [])
        raw = sorted(raw, key=lambda e: e.last_used, reverse=True)[
            : self._max_size_per_env
        ]

        entries: list[CacheEntry] = []
        embeddings: list[np.ndarray] = []
        entry_indices: list[int] = []

        for i, e in enumerate(raw):
            e.env_class_type = env_class_type
            entries.append(e)
            if e.embedding is not None:
                embeddings.append(e.embedding)
                entry_indices.append(i)

        if not embeddings:
            return entries, None, []

        emb_array = np.asarray(embeddings, dtype=np.float32).copy()
        faiss.normalize_L2(emb_array)
        index = faiss.IndexFlatIP(len(embeddings[0]))
        index.add(emb_array)
        return entries, index, entry_indices

    def add_entry(
        self,
        env_class_type: str,
        entry: CacheEntry,
    ) -> int:
        """新增缓存条目并持久化。返回新条目的 id。"""
        with self._locked():
            data = self._load_data()
            next_id = data.get("next_id", 1)
            by_env = data.setdefault("by_env", {})
            lst = by_env.setdefault(env_class_type, [])

            entry.entry_id = next_id
            entry.env_class_type = env_class_type
            lst.append(entry)
            lst.sort(key=lambda e: e.last_used, reverse=True)
            by_env[env_class_type] = lst[: self._max_size_per_env]

            data["next_id"] = next_id + 1
            self._save_data(data)
            return next_id

    def update_entry(
        self,
        env_class_type: str,
        entry_id: int,
        success: bool,
        code: str,
    ) -> None:
        """更新已有条目的统计和代码。"""
        with self._locked():
            data = self._load_data()
            lst = data.get("by_env", {}).get(env_class_type, [])
            for e in lst:
                if e.entry_id == entry_id:
                    e.last_used = datetime.now()
                    e.code = code
                    if success:
                        e.success_count += 1
                    else:
                        e.failure_count += 1
                    break
            self._save_data(data)

    def clear_env_cache(self, env_class_type: str) -> None:
        """清空指定 ``env_class_type`` 的所有缓存条目。"""
        with self._locked():
            data = self._load_data()
            data.setdefault("by_env", {}).pop(env_class_type, None)
            self._save_data(data)

    def find_by_instruction(
        self,
        env_class_type: str,
        instruction_template: str,
    ) -> CacheEntry | None:
        """按 ``instruction_template`` 查找已有条目（用于更新而非新增）。"""
        data = self._load_data()
        lst = data.get("by_env", {}).get(env_class_type, [])
        for e in lst:
            if e.instruction_template == instruction_template:
                return e
        return None


# ==================== 观察者模式 ====================
# 所有 observer 仅在流程结束时被调用一次，根据完整 context 记录必要内容


class AskObserver(Protocol):
    """Ask流程观察者协议：流程结束后接收最终 context"""

    async def on_final(self, context: AskContext) -> None:
        """接收请求结束时的上下文。

        :param context: 包含代码来源、结果及失败信息的请求上下文。
        """
        ...


# ==================== 责任链：Code 获取 ====================


class CodeProvider(Protocol):
    """Code 获取责任链节点协议，Predefined 最优先"""

    @property
    def name(self) -> str:
        """提供者名称，用于 ``context.code_source``"""
        ...

    async def get_code(
        self, context: AskContext, router: "CodeGenRouter"
    ) -> str | None:
        """返回代码则链终止，返回 None 则传递至下一节点"""
        ...


# ==================== 管道-过滤器 ====================


class PipelineStage(Protocol):
    """管道阶段协议，接收 AskContext，返回可能被修改的 AskContext"""

    async def process(self, context: AskContext, router: "CodeGenRouter") -> AskContext:
        """执行一个路由阶段。

        :param context: 上一阶段传入的请求状态。
        :param router: 提供工具、模型和缓存的路由器。
        :returns: 交给下一阶段的上下文。
        """
        ...


# --- 观察者具体实现：统一在 on_final 中根据 context 记录 ---


class CacheStatsObserver:
    """根据最终 context 更新 CacheStats 统计"""

    def __init__(self, router: "CodeGenRouter"):
        """绑定需要统计缓存命中的路由器。

        :param router: 持有统计计数器和更新锁的实例。
        """
        self._router = router

    async def on_final(self, context: AskContext) -> None:
        """按代码来源更新请求量、预定义代码命中和模板缓存统计。

        :param context: 已完成请求的代码来源和缓存匹配信息。
        """
        async with self._router._cache_stats_lock:
            self._router._cache_stats.request_count += 1
            if context.code_source in ("predefined", "builtin"):
                self._router._cache_stats.predefined_hit_count += 1
            elif context.cache_entry:
                self._router._cache_stats.cache_hit_count += 1
            elif context.template_mode and not context.is_observe_or_statistics:
                self._router._cache_stats.cache_miss_count += 1
            if context.execution_attempted:
                if context.success_data:
                    self._router._cache_stats.code_execution_success_count += 1
                else:
                    self._router._cache_stats.code_execution_failure_count += 1
                self._router._cache_stats.total_code_retry_count += context.retry_count
            for tu in context.token_usage_responses:
                self._router._cache_stats.total_input_tokens += tu.get(
                    "input_tokens", 0
                )
                self._router._cache_stats.total_output_tokens += tu.get(
                    "output_tokens", 0
                )


class CacheAddObserver:
    """执行成功后根据条件写入缓存"""

    def __init__(self, router: "CodeGenRouter"):
        """为路由器创建模板写入观察器。

        :param router: 接收新模板的路由器。
        """
        self._router = router

    @staticmethod
    async def _add_to_cache(
        router: "CodeGenRouter",
        instruction: str,
        variables: dict,
        code: str,
        success: bool = True,
    ) -> None:
        if not router._template_cache_enabled:
            return
        # Embedding（可能是一次 embedding HTTP 调用）必须在 _template_cache_lock
        # 之外计算：该锁同时守护 _lookup（每次 ask），锁内 await 会把并行 ask 串行
        # 化到 embedding 端点的延迟上。_compute_embedding 自带缓存与独立锁，
        # 并发调用安全；锁内剩余工作（DB 查询/faiss 更新）是纯 CPU，仍串行。
        embedding = await CacheCodeProvider._compute_embedding(router, instruction)
        async with router._template_cache_lock:
            # variable_keys 是"本次调用传了哪些键"的快照，语义见 CacheEntry 注释
            variable_keys = tuple(sorted(variables.keys()))
            variable_types = {k: type(v).__name__ for k, v in variables.items()}
            existing = router._cache_db.find_by_instruction(
                router._env_class_type_key, instruction
            )
            if existing and existing.entry_id is not None:
                router._cache_db.update_entry(
                    router._env_class_type_key, existing.entry_id, success, code
                )
                for e in router._cache_entries:
                    if e.instruction_template == instruction:
                        e.last_used = datetime.now()
                        e.code = code
                        if success:
                            e.success_count += 1
                        else:
                            e.failure_count += 1
                        break
                return
            entry = CacheEntry(
                instruction_template=instruction,
                variable_keys=variable_keys,
                variable_types=variable_types,
                code=code,
                embedding=embedding,
                env_class_type=router._env_class_type_key,
                success_count=1 if success else 0,
                failure_count=0 if success else 1,
            )
            new_id = router._cache_db.add_entry(router._env_class_type_key, entry)
            entry.entry_id = new_id
            idx = len(router._cache_entries)
            router._cache_entries.append(entry)
            if embedding is not None:
                router._cache_faiss_entry_indices.append(idx)
                emb = embedding.astype(np.float32).reshape(1, -1).copy()
                faiss.normalize_L2(emb)
                if router._cache_faiss_index is None:
                    router._cache_faiss_index = faiss.IndexFlatIP(emb.shape[1])
                assert router._cache_faiss_index is not None
                router._cache_faiss_index.add(emb)

    async def on_final(self, context: AskContext) -> None:
        """缓存未命中时保存成功执行的模板，跳过观察和统计指令。

        :param context: 含指令、变量及成功代码的请求上下文。
        """
        if context.success_data is None:
            return
        sd = context.success_data
        if (
            context.template_mode
            and not context.cache_entry
            and not context.is_observe_or_statistics
        ):
            await self._add_to_cache(
                self._router,
                context.instruction,
                context.variables,
                sd["code"],
                success=True,
            )


# --- Code Provider 责任链具体实现 ---


class PredefinedCodeProvider:
    """预定义代码提供者，优先级最高（<observe> / <statistics>）"""

    @property
    def name(self) -> str:
        """预定义代码来源标识 ``predefined``。"""
        return "predefined"

    async def get_code(
        self, context: AskContext, router: "CodeGenRouter"
    ) -> str | None:
        """为观察或统计指令选择预定义代码。

        :param context: 包含去除首尾空白后指令的上下文。
        :param router: 保存观察和统计代码的路由器。
        :returns: 对应代码，不匹配或未设置时返回 ``None``。
        """
        if not context.is_observe_or_statistics:
            return None
        if context.instruction_stripped == "<observe>":
            return router._observe_code if router._observe_code else None
        if context.instruction_stripped == "<statistics>":
            return router._statistics_code if router._statistics_code else None
        return None


#: 高频语义类归一规则(codegen 长尾审计 2026-10-28;L0 回放验证 58→9)。
#: 顺序敏感;保守设计:未命中返回原样(继续走 Cache/LLM 既有链)。
_NORMALIZE_RULES: list[tuple[str, "re.Pattern[str]", str]] = [
    (
        "status_query",
        re.compile(
            r"^(?:please\s+)?(?:report|get|observe|check|query|show|tell me|"
            r"confirm|what is)\s+"
            r"(?:the\s+|my\s+|agent\s+\{?[a-z_0-9]*\}?[’']s\s+)*"
            r".{0,60}?(?:status|position|location|state)"
            r"(?:.{0,80})?"
            r"[.?!]?\s*$",
            re.IGNORECASE,
        ),
        "Report current status and location of {detail}",
    ),
    (
        "move",
        re.compile(
            r"^(?:use\s+move_to:\s*|move\s+)?"
            r"(?:person\s+|agent\s+)?"
            r"(\{[a-z_0-9]+\}|[a-z_0-9]+|\d+)\s*[,.]?\s*"
            r"(?:to\s+|target\s+)?"
            r"(.*?)\s+"
            r"(?:by|using|via|with|mode)\s+"
            r"(walking|driving|cycling|transit|bus|car|\{[a-z_]+\})"
            r"(?:\s|\.|,|$)",
            re.IGNORECASE,
        ),
        "Move {who} to {target} using {mode}",
    ),
    (
        "poi_recommend",
        re.compile(r"^use\s+recommend_poi_by_gravity\b", re.IGNORECASE),
        "USE_RECOMMEND_POI_BY_GRAVITY_TEMPLATE",
    ),
    (
        "poi_search",
        re.compile(
            r"^(?:list|find|search for|search|look for)\s+"
            r"(?:nearby\s+|near\s+|the\s+|some\s+|a few\s+|"
            r"around\s+person\s+\{?[a-z_0-9]*\}?[’']s\s+)*"
            r"(?:POIs\s+)?(?:of\s+category\s+|of\s+)?"
            r"([a-z_ ]+?)\s*"
            r"(?:POIs|POI|places)\s*"
            r"(?:near|around|within)\b(.+)$"
            r"|^(?:list|find|search for|search|look for)\s+"
            r"(?:nearby\s+)?([a-z_ ]+?)\s+(?:near|around|within)\b(.+)$",
            re.IGNORECASE,
        ),
        "Find {category} POIs {scope}",
    ),
]


def normalize_env_instruction(instruction: str) -> tuple[str | None, str]:
    """高频语义类指令归一(L0 验证:batchJ 357 条回放 llm 58→9)。

    :param instruction: agent 提交的原始 ``ask_env`` 指令。
    :returns: (规范化模板串, 语义类);未命中 (None, "unmatched")。
        规范化串是该类既有缓存模板的语义同构形态——交给 Cache 精确匹配快路径,变量覆盖由既有 ``variable_keys`` 检查把关。
    """
    text = instruction.strip()
    if text.lower() in ("<observe>", "<statistics>", "observe", "statistics"):
        return text.lower(), "observe_builtin"
    for sem_class, pattern, template in _NORMALIZE_RULES:
        m = pattern.match(text)
        if m:
            groups = [g for g in m.groups() if g is not None]
            parts = iter(groups)
            # 绑定为默认参数,避免闭包晚绑定循环变量(B023)。
            filled = re.sub(
                r"\{[a-z_]+\}", lambda _m, _it=parts: next(_it, ""), template
            )
            return filled, sem_class
    return None, "unmatched"


class NormalizedInstructionProvider:
    """指令归一提供者(优先级第二,Predefined 后 Cache 前)。

    自由措辞 × FAISS 相似度阈值的系统性失配是 codegen 长尾主因
    (57/65 miss 为 ``below_similarity_threshold``,语义 96% 已有模板)。本 provider 不产出代码——命中语义类时把 ``context.instruction``
    改写为规范化模板串并返回 None,让 CacheCodeProvider 用归一串走精确匹配快路径(复用 ``variable_keys`` 检查);类内无模板则照旧走
    FAISS/LLM(归一层不吞新语义)。

    开关:``AGENTSOCIETY_ENV_INSTRUCTION_NORMALIZE=0`` 关闭(L1 A/B
    配对的基线臂用)。
    """

    @property
    def name(self) -> str:
        """指令规范化阶段的标识 ``normalize``。"""
        return "normalize"

    async def get_code(
        self, context: AskContext, router: "CodeGenRouter"
    ) -> str | None:
        """原地规范化模板指令，便于后续匹配缓存。

        :param context: 记录规范化指令和原始语义类别的上下文。
        :param router: 提供规范化开关的路由器。
        :returns: 始终返回 ``None``，继续向后查找代码。
        """
        if router._instruction_normalization_enabled is False:
            return None
        if not context.template_mode or context.is_observe_or_statistics:
            return None
        norm, sem_class = normalize_env_instruction(context.instruction)
        if norm is None:
            return None
        # 归一串与原串同型(已是语义占位形态)才改写;类内无既有模板时
        # 归一串照样落 FAISS miss → LLM,行为不变
        context.instruction = norm
        context.instruction_stripped = norm
        context.normalized_from = sem_class
        return None


class CacheCodeProvider:
    """模板缓存提供者，优先级第二"""

    @property
    def name(self) -> str:
        """模板缓存来源标识 ``cache``。"""
        return "cache"

    @staticmethod
    async def _compute_embedding(
        router: "CodeGenRouter", text: str
    ) -> np.ndarray | None:
        try:
            async with router._embedding_cache_lock:
                if text in router._embedding_cache:
                    return router._embedding_cache[text]
            response = await aembedding(
                model=f"openai/{router._embedding_model}",
                input=[text],
                api_key=router._embedding_api_key,
                api_base=router._embedding_api_base,
            )
            if response and hasattr(response, "data") and len(response.data) > 0:
                emb = np.array(response.data[0]["embedding"], dtype=np.float32)
                async with router._embedding_cache_lock:
                    if len(router._embedding_cache) < 10000:
                        router._embedding_cache[text] = emb
                return emb
            return None
        except Exception as e:
            get_logger().warning(f"Failed to compute embedding: {e}")
            return None

    @staticmethod
    async def _lookup(
        router: "CodeGenRouter", instruction: str, variables: dict
    ) -> tuple[CacheEntry | None, str | None]:
        if not router._template_cache_enabled:
            return None, "template_cache_disabled"
        current_keys = set(variables.keys())
        # 精确匹配快速路径：指令串逐字符相同时无需 embedding/faiss，直接按
        # “代码必读变量 ⊆ 当前变量”判定能否复用。variable_keys 只是创建该
        # 条目时调用方传键的快照——多带无关键不该否决命中（曾把同指令
        # 6ms 级命中打成 6s 级全量 codegen），缺必读键更不该放行（缓存代码
        # max_retries=0，执行失败无回退）。同一指令可能有多条需求不同的条目，
        # 首条不满足须继续扫描。整段无 await：asyncio 单线程下原子，且
        # _cache_entries 仅追加，故无需持 _template_cache_lock。
        best_exact: CacheEntry | None = None
        saw_key_incompatible_candidate = False
        for entry in router._cache_entries:
            if entry.env_class_type != router._env_class_type_key:
                continue
            if entry.instruction_template != instruction:
                continue
            if not _entry_usable_with(entry, current_keys):
                saw_key_incompatible_candidate = True
                continue
            if best_exact is None or entry.success_count > best_exact.success_count:
                best_exact = entry
        if best_exact is not None:
            best_exact.last_used = datetime.now()
            return best_exact, None
        # 与 _add_to_cache 同理：embedding（含 HTTP）在锁外计算，_compute_embedding
        # 自带缓存与独立锁、并发安全；锁内只剩纯 CPU 的 faiss 检索，保持串行。
        emb = await CacheCodeProvider._compute_embedding(router, instruction)
        if emb is None:
            return None, "embedding_unavailable"
        async with router._template_cache_lock:
            best_match, best_sim = None, 0.0
            saw_compatible_candidate = False
            if router._cache_faiss_index and router._cache_faiss_entry_indices:
                query = np.asarray([emb], dtype=np.float32).copy()
                faiss.normalize_L2(query)
                k = min(32, router._cache_faiss_index.ntotal)
                scores, indices = router._cache_faiss_index.search(query, k)
                for score, idx in zip(scores[0], indices[0], strict=False):
                    if idx < 0:
                        break
                    entry_idx = router._cache_faiss_entry_indices[idx]
                    entry = router._cache_entries[entry_idx]
                    if entry.env_class_type != router._env_class_type_key:
                        continue
                    if not _entry_usable_with(entry, current_keys):
                        saw_key_incompatible_candidate = True
                        continue
                    saw_compatible_candidate = True
                    sim = float(score)
                    if (
                        sim >= router._template_cache_similarity_threshold
                        and sim > best_sim
                    ):
                        best_sim, best_match = sim, entry
            if best_match:
                best_match.last_used = datetime.now()
                return best_match, None
            if saw_compatible_candidate:
                return None, "below_similarity_threshold"
            if saw_key_incompatible_candidate:
                return None, "variable_keys_incompatible"
            return None, "no_similar_entry"

    async def get_code(
        self, context: AskContext, router: "CodeGenRouter"
    ) -> str | None:
        """查找匹配的代码模板，协调相同请求的并发缓存填充。

        :param context: 包含模板指令、只读约束和变量的上下文。
        :param router: 持有模板缓存及进行中请求的路由器。
        :returns: 命中时返回模板代码，否则返回 ``None``。
        """
        if (
            not router._template_cache_enabled
            or not context.template_mode
            or context.is_observe_or_statistics
        ):
            return None
        # 同一模板冷启动时只让首个请求填充缓存。等待者仍需按自己的
        # 变量重新查找、验证并执行，绝不共享工具返回值或写入结果。
        key = (
            context.instruction,
            context.readonly,
            frozenset((k, type(v)) for k, v in context.variables.items()),
        )
        # 首次生成被取消或失败时，只让一个等待者接手。若接手者也
        # 未填充缓存，余下请求独立执行，避免不可缓存模板无限串行。
        for _ in range(2):
            pending = router._template_fills.get(key)
            if pending is None:
                router._template_fills[key] = asyncio.Event()
                context.template_fill_key = key
                break
            await pending.wait()
        cache_entry, miss_reason = await self._lookup(
            router, context.instruction, context.variables
        )
        if cache_entry is not None:
            router._finish_template_fill(context)
            context.cache_entry = cache_entry
            return cache_entry.code
        context.cache_miss_reason = miss_reason
        get_logger().info(
            "Template cache miss: reason=%s instruction=%s",
            miss_reason,
            context.instruction[:100],
        )
        return None


class LLMCodegenProvider:
    """LLM 代码生成提供者，责任链最后一环，负责调用 LLM 生成代码"""

    @property
    def name(self) -> str:
        """模型生成代码的来源标识 ``llm``。"""
        return "llm"

    @staticmethod
    def _build_prompt(
        router: "CodeGenRouter",
        instruction: str,
        ctx: dict,
        readonly: bool,
        kind: str | None = None,
    ) -> str:
        key = (readonly, kind)
        tools_pyi = router._tools_pyi_dict[key]
        template_note = ""
        if isinstance(ctx.get("variables"), dict) and ctx["variables"]:
            template_note = (
                "\n## Template Mode Hint\n"
                "- Runtime values are available in ctx['variables'].\n"
                "- Prefer reading changing values from ctx['variables'] instead of hard-coding literals.\n"
                "- This keeps the instruction reusable and improves router cache hits.\n"
            )
        return f"""# Code Generation Task

You write Python code that drives simulation environment tools on behalf of a
simulated agent, then reports what happened in plain language.

## Available Environment Modules and Tools
```python
{tools_pyi}
```
```python
modules = {router._modules!r}
```

## Agent Input
<instruction>{instruction}</instruction>
```python
ctx = {ctx!r}
```
{template_note}

## What to produce
Generate ONLY Python code — no markdown fences, no prose outside the code.
Start directly with Python statements. The code must:

1. Call the right environment tools to satisfy the instruction.
2. Store anything useful in the `results` dict and ALWAYS set
   `results['status']` at the very end: `'success'`, `'in_progress'`,
   `'fail'`, or `'error'`.
3. **Report the outcome with `print()` in clear natural language.**

## CRITICAL — your prints ARE the answer
The agent does not read raw variables. The text your code `print()`s is handed
to the agent verbatim as the result of its request (there is no separate
summary step). So write it the way you would explain the result to a person:

- Write complete, readable sentences. State what was asked, what you did, and
  what the outcome was.
- Pull the meaningful fields out of the tool responses and phrase them in
  natural language, quoting concrete values (ids, times, statuses) inline.
- Do NOT print raw dicts, reprs, or terse labels like `done` / `ok` /
  `response:`. Narrate instead.
- If the action failed or had no effect, say so plainly and give the reason.
- Keep it concise — a few sentences, not a paragraph.

## Status handling
- Inspect each tool's return value for a `status` field.
- Map an explicit status: success -> `results['status'] = 'success'`; error ->
  `'fail'`; still running -> `'in_progress'`.
- A tool returning a plain value, or a dict without an error status, completed
  successfully: set `results['status'] = 'success'`.
- On failure also set `results['reason'] = "<short why>"`.

## Allowed building blocks
- `results` is an existing dictionary supplied by the executor. Update its items; never reassign or delete the `results` variable.
- In scope: `ctx`, `modules`, `results`, `print()`. Importable: collections,
  itertools, functools, operator, copy, decimal, fractions, statistics, string,
  re, datetime, json, math, random, numpy (as `np`).
- Follow each tool signature: use `await` for `async def` tools and call plain
  `def` tools directly. No dangerous operations.
- NEVER forget to set `results['status']` at the END of your code.

## Example (imitate the print style, not the exact tools)
response = await modules["MobilitySpace"].get_status(ctx["id"])
status = response.get("status", "success") if isinstance(response, dict) else "success"
if status == "success":
    loc = response.get("aoi_id")
    print(f"Checked the agent's status: it is currently at AOI {{loc}} and idle.")
    outcome = "success"
else:
    print("Could not read the agent's status from the environment.")
    outcome = "fail"
    results["reason"] = response.get("reason", "The tool reported a failure.")
results["status"] = outcome

Your generated code:"""

    @staticmethod
    def _build_error_message(previous_errors: list[str]) -> str:
        errors_text = "\n".join(
            f"- {i + 1}. {e}" for i, e in enumerate(previous_errors)
        )
        return f"""The code I generated failed during execution. Here's what went wrong:

## Errors
{errors_text}

Please analyze the errors and fix the code. Common issues: incorrect function/module names, wrong parameter types, async/await usage, type mismatches, missing imports, logic errors.

Please generate the corrected code:"""

    @staticmethod
    async def _call_llm(
        router: "CodeGenRouter", context: AskContext
    ) -> tuple[str, dict[str, int] | None]:
        try:
            response = await router.acompletion_with_system_prompt(
                model="coder",
                messages=context.dialog_history,
                max_tokens=router.max_codegen_tokens,
            )
            choice = response.choices[0]
            raw = choice.message.content or ""  # type: ignore[union-attr]
            usage = getattr(response, "usage", None)
            token_usage = None
            if usage is not None:
                token_usage = {
                    "input_tokens": getattr(usage, "prompt_tokens", 0),
                    "output_tokens": getattr(usage, "completion_tokens", 0),
                }
            if getattr(choice, "finish_reason", None) == "length":
                context.codegen_error = (
                    "Code generation truncated (finish_reason=length; "
                    f"max_codegen_tokens={router.max_codegen_tokens}; "
                    f"output_tokens={(token_usage or {}).get('output_tokens', 0)}). "
                    "No generated code was executed. Review the output budget."
                )
                get_logger().warning(context.codegen_error)
                return "", token_usage
            code = _strip_code_fence(raw)
            return code, token_usage
        except Exception as e:
            get_logger().error(f"{_get_debug_info('LLM代码生成失败')} - {e}")
            return "", None

    async def get_code(
        self, context: AskContext, router: "CodeGenRouter"
    ) -> str | None:
        """请求模型生成代码，重试时附上先前的代码和错误反馈。

        :param context: 保存当前指令、对话历史和重试状态的上下文。
        :param router: 提供环境工具说明和模型客户端的路由器。
        :returns: 生成的代码，未获取到代码时返回 ``None``。
        """
        if context.retry_count == 0:
            prompt = self._build_prompt(
                router,
                context.resolved_instruction,
                context.ctx,
                context.readonly,
                None,
            )
            context.dialog_history = [{"role": "user", "content": prompt}]
        else:
            if context.previous_code:
                context.dialog_history.append(
                    {"role": "assistant", "content": context.previous_code}
                )
            context.dialog_history.append(
                {
                    "role": "user",
                    "content": self._build_error_message(context.previous_errors),
                }
            )
        code, token_usage = await self._call_llm(router, context)
        if token_usage:
            context.token_usage_responses.append(token_usage)
        if code:
            # Layer 1 guard at generation time: ensure async tool calls use
            # ``await`` so the code stored in context.code (and thus in the
            # template cache) is already correct — no per-execution rewrite.
            code = _ensure_await_async_calls(code, _collect_async_tool_names(router))
        return code.strip() if code else None


# --- Pipeline 阶段具体实现 ---


class InitStage:
    """初始化：添加时间到 ctx，检查 ``env_modules``"""

    async def process(self, context: AskContext, router: "CodeGenRouter") -> AskContext:
        """注入仿真时间，缺少环境模块时设置提前返回的答复。

        :param context: 待初始化的请求状态。
        :param router: 提供时钟和环境模块的路由器。
        :returns: 初始化后的上下文。
        """
        router._add_current_time_to_ctx(context.ctx)
        if not router.env_modules:
            context.early_return = (
                context.ctx,
                "No environment modules available to handle the request.",
            )
        return context


class CodeStage:
    """
    代码获取（责任链）+ 验证 + 执行，含重试循环。
    Predefined -> Cache -> LLM；验证或执行失败时通过 LLM 重试。
    """

    @staticmethod
    async def _acquire_code(
        router: "CodeGenRouter", context: AskContext, retry_only: bool
    ) -> bool:
        providers = (
            router._code_provider_chain[-1:]
            if retry_only
            else router._code_provider_chain
        )
        for provider in providers:
            code = await provider.get_code(context, router)
            if code is not None:
                context.code = code
                context.code_source = provider.name
                return True
        return False

    @staticmethod
    def _validate_code_safety(router: "CodeGenRouter", code: str) -> tuple[bool, str]:
        violations = []
        try:
            tree = ast.parse(code, mode="exec")
            dangerous_functions = {
                "eval",
                "exec",
                "compile",
                "__import__",
                "open",
                "input",
            }

            def is_dangerous_module(name: str) -> bool:
                if name in router.ALLOWED_MODULES:
                    return False
                return name in router.DANGEROUS_MODULES or (
                    name.startswith("_") and name != "__future__"
                )

            def _is_truthy_constant(node: ast.expr) -> bool:
                """判断 AST 节点是否为编译期真值常量。"""
                if isinstance(node, ast.Constant):
                    return bool(node.value)
                return isinstance(node, ast.Name) and node.id in {"True", "__debug__"}

            def _loop_has_break(node: ast.AST) -> bool:
                """判断 while/for 循环体中是否含有可达的 break。"""
                for child in ast.walk(node):
                    if isinstance(child, ast.Break):
                        return True
                return False

            def _assigns_result_status(node: ast.stmt) -> bool:
                """判断语句是否为 ``results['status'] = ...`` 终态赋值(合并自 main)。"""
                targets = node.targets if isinstance(node, ast.Assign) else []
                if isinstance(node, ast.AnnAssign) and node.value is not None:
                    targets = [node.target]
                return any(
                    isinstance(target, ast.Subscript)
                    and isinstance(target.value, ast.Name)
                    and target.value.id == "results"
                    and isinstance(target.slice, ast.Constant)
                    and target.slice.value == "status"
                    for target in targets
                )

            def _has_terminal_status(statements: list[ast.stmt], known=False) -> bool:
                """Track classifications through branches and exception handlers.

                Printing or filling another result field after classification
                does not erase it. A caught exception can occur before the first
                assignment, so every handler starts from the incoming state.
                """
                for statement in statements:
                    if _assigns_result_status(statement):
                        known = True
                    elif isinstance(statement, ast.If):
                        known = _has_terminal_status(
                            statement.body, known
                        ) and _has_terminal_status(statement.orelse, known)
                    elif isinstance(statement, (ast.Try, ast.TryStar)):
                        normal = _has_terminal_status(
                            statement.body + statement.orelse, known
                        )
                        handled = all(
                            _has_terminal_status(handler.body, known)
                            for handler in statement.handlers
                        )
                        known = _has_terminal_status(
                            statement.finalbody, normal and handled
                        )
                    elif isinstance(statement, (ast.For, ast.AsyncFor, ast.While)):
                        # A loop may execute zero times or break before its else.
                        known = known and _has_terminal_status(statement.body, known)
                return known

            def _dunder_attr_name(node: ast.Attribute) -> str | None:
                """属性访问的 dunder 名;非 dunder 返回 None。

                审计修复(2026-11-04):``print.__globals__['os']`` 一类属性链直通宿主模块全局(os/sys/pickle 都在本模块顶层导入),而
                ``getattr``/``type`` 又在 ``ALLOWED_BUILTINS``——静态检查此前对属性访问零检查,三类逃逸载荷实测全部通过。dunder 属性一律
                拒绝:沙箱内合法生成的代码没有理由访问 ``__globals__``/
                ``__class__``/``__init__``/``__builtins__`` 等。
                """
                if node.attr.startswith("__") and node.attr.endswith("__"):
                    return node.attr
                return None

            def _dunder_string_arg(node: ast.Call) -> str | None:
                """``getattr(x, '__globals__')`` 一类以 dunder 字符串为名的动态访问。

                审计修复补充:dunder 名可以经 getattr/hasattr 的**字符串常量**传入,不走 Attribute 节点——只拦属性访问会漏这条变体。
                """
                if (
                    isinstance(node.func, ast.Name)
                    and node.func.id in {"getattr", "hasattr", "setattr", "delattr"}
                    and len(node.args) >= 2
                ):
                    arg = node.args[1]
                    if isinstance(arg, ast.Constant) and isinstance(arg.value, str):
                        name = arg.value
                        if name.startswith("__") and name.endswith("__"):
                            return name
                return None

            for node in ast.walk(tree):
                if isinstance(node, ast.Name) and node.id.startswith("__"):
                    violations.append(f"Reserved runtime name forbidden: {node.id}")
                if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.arg)):
                    name = node.arg if isinstance(node, ast.arg) else node.name
                    if name.startswith("__"):
                        violations.append(f"Reserved runtime name forbidden: {name}")
                if isinstance(node, ast.alias) and (
                    node.name.startswith("_")
                    or node.name == "*"
                    or (node.asname or "").startswith("__")
                ):
                    violations.append(f"Private import name forbidden: {node.name}")
                # The executor owns this output container. Rebinding it loses
                # the caller's result reference after tool effects have occurred.
                rebinds_results = (
                    (
                        isinstance(node, ast.Name)
                        and node.id == "results"
                        and isinstance(node.ctx, (ast.Store, ast.Del))
                    )
                    or (
                        isinstance(
                            node,
                            (ast.FunctionDef, ast.AsyncFunctionDef, ast.ExceptHandler),
                        )
                        and node.name == "results"
                    )
                    or (
                        isinstance(node, ast.alias)
                        and (node.asname or node.name.split(".")[0]) == "results"
                    )
                )
                if rebinds_results:
                    violations.append(
                        "Rebinding results is forbidden; update results['status'] and other fields in the supplied dictionary"
                    )
                if type(node) in router.FORBIDDEN_AST_NODES:
                    violations.append(f"Forbidden AST node type: {type(node).__name__}")
                elif isinstance(node, ast.Attribute):
                    if isinstance(node.ctx, (ast.Store, ast.Del)):
                        violations.append(
                            "Modifying object attributes is forbidden; use environment tools or returned values"
                        )
                    dunder = _dunder_attr_name(node)
                    # Runtime access permits only a type's name string.
                    if dunder and dunder != "__name__":
                        violations.append(
                            f"Dunder attribute access forbidden: .{dunder}"
                        )
                elif isinstance(node, ast.Call):
                    if (
                        isinstance(node.func, ast.Name)
                        and node.func.id in dangerous_functions
                    ):
                        violations.append(f"Dangerous function call: {node.func.id}()")
                    else:
                        # getattr/hasattr/setattr/delattr 的 dunder 字符串参数
                        dunder = _dunder_string_arg(node)
                        if dunder and dunder != "__name__":
                            violations.append(
                                f"Dunder attribute access forbidden: .{dunder}"
                            )
                        elif isinstance(
                            node.func, ast.Attribute
                        ) and node.func.attr in {
                            "eval",
                            "exec",
                            "compile",
                        }:
                            violations.append(
                                f"Dangerous method call: {node.func.attr}()"
                            )
                elif isinstance(node, ast.Import):
                    for alias in node.names:
                        if is_dangerous_module(alias.name):
                            violations.append(f"Dangerous import: import {alias.name}")
                elif (
                    isinstance(node, ast.ImportFrom)
                    and node.module
                    and is_dangerous_module(node.module)
                ):
                    violations.append(
                        f"Dangerous import: from {node.module} import ..."
                    )
                elif isinstance(node, ast.While) and _is_truthy_constant(node.test):
                    if not _loop_has_break(node):
                        violations.append(
                            "Potential infinite loop: while True without break"
                        )

            # 终态契约:分支须明确赋值,允许分类后的输出;运行时再次核对结果。
            # 禁止把结果归类为 "unknown"——
            # 公共物品博弈验证曾因模型产出 unknown 终态被误判成功。
            if not _has_terminal_status(tree.body):
                violations.append(
                    "Code must classify every normal completion path in results['status']"
                )
            # Only execution-status expressions determine this contract. An
            # unknown sender/location in business data is valid and must not
            # trigger another paid code-generation attempt.
            bindings: dict[str, list[ast.expr]] = {}
            status_values: list[ast.expr] = []
            for node in ast.walk(tree):
                if (
                    not isinstance(node, (ast.Assign, ast.AnnAssign))
                    or node.value is None
                ):
                    continue
                if _assigns_result_status(node):
                    status_values.append(node.value)
                targets = (
                    node.targets if isinstance(node, ast.Assign) else [node.target]
                )
                for target in targets:
                    if isinstance(target, ast.Name):
                        bindings.setdefault(target.id, []).append(node.value)

            def status_has_unknown(
                value: ast.AST, seen: frozenset[str] = frozenset()
            ) -> bool:
                if isinstance(value, ast.Constant):
                    return (
                        isinstance(value.value, str)
                        and value.value.strip().lower() == "unknown"
                    )
                if isinstance(value, ast.Name):
                    if value.id in seen:
                        return False
                    return any(
                        status_has_unknown(bound, seen | {value.id})
                        for bound in bindings.get(value.id, ())
                    )
                return any(
                    status_has_unknown(child, seen)
                    for child in ast.iter_child_nodes(value)
                )

            if any(status_has_unknown(value) for value in status_values):
                violations.append(
                    "Generated code must classify the outcome as success, fail, "
                    "in_progress, or error instead of unknown"
                )

            if violations:
                return (
                    False,
                    "Code safety check failed. Violations found:\n"
                    + "\n".join(f"- {v}" for v in violations),
                )
            return True, ""
        except SyntaxError as e:
            return False, f"Code syntax error: {e!s}"

    @staticmethod
    async def _execute_code(
        router: "CodeGenRouter", code: str, ctx: dict, readonly: bool
    ) -> dict[str, Any]:
        from agentsociety2.env.codegen_process import (
            CodeExecutionTimeout,
            ExecutionState,
            WorkerProtocolError,
            execute_in_worker,
        )

        backend = Config.CODE_EXEC_BACKEND
        if backend not in {"process", "inprocess"}:
            raise ValueError(
                "AGENTSOCIETY_CODE_EXEC_BACKEND must be process or inprocess"
            )
        state = ExecutionState()
        prepared = _prepare_execution(code, router)
        if not prepared.accepted:
            return {
                "results": {},
                "output": "",
                "print_outputs": [],
                "success": False,
                "error": prepared.error,
                "write_attempted": False,
            }
        try:
            if prepared.plan is not None:
                from agentsociety2.env.codegen_plan import execute_plan

                return await execute_plan(
                    router,
                    prepared.plan,
                    ctx,
                    readonly,
                    max(float(Config.CODE_EXEC_TIMEOUT), 0.001),
                    state,
                )
            policy = tuple(
                (name, tuple(sorted(getattr(router, name))))
                for name in (
                    "ALLOWED_BUILTINS",
                    "ALLOWED_MODULES",
                    "DANGEROUS_MODULES",
                    "NUMPY_NUMERIC_NAMESPACES",
                    "NUMPY_IO_NAMES",
                )
            )
            if backend == "inprocess":
                from agentsociety2.env.codegen_inprocess import execute_inprocess

                return await execute_inprocess(
                    router,
                    prepared,
                    ctx,
                    readonly,
                    policy,
                    max(float(Config.CODE_EXEC_TIMEOUT), 0.001),
                    state,
                )
            return await execute_in_worker(
                router,
                prepared,
                ctx,
                readonly,
                policy,
                max(float(Config.CODE_EXEC_TIMEOUT), 0.001),
                Config.CODE_EXEC_MEMORY_MIB,
                Config.CODE_EXEC_WORKERS,
                len(code.encode("utf-8", errors="surrogatepass")) <= 65536,
                state,
            )
        except CodeExecutionTimeout as error:
            error.write_attempted = state.write_attempted
            raise
        except WorkerProtocolError as error:
            return error.result
        except Exception as error:
            return {
                "results": {},
                "output": "",
                "print_outputs": [],
                "success": False,
                "error": str(error),
                "error_type": type(error).__name__,
                "write_attempted": state.write_attempted,
            }

    async def process(self, context: AskContext, router: "CodeGenRouter") -> AskContext:
        """获取并执行代码，在可重试时将错误反馈给下一次生成。

        :param context: 本次请求及此前的执行记录。
        :param router: 提供代码来源、执行环境及重试上限的路由器。
        :returns: 含执行结果或提前返回信息的上下文。
        """
        if context.early_return:
            return context
        # <observe> / <statistics> flow through the normal codegen path using
        # the LLM-generated, init-time code from PredefinedCodeProvider
        # (_observe_code / _statistics_code). No hand-written builtin collection.
        max_retries = router.max_llm_call_retry if context.code is None else 0
        while context.retry_count <= max_retries:
            if context.code is None:
                ok = await self._acquire_code(
                    router, context, retry_only=bool(context.previous_errors)
                )
                if not ok:
                    if context.codegen_error:
                        context.early_return = (
                            {"status": "error", "error": context.codegen_error},
                            context.codegen_error,
                        )
                        return context
                    context.retry_count += 1
                    context.previous_errors.append("Failed to generate code from LLM.")
                    context.previous_code = None
                    if context.retry_count > max_retries:
                        context.early_return = (
                            {},
                            "Failed to generate code after retries.",
                        )
                        return context
                    continue
                if context.code_source == "llm":
                    context.dialog_history.append(
                        {"role": "assistant", "content": context.code}
                    )

                assert context.code is not None  # set by _acquire_code when ok=True
                # AST 安全验证只用于拒绝首次 LLM 生成的代码；
                # 预定义（init 时生成）和缓存命中（首次已验证）的代码跳过。
                if context.code_source == "llm":
                    prepared = _prepare_execution(context.code, router)
                    is_safe, safety_violation = (
                        prepared.accepted,
                        prepared.error,
                    )
                    if not is_safe:
                        context.retry_count += 1
                        context.previous_code = context.code
                        context.previous_errors.append(safety_violation)
                        if context.retry_count > max_retries:
                            context.early_return = (
                                {},
                                f"Generated code failed safety check after retries: {safety_violation}",
                            )
                            return context
                        context.code = None
                        continue

            code = context.code
            if code is None:
                return context
            context.execution_attempted = True
            try:
                async with router._exec_lock_ctx():
                    execution_result = await self._execute_code(
                        router, code, context.ctx, context.readonly
                    )
            except Exception as e:
                execution_result = {
                    "success": False,
                    "error": str(e),
                    "results": {},
                    "print_outputs": [],
                    "output": "",
                    "write_attempted": getattr(e, "write_attempted", False),
                }

            context.execution_result = execution_result
            # 代码执行后必须清理 ctx 和 results 中的 coroutine，以便序列化
            context.ctx = await clean_coroutines_from_results(context.ctx)
            if execution_result.get("results"):
                execution_result["results"] = await clean_coroutines_from_results(
                    execution_result["results"]
                )
            if not execution_result.get("success", False):
                error = execution_result.get("error", "Unknown error")
                if execution_result.get("write_attempted", False):
                    # A tool can mutate state and then raise. Replaying a whole
                    # generated program would duplicate those external effects.
                    context.early_return = (
                        {"status": "error", "error": error, "write_attempted": True},
                        f"Code execution stopped after a write-tool attempt: {error}",
                    )
                    return context
                context.retry_count += 1
                context.previous_code = code
                context.previous_errors.append(error)
                if context.retry_count > max_retries:
                    context.early_return = (
                        context.ctx,
                        f"Code execution failed after retries: {error}",
                    )
                    return context
                context.code = None
                continue

            print_outputs = execution_result.get("print_outputs", [])
            results = execution_result.get("results", {})
            status = results["status"]
            error = execution_result.get("error", "")
            process_text = "\n".join(print_outputs) if print_outputs else "无输出"
            if error:
                process_text += f"\n\nError: {error}"
            process_text = f"```\n{process_text}\n```"
            context.success_data = {
                "ctx": context.ctx,
                "instruction": context.resolved_instruction,
                "results": results,
                "process_text": process_text,
                "status": status,
                "error": error,
                "code": code,
            }
            context.results = results
            break
        return context


class SummaryStage:
    """生成最终答案"""

    async def process(self, context: AskContext, router: "CodeGenRouter") -> AskContext:
        """从执行结果组织答复，根据路由配置决定是否调用模型总结。

        :param context: 代码阶段返回的请求状态。
        :param router: 提供总结开关和模型的路由器。
        :returns: 含最终答复或失败说明的上下文。
        """
        if context.early_return:
            return context
        if not context.success_data:
            context.early_return = (
                {},
                "Failed to generate and execute code after all retries.",
            )
            return context
        sd = context.success_data
        context.results = sd["results"]

        if router._final_summary_enabled:
            final_answer, determined_status = await router.generate_final_answer(
                sd["ctx"],
                sd["instruction"],
                sd["results"],
                sd["process_text"],
                sd["status"],
                sd["error"],
            )
        else:
            final_answer = _build_deterministic_final_answer(router, sd)
            determined_status = sd["status"]

        context.results["status"] = determined_status
        context.final_answer = final_answer
        if determined_status == "unknown":
            context.results["status"] = "fail"
            context.results["reason"] = (
                "Generated code did not set results['status'], which is mandatory"
            )
        return context


class ObserveFinalStage:
    """流程结束后统一将 context 交给所有 observer 记录"""

    async def process(self, context: AskContext, router: "CodeGenRouter") -> AskContext:
        """将最终请求状态发送给已注册的观察器。

        :param context: 待通知的请求结果。
        :param router: 注册观察器的路由器。
        :returns: 通知完成后的请求上下文。
        """
        await router._notify_observers_final(context)
        return context


class CodeGenRouter(RouterBase):
    """
    代码生成式Router：通过生成Python代码的方式调用环境模块中的@tool标记的接口。

    工作流程：
    1. 收集所有环境模块的工具信息
    2. 使用类似 pyi 文件的 Python 代码格式向 LLM 提供环境模块描述和工具信息（含 pydantic BaseModel 与模块类定义）
    3. LLM 生成 Python 代码来调用工具
    4. 使用 AST 解析检查代码安全性
    5. 通过 compile 和 exec 执行代码，捕获打印输出
    6. 根据执行结果和打印输出生成最终响应

    :param max_codegen_tokens: 代码生成的输出 token 上限，默认为 16384。
        推理模型的思考也消耗该预算；可按模型能力显式调整。
    :raises ValueError: 输出上限非正数。
    """

    # 允许的内置函数
    ALLOWED_BUILTINS: ClassVar[set[str]] = {
        "print",
        "len",
        "str",
        "int",
        "float",
        "bool",
        "list",
        "dict",
        "tuple",
        "set",
        "range",
        "enumerate",
        "zip",
        "min",
        "max",
        "sum",
        "abs",
        "round",
        "sorted",
        "reversed",
        "any",
        "all",
        "isinstance",
        "type",
        "getattr",
        "hasattr",
        "dir",
    }

    # 禁止的AST节点类型（黑名单）
    FORBIDDEN_AST_NODES: ClassVar[set[type]] = {
        ast.ClassDef,  # 禁止定义类
        ast.Delete,  # 禁止del语句
        ast.Global,
        ast.Nonlocal,  # 禁止全局/非局部变量声明
        ast.With,
        ast.AsyncWith,  # 禁止with语句
        ast.Assert,  # 禁止assert
    }

    # 允许导入的模块白名单
    ALLOWED_MODULES: ClassVar[set[str]] = {
        "asyncio",
        "collections",
        "itertools",
        "functools",
        "operator",
        "copy",
        "decimal",
        "fractions",
        "statistics",
        "string",
        "re",
        "datetime",
        "json",
        "math",
        "random",
        "numpy",
        "np",  # numpy的别名
    }

    # Environment programs perform numerical work; file IO and library loading
    # belong in explicitly exposed, trusted environment tools. NumPy's public
    # IO API can otherwise deserialize pickle or open arbitrary paths.
    NUMPY_NUMERIC_NAMESPACES: ClassVar[frozenset[str]] = frozenset(
        {
            "numpy",
            "numpy.linalg",
            "numpy.fft",
            "numpy.random",
            "numpy.char",
            "numpy.strings",
            "numpy.ma",
            "numpy.dtypes",
            "numpy.exceptions",
            "numpy.lib.scimath",
            "numpy.polynomial",
            "numpy.polynomial.polynomial",
            "numpy.polynomial.chebyshev",
            "numpy.polynomial.legendre",
            "numpy.polynomial.hermite",
            "numpy.polynomial.hermite_e",
            "numpy.polynomial.laguerre",
            "numpy.polynomial.polyutils",
        }
    )
    NUMPY_IO_NAMES: ClassVar[frozenset[str]] = frozenset(
        {
            "load",
            "loads",
            "save",
            "savez",
            "savez_compressed",
            "loadtxt",
            "savetxt",
            "genfromtxt",
            "fromfile",
            "fromregex",
            "fromtextfile",
            "memmap",
            "DataSource",
            "NpzFile",
            "open_memmap",
            "read_array",
            "write_array",
            "dump",
            "dumps",
            "tofile",
            "test",
            "source",
            "info",
            "lookfor",
            "who",
            "show_config",
            "show_runtime",
        }
    )

    # 危险模块列表
    DANGEROUS_MODULES: ClassVar[set[str]] = {
        "os",
        "sys",
        "subprocess",
        "shutil",
        "pickle",
        "marshal",
        "ctypes",
        "socket",
        "urllib",
        "http",
        "ftplib",
        "smtplib",
        "__builtin__",
        "__builtins__",
        "builtins",
    }

    def __init__(
        self,
        env_modules: list[EnvBase],
        max_body_code_lines: int = 15,
        max_steps: int = 10,
        max_llm_call_retry: int = 10,
        replay_writer: Optional["ReplayWriter"] = None,
        final_summary_enabled: bool = False,
        code_format: str = "raw_code",
        # Template cache configuration
        template_cache_enabled: bool = True,  # 是否启用模板缓存
        template_cache_similarity_threshold: float = 0.85,  # 缓存相似度阈值
        template_cache_max_size: int = 1000,  # 单 env 类型最大缓存条目数
        template_cache_dir: str
        | None = None,  # 缓存数据库目录，None 则用 {Config.HOME_DIR}/codegen_router_cache
        # Injected serializable LLM clients. See RouterBase.
        llm_clients_spec: dict[str, Any] | None = None,
        max_codegen_tokens: int = 16384,
    ):
        # 预算包含推理与代码正文，避免网关默认 4096 tokens 在输出代码前耗尽。
        """创建通过生成代码调用环境工具的路由器。

        :param env_modules: 环境模块列表。
        :param max_body_code_lines: 展示工具实现时保留的函数体行数上限，仅适用于按行裁剪的格式。
        :param max_steps: 路由器的最大执行步数。
        :param max_llm_call_retry: 首次 LLM 调用之外的最大重试次数，设为 0 时不重试。
        :param replay_writer: 传递给各环境模块的回放写入器。
        :param final_summary_enabled: 是否额外调用模型总结执行结果。
        :param code_format: 提供给模型的工具源码格式，例如 ``raw_code``、``trimmed`` 或 ``ratio:0.5``。
        :param template_cache_enabled: 是否启用代码模板缓存。
        :param template_cache_similarity_threshold: 匹配相似指令所需的最低相似度。
        :param template_cache_max_size: 每种环境组合保留的模板数上限。
        :param template_cache_dir: 模板缓存目录，省略时使用配置主目录下的 ``codegen_router_cache``。
        :param llm_clients_spec: 按角色注入的模型客户端，省略时按配置创建。
        :param max_codegen_tokens: 单次代码生成的输出 token 上限。
        :raises ValueError: 代码生成的 token 上限小于 1。
        """
        if max_codegen_tokens < 1:
            raise ValueError("max_codegen_tokens must be positive")
        self.max_codegen_tokens = max_codegen_tokens
        super().__init__(
            env_modules=env_modules,
            max_steps=max_steps,
            max_llm_call_retry=max_llm_call_retry,
            replay_writer=replay_writer,
            llm_clients_spec=llm_clients_spec,
        )

        # Pre-generate all tools code in a dictionary: key is (readonly, kind)
        # kind can be None, "observe", "statistics", etc.
        self._tools_pyi_dict: dict[tuple[bool, str | None], str] = {}

        self._code_format = code_format
        self._max_body_code_lines = max_body_code_lines

        # Collect all tools info once and populate _tools_pyi_dict
        self._populate_tools_pyi_dict()

        self._modules = {module.name: module for module in self.env_modules}

        # observe / statistics 的初始化代码均由 LLM 在 init 中生成并缓存，每步复用。
        self._observe_code = ""
        self._statistics_code = ""

        # Flag to track if LLM code generation has been attempted
        self._llm_code_generated = False

        # ==================== Template缓存相关 ====================
        self._final_summary_enabled = final_summary_enabled
        self._template_cache_enabled = template_cache_enabled
        self._template_cache_similarity_threshold = template_cache_similarity_threshold
        self._template_cache_max_size = template_cache_max_size

        # Env class type 指纹，用于缓存隔离
        self._env_class_type_key = _get_env_class_type_key(env_modules)

        # 持久化缓存（pickle 文件，跨运行共用）
        cache_dir = template_cache_dir or os.path.join(
            Config.HOME_DIR, "codegen_router_cache"
        )
        cache_path = os.path.join(cache_dir, "cache.pkl")
        self._cache_dir = cache_dir  # 与 cache 同目录，用于保存 cache_stats.jsonl
        self._cache_db = TemplateCacheDB(
            cache_path=cache_path,
            embedding_dims=Config.EMBEDDING_DIMS,
            max_size_per_env=template_cache_max_size,
        )
        # 每步统计计数器（CacheStatsObserver 维护；持久化写盘在 Phase 0.4 接回）
        self._cache_stats = CacheStats()

        # 当前 env 的缓存集（从 DB 加载，在 init() 时填充）
        self._cache_entries: list[CacheEntry] = []
        self._cache_faiss_index: faiss.Index | None = None
        self._cache_faiss_entry_indices: list[int] = []
        self._template_cache_lock: asyncio.Lock = asyncio.Lock()
        self._template_fills: dict[_TemplateKey, asyncio.Event] = {}

        # Embedding缓存
        self._embedding_cache: dict[str, np.ndarray] = {}

        # Embedding模型配置（从Config获取）
        self._embedding_model = Config.EMBEDDING_MODEL
        self._embedding_api_key = Config.EMBEDDING_API_KEY
        self._embedding_api_base = Config.EMBEDDING_API_BASE
        self._embedding_dims = Config.EMBEDDING_DIMS

        # 并发锁：仅当代码执行会改动需要互斥的共享 env 状态时才需要串行。若所有 env 模块
        # 都声明 is_concurrency_safe()，则跳过该锁、env Ray actor 可并行 fan-out。
        self._execute_lock: asyncio.Lock = asyncio.Lock()
        self._exec_needs_lock: bool = not all(
            getattr(type(m), "is_concurrency_safe", lambda: False)()
            for m in self.env_modules
        )
        self._cache_stats_lock: asyncio.Lock = asyncio.Lock()
        self._embedding_cache_lock: asyncio.Lock = asyncio.Lock()

        # 观察者（缓存统计、instruction log、缓存写入）
        self._observers: list[AskObserver] = [
            CacheStatsObserver(self),
            CacheAddObserver(self),
        ]

        # Code 获取责任链：Predefined -> Cache -> LLM（LLM 在 pipeline 中单独处理）
        self._code_provider_chain: list[CodeProvider] = [
            PredefinedCodeProvider(),
            NormalizedInstructionProvider(),
            CacheCodeProvider(),
            LLMCodegenProvider(),
        ]
        # 指令归一层开关(候选 7 L1 判读 rejected(weak_effect)后默认关——
        # 2026-10-28 配对实测:llm-codegen -33% 但墙钟 +3.3%,预注册弱效线;
        # AGENTSOCIETY_ENV_INSTRUCTION_NORMALIZE=1 可显式开启复测)
        self._instruction_normalization_enabled = (
            os.environ.get("AGENTSOCIETY_ENV_INSTRUCTION_NORMALIZE", "0") == "1"
        )

    def _finish_template_fill(self, context: AskContext) -> None:
        """唤醒等待模板的请求，让它们重新检查缓存或接手生成。

        :param context: 持有本次模板填充权的请求上下文。
        """
        key = context.template_fill_key
        if key is not None:
            context.template_fill_key = None
            self._template_fills.pop(key).set()

    def _exec_lock_ctx(self):
        """返回执行串行化的上下文管理器(锁或 no-op)。

        :returns: async 上下文管理器——任一模块非并发安全时为锁,否则为
            no-op(允许并行执行)。
        """
        if self._exec_needs_lock:
            return self._execute_lock
        return nullcontext()

    async def close(self):
        """释放当前路由器的资源。最后一个使用者退出时关闭共享代码进程池。"""
        pool = getattr(self, "_codegen_pool", None)
        if pool is not None:
            pool.owners.discard(self)
            if not pool.owners:
                await pool.close()
        await super().close()

    def _get_tools_code(self, tools_info) -> str:
        if self._code_format == "raw_code":
            return self._format_tools_raw_code(tools_info)
        elif self._code_format == "trimmed":
            return self._format_tools_pyi_trimmed(tools_info, self._max_body_code_lines)
        elif self._code_format.startswith("ratio:"):
            ratio = float(self._code_format.split(":", 1)[1])
            return self._format_tools_pyi_ratio(tools_info, ratio)
        else:  # "pyi"
            return self._format_tools_pyi(tools_info, self._max_body_code_lines)

    def _populate_tools_pyi_dict(self) -> None:
        all_tools_info = self._collect_tools_info()
        all_tools_info = self._filter_tools_info(
            all_tools_info, readonly=None, kind=None
        )
        self._tools_pyi_dict[(False, None)] = self._get_tools_code(all_tools_info)

        readonly_tools_info = self._filter_tools_info(
            all_tools_info, readonly=True, kind=None
        )
        self._tools_pyi_dict[(True, None)] = self._get_tools_code(readonly_tools_info)

        readonly_observe_tools_info = self._filter_tools_info(
            all_tools_info, readonly=True, kind="observe"
        )
        if readonly_observe_tools_info:
            self._tools_pyi_dict[(True, "observe")] = self._get_tools_code(
                readonly_observe_tools_info
            )

        readonly_statistics_tools_info = self._filter_tools_info(
            all_tools_info, readonly=True, kind="statistics"
        )
        if readonly_statistics_tools_info:
            self._tools_pyi_dict[(True, "statistics")] = self._get_tools_code(
                readonly_statistics_tools_info
            )

    async def _notify_observers_final(self, context: AskContext) -> None:
        """流程结束后，将最终 context 交给所有观察者记录"""
        for obs in self._observers:
            await obs.on_final(context)

    async def ask(
        self,
        ctx: dict,
        instruction: str,
        readonly: bool = False,
        template_mode: bool = False,
        trace_id: str | None = None,
        parent_span_id: str | None = None,
    ) -> tuple[dict, str]:
        """使用代码生成方式处理指令。通过管道-过滤器架构执行。

        :param ctx: 上下文字典（在template模式下，应包含'variables'键）
        :param instruction: 指令字符串（在template模式下，为模板指令，包含``{variable_name}``占位符）
        :param readonly: 是否只读模式
        :param template_mode: 是否启用模板模式（启用后使用缓存机制）

        :returns: (ctx, answer) 元组
        """
        context = AskContext(
            ctx=ctx,
            instruction=instruction,
            readonly=readonly,
            template_mode=template_mode,
        )
        # Propagate OTel trace context to env modules for @tool tracing
        self.set_trace_context(trace_id, parent_span_id)
        # Bind per-ask trace context (ContextVar) so env-side LLM calls inside
        # CodeStage/SummaryStage emit llm.completion spans parented to this ask.
        agent_id = ctx.get("agent_id") if isinstance(ctx, dict) else None
        _trace_token = self._set_trace_context(trace_id, parent_span_id, agent_id)
        t0 = time.time_ns()
        status = "ok"
        error_text = ""
        try:
            stages: list[PipelineStage] = [
                InitStage(),
                CodeStage(),  # 代码获取 + 验证 + 执行
                SummaryStage(),
                ObserveFinalStage(),  # 无论是否 early_return，最后统一交给 observer 记录
            ]
            for stage in stages:
                context = await stage.process(context, self)
        except Exception as exc:
            status = "error"
            error_text = str(exc)
            raise
        finally:
            self._finish_template_fill(context)
            self._emit_ask_span(
                context, t0, status, error_text, trace_id, parent_span_id, agent_id
            )
            self._persist_cache_stats()
            self._reset_trace_context(_trace_token)
            self.clear_trace_context()
        if context.early_return:
            return context.early_return
        return context.results, context.final_answer

    def _emit_ask_span(
        self,
        context: AskContext,
        start_ns: int,
        status: str,
        error_text: str,
        trace_id: str | None,
        parent_span_id: str | None,
        agent_id: Any,
    ) -> None:
        """为一次完整 env ask 发 ``env.ask`` span(best-effort)。

        此前 trace 里只有 env 侧的 ``llm.completion`` 子调用,缓存命中的 ask(无 LLM 调用)完全不可见,无法回答"这次 ask 走的哪条路、重试了几轮"。span 聚合 ``code_source/cache`` 命中/重试/成败,
        填上这块观测盲区。sink 或 trace 上下文缺失时静默跳过。

        :param context: 管道走完(或异常中断)后的 ask 状态。
        :param start_ns: ask 开始时刻(纳秒)。
        :param status: "ok" 或 "error"。
        :param error_text: 异常消息(仅失败时)。
        :param trace_id: OTel trace id。
        :param parent_span_id: 父 span id(agent 侧 react.tool)。
        :param agent_id: 发起 ask 的 agent id(仅入 span 属性)。
        """
        import uuid

        sink = self._trace_sink
        if sink is None or trace_id is None:
            return
        answer = context.final_answer or (
            context.early_return[1] if context.early_return else ""
        )
        record = {
            "resource": {
                "service.name": "agentsociety2.env_router",
                "agent.id": agent_id if agent_id is not None else 0,
            },
            "scope": {"name": "agentsociety2.env.codegen", "version": "1"},
            "trace_id": trace_id,
            "span_id": uuid.uuid4().hex[:16],
            "parent_span_id": parent_span_id or "",
            "name": "env.ask",
            "kind": "internal",
            "start_time_unix_nano": start_ns,
            "end_time_unix_nano": time.time_ns(),
            "status": {"code": status, "message": error_text},
            "attributes": {
                "operation.type": "env",
                "env.readonly": context.readonly,
                "env.template_mode": context.template_mode,
                "env.code_source": context.code_source or "",
                "env.cache_miss_reason": context.cache_miss_reason or "",
                "env.retry_count": context.retry_count,
                "env.early_return": context.early_return is not None,
                "env.answer_chars": len(str(answer)),
                "event.sequence": getattr(self._cache_stats, "request_count", 0),
            },
            "events": [],
        }
        try:
            sink.append_record(record)
        except Exception:
            get_logger().debug("Failed to append env.ask span", exc_info=True)

    def _persist_cache_stats(self) -> None:
        """把缓存统计快照原子落盘到 ``run_dir/env/cache_stats.json`` 。

        统计此前只活在 actor 内存,进程退出即失,driver 也无从读取。每 ask 后写一次小 JSON(原子替换);失败仅 debug 记录,不影响
        ask 主流程。

        :returns: 无返回值。
        """
        if self.run_dir is None:
            return
        try:
            from agentsociety2.storage.workspace_state import atomic_write_text

            out = Path(self.run_dir) / "env" / "cache_stats.json"
            out.parent.mkdir(parents=True, exist_ok=True)
            atomic_write_text(
                out,
                json.dumps(self._cache_stats.to_dict(), ensure_ascii=False, indent=2),
            )
        except Exception:
            get_logger().debug("Failed to persist cache stats", exc_info=True)

    async def init(self, start_datetime: datetime, *, resume: bool = False) -> bool:
        """以起始时间初始化 router,并用 LLM 生成代码。从本地缓存数据库加载当前 env 类型的缓存集，构建 FAISS 索引。

        :param start_datetime: 仿真起始时间。
        :param resume: 是否按续跑模式校验快照。
        :returns: 是否有 env 模块恢复了 checkpoint（透传自 ``RouterBase.init`` ）。
        :raises ValueError: 初始化代码输出被截断，或未通过生成及执行校验。
        """
        restored = await super().init(start_datetime, resume=resume)

        # 在async上下文中初始化锁
        get_logger().debug("Initialized instruction log lock")

        # 从持久化 DB 加载当前 env_class_type 的缓存，用于 embedding 相似度检索
        if self._template_cache_enabled:
            self._load_cache_from_db()

        # Generate code using LLM if not already done
        if not self._llm_code_generated:
            # Generate observe code using LLM (collects observe tools + narrates)
            if (True, "observe") in self._tools_pyi_dict:
                llm_observe_code = await self._generate_observe_code()
                if llm_observe_code:
                    self._observe_code = llm_observe_code
                    get_logger().info("Generated observe code using LLM")
                else:
                    raise ValueError("Failed to generate observe code")
            # Generate statistics code using LLM (using same logic as regular code generation)
            if (True, "statistics") in self._tools_pyi_dict:
                llm_statistics_code = await self._generate_statistics_code()
                if llm_statistics_code:
                    self._statistics_code = llm_statistics_code
                    get_logger().info("Generated statistics code using LLM")
                else:
                    raise ValueError("Failed to generate statistics code")
            self._llm_code_generated = True
        return restored

    async def step(self, tick: int, t: datetime):
        """推进所有仿真模块一个仿真步。

        :param tick: 本步时间跨度（秒）。
        :param t: 本步开始时的仿真时间。
        """
        await super().step(tick, t)

    async def _generate_initialization_code_with_retry(
        self,
        instruction: str,
        ctx: dict,
        kind: str,
    ) -> str:
        """生成 observe/statistics 初始化代码，使用 LLMCodegenProvider 与 CodeStage。"""
        llm_provider = LLMCodegenProvider()
        code_stage = CodeStage()
        prompt = llm_provider._build_prompt(self, instruction, ctx, True, kind)
        dialog_history: list[AllMessageValues] = [{"role": "user", "content": prompt}]
        previous_code: str | None = None
        previous_errors: list[str] = []
        retry_count = 0

        while retry_count <= self.max_llm_call_retry:
            # 构造临时 context 供 _call_llm 使用
            tmp_ctx = AskContext(
                ctx=ctx, instruction=instruction, readonly=True, template_mode=False
            )
            tmp_ctx.dialog_history = dialog_history
            tmp_ctx.retry_count = retry_count
            tmp_ctx.previous_code = previous_code
            tmp_ctx.previous_errors = previous_errors

            code, token_usage = await llm_provider._call_llm(self, tmp_ctx)
            if token_usage:
                async with self._cache_stats_lock:
                    self._cache_stats.total_input_tokens += token_usage.get(
                        "input_tokens", 0
                    )
                    self._cache_stats.total_output_tokens += token_usage.get(
                        "output_tokens", 0
                    )

            if tmp_ctx.codegen_error:
                raise ValueError(tmp_ctx.codegen_error)
            if not code:
                previous_errors.append("Failed to generate code from LLM.")
                if retry_count >= self.max_llm_call_retry:
                    raise ValueError(f"Failed to generate {kind} code after retries.")
                retry_count += 1
                if previous_code:
                    dialog_history.append(
                        {"role": "assistant", "content": previous_code}
                    )
                previous_code = None
                dialog_history.append(
                    {
                        "role": "user",
                        "content": llm_provider._build_error_message(previous_errors),
                    }
                )
                continue

            # Layer 1 guard at generation time: ensure async tool calls use
            # ``await`` so the stored observe/statistics code is correct.
            code = _ensure_await_async_calls(code, _collect_async_tool_names(self))

            dialog_history.append({"role": "assistant", "content": code})
            prepared = _prepare_execution(code, self)
            is_safe, safety_violation = prepared.accepted, prepared.error
            if not is_safe:
                previous_errors.append(safety_violation)
                previous_code = code
                if retry_count >= self.max_llm_call_retry:
                    raise ValueError(
                        f"Generated {kind} code failed safety check after retries: {safety_violation}"
                    )
                retry_count += 1
                dialog_history.append(
                    {
                        "role": "user",
                        "content": llm_provider._build_error_message(previous_errors),
                    }
                )
                continue

            try:
                async with self._exec_lock_ctx():
                    execution_result = await code_stage._execute_code(
                        self, code, ctx, True
                    )
                if not execution_result.get("success", False):
                    previous_errors.append(
                        f"Execution failed: {execution_result.get('error', 'Unknown error')}"
                    )
                    previous_code = code
                    if retry_count >= self.max_llm_call_retry:
                        raise ValueError(
                            f"Generated {kind} code failed execution after retries."
                        )
                    retry_count += 1
                    dialog_history.append(
                        {
                            "role": "user",
                            "content": llm_provider._build_error_message(
                                previous_errors
                            ),
                        }
                    )
                    continue
            except Exception as e:
                previous_errors.append(f"Execution exception: {e!s}")
                previous_code = code
                if retry_count >= self.max_llm_call_retry:
                    raise ValueError(
                        f"Generated {kind} code failed execution after retries: {e!s}"
                    ) from e
                retry_count += 1
                dialog_history.append(
                    {
                        "role": "user",
                        "content": llm_provider._build_error_message(previous_errors),
                    }
                )
                continue

            return code.strip()
        raise ValueError(f"Failed to generate {kind} code after retries.")

    async def _generate_observe_code(self) -> str:
        """使用LLM生成观察代码，用于调用所有observe类型的工具并以自然语言汇报。使用与其他普通文本相同的代码生成逻辑，失败时通过多轮对话让LLM修正。

        :returns: 生成的Python代码字符串，如果生成失败则返回空字符串
        """
        get_logger().debug(f"{_get_debug_info('开始生成observe代码')}")

        if (True, "observe") not in self._tools_pyi_dict:
            get_logger().debug(f"{_get_debug_info('observe工具不存在')} - 跳过代码生成")
            return ""

        instruction = OBSERVE_INSTRUCTION
        ctx = {"id": 123}  # 测试执行用的最小上下文（observe 工具需要 agent id）
        return await self._generate_initialization_code_with_retry(
            instruction=instruction, ctx=ctx, kind="observe"
        )

    async def _generate_statistics_code(self) -> str:
        """使用LLM生成统计代码，用于调用所有statistics类型的工具。使用与其他普通文本相同的代码生成逻辑，失败时通过多轮对话让LLM修正。

        :returns: 生成的Python代码字符串，如果生成失败则返回空字符串
        """
        get_logger().debug(f"{_get_debug_info('开始生成statistics代码')}")

        if (True, "statistics") not in self._tools_pyi_dict:
            get_logger().debug(
                f"{_get_debug_info('statistics工具不存在')} - 跳过代码生成"
            )
            return ""

        instruction = STATISTICS_INSTRUCTION
        ctx = {}  # 测试执行用的最小上下文
        return await self._generate_initialization_code_with_retry(
            instruction=instruction, ctx=ctx, kind="statistics"
        )

    def _load_cache_from_db(self) -> None:
        """从本地缓存数据库加载当前 ``env_class_type`` 的缓存集，构建 FAISS 索引。"""
        entries, index, indices = self._cache_db.load_entries(self._env_class_type_key)
        self._cache_entries = entries
        self._cache_faiss_index = index
        self._cache_faiss_entry_indices = indices
        env_preview = self._env_class_type_key[:80] + (
            "..." if len(self._env_class_type_key) > 80 else ""
        )
        get_logger().info(
            f"Loaded {len(entries)} cache entries (env={env_preview}), FAISS index size: {len(indices)}"
        )

    def get_cache_stats(self) -> CacheStats:
        """
        获取缓存统计信息。

        :returns: CacheStats对象，包含所有缓存统计信息
        """
        # 同步方法无法用 async with，暂不加锁；step 中调用 get_cache_stats_summary 为最佳-effort
        return self._cache_stats

    def get_cache_stats_summary(self) -> str:
        """
        获取缓存统计信息的摘要字符串。

        :returns: 格式化的统计信息字符串
        """
        stats = self._cache_stats
        return f"""Cache Statistics Summary:
- Total Requests: {stats.request_count}
- Predefined Hits (observe/statistics): {stats.predefined_hit_count}
- Cache Hits: {stats.cache_hit_count}
- Cache Misses: {stats.cache_miss_count}
- Cache Hit Rate: {stats.cache_hit_rate:.2%}
- Total Input Tokens: {stats.total_input_tokens}
- Total Output Tokens: {stats.total_output_tokens}
- Average Input Tokens: {stats.avg_input_tokens:.2f}
- Average Output Tokens: {stats.avg_output_tokens:.2f}
- Code Execution Success: {stats.code_execution_success_count}
- Code Execution Failure: {stats.code_execution_failure_count}
- Code Execution Success Rate: {stats.code_execution_success_rate:.2%}
- Total Code Retries: {stats.total_code_retry_count}
- Average Code Retries per Request: {stats.avg_retry_count:.2f}
- Cache Size: {len(self._cache_entries)} entries (env={self._env_class_type_key[:60] + ("..." if len(self._env_class_type_key) > 60 else "")})"""

    async def clear_cache(self) -> None:
        """清空当前 env 的缓存（内存 + 持久化 DB）"""
        async with self._template_cache_lock:
            self._cache_db.clear_env_cache(self._env_class_type_key)
            self._cache_entries = []
            self._cache_faiss_index = None
            self._cache_faiss_entry_indices = []
            self._embedding_cache.clear()
            get_logger().info("Template cache cleared")
