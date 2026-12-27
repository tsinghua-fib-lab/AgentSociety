# AgentSociety 2 文档指南

AgentSociety 2 使用 Sphinx、Furo 和 MyST 构建[英文站](https://agentsociety2.readthedocs.io/en/latest/)与[中文站](https://agentsociety2.readthedocs.io/zh-cn/latest/)。中文源文和英文翻译均在 `packages/agentsociety2/docs/`。以下命令从仓库根目录运行。

## 本地构建

安装 Python 3.13、Graphviz、Node.js 和 uv。Python 3.11 与 3.12 可运行 SDK，但 `docs` 和 `all` 在这两个版本上跳过文档工具。文档依赖范围见 [SDK 清单](packages/agentsociety2/pyproject.toml) 和 [Read the Docs 依赖](packages/agentsociety2/docs/requirements.txt)，修改时保持一致。

```bash
uv sync --python 3.13 --locked --package agentsociety2 --no-default-groups --extra dev --extra docs
source .venv/bin/activate
make ci-docs-build
```

严格检查包含双语 HTML、翻译完整性、离线示例、链接与资源。生成的 `docs-preview/{zh,en}/` 用于本地浏览器测试。快速预览可用 `make docs-live`，默认地址为 `http://127.0.0.1:8000`。英文预览用 `make docs-live DOCS_LANGUAGE=en DOCS_PORT=8002`。独立后端默认监听 `127.0.0.1:8001`，Swagger 入口见 [HTTP 指南](packages/agentsociety2/docs/api/http.rst)。

## 文档结构

```text
packages/agentsociety2/docs/
├── conf.py              # Sphinx 配置文件
├── index.rst            # 主文档入口（中文源文）
├── locale/              # 国际化翻译文件
│   ├── en/              # 英文翻译
│       └── LC_MESSAGES/
│           ├── index.po
│           └── ...
├── _static/             # 静态资源（图片、CSS等）
├── _templates/          # Sphinx 模板
├── _build/              # 构建输出目录
├── requirements.txt     # Python 依赖
├── agents.rst           # Agent / PersonAgent / create-agent 技能说明
├── agent_skills.rst     # PersonAgent skills-first 架构
├── skills.rst           # 研究技能、实验/分析/文献检索工作流
├── skill_guide.md       # 编写 Agent 行为技能
├── research_workflow.rst # 从研究问题到实验与报告
├── datasets.rst         # 输入数据、数据集使用与打包
├── results.rst          # 回放、分析阶段与产物核对
├── user_guide/          # 工作台指南的任务子页面
├── docutils.conf        # 中文内联标记的解析配置
├── api/                 # Python SDK 参考与 HTTP API 使用说明
└── ...
```

## 更新内容和翻译

1. 用中文编辑 `.rst` 或 MyST `.md` 页面。新增页面要加入相应的 `toctree`。修改公开 SDK 接口时同步中文 docstring，使用 `:param name:`、`:returns:`、`:raises ValueError:` 说明约束、返回值与异常，类型放在注解里。
2. 激活上面的虚拟环境后运行 `make update-po`。该命令先提取 gettext 消息，固定使用 `packages/agentsociety2/docs/_build/gettext/`，确保 `#:` 引用是相对路径。不要从临时构建目录生成待提交的翻译。
3. 编辑 `locale/en/LC_MESSAGES/*.po`。代码块中的中文注释、目录说明及可访问性标签也需翻译。保留命令、字段名与 Sphinx 角色，复核相似匹配后再去掉 `fuzzy`。删除失效消息。
4. 再次运行 `make ci-docs-build`。修改主题或交互时，继续运行下方的浏览器检查。

仅构建单种语言时使用 `make html-zh` 或 `make html-en`。它们写入 `packages/agentsociety2/docs/_build/html/{zh,en}/`，浏览器测试默认使用上面的严格构建产物。

## 文档编写规范

- 文件使用小写名称和连字符；一个页面只有一个主标题，较长指南按任务拆分。
- 图片放在 `_static/`，使用相对路径、替代文本和简短图注；论文图附来源与许可。
- 标识符、路径、环境变量使用行内代码。中文段落避免词中断行，代码与加粗不嵌套。
- 跨页面链接使用 Sphinx 的 `doc` / `ref` 角色，让严格构建检查目标；链接显示文字随页面语言翻译。
- 公开 API 由 docstring 生成，参数名与行为应和代码一致。复杂字段说明放在所属模块页，入门页保留可运行的最短示例。
- `code-block` 表示示例片段；完整、确定性且无需模型的示例使用 `testcode` / `testoutput`，并运行 doctest。

reST 页面使用 `:doc:`，MyST 页面使用 `{doc}`，例如：

````markdown
# 页面标题

参见 {doc}`agent_skills` 与 {doc}`api/skills`。

```{note}
说明使用条件，避免重复整页操作步骤。
```
````

完整语法见 [MyST 文档](https://myst-parser.readthedocs.io/en/latest/syntax/typography.html) 与 [Sphinx reStructuredText 入门](https://www.sphinx-doc.org/en/master/usage/restructuredtext/basics.html)。本站的组件、双语检查与后台设置见下方对应章节。

## 文档质量检查

GitHub 的 `Documentation CI` 和 GitLab 的 `documentation` 运行 `make ci-docs-build`，并保留双语预览产物。单独的 GitHub `maintenance` 任务每周及手动执行外链检查和 API 文档覆盖报告，输出到 `docs-reports/`。两处普通 CI 都不运行浏览器。

本地验证搜索、窄屏导航、主题、卡片和复制按钮时，先生成 `docs-preview/`，再运行：

```bash
(cd frontend && npm ci && npx playwright install chromium)
make ci-docs-browser
```

已安装 Chromium 时，可通过 `PLAYWRIGHT_CHROMIUM_EXECUTABLE` 指定路径，跳过安装浏览器。只测试文档时，在单独的前端环境中用 `npm ci --workspace tests/docs --include-workspace-root=false` 安装测试依赖。复用现有双语预览服务可设置 `DOCS_PREVIEW_URL`，该地址下应包含 `/zh/` 与 `/en/`。

`_static/custom.css` 与 `_static/docs-ui.js` 控制主题、控件名称、手机导航和键盘焦点。中文构建使用 `zh_CN` 语言目录，搜索依赖 `jieba` 和 `search-terms.dict`，新增领域词后验证两种语言的搜索结果。

## 组件与页面约定

[Sphinx Design](https://sphinx-design.readthedocs.io/en/latest/) 提供入口卡片和 FAQ 折叠面板。[Copybutton](https://sphinx-copybutton.readthedocs.io/en/latest/use.html) 用于可复制的代码块，排除控制台提示符和输出。

常见问题应说明现象、原因和处理方法，并链接到详细配置，避免只写“重试”。配图用于解释角色或操作，保持原始插件截图；论文图保留出处与原许可，不将论文设计图当作当前界面截图。

智能体、环境、运行时技能和研究技能采用“概览页 + 任务子页”：入口分别是 `agents.rst`、`env_modules.rst`、`agent_skills.rst` 和 `skills.rst`，详细内容放在同名目录。概览页只解释职责和阅读顺序，避免复制子页的长示例。移动章节时保留公开的 `:ref:` 标签；旧页面的片段链接由 `.guide-redirects` 中的映射转向对应子页，调整后在本地验证旧链接跳转。新增示例能离线执行时，使用 `testcode` / `testoutput` 直接测试正文中的代码。

会进入 autodoc 的模块 docstring 应说明模块职责，引用 Python 对象使用 `:mod:`、`:class:` 等 Sphinx 角色，链接用户指南使用 `:doc:`。编辑器专用的 `@packages/...` 标记不是文档链接，不应放进公开 API 说明。HTTP 方法、路径和参数由 OpenAPI / Swagger 维护，避免在多个模块头部复制接口清单。中文 docstring 的英文输出通过翻译目录维护，并由语言检查器验证。

Swagger `/docs` 与 ReDoc `/redoc` 共用后端生成的 `/openapi.json`。其 Markdown 简介、分组、接口摘要、参数示例与字段说明集中在 `packages/agentsociety2/agentsociety2/backend/api_documentation.py`，与 Sphinx 的 reStructuredText docstring 分开维护，避免在 Swagger 中显示 `:param:` 等标记。新增接口后同步补充对应说明；`packages/agentsociety2/tests/test_backend_openapi.py` 核对服务版本、健康响应与文档示例、接口说明和反向代理路径，并验证说明层保留原生请求与响应结构。这些测试随两处 SDK CI 自动执行。

Swagger 页面外观由 `backend/docs_ui.py` 和 `backend/static/api-docs.css`、`api-docs.js` 维护，继续复用 FastAPI 的 Swagger 初始化与原生请求控件。页面资源通过 `/docs-assets/` 提供，不进入业务接口目录；反向代理前缀同时用于资源、ReDoc、OpenAPI 和 OAuth 回调链接。发布前检查 wheel 与源码包是否包含这两个静态文件，并在深浅色、手机宽度下验证分组跳转、筛选和只读请求。ReDoc 保持阅读视图，两处展示同一份接口定义。

## 示例与维护工具

`literalinclude` 直接展示仓库中的脚本，避免复制后与实现脱节。`storage.rst` 引用并提供下载的 `examples/offline/replay_round_trip.py` 在文档构建中直接运行，SDK pytest 另检查产物与无模型凭据执行；需要模型的基础示例只引用真实代码片段，不在普通 CI 中访问模型。

严格构建前仅清理双语输出中的 `_modules/` 源码查看页，使其根据当前公开成员重新生成；其他输出继续复用，避免 Sphinx 的时间戳缓存留下失效锚点。输出目录校验保护语言目录及符号链接目标；清理逻辑的故障验证在本地完成。

`make ci-python-lint` 会额外检查 `ReplayReader` 公开接口的 docstring 完整性与格式。

## Read the Docs 后台设置

[英文主项目](https://readthedocs.org/api/v3/projects/agentsociety2/)和[简体中文翻译项目](https://readthedocs.org/api/v3/projects/agentsociety2-zhcn/)的 `readthedocs_yaml_path` 指向 [docs/.readthedocs.yaml](packages/agentsociety2/docs/.readthedocs.yaml)。修改构建环境时同步[包级配置](packages/agentsociety2/.readthedocs.yaml)。路径相对仓库根目录，根目录的 `.readthedocs.yaml` 供 v1 使用。项目语言、翻译关联和版本由托管平台分别管理，参见 [Read the Docs 多语言指南](https://docs.readthedocs.com/platform/stable/localization.html)。

| 设置 | 位置与建议 |
| --- | --- |
| PR 预览 | Settings → Pull request builds；启用并用真实 PR 验证状态回报与预览链接。GitHub CI 的预览附件可独立使用。 |
| 版本 | 分别核对两个项目的 Versions。`latest` 跟踪 `main`。发布前检查 `stable` 的源标签、构建结果和页面版本号，避免把同仓库的 v1 标签当成 AS2 正式版。 |
| 中英文 | 在英文主项目的 Translations 中确认中文项目关联，检查 `/en/latest/` 与 `/zh-cn/latest/` 的语言切换和搜索。 |
| 旧链接 | Redirects；跨版本目录重构使用平台重定向。当前工作台旧锚点由站点自身保留。 |
| 访问与搜索 | 按账号支持的功能查看 404、搜索词和阅读页面，作为后续调整依据。 |

平台是否启用以上选项应以后台实际状态为准。操作说明见 [PR Preview](https://docs.readthedocs.com/platform/stable/pull-requests.html) 与 [版本管理](https://docs.readthedocs.com/platform/stable/versions.html)。
