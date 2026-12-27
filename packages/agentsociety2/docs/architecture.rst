架构与可扩展性
======================

本页介绍 AgentSociety 2 的运行时架构，以及它如何在较大规模的仿真中组织智能体、环境、LLM 调用、
trace 和 replay 存储。

AgentSociety 2 将智能体状态放在独立 workspace 中，执行时再由 Ray Task 按批重建和推进智能体。环境路由、LLM 调度、trace、replay 等运行时组件作为共享服务存在，通过 ``ServiceProxy`` 注入到每个智能体。这样做的目标是让智能体数量可以随实验规模增长，而不是为每个智能体长期保留一个进程或 actor。


执行模型
-----------------------------------

每个 ``AgentBase`` 子类的持久状态都保存在自己的 workspace 中，包括 ``config.json``、``AGENT.json``、
``TODO.json``、``MEMORY.md``、``memory/`` 和 ``state/``。智能体对象只是在一次任务执行期间从这些文件重建出来的运行时对象；一次 ``step()`` 结束后，新的状态会写回 workspace。

这一模型对应 :doc:`agents` 中的 ``create`` / ``from_workspace`` / ``to_workspace`` 契约。对调度器来说，一个智能体可以表示为轻量的执行说明：workspace 路径、智能体类型、智能体 id，以及共享的
``ServiceProxy`` 句柄。Ray worker 收到任务后在本地调用 ``from_workspace``，运行 ``step``，再调用
``to_workspace`` 持久化结果。智能体对象本身不会在 Ray object store 中来回传递。

环境模块使用一套对称的持久化契约：``EnvBase.to_workspace()`` 负责写出动态状态，
``restore()`` 负责恢复。每个模块可以选择自己的状态格式，通常把文件放在
``<workspace_root>/state/ENV_STATE.json``。路由会在每步结束时调用 ``to_workspaces()``；使用 ``--resume`` 时，actor 的 ``init()`` 会通过 ``from_workspaces()`` 重建各模块。恢复发生在模块 ``init()`` 之后，因此 checkpoint 中的状态会覆盖初始化时的重置。``AgentSociety`` 自身的状态写入 ``SOCIETY.json`` 和 ``SOCIETY_STEP.json``。详见 :doc:`env_modules` 与 :doc:`cli` 的
resume 说明。

``AgentSociety`` 在每个 tick 中执行以下流程：

1. 将智能体 id 切成若干批。
2. 为每一批提交一个 ``step_agent_batch`` Ray Task。
3. 每个 task 在批内用 ``asyncio.gather`` 并发推进智能体；批之间由 Ray 调度到不同 worker。
4. 所有批次完成后，调用环境的 ``step``，再推进仿真时钟。

默认批大小为 ``AGENTSOCIETY_BATCH_SIZE=256``（CLI ``--batch-size`` 可覆盖）。每 tick 提交的 Ray Task 数为 ⌈N / 批大小⌉；同时执行的数量由 Ray 资源预算与调度决定。
``AGENTSOCIETY_LLM_RAY_MAX_WORKERS`` 配置 Ray 的 CPU 预算，不会减少已提交的批次数。单个 task 内的并发由批大小和本地 ``LLMClient`` 的 AIMD 控制器共同影响。

.. graphviz::
   :caption: Ray 按批调度，智能体从 workspace 重建并写回状态
   :alt: Ray 按批调度，智能体从 workspace 重建并写回状态
   :class: doc-figure

   digraph exec_model {
       rankdir=LR;
       graph [bgcolor="#ffffff", pad="0.2"];
       node [shape=box, style="rounded,filled", fillcolor="#f4f7fc", color="#9dafc9", fontname="Arial"];
       edge [color="#64748b", fontname="Arial", fontsize=10];

       Driver [label="AgentSociety (driver)"];
       Batch [label="step_agent_batch\nRay task per batch", shape=note];
       Agent [label="agent.from_workspace()\nRestore + step"];
       WS [label="workspace\n(persisted state)", shape=cylinder];

       Services [label="Shared services\nenv / llm / trace / replay", style=filled, color=lightyellow];

       Driver -> Batch [label="Submit batches"];
       Batch -> Agent;
       Agent -> WS [label="Read / write state"];
       Agent -> Services [label="Via ServiceProxy"];
   }


ServiceProxy
----------------------------

智能体通过注入的服务句柄访问 LLM dispatcher、环境 router、trace writer 与 replay sink。``from_workspace``
接收一个 ``ServiceProxy``，并在 ``_bind_services(service_proxy)`` 中把相关句柄绑定到智能体实例。

.. list-table::
   :widths: 22 36 42
   :header-rows: 1

   * - slot
     - 来源
     - 用途
   * - ``_service_proxy``
     - 入参
     - 原始服务容器，包含 env / llm / trace / replay 句柄。
   * - ``_env``
     - ``service_proxy.env``
     - 环境 router（``RouterBase`` / ``EnvRouterProxy``）。
   * - ``_dispatcher``
     - ``service_proxy.llm.default``
     - 默认 LLM dispatcher（``call(...)``）。
   * - ``_trace``
     - ``service_proxy.trace``
     - trace writer 句柄（通常是 ``TraceProxy``）。

``ServiceProxy`` 只保存可序列化的句柄和配置，不保存锁、连接池或后台线程。Ray Task 因此只需要接收一个服务容器；环境 router、trace 与 replay 由 driver 或 CLI 统一创建，LLM client 只携带连接参数，
worker 在自己的事件循环中按需创建 litellm Router 和并发控制器。

环境路由
---------------------------

环境状态由环境路由统一管理。生产运行时，CLI 会通过 ``get_env_router_actor_class`` 创建专用的 Ray
actor，并把 ``EnvRouterProxy`` 放入 ``ServiceProxy``。智能体通过该 proxy 调用 ``ask``、
``step``、``init`` 和 ``get_world_description`` 等接口；所有智能体看到的是同一份环境状态。

actor 的 ``max_concurrency`` 取决于挂载模块是否全部声明 ``is_concurrency_safe()``：全部安全时使用
``AGENTSOCIETY_ENV_ACTOR_MAX_CONCURRENCY``（默认 64），否则为 ``1``。全部模块安全时
``CodeGenRouter`` 跳过全局执行锁；非安全栈串行执行。详见 :doc:`env_modules`。

路由器（``RouterBase`` 子类）负责把智能体的自然语言请求映射到环境模块暴露的 ``@tool`` 方法：

.. list-table::
   :widths: 30 70
   :header-rows: 1

   * - 路由器
     - 特点
   * - ``CodeGenRouter`` (默认)
     - 从环境模块提取工具签名，生成调用代码，经静态验证与 AST 守卫后执行；**仅** ``template_mode=True`` 时启用 FAISS 指令模板缓存；无 observe/statistics
       工具时 init 不跑空桩 LLM 代码生成。
   * - ``ReActRouter``
     - ReAct 式工具选择。
   * - ``PlanExecuteRouter``
     - 先规划再执行。
   * - ``TwoTierReActRouter`` / ``TwoTierPlanExecuteRouter``
     - 两级路由，适合大工具集。
   * - ``SearchToolRouter``
     - 以搜索/检索方式选择工具。

生成代码的执行后端由 ``AGENTSOCIETY_CODE_EXEC_BACKEND`` 选择：Linux 默认 ``process``（独立计算进程，硬期限与内存上限）；其他平台默认 ``inprocess``（环境进程内协作式期限）。详见
:doc:`codegen_execution`。

环境模块与 ``@tool`` 装饰器见 :doc:`env_modules` 与 :doc:`concepts`。

LLM 调度
--------------------

LLM 调用由 :mod:`agentsociety2.config.llm_dispatcher` 统一封装。当前实现使用 per-process
dispatcher：``LLMClient`` 是可序列化的连接配置，只携带 ``model_name``、``base_url`` 和
``api_key``；它可以随 ``ServiceProxy`` 进入 Ray Task 或 env router actor。每个消费者在自己的事件循环中第一次调用 ``call()`` 时，本地创建 litellm ``Router`` 与
``AdaptiveSemaphore``。这样可以避免跨 Ray task 复用 asyncio 对象导致的 event-loop 绑定问题。

并发控制发生在每个进程 / 事件循环内部：``AdaptiveSemaphore`` 根据近期延迟和 rate-limit 错误做
AIMD（加性增、乘性减）调整，用于控制该进程内 LLM 请求 fan-out。token usage 也按
``LLMClient`` 实例本地累计，再通过 Ray Task 返回值合并。

默认情况下，注册模块和读取实验状态都不会加载 LiteLLM。若智能体第一轮就需要调用模型，可在类中设置 ``preload_llm = True`` 。Ray 工作进程会在创建或检查工作区时提前导入客户端库，与环境启动重叠。预加载不会发起模型请求，也不会跨任务复用路由器。

同一实验内，每批智能体可以把限流后的起始并发传给下一轮。短批次即使没有积累到完整的 AIMD 采样窗口，也会根据限流比例和实际在途峰值退避。负载达到当前上限且没有新的限流或慢请求时，下一轮逐步恢复。各批次独立调整，重新启动实验时从配置值开始。跨进程总量仍由共享配额控制。

默认配置可直接使用；需要调参时主要关注以下环境变量（详见 :doc:`installation`）：

.. list-table::
   :widths: 42 18 40
   :header-rows: 1

   * - 环境变量
     - 默认
     - 含义
   * - ``AGENTSOCIETY_LLM_RAY_MAX_WORKERS``
     - 由 Ray 检测，考虑容器配额
     - ``ray.init(num_cpus=...)`` 的 CPU 预算，封顶每 tick 同时运行的 ``step_agent_batch`` Ray Task 数。
   * - ``AGENTSOCIETY_LLM_RAY_CONCURRENCY``
     - 16
     - 每个本地 ``LLMClient`` 的 AIMD 初始并发。启用共享配额时，本地并发也受该配额限制。
   * - ``AGENTSOCIETY_BATCH_SIZE``
     - 256
     - 每个 ``step_agent_batch`` Ray Task 处理的 agent 数；CLI ``--batch-size`` 可覆盖。
   * - ``AGENTSOCIETY_LLM_LATENCY_DEGRADE_FACTOR``
     - 4.0
     - AIMD 的相对退避因子。调用延迟明显高于近期健康基线时触发降并发。
   * - ``AGENTSOCIETY_LLM_SLOW_LATENCY_MS``
     - 未设置
     - 可选的绝对延迟阈值（毫秒）。未设置时只使用相对因子。
   * - ``AGENTSOCIETY_LLM_API_TYPE``
     - ``openai``
     - 接口协议选择：``openai`` 为 Chat Completions，``anthropic`` 为 Messages。
   * - ``AGENTSOCIETY_LLM_THINKING``
     - 未设置
     - 推理（thinking）总开关，``on`` / ``off``。**未设置时不发送任何新参数**；openai 与 anthropic 接口分别生成对应的开关参数。
   * - ``AGENTSOCIETY_LLM_REASONING_EFFORT``
     - 未设置
     - 显式 ``reasoning_effort``。``off`` 时发送 ``none``；``on`` 时默认 ``medium``，显式设置后按该值发送。
   * - ``AGENTSOCIETY_LLM_THINKING_FORMAT``
     - 未设置
     - 显式声明控制字段：``reasoning_effort`` / ``thinking`` / ``enable_thinking`` / ``chat_template_kwargs`` / ``reasoning``。
   * - ``AGENTSOCIETY_LLM_EXTRA_BODY``
     - 未设置
     - JSON 对象字符串，合并进请求的 ``extra_body``，用于网关私有开关（如 ``{"enable_thinking": false}``）。配了它时 ``off`` 只发 ``extra_body``、不发 ``reasoning_effort``。
   * - ``AGENTSOCIETY_CODER_LLM_THINKING`` / ``_REASONING_EFFORT`` / ``_EXTRA_BODY``
     - 回退默认组
     - 上述三项的 coder 角色（env router 代码生成）覆盖。

``init_dispatchers()`` 只负责初始化 Ray（用于 env router actor 和 agent Ray Tasks）。
``shutdown_dispatchers()`` 对 LLM 侧是 no-op；本地 Router 随所在进程退出释放。

Trace
-----------

:mod:`agentsociety2.trace` 提供分布式追踪，采用分布式无锁写入，没有中心 actor：

* ``ShardedAppendSink``（别名 ``ShardedTraceWriter``）按 ``trace_id[:2]`` 分片（最多 256 个文件），每个写进程持有自己的实例，以 ``os.open(O_APPEND)`` + ``os.write`` 追加记录，不经过中心写入 actor。共享目录的并发写入语义还取决于底层文件系统，不能用管道的 ``PIPE_BUF`` 保证推断普通文件的行为。
* ``JsonlTraceWriter`` 提供 ``start_span``、``trace_span``、``record_event``、``end_span`` 和
  ``TraceSpan``，把完成的 span 转发给 sink。
* ``TraceProxy`` 是放入 ``ServiceProxy`` 的轻量句柄，只携带 trace 目录；各消费者在本地自建
  ``ShardedAppendSink``。

智能体执行、memory、环境调用和 LLM 调用都可以记录为 span。运行完成后，trace 数据可用于分析慢调用、长尾任务和环境工具调用瓶颈。

Replay 与存储
--------------------------

Replay 数据由 ``ReplaySink`` / ``ReplayWriter`` 以 append-only JSONL 写入
``run/replay/``，dataset catalog 和列元数据保存在 ``_schema.json``。``ReplayProxy``
只携带 replay 目录和启用标志；env router、society 和 agent task 各自在本进程内创建
``ReplaySink`` 并并发 append，不再经过中心 SQLite actor。读取侧由
``ReplayReader`` 使用 DuckDB 将 JSONL shard 注册为 view，表结构与数据集注册机制见
:doc:`storage`。


扩展点
--------

AgentSociety 2 的主要扩展点包括：

* 新增智能体能力：编写 Agent Skill，放入 ``custom/skills/``，见 :doc:`agent_skills`。
* 新增环境模块：继承 ``EnvBase`` 并用 ``@tool`` 暴露可调用方法，见 :doc:`env_modules`。
* 自定义智能体类型：继承 ``AgentBase`` 并通过注册表发现，见 :doc:`agents`。
* 分析运行结果：读取 trace span 或 replay dataset，见 :doc:`storage`。


参考
------

* :doc:`agents`：智能体构造模型、workspace 布局与 ReAct 工具循环。
* :doc:`agent_skills`：Agent Skill 的目录结构、加载与执行方式。
* :doc:`env_modules`：环境模块与 ``@tool`` 装饰器。
* :doc:`storage`：replay 数据集、``_schema.json`` catalog、JSONL 写入与 DuckDB 读取。
* :doc:`api/env` / :doc:`api/storage`：router、proxy、writer API。
