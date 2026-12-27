"""Bounded worker pool and owner-loop tool bridge for generated Python."""

from __future__ import annotations

import asyncio
import inspect
import json
import os
import signal
import subprocess
import sys
import tempfile
import weakref
from collections import OrderedDict
from contextlib import asynccontextmanager
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

import numpy as np

from .base import EnvBase
from .codegen_wire import MAX_MESSAGE_BYTES, decode, encode, pack

_POOLS = weakref.WeakKeyDictionary()


@dataclass
class ExecutionState:
    """单次执行的写入标记，调用非只读工具前即置为真。"""
    write_attempted: bool = False


class CodeExecutionTimeout(TimeoutError):
    """执行超时。可通过 ``write_attempted`` 判断是否已尝试写入。"""
    def __init__(self, message, write_attempted=False):
        """保留超时发生时的工具调用状态。

        :param message: 超时原因。
        :param write_attempted: 超时前是否已尝试调用写入工具，供调用方判断能否重试。
        """
        super().__init__(message)
        self.write_attempted = write_attempted


def _reap(process, directory, stderr_file):
    if process.poll() is None:
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
    try:
        process.wait(timeout=5)
    except subprocess.TimeoutExpired:
        pass
    for stream in (process.stdin, process.stdout):
        if stream is not None:
            try:
                stream.close()
            except OSError:
                pass
    if stderr_file is not None:
        try:
            stderr_file.close()
        except OSError:
            pass
    directory.cleanup()


class Worker:
    """负责运行生成代码的子进程，使用独立的临时目录。"""
    def __init__(self, memory_mib):
        """启动子进程并连接通信管道。

        :param memory_mib: 单个子进程的内存限制，单位 MiB。
        """
        directory = tempfile.TemporaryDirectory(prefix="as2-codegen-")
        command = [
            sys.executable,
            "-I",
            "-S",
            str(Path(__file__).with_name("codegen_worker.py")),
            "--parent-pid",
            str(os.getpid()),
            "--numpy-path",
            str(Path(np.__file__).parent.parent),
            "--memory-mib",
            str(memory_mib),
        ]
        environment = {
            "PATH": os.defpath,
            "LANG": "C.UTF-8",
            "OPENBLAS_NUM_THREADS": "1",
            "OMP_NUM_THREADS": "1",
            "MKL_NUM_THREADS": "1",
            "NUMEXPR_NUM_THREADS": "1",
        }
        # The file must outlive __init__ for the worker's lifetime.
        self.stderr_file = tempfile.TemporaryFile(  # noqa: SIM115
            prefix="as2-codegen-stderr-"
        )
        self.process = subprocess.Popen(
            command,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=self.stderr_file,
            env=environment,
            cwd=directory.name,
            start_new_session=True,
            bufsize=0,
        )
        os.set_blocking(self.process.stdin.fileno(), False)
        os.set_blocking(self.process.stdout.fileno(), False)
        self.buffer = bytearray()
        self.programs = OrderedDict()
        self.finalizer = weakref.finalize(
            self, _reap, self.process, directory, self.stderr_file
        )

    async def _readable(self, fd, writing=False):
        loop = asyncio.get_running_loop()
        future = loop.create_future()

        def ready():
            if not future.done():
                future.set_result(None)

        add = loop.add_writer if writing else loop.add_reader
        remove = loop.remove_writer if writing else loop.remove_reader
        add(fd, ready)
        try:
            await future
        finally:
            remove(fd)

    async def send(self, message):
        """把一条消息完整写入子进程的标准输入。

        :param message: 可编码为单帧的协议消息。
        """
        payload = memoryview(pack(message))
        fd = self.process.stdin.fileno()
        while payload:
            try:
                count = os.write(fd, payload)
                payload = payload[count:]
            except BlockingIOError:
                await self._readable(fd, writing=True)

    async def receive(self):
        """读取一帧换行分隔的 JSON，保留同一次读取中的后续帧。

        :returns: 解码后的消息。
        :raises ValueError: 消息超出字节上限或 JSON 无效。
        :raises RuntimeError: 收到完整帧前工作进程已关闭通道。
        """
        fd = self.process.stdout.fileno()
        offset = 0
        while True:
            position = self.buffer.find(b"\n", offset)
            if position >= 0:
                raw = self.buffer[:position]
                del self.buffer[: position + 1]
                return json.loads(raw)
            # 换行符只占一个字节，下一轮只需检查新收到的数据。
            offset = len(self.buffer)
            if offset >= MAX_MESSAGE_BYTES:
                raise ValueError("Worker message exceeds 8 MiB")
            try:
                part = os.read(fd, min(65536, MAX_MESSAGE_BYTES - offset))
            except BlockingIOError:
                await self._readable(fd)
                continue
            if not part:
                diagnostics = ""
                if self.process.poll() is not None and self.stderr_file is not None:
                    try:
                        self.stderr_file.seek(0)
                        diagnostics = self.stderr_file.read(4096).decode(
                            "utf-8", errors="replace"
                        )
                    except OSError:
                        diagnostics = ""
                raise RuntimeError(
                    f"Code worker closed its channel (exit={self.process.poll()})"
                    + (f": {diagnostics}" if diagnostics else "")
                )
            self.buffer.extend(part)

    async def close(self):
        """回收子进程并清理临时目录，等待期间不阻塞事件循环。"""
        await asyncio.to_thread(self.finalizer)


class WorkerPool:
    """按需创建并复用工作进程，限制同时执行的程序数。"""
    def __init__(self, memory_mib, workers):
        """设置工作进程池容量，首次借用时启动进程。

        :param memory_mib: 单个子进程的内存限制，单位 MiB。
        :param workers: 可同时借出的工作进程数。
        """
        self.memory_mib = memory_mib
        self.slots = asyncio.Semaphore(workers)
        self.idle = []
        self.all = set()
        self.owners = weakref.WeakSet()
        self.closed = False
        self.active = set()

    @asynccontextmanager
    async def lease(self):
        """借用一个就绪的工作进程。上下文异常退出时销毁该进程。

        :raises RuntimeError: 进程池已关闭或工作进程启动失败。
        """
        async with self.slots:
            if self.closed:
                raise RuntimeError("Code worker pool is closed")
            task = asyncio.current_task()
            self.active.add(task)
            worker = self.idle.pop() if self.idle else None
            try:
                if worker is None:
                    worker = Worker(self.memory_mib)
                    self.all.add(worker)
                    ready = await asyncio.wait_for(worker.receive(), timeout=10)
                    if ready.get("event") != "ready":
                        raise RuntimeError(
                            f"Worker startup failed: {ready.get('error', 'invalid response')}"
                        )
                yield worker
            except BaseException:
                if worker is not None:
                    self.all.discard(worker)
                    await worker.close()
                raise
            else:
                if self.closed:
                    self.all.discard(worker)
                    await worker.close()
                else:
                    self.idle.append(worker)
            finally:
                self.active.discard(task)

    async def close(self):
        """停止接收新任务，取消其他正在执行的任务并回收工作进程。"""
        if self.closed:
            return
        self.closed = True
        tasks = [task for task in self.active if task is not asyncio.current_task()]
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        workers, self.all = list(self.all), set()
        self.idle.clear()
        await asyncio.gather(*(worker.close() for worker in workers))


def get_pool(router, memory_mib, workers):
    """在当前事件循环内按内存限制和并发数复用进程池。

    :param router: 登记为进程池使用者的环境路由器。
    :param memory_mib: 单个工作进程的内存限制，单位 MiB。
    :param workers: 工作进程数上限。
    :returns: 与所需资源配置匹配的进程池。
    :raises RuntimeError: 当前平台不是 Linux 或没有运行中的事件循环。
    :raises ValueError: 内存限制低于 64 MiB 或进程数小于 1。
    """
    if sys.platform != "linux":
        raise RuntimeError("CodeGen workers require Linux process and resource limits")
    if memory_mib < 64 or workers < 1:
        raise ValueError("Code workers require at least 64 MiB and one worker")
    loop = asyncio.get_running_loop()
    pools = _POOLS.setdefault(loop, {})
    key = (memory_mib, workers)
    pool = pools.get(key)
    if pool is None or pool.closed:
        pool = pools[key] = WorkerPool(memory_mib, workers)
    pool.owners.add(router)
    router._codegen_pool = pool
    return pool


async def close_pools():
    """关闭当前事件循环的所有代码执行进程池，并取消其中的其他活动任务。"""
    pools = _POOLS.pop(asyncio.get_running_loop(), {})
    await asyncio.gather(*(pool.close() for pool in pools.values()))


@lru_cache(maxsize=128)
def _class_methods(cls):
    methods = {}
    for base in reversed(cls.__mro__):
        methods.update(
            {
                name: value
                for name, value in vars(base).items()
                if not name.startswith("_")
            }
        )
    return tuple(
        name
        for name, value in methods.items()
        if callable(value)
        and (
            not issubclass(cls, EnvBase)
            or getattr(value, "_tool_info", None) is not None
        )
    )


def tool_bindings(modules):
    """生成宿主进程使用的工具绑定和子进程可见的方法清单。

    :param modules: 按名称索引的模块实例。``EnvBase`` 实例仅暴露带工具标记的公开方法。
    :returns: 以模块名和方法名为键的函数及只读标记，以及标明方法是否异步的模块清单。
    """
    bindings, manifest = {}, {}
    for module_name, module in modules.items():
        methods = {}
        names = set(_class_methods(type(module)))
        names.update(
            name
            for name, value in vars(module).items()
            if not name.startswith("_") and callable(value)
        )
        for name in names:
            function = getattr(module, name)
            info = getattr(function, "_tool_info", None)
            if isinstance(module, EnvBase) and info is None:
                continue
            if not callable(function):
                continue
            bindings[module_name, name] = (
                function,
                (info or {}).get("readonly", False),
            )
            methods[name] = inspect.iscoroutinefunction(function)
        manifest[module_name] = methods
    return bindings, manifest


async def execute_in_worker(
    router,
    prepared,
    ctx,
    readonly,
    policy,
    timeout,
    memory_mib,
    workers,
    retain_program,
    state,
):
    """在子进程运行生成的程序，由宿主进程执行获准的环境工具调用。

    :param router: 持有环境模块的路由器。
    :param prepared: 已准备好的程序及缓存键。
    :param ctx: 执行上下文。子进程返回新内容时原地更新。
    :param readonly: 是否禁止调用未声明为只读的工具。
    :param policy: 传给子进程的代码执行策略。
    :param timeout: 借到工作进程后允许执行的秒数，不含排队和启动时间。
    :param memory_mib: 单个工作进程的内存限制，单位 MiB。
    :param workers: 同一进程池允许同时运行的程序数。
    :param retain_program: 是否允许子进程缓存本次程序供后续调用复用。
    :param state: 记录本次执行是否尝试调用写入工具。
    :returns: 包含成功标记、执行结果或错误信息以及 ``write_attempted`` 的字典。
    :raises CodeExecutionTimeout: 执行超过时限。
    :raises WorkerProtocolError: 与工作进程通信失败或收到无效响应。
    """
    bindings, manifest = tool_bindings(router._modules)
    pool = get_pool(router, memory_mib, workers)
    async with pool.lease() as worker:
        key = prepared.program_key

        async def conversation():
            await worker.send(
                {
                    "program_key": key,
                    "program": prepared.program if key not in worker.programs else None,
                    "retain_program": retain_program,
                    "is_async": prepared.is_async,
                    "modules": manifest,
                    "ctx": encode(ctx),
                    "policy": policy,
                    "timeout": timeout,
                }
            )
            while True:
                message = await worker.receive()
                event = message["event"]
                if event in {"result", "error"}:
                    worker.programs.pop(key, None)
                    if message.get("program_cached", False):
                        worker.programs[key] = None
                        if len(worker.programs) > 128:
                            worker.programs.popitem(last=False)
                if event == "result":
                    updated = ctx if message["ctx"] is None else decode(message["ctx"])
                    if not isinstance(updated, dict):
                        raise ValueError("Worker returned an invalid context")
                    if message["ctx"] is not None:
                        ctx.clear()
                        ctx.update(updated)
                    result = decode(message["result"])
                    result["write_attempted"] = state.write_attempted
                    return result
                if event == "error":
                    if message["error_type"] == "TimeoutError":
                        raise CodeExecutionTimeout(
                            message["error"], state.write_attempted
                        )
                    return {
                        "success": False,
                        "results": {},
                        "output": "",
                        "print_outputs": [],
                        "error": message["error"],
                        "error_type": message["error_type"],
                        "write_attempted": state.write_attempted,
                    }
                if event != "tool":
                    raise ValueError("Unexpected worker protocol event")
                try:
                    function, tool_readonly = bindings[
                        message["module"], message["method"]
                    ]
                    if readonly and not tool_readonly:
                        raise PermissionError(
                            "Write tool is forbidden in readonly execution"
                        )
                    args, kwargs = decode(message["args"]), decode(message["kwargs"])
                    if not tool_readonly:
                        state.write_attempted = True
                    value = function(*args, **kwargs)
                    if inspect.isawaitable(value):
                        value = await value
                    reply = {"event": "tool_result", "ok": True, "value": encode(value)}
                except Exception as error:
                    reply = {
                        "event": "tool_result",
                        "ok": False,
                        "error": str(error)[:2048],
                        "error_type": type(error).__name__,
                    }
                await worker.send(reply)

        try:
            return await asyncio.wait_for(conversation(), timeout=timeout)
        except TimeoutError as error:
            raise CodeExecutionTimeout(
                f"Code execution timeout: exceeded {timeout:g} seconds limit",
                state.write_attempted,
            ) from error
        except asyncio.CancelledError:
            raise
        except Exception as error:
            # Invalid framing/EOF must retire this worker before returning an
            # error to the caller; it can never be reused for another request.
            self_error = {
                "success": False,
                "results": {},
                "output": "",
                "print_outputs": [],
                "error": str(error),
                "error_type": type(error).__name__,
                "write_attempted": state.write_attempted,
            }
            raise WorkerProtocolError(self_error) from error


class WorkerProtocolError(RuntimeError):
    """工作进程通信失败。``result`` 保存错误详情和写入标记。"""
    def __init__(self, result):
        """保留通信中断前的执行信息。

        :param result: 包含 ``error`` 和 ``write_attempted`` 的失败结果。
        """
        super().__init__(result["error"])
        self.result = result
        self.write_attempted = result["write_attempted"]
