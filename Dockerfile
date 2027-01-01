# syntax=docker/dockerfile:1.7
#
# Layer invalidation graph (each line invalidates everything below it):
#
#   extension-builder ──► vsix (changes every extension edit)
#   node-cli          ──► global claude-code / codex (changes on npm package bumps)
#   editor            ──► Coder web editor and Simplified Chinese VSIX
#
#   runtime foundation: apt, uv, coder user
#   runtime static stacks: office document tools
#   runtime locked deps: uv.lock / pyproject.toml
#   runtime node COPY from node-cli and editor COPY from editor
#   runtime agentsociety2 source + editable install
#   runtime vsix COPY  ◄── keep last
#
# BuildKit cache mounts (apt / uv / npm) avoid re-downloading on cache miss.

# ================= Stage 1: Build VSCode extension as vsix =================
FROM node:22.23.1-bookworm AS extension-builder

WORKDIR /app/extension

RUN npm config set registry https://registry.npmmirror.com

COPY ./extension/package.json ./extension/package-lock.json ./
COPY ./extension/.npmrc ./
RUN --mount=type=cache,target=/root/.npm \
    npm ci --prefer-offline --no-audit --fund=false

COPY ./extension/package.nls.json ./extension/package.nls.zh-cn.json ./

COPY ./extension/tsconfig.json ./extension/webpack.config.js ./
COPY ./extension/src/ ./src/
COPY ./extension/media/ ./media/
COPY ./extension/resources/ ./resources/
COPY ./extension/skills/ ./skills/
COPY ./extension/plugins/ ./plugins/
COPY ./extension/runtime/ ./runtime/
COPY ./extension/.vscodeignore ./
COPY ./extension/NOTICE ./NOTICE
COPY ./extension/README.md ./README.md
COPY ./extension/CHANGELOG.md ./CHANGELOG.md
COPY LICENSE ./LICENSE.txt

# vsce invokes vscode:prepublish itself; running it explicitly would compile
# every webview bundle twice in the same image layer.
RUN ./node_modules/.bin/vsce package --out /app/extension.vsix

# ================= Stage 1b: Global Claude Code / Codex CLIs =================
# Independent of Python lockfile and agentsociety2 source; shares node:22 base cache
# with extension-builder on the runner.
FROM node:22.23.1-bookworm AS node-cli

RUN --mount=type=cache,target=/root/.npm \
    npm install -g --registry=https://registry.npmmirror.com @anthropic-ai/claude-code@2.1.314 @openai/codex@0.166.0

# Coder's linux/amd64 launcher uses these exact paths. Keep both assets outside
# the user's home volume. Opening the web IDE installs the pack into that profile.
FROM node:22.23.1-bookworm AS editor
ARG TARGETARCH
ADD --checksum=sha256:91df6a8166151ff511b353a9e6b55eb07ac510c72f22d1ec2b6283e97a3bdd1a https://github.com/coder/code-server/releases/download/v4.151.0/code-server-4.151.0-linux-amd64.tar.gz /tmp/editor.tgz
RUN set -eu; \
    mkdir /editor; \
    if [ "$TARGETARCH" != amd64 ]; then exit 0; fi; \
    mkdir /editor/code-server-4.151.0; \
    tar -xzf /tmp/editor.tgz --strip-components=1 -C /editor/code-server-4.151.0; \
    chmod -R a+rX /editor/code-server-4.151.0
RUN set -eu; \
    pack=MS-CEINTL.vscode-language-pack-zh-hans-1.148.0.vsix; \
    curl -fsSL --proto '=https' --retry 3 --retry-all-errors --connect-timeout 15 --max-time 60 \
      "https://open-vsx.org/api/MS-CEINTL/vscode-language-pack-zh-hans/1.148.0/file/$pack" -o "/editor/$pack"; \
    echo "0db7bb48db19a3f2925d09071d69be612f9f395b6e06b61b69015fbfe11fc679  /editor/$pack" | sha256sum -c -

# ================= Stage 2: Python runtime with extension =================
FROM python:3.12

RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt,sharing=locked \
    set -eux; \
    rm -f /etc/apt/apt.conf.d/docker-clean; \
    for source_file in /etc/apt/sources.list /etc/apt/sources.list.d/*.list /etc/apt/sources.list.d/*.sources; do \
        if [ -f "$source_file" ]; then \
            sed -i -e 's|https\?://deb\.debian\.org|https://mirrors.tuna.tsinghua.edu.cn|g' \
                -e 's|https\?://security\.debian\.org|https://mirrors.tuna.tsinghua.edu.cn|g' "$source_file"; \
        fi; \
    done; \
    printf 'Acquire::Retries "3";\nAcquire::https::Timeout "30";\n' > /etc/apt/apt.conf.d/80agentsociety-ci; \
    apt-get update; \
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
        curl \
        sudo \
        locales \
        texlive-latex-recommended \
        texlive-latex-extra \
        texlive-fonts-recommended \
        texlive-fonts-extra \
        texlive-bibtex-extra \
        latexmk \
        biber \
        pandoc \
        libreoffice \
        poppler-utils \
        tesseract-ocr \
        unzip \
        ripgrep \
        vim

RUN ln -sf /usr/local/bin/python3 /usr/bin/python3 \
    && ln -sf /usr/local/bin/python3-config /usr/bin/python3-config \
    && ( [ -f /usr/local/bin/python3.12 ] && ln -sf /usr/local/bin/python3.12 /usr/bin/python3.12 || true )

WORKDIR /app

COPY --from=ghcr.io/astral-sh/uv:0.13.6 /uv /uvx /usr/local/bin/
RUN ln -sf /usr/local/bin/python3 /usr/local/bin/python
RUN mkdir -p /etc/uv \
    && printf '[[index]]\nurl = "https://mirrors.tuna.tsinghua.edu.cn/pypi/web/simple/"\ndefault = true\n' > /etc/uv/uv.toml

ENV UV_LINK_MODE=copy

RUN mkdir -p /etc/sudoers.d \
    && useradd coder --create-home --shell=/bin/bash --uid=1000 --user-group \
    && echo "coder ALL=(ALL) NOPASSWD:ALL" >>/etc/sudoers.d/nopasswd

ENV LANG=C.UTF-8
ENV LANGUAGE=C.UTF-8
ENV LC_ALL=C.UTF-8

# ---- Static Python tool stacks (independent of uv.lock / AS2 source) ----
# Office skills + paper-toolkit: bumping agentsociety2 must not reinstall these.
# Docling and LiteLLM share the tokenizer and Hub versions from the workspace lock.
RUN --mount=type=cache,target=/root/.cache/uv \
    uv pip install --system --torch-backend=cpu \
        pip==26.3 \
        pypdf==6.21.4 \
        pdfplumber==0.11.10 \
        reportlab==5.1.0 \
        pytesseract==0.3.13 \
        pdf2image==1.17.0 \
        pandas==2.3.3 \
        openpyxl==3.1.5 \
        python-pptx==1.0.2 \
        Pillow==13.0.0 \
        python-docx==1.2.0 \
        python-dotenv==1.2.4 \
        docling==2.145.0 \
        transformers==5.10.4 \
        torch==2.15.0 \
        torchvision==0.29.2 \
        "easypaper[docling,images]==0.2.4" \
        "paper-toolkit==0.1.2"

# ---- Locked third-party deps from workspace manifest (uv.lock changes only) ----
COPY pyproject.toml uv.lock ./
COPY packages/agentsociety2/pyproject.toml packages/agentsociety2/pyproject.toml
RUN --mount=type=cache,target=/root/.cache/uv \
    uv export --frozen --no-dev --no-emit-package agentsociety2 \
        --format requirements-txt -o /tmp/reqs.txt \
    && uv pip install --system --no-config --no-deps --require-hashes -r /tmp/reqs.txt \
    && uv pip check --system \
    && rm /tmp/reqs.txt

# ---- Node.js + Claude Code / Codex (independent of uv.lock / AS2 source) ----
# Copy the Node binary and global package tree only. Do NOT COPY /usr/local/bin/{npm,npx,claude,codex}:
# Docker often materializes those shims as plain files, so relative requires like
# `../lib/cli.js` resolve under /usr/local/lib and break (`Cannot find module '../lib/cli.js'`).
COPY --from=node-cli /usr/local/bin/node /usr/local/bin/node
COPY --from=node-cli /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN set -eux; \
    ln -sfn ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm; \
    ln -sfn ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx; \
    node <<'NODE'
const fs = require("fs");
const path = require("path");
for (const name of ["@anthropic-ai/claude-code", "@openai/codex"]) {
  const root = path.join("/usr/local/lib/node_modules", name);
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  const bins =
    typeof pkg.bin === "string"
      ? { [path.basename(name)]: pkg.bin }
      : pkg.bin;
  if (!bins || typeof bins !== "object") {
    throw new Error(`missing bin field in ${name}`);
  }
  for (const [cmd, rel] of Object.entries(bins)) {
    const target = path.join(root, rel);
    if (!fs.existsSync(target)) {
      throw new Error(`missing bin target ${target}`);
    }
    const link = path.join("/usr/local/bin", cmd);
    fs.rmSync(link, { force: true });
    fs.symlinkSync(path.relative("/usr/local/bin", target), link);
  }
}
NODE

COPY --from=editor /editor/ /opt/

# ---- agentsociety2 source (editable, deps already present) ----
COPY README.md LICENSE ./
COPY packages/agentsociety2/ ./packages/agentsociety2/
RUN --mount=type=cache,target=/root/.cache/uv \
    uv pip install --system --no-deps -e ./packages/agentsociety2

# ---- Extension vsix (changes most often among runtime layers) ----
COPY --from=extension-builder /app/extension.vsix /app/extension.vsix

USER coder
WORKDIR /home/coder
