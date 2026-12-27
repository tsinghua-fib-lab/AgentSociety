# AgentSociety 2

<p align="center">
  <a href="./README.md">English</a> · <a href="./README_zh.md">中文</a>
</p>

AgentSociety 2 是面向计算社会科学的现代化、LLM 原生智能体仿真与科研平台。它把智能体、环境模块、实验运行、replay 存储和研究技能组织在一个统一的 Python 包中，并可通过 CLI、FastAPI 后端和 VS Code 扩展使用。

## 安装

```bash
pip install agentsociety2
```

要求：

- Python 3.11.5–3.13
- 运行仿真或启动独立后端时需要模型服务的 API 密钥

## 快速开始

在 `packages/agentsociety2/` 下运行[离线回放示例](examples/offline/replay_round_trip.py)。它使用临时目录，无需模型密钥。

```bash
python examples/offline/replay_round_trip.py
# Replay round trip passed.
```

运行仿真前，先按[配置](#配置)设置模型。[Python 快速入门](https://agentsociety2.readthedocs.io/zh-cn/latest/quickstart.html)展示如何创建一位参与者、查询画像并运行两步仿真。独立实验应使用新的输出目录。要保存本进程的模型用量，在 `await society.close()` 前调用 `society.write_llm_stats_json()`，再[核对用量与回放](https://agentsociety2.readthedocs.io/zh-cn/latest/results.html)。

[Hello Agent 示例](examples/basics/01_hello_agent.py)演示只读查询。它会删除并重建当前目录下的 `run_hello_agent/`，运行前请先移走需要保留的结果。

## 核心概念

- **PersonAgent / AgentBase**：默认人物智能体。基于 `AgentBase`（直接拥有 workspace / 技能运行时 / ReAct 循环 / TODO / trace），作为 workspace 绑定的**无状态 record**，由 Ray Task 流式驱动。
- **Agent Skills**：metadata-first 的 skill 选择模型；当前唯一内置技能是 `daily-guidance`，自定义技能放在 `custom/skills/`。内置技能脚本可在进程内执行；自定义技能的 `entrypoint(argv, ctx)` 在独立 worker 子进程中执行。
- **Environment Modules**：继承 `EnvBase`，通过 `@tool` 暴露可观察、统计和读写工具；可声明
  `is_concurrency_safe()`，全部安全时 env Ray actor 并行 fan-out（`AGENTSOCIETY_ENV_ACTOR_MAX_CONCURRENCY`）。
- **ServiceProxy**：把 env / LLM clients / trace / replay 句柄收口为单一容器注入 agent。
- **CodeGenRouter**：推荐的环境路由器（另有 ReAct / Plan-Execute / Two-Tier / Search 路由器可选）；
  FAISS 指令模板缓存仅在 `template_mode=True` 时启用。
- **ReplayWriter / ReplayReader / Trace**：`run/replay/` 下的 sharded JSONL replay dataset、`_schema.json` catalog 与 DuckDB 读侧 + 分布式 trace span。新实验不再写旧的 `sqlite.db`、`agent_profile` / `agent_status` / `agent_dialog` 表。
- **Agent Workspace**：每个 `PersonAgent` 在 `run/agents/agent_xxxx/` 下维护 `config.json` / `AGENT.json`（含 `world_description`） / `MEMORY.md` / `memory/` / `state/`；调用追踪位于 `run/trace/`。

## 示例

包内 `examples/`：

- `basics/`：入门（含 contrib `WeatherEnvironment`）
- `games/`：囚徒困境 / 公共物品 / 声誉博弈
- `advanced/`：多路由器比较与 contrib `SpecialistAgent`

更长的批量实验脚本见 `experiments/env_main_*_v2.py`。

## 配置

默认模型配置：

```bash
export AGENTSOCIETY_LLM_API_KEY="your-api-key"
export AGENTSOCIETY_LLM_API_BASE="https://api.openai.com/v1"
export AGENTSOCIETY_LLM_MODEL="gpt-5.5"
```

可选：

```bash
export AGENTSOCIETY_CODER_LLM_MODEL="gpt-5.5"
export AGENTSOCIETY_EMBEDDING_MODEL="text-embedding-3-large"
export AGENTSOCIETY_EMBEDDING_DIMS="1024"
export AGENTSOCIETY_HOME_DIR="./agentsociety_data"
```

也可以在仓库根目录复制模板，填入凭据，在 Python 入口导入 SDK 前调用 `load_dotenv()`：

```bash
cp .env.example .env
```

## CLI 运行实验

```bash
python -m agentsociety2.society.cli \
  --config my_experiment/init/init_config.json \
  --steps my_experiment/init/steps.yaml \
  --run-dir my_experiment/run \
  --log-level INFO \
  --log-file my_experiment/run/output.log
```

后台运行时请务必指定 `--log-file`。

## 后端服务

按[独立后端安装说明](https://agentsociety2.readthedocs.io/zh-cn/latest/installation.html#standalone-backend)在研究工作区启动服务，默认监听 `127.0.0.1:8001`。[HTTP 指南](https://agentsociety2.readthedocs.io/zh-cn/latest/api/http.html)提供 Swagger、ReDoc 和只读请求示例。

## 文档与开发

- 在线文档：https://agentsociety2.readthedocs.io/zh-cn/latest/
- 开发指南：[docs/development.rst](./docs/development.rst)
- 贡献指南：[../../CONTRIBUTING.md](../../CONTRIBUTING.md)

按贡献指南准备开发环境后，在仓库根目录执行 `make ci-python-lint ci-python-test`。

## 许可证

Apache License 2.0，详见 [LICENSE](./LICENSE)。

## 引用

如果您在研究中使用了 AgentSociety 2，请引用：

```bibtex
@misc{piao2026agentsociety2,
  title        = {{AgentSociety} 2: An Integrated Research Environment for Executable Social Science},
  author       = {Jinghua Piao and Jun Zhang and Haoyu Huang and Keming Zhang and Jing Yi Wang and Xinran Zhao and Songwei Li and Boyuan Sun and Jiayi Chang and Fengli Xu and Chunyan Wang and Fang Zhang and Ke Rong and Jun Su and Tianguang Meng and Yi Liu and Qingguo Meng and Yu Wang and Yong Li},
  year         = {2026},
  eprint       = {2607.11895},
  archiveprefix= {arXiv},
  primaryclass = {cs.CY},
  doi          = {10.48550/arXiv.2607.11895},
  url          = {https://arxiv.org/abs/2607.11895},
}
```

论文：[arXiv:2607.11895](https://arxiv.org/abs/2607.11895)。仓库级引用：[CITATION.cff](../../CITATION.cff) · [citations.bib](../../citations.bib)。

## 联系我们

- **问题反馈**：[GitHub Issues](https://github.com/tsinghua-fib-lab/AgentSociety/issues)
- **讨论**：[GitHub Discussions](https://github.com/tsinghua-fib-lab/AgentSociety/discussions)
- **邮件**：agentsociety.fiblab2025@gmail.com
