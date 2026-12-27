HTTP API
========

通过后端查询模块、实验和回放数据时，可先 :ref:`http-first-request`。直接编写 Python 仿真代码请查阅 :doc:`index`。

打开接口文档
------------

按 :ref:`standalone-backend` 启动后端。默认地址为 ``http://127.0.0.1:8001``，扩展管理的实例以配置页显示的地址为准。Read the Docs 提供使用指南；下列路径由运行中的后端提供。

.. list-table::
   :header-rows: 1
   :widths: 22 23 55

   * - 文档
     - 路径
     - 用途
   * - Swagger UI
     - ``/docs``
     - 按标签浏览接口，查看参数、请求体和响应模型，发送请求。
   * - ReDoc
     - ``/redoc``
     - 连续阅读接口与模型说明。
   * - OpenAPI JSON
     - ``/openapi.json``
     - 导入 API 客户端或生成集成代码；内容由当前后端路由与模型生成。

接口分组
--------

.. list-table::
   :header-rows: 1
   :widths: 25 35 40

   * - 标签
     - 路径前缀
     - 主要功能
   * - ``service``
     - ``/``、``/health``
     - 后端版本、接口入口与健康状态。
   * - ``experiments``
     - ``/api/v1/experiments``
     - 实验状态、运行日志、Markdown 产物及问卷 JSON 原文。
   * - ``replay``
     - ``/api/v1/replay``
     - 回放元信息与仿真数据查询。
   * - ``modules``
     - ``/api/v1/modules``
     - 可用智能体类与环境模块。
   * - ``custom``
     - ``/api/v1/custom``
     - 自定义模块的扫描、测试与管理。
   * - ``agent-skills``
     - ``/api/v1/agent-skills``
     - 行为技能的查询、导入、创建与上传。
   * - ``prefill-params``
     - ``/api/v1/prefill-params``
     - 工作区预填充参数。

具体 HTTP 方法、完整路径、必填参数和响应字段以所运行版本的 Swagger 或 OpenAPI 为准。后端模块的 Python 接口见 :doc:`backend`。

.. _http-first-request:

发送第一个请求
--------------

打开 ``http://127.0.0.1:8001/docs``，在筛选框输入 ``modules``，展开 ``GET /api/v1/modules/all``。点击 **Try it out**，将 ``include_custom`` 设为 ``false``，再点击 **Execute**。也可从同一台机器运行：

.. code-block:: bash

   curl --fail http://127.0.0.1:8001/health
   # {"status":"healthy"}
   curl --fail 'http://127.0.0.1:8001/api/v1/modules/all?include_custom=false'

``/health`` 只检查 HTTP 服务，不验证模型凭据。第二个请求返回 ``agents`` 与 ``env_modules``，对应数量为 ``agent_count`` 与 ``env_module_count``。这两个请求都不会执行仿真。**Execute** 会发送真实请求，导入、创建和清理等操作请在测试工作区进行。

默认查询会加载工作区的自定义类，可能执行其中的 Python 代码。只查看内置类时请传入 ``include_custom=false``。此时不会扫描工作区，先前已注册的自定义类也不会出现在结果中。

常见响应
--------

- ``401`` 表示缺少有效的后端令牌。请检查 ``Authorization`` 请求头。
- ``403`` 表示访问受限。请检查请求来源、远程访问配置和工作区路径。
- ``413`` 表示请求上传的技能压缩包或待读取的产物过大。各接口的限制见 Swagger。
- ``422`` 表示参数校验失败。查看 ``detail`` 中的 ``loc`` 和 ``msg`` 确定字段及原因。

工作区与访问配置
----------------

实验与回放接口需要 ``workspace_path`` 查询参数，值为后端可访问的研究工作区绝对路径。通过扩展操作时由扩展传入；手动调用时按 Swagger 填写。``WORKSPACE_PATH`` 配置后端允许访问的工作区范围，具体约束见 :doc:`/installation`。工作区目录及实验产物约定见 :doc:`/user_guide/research-project` 与 :doc:`/results`。

后端默认监听回环地址。设置 ``BACKEND_TOKEN`` 后，接口、文档页面和静态资源都要求 ``Authorization: Bearer <token>``。远程客户端应使用 HTTPS；通过反向代理浏览文档时，请在代理验证用户身份后传递后端凭据。主机和来源配置见 :doc:`/installation`。

Swagger 和 ReDoc 的页面资源随 SDK 安装。从 Coder 的端口代理进入后，在该代理路径下打开 ``docs`` 或 ``redoc``。Swagger 的请求耗时包含浏览器到后端这段往返时间；首次加载页面和执行模型的耗时需单独测量。
