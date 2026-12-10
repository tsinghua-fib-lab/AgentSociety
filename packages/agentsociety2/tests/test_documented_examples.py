"""Run the real script included in the storage guide without model credentials."""

import os
import subprocess
import sys
from pathlib import Path

EXAMPLE = Path(__file__).resolve().parents[1] / "examples/offline/replay_round_trip.py"


def test_documented_replay_cli_needs_no_model_credentials(tmp_path: Path) -> None:
    env = {
        key: value
        for key, value in os.environ.items()
        if not key.startswith("AGENTSOCIETY_") and key != "LITERATURE_SEARCH_API_KEY"
    }
    env.update(
        TMPDIR=str(tmp_path), MEM0_TELEMETRY="False", ANONYMIZED_TELEMETRY="False"
    )
    subprocess.run(
        [sys.executable, str(EXAMPLE)],
        cwd=tmp_path,
        env=env,
        timeout=30,
        check=True,
    )
    assert not list(tmp_path.iterdir())
