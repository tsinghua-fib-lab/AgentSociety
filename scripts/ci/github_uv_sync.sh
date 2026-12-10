#!/usr/bin/env bash
set -euo pipefail

# Frozen sync uses the artifact URLs in uv.lock. TUNA mirrors PyPI's /packages/
# paths, so the runner can fetch the same files from PyPI with their locked hashes.
cd "$(dirname "$0")/../.."
original=$(mktemp)
cp -p uv.lock "$original"
trap 'mv "$original" uv.lock' EXIT
sed -e 's|url = "https://pypi\.tuna\.tsinghua\.edu\.cn/packages/|url = "https://files.pythonhosted.org/packages/|g' \
    -e 's|registry = "https://pypi\.tuna\.tsinghua\.edu\.cn/simple"|registry = "https://pypi.org/simple"|g' \
    "$original" > uv.lock

uv sync --frozen --package agentsociety2 --no-default-groups --extra "${1:?expected dependency extra}" \
    --index https://pypi.org/simple
