"""Store verified PDF attachments without replacing an existing workspace file."""

from __future__ import annotations

import filecmp
import os
import shutil
from pathlib import Path
from tempfile import NamedTemporaryFile
from typing import BinaryIO


def store_pdf(workspace: Path, filename: str, stream: BinaryIO) -> Path:
    if Path(filename).name != filename or Path(filename).suffix.lower() != ".pdf":
        raise ValueError("Expected a PDF filename")
    if stream.read(5) != b"%PDF-":
        raise ValueError("The selected file has no PDF signature")
    directory = (workspace / "papers" / "full_texts").resolve()
    directory.relative_to(workspace.resolve())
    directory.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=directory, delete=False) as tmp:
        staged = Path(tmp.name)
        try:
            tmp.write(b"%PDF-")
            shutil.copyfileobj(stream, tmp)
            tmp.close()
            target = directory / filename
            stem, suffix = target.stem, target.suffix
            for number in range(1, 1001):
                if number > 1:
                    target = directory / f"{stem}_{number}{suffix}"
                try:
                    os.link(staged, target)
                    return target
                except FileExistsError:
                    if (
                        not target.is_symlink()
                        and target.is_file()
                        and filecmp.cmp(staged, target, shallow=False)
                    ):
                        return target
            raise ValueError(f"Too many existing attachments named {filename}")
        finally:
            tmp.close()
            staged.unlink(missing_ok=True)
