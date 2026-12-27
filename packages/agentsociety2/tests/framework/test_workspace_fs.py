import asyncio
import os
import shutil
import sys

import pytest

from agentsociety2.agent.base.workspace_fs import WorkspaceFS


@pytest.mark.asyncio
async def test_workspace_fs_file_ops_and_grep(tmp_path):
    fs = WorkspaceFS(tmp_path)

    fs.write_text("state/a.txt", "hello\nworld\n")
    fs.append_text("state/a.txt", "hello again\n")

    assert fs.read_text("state/a.txt") == "hello\nworld\nhello again\n"
    assert fs.exists("state/a.txt")
    assert [item.path for item in fs.list("state")] == ["state/a.txt"]

    matches = await fs.grep("hello", "state")
    assert [(item.path, item.line) for item in matches] == [
        ("state/a.txt", 1),
        ("state/a.txt", 3),
    ]

    result = fs.delete("state/a.txt")
    assert result.ok
    assert not fs.exists("state/a.txt")


@pytest.mark.asyncio
async def test_workspace_fs_grep_python_fallback(tmp_path, monkeypatch):
    monkeypatch.setattr(shutil, "which", lambda _name: None)
    fs = WorkspaceFS(tmp_path)
    fs.write_text("state/a.txt", "hello\nworld\nhello again\n")

    matches = await fs.grep("hello", "state")
    assert [(item.path, item.line) for item in matches] == [
        ("state/a.txt", 1),
        ("state/a.txt", 3),
    ]


def test_workspace_fs_path_escape_without_size_limit(tmp_path):
    fs = WorkspaceFS(tmp_path)
    fs.write_text("big.txt", "12345")

    with pytest.raises(ValueError):
        fs.read_text("../escape.txt")

    assert fs.read_text("big.txt") == "12345"


@pytest.mark.asyncio
async def test_workspace_fs_command_allowlist(tmp_path):
    fs = WorkspaceFS(tmp_path)

    blocked = await fs.run_command(["bash", "-lc", "echo bad"])

    assert not blocked.ok
    assert blocked.error_type == "validation"


@pytest.mark.asyncio
@pytest.mark.skipif(os.name != "posix", reason="进程组清理使用 POSIX 信号")
@pytest.mark.parametrize("cancel", [False, True])
@pytest.mark.runtime_process
async def test_command_stops_descendants_on_timeout_or_cancel(tmp_path, cancel):
    """返回后父子进程均已终止，子进程不能继续写文件。"""
    late = tmp_path / "late-child.txt"
    started = tmp_path / "started"
    child = (
        "import time; from pathlib import Path; time.sleep(1.5); "
        f"Path({str(late)!r}).write_text('late')"
    )
    script = tmp_path / "spawn.py"
    script.write_text(
        "import subprocess, sys, time\nfrom pathlib import Path\n"
        f"subprocess.Popen([sys.executable, '-c', {child!r}])\n"
        f"Path({str(started)!r}).touch()\n"
        "time.sleep(60)\n"
    )
    task = asyncio.create_task(
        WorkspaceFS(tmp_path).run_command([sys.executable, str(script)], timeout_sec=1)
    )
    try:
        async with asyncio.timeout(3):
            while not started.exists():
                await asyncio.sleep(0.01)
        if cancel:
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task
        else:
            result = await task
            assert result.error_type == "timeout"
        await asyncio.sleep(1.7)
        assert not late.exists()
    finally:
        if not task.done():
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task
