"""Local cache signing keys, published only after all random bytes are written."""

from __future__ import annotations

import os
import tempfile
from functools import lru_cache
from pathlib import Path


@lru_cache(maxsize=64)
def _fallback_secret(path: str) -> bytes:
    # A read-only home or malformed key disables cross-process cache reuse.
    # Keep a random process-local key; never accept an empty/short on-disk key.
    return os.urandom(32)


def cache_secret(path: str) -> bytes:
    """读取缓存签名密钥。首次创建时先完整写入临时文件，再用硬链接原子发布。

    :param path: 密钥文件路径。
    :returns: 32 字节的密钥。文件不可访问或长度异常时使用进程内密钥，禁用跨进程复用。
    """
    target = Path(path)
    temporary: str | None = None
    try:
        try:
            secret = target.read_bytes()
        except FileNotFoundError:
            fd, temporary = tempfile.mkstemp(
                prefix=f".{target.name}.", dir=target.parent
            )
            with os.fdopen(fd, "wb") as stream:
                stream.write(os.urandom(32))
                stream.flush()
                os.fsync(stream.fileno())
            try:
                os.link(temporary, target)
            except FileExistsError:
                pass
            secret = target.read_bytes()
        if len(secret) != 32:
            return _fallback_secret(str(target))
        return secret
    except OSError:
        return _fallback_secret(str(target))
    finally:
        if temporary is not None:
            try:
                os.unlink(temporary)
            except FileNotFoundError:
                pass
