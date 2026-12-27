# =============================================================================
# 平时调试常用命令:
#   make dev        - 首次使用：同步依赖、安装、构建
#   make rebuild    - 代码修改后：快速重新构建
#   make watch-webview - 开发时：监听 webview 变化自动构建
#   make clean-extension & make build - 清除缓存后重新构建
# =============================================================================

.PHONY: all sync build build-extension build-webview watch watch-extension watch-webview clean clean-extension clean-all help dev rebuild
.PHONY: html html-zh html-en html-all gettext update-po build-po
.PHONY: install-node install-frontend check lint-frontend build-frontend package-extension

# =============================================================================
# Extension Development Targets
# =============================================================================

# 默认目标：同步依赖并构建 extension
all: sync build

# 同步 Python 依赖
sync:
	@echo "==> Syncing Python dependencies with uv..."
	uv sync

# 安装 Node 依赖（extension）
install-node:
	@echo "==> Installing extension Node dependencies..."
	cd extension && npm ci

# 安装 Node 依赖（frontend）
install-frontend:
	@echo "==> Installing frontend Node dependencies..."
	cd frontend && npm ci

# 构建 extension (TypeScript + Webview)
build: build-extension build-webview
	@echo "==> Build complete!"

# 仅编译 TypeScript
build-extension:
	@echo "==> Compiling TypeScript..."
	cd extension && npm run compile

# 仅构建 Webview
build-webview:
	@echo "==> Building webview..."
	cd extension && npm run build-webview

# 监听模式编译
watch: watch-extension watch-webview

# 监听 TypeScript 编译
watch-extension:
	@echo "==> Watching TypeScript..."
	cd extension && npm run watch

# 监听 Webview 构建
watch-webview:
	@echo "==> Watching webview..."
	cd extension && npm run watch-webview

# 清理 extension 构建产物
clean-extension:
	@echo "==> Cleaning extension build artifacts..."
	rm -rf extension/dist
	rm -rf extension/out/webview
	rm -rf extension/out/**/*.js
	rm -rf extension/out/**/*.map
	rm -rf extension/node_modules/.cache
	@echo "==> Extension clean complete!"

# 完整清理（包括 node_modules）
clean-all: clean-extension
	@echo "==> Removing node_modules..."
	rm -rf extension/node_modules

# 快速重新构建（用于开发时快速迭代）
rebuild: build-extension build-webview
	@echo "==> Rebuild complete!"

# 两个平台共用检查入口，避免修改一边后漏掉另一边。
AS2_PYTHON ?= .venv/bin/python
AS2_PYTHON_ABS = $(abspath $(AS2_PYTHON))
AS2_PYTEST_ARGS ?= -q
AS2_DOCS_OUTPUT ?= docs-preview
AS2_GETTEXT_OUTPUT ?= docs-gettext
AS2_DOCTEST_OUTPUT ?= docs-doctest
DOCS_LANGUAGE ?= zh
DOCS_PORT ?= 8000

.PHONY: ci-python-lint ci-python-test ci-extension ci-frontend check-frontend ci-docs-build ci-docs-browser ci-package ci-config ci-release-check docs-live

ci-python-lint:
	$(AS2_PYTHON) -m ruff check scripts/ci examples/v2/daily_mobility
	cd packages/agentsociety2 && $(AS2_PYTHON_ABS) -m ruff check .
	cd packages/agentsociety2 && $(AS2_PYTHON_ABS) -m ruff check --select D100,D101,D102,D103,D107,D205,D209,D210,D211,D300,D419 agentsociety2/storage/replay_reader.py
	cd packages/agentsociety2 && $(AS2_PYTHON_ABS) -m mypy tests/ --follow-imports=skip

# 只在能确认 MR 未改动运行时、测试或依赖时，略过进程集成用例。
ci-python-test:
	@markers='not network'; \
	if [ -n "$$AS2_DIFF_BASE" ] && git rev-parse -q --verify "$$AS2_DIFF_BASE^{commit}" >/dev/null && \
	   git diff --quiet --no-renames "$$AS2_DIFF_BASE" HEAD -- \
	     packages/agentsociety2/agentsociety2 packages/agentsociety2/tests \
	     ':(exclude)packages/agentsociety2/agentsociety2/backend' \
	     ':(exclude)packages/agentsociety2/agentsociety2/storage' \
	     ':(exclude)packages/agentsociety2/agentsociety2/trace' \
	     pyproject.toml packages/agentsociety2/pyproject.toml uv.lock \
	     Makefile scripts/ci .gitlab-ci.yml .github/workflows; then \
	    markers='not network and not runtime_process'; \
	fi; \
	echo "pytest -m $$markers"; \
	cd packages/agentsociety2 && MEM0_TELEMETRY=False ANONYMIZED_TELEMETRY=False $(AS2_PYTHON_ABS) -m pytest -c pyproject.toml tests ../../examples/v2/daily_mobility/tests -m "$$markers" $(AS2_PYTEST_ARGS)

# GitLab 分开使用 Python 和 Node 镜像。开发环境直接读取本地应用。
.PHONY: export-api-schema generate-api-types check-api-types
export-api-schema:
	@$(AS2_PYTHON) -c 'import json; from agentsociety2.backend.app import app; print(json.dumps(app.openapi()))'

generate-api-types check-api-types:
	$(if $(API_SCHEMA),cat "$(API_SCHEMA)",$(MAKE) --no-print-directory export-api-schema) | node extension/scripts/generate-api-types.mjs $(if $(filter check-api-types,$@),--check)

ci-extension:
	npm --prefix extension run check

ci-frontend:
	npm --prefix frontend run lint
	npm --prefix frontend run build

# Browser regressions run locally before pushing UI changes.
check-frontend: ci-frontend
	npm --prefix frontend run test:e2e

ci-docs-build:
	MEM0_TELEMETRY=False ANONYMIZED_TELEMETRY=False $(AS2_PYTHON) packages/agentsociety2/examples/offline/replay_round_trip.py
	$(AS2_PYTHON) packages/agentsociety2/scripts/prepare_docs.py --html-root $(AS2_DOCS_OUTPUT)
	$(AS2_PYTHON) -m sphinx -E -a -b gettext -n -W --keep-going packages/agentsociety2/docs $(AS2_GETTEXT_OUTPUT)
	$(AS2_PYTHON) -m sphinx -E -a -b html -n -W --keep-going -d $(AS2_GETTEXT_OUTPUT)/.doctrees/zh -D language=zh packages/agentsociety2/docs $(AS2_DOCS_OUTPUT)/zh
	$(AS2_PYTHON) -m sphinx -E -a -b html -n -W --keep-going -d $(AS2_GETTEXT_OUTPUT)/.doctrees/en -D language=en packages/agentsociety2/docs $(AS2_DOCS_OUTPUT)/en
	$(AS2_PYTHON) packages/agentsociety2/scripts/check_docs.py --gettext-root $(AS2_GETTEXT_OUTPUT) --html-root $(AS2_DOCS_OUTPUT)
	$(AS2_PYTHON) -m sphinx -b doctest -n -W --keep-going -d $(AS2_GETTEXT_OUTPUT)/.doctrees/zh -D language=zh packages/agentsociety2/docs $(AS2_DOCTEST_OUTPUT)/zh
	$(AS2_PYTHON) -m sphinx -b doctest -n -W --keep-going -d $(AS2_GETTEXT_OUTPUT)/.doctrees/en -D language=en packages/agentsociety2/docs $(AS2_DOCTEST_OUTPUT)/en
	node --check packages/agentsociety2/docs/_static/docs-ui.js
	node extension/scripts/check-doc-assets.mjs --html-root $(AS2_DOCS_OUTPUT)

# 文档依赖已包含 sphinx-autobuild；默认仅在本机监听。
docs-live:
	$(AS2_PYTHON) -m sphinx_autobuild -n -W -D language=$(DOCS_LANGUAGE) --host 127.0.0.1 --port $(DOCS_PORT) --watch packages/agentsociety2/agentsociety2 --watch packages/agentsociety2/examples --ignore '*/__pycache__/*' --ignore '*.mo' --ignore '*/_build/*' $(SOURCEDIR) $(AS2_DOCS_OUTPUT)/$(DOCS_LANGUAGE)

ci-docs-browser:
	npm --prefix frontend run test:docs

ci-package:
	cd packages/agentsociety2 && uv build --out-dir dist
	uvx twine check packages/agentsociety2/dist/*
	# 技能脚本按文件路径执行，目录名允许含连字符，保留其余检查及源码树比对。
	cd packages/agentsociety2 && uvx check-wheel-contents==0.6.3 --ignore W004 --package agentsociety2 dist/*.whl

ci-release-check:
	$(AS2_PYTHON) scripts/ci/release.py check --release

ci-config:
	$(AS2_PYTHON) scripts/ci/check_repo_paths.py
	$(AS2_PYTHON) scripts/ci/check_config.py
	$(AS2_PYTHON) scripts/ci/release.py check

check: ci-config ci-python-lint ci-python-test check-api-types ci-extension check-frontend

# 扩展：检查后打包 VSIX（产出 extension/ai-social-scientist.vsix）
package-extension:
	@echo "==> Packaging extension VSIX..."
	cd extension && npm run package:check
	@echo "==> Done: extension/ai-social-scientist.vsix"

lint-frontend:
	cd frontend && npm run lint

build-frontend:
	cd frontend && npm run build

# 开发模式：同步、安装依赖、构建
dev: sync install-node build
	@echo ""
	@echo "==> Development environment ready!"
	@echo "==> To start debugging:"
	@echo "    1. Open extension/ folder in VSCode"
	@echo "    2. Press F5 or select 'Run > Start Debugging'"
	@echo "    3. Or use 'make watch' in another terminal for live rebuild"

# =============================================================================
# Sphinx Documentation Targets
# =============================================================================

# You can set these variables from the command line, and also
# from the environment for the first two.
SPHINXOPTS    ?=
SPHINXBUILD   ?= sphinx-build
SPHINXINTL    ?= sphinx-intl
SOURCEDIR     = packages/agentsociety2/docs
BUILDDIR      = packages/agentsociety2/docs/_build

# 国际化相关命令

# 提取需要翻译的文本
gettext:
	@echo "提取可翻译的文本..."
	$(SPHINXBUILD) -b gettext $(SPHINXOPTS) $(SOURCEDIR) $(BUILDDIR)/gettext

# 更新翻译文件
# Keep committed source locations relative to docs/_build/gettext.
update-po: override BUILDDIR := $(SOURCEDIR)/_build
update-po: gettext
	@echo "更新翻译文件..."
	$(SPHINXINTL) update -p $(BUILDDIR)/gettext -d $(SOURCEDIR)/locale -l en

# 编译翻译文件
build-po:
	@echo "编译翻译文件..."
	$(SPHINXINTL) build -d $(SOURCEDIR)/locale

# 构建中文文档（默认）
html-zh:
	@echo "构建中文文档..."
	$(SPHINXBUILD) -b html -D language=zh $(SPHINXOPTS) $(SOURCEDIR) $(BUILDDIR)/html/zh

# 构建英文文档
html-en: build-po
	@echo "构建英文文档..."
	$(SPHINXBUILD) -b html -D language=en $(SPHINXOPTS) $(SOURCEDIR) $(BUILDDIR)/html/en

# 构建所有语言版本
html-all: html-zh html-en
	@echo "所有语言版本构建完成！"

# 默认构建中文版本
html: html-zh

# 清理文档构建文件
clean-docs:
	@echo "清理文档构建文件..."
	rm -rf $(BUILDDIR)/*

# 清理所有构建产物
clean: clean-extension clean-docs
	@echo "==> All clean complete!"

# Catch-all target: route all unknown targets to Sphinx using the new
# "make mode" option.  $(O) is meant as a shortcut for $(SPHINXOPTS).
Makefile: ;

%: Makefile
	@$(SPHINXBUILD) -M $@ "$(SOURCEDIR)" "$(BUILDDIR)" $(SPHINXOPTS) $(O)

# =============================================================================
# Help
# =============================================================================

help:
	@echo "AgentSociety Development Makefile"
	@echo ""
	@echo "Usage: make [target]"
	@echo ""
	@echo "Extension Development:"
	@echo "  all              同步依赖并构建 extension (默认)"
	@echo "  sync             仅同步 Python 依赖 (uv sync)"
	@echo "  install-node     仅安装 Node 依赖"
	@echo "  build            构建 extension (TypeScript + Webview)"
	@echo "  build-extension  仅编译 TypeScript"
	@echo "  build-webview    仅构建 Webview"
	@echo "  watch            监听模式构建 (TypeScript + Webview)"
	@echo "  watch-extension  监听 TypeScript 编译"
	@echo "  watch-webview    监听 Webview 构建"
	@echo "  rebuild          快速重新构建"
	@echo "  package-extension  lint+测+构建并打包 VSIX"
	@echo "  dev              完整开发环境准备 (sync + install + build)"
	@echo "  check            全栈 lint + test + build (AS2 scope)"
	@echo "  install-frontend npm ci in frontend/"
	@echo "  lint-frontend    frontend ESLint"
	@echo "  build-frontend   frontend production build"
	@echo ""
	@echo "Documentation:"
	@echo "  html             构建中文文档"
	@echo "  html-zh          构建中文文档"
	@echo "  html-en          构建英文文档"
	@echo "  html-all         构建所有语言版本"
	@echo "  gettext          提取可翻译文本"
	@echo "  update-po        更新翻译文件"
	@echo "  docs-live        实时预览；DOCS_LANGUAGE=zh/en，DOCS_PORT=8000"
	@echo ""
	@echo "Cleaning:"
	@echo "  clean            清理所有构建产物"
	@echo "  clean-extension  清理 extension 构建产物"
	@echo "  clean-docs       清理文档构建产物"
	@echo "  clean-all        完整清理（包括 node_modules）"
	@echo ""
	@echo "VSCode 调试:"
	@echo "  在 VSCode 中打开 extension/ 目录，按 F5 启动调试"
