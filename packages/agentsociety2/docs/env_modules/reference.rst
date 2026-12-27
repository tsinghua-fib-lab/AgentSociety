环境工具速查
============

先确认实验挂载了对应的环境模块。同名方法在不同模块中的参数可能不同，例如个人收支使用 ``get_person(id)``，城市出行使用 ``get_person(person_id)``。

:ref:`env-tools-social` · :ref:`env-tools-daily` · :ref:`env-tools-psychology` · :ref:`env-tools-games`

查看消息用 ``peek_messages``。要收取并清空消息，请允许写入并调用 ``receive_messages``。路由器如何筛选工具见 :doc:`routing`。

.. _env-tools-social:

社交与共享信息
--------------

私信与群聊（SimpleSocialSpace）
~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~

.. list-table::
   :header-rows: 1
   :widths: 30 32 38

   * - 方法
     - 参数
     - 返回值与副作用
   * - ``send_message``
     - ``sender_id`` 发送者编号；``receiver_id`` 接收者编号；``content`` 私信正文
     - 向收件箱投递私信，返回双方编号和消息正文。
   * - ``peek_messages``
     - ``agent_id`` 收件人编号
     - 预览私信和群聊消息，自动观察时使用，不会清空收件箱。
   * - ``receive_messages``
     - ``agent_id`` 收件人编号
     - 仅限可写调用。返回私信与群聊消息，**读取后清空该收件箱**。
   * - ``create_group``
     - ``creator_id`` 创建者编号，自动入群；``name`` 群名；``init_members`` 初始成员编号列表
     - 创建群组并返回群号、群名和创建者。
   * - ``join_group``
     - ``agent_id`` 参与者编号；``group_id`` 群组编号
     - 尝试加入群组，返回成员和群组编号。群组不存在时也会返回编号。
   * - ``leave_group``
     - ``agent_id`` 参与者编号；``group_id`` 群组编号
     - 尝试退出群组，返回成员和群组编号。
   * - ``send_group_message``
     - ``sender_id`` 发送者编号；``group_id`` 群组编号；``content`` 群消息正文
     - 向全体成员（含发送者）投递，返回接收人数。群组不存在或发送者不在群内时为 0。

社交媒体（SocialMediaSpace）
~~~~~~~~~~~~~~~~~~~~~~~~~~~~

.. list-table::
   :header-rows: 1
   :widths: 30 32 38

   * - 方法
     - 参数
     - 返回值与副作用
   * - ``observe_user``
     - ``person_id`` 用户编号
     - 用户资料、关注统计、近期互动、信息流和可用操作。
   * - ``create_post``
     - ``author_id`` 作者编号；``content`` 帖子正文；``tags`` 可选标签列表
     - 发布原创帖子，返回帖子编号、发布者、内容和发布时间。
   * - ``like_post``
     - ``user_id`` 操作用户编号；``post_id`` 帖子编号
     - 记录点赞，返回更新后的点赞总数。不能重复点赞。
   * - ``unlike_post``
     - ``user_id`` 操作用户编号；``post_id`` 帖子编号
     - 撤销已有点赞，返回更新后的点赞总数。
   * - ``follow_user``
     - ``follower_id`` 关注者编号；``followee_id`` 被关注者编号
     - 建立关注关系，返回双方更新后的关注数和粉丝数。不能关注自己。
   * - ``unfollow_user``
     - ``follower_id`` 关注者编号；``followee_id`` 被关注者编号
     - 解除已有关注关系，返回双方更新后的关注数和粉丝数。
   * - ``view_post``
     - ``user_id`` 操作用户编号；``post_id`` 帖子编号
     - **浏览次数加一**，返回帖子详情和更新后的互动统计。
   * - ``comment_on_post``
     - ``user_id`` 操作用户编号；``post_id`` 帖子编号；``content`` 评论正文
     - 添加评论，返回评论编号、内容和评论总数。
   * - ``repost``
     - ``user_id`` 操作用户编号；``post_id`` 原帖编号；``comment`` 附言，默认为空
     - 创建转发帖并增加原帖转发数，返回新旧帖子编号与最新转发数。
   * - ``refresh_feed``
     - ``user_id`` 操作用户编号；``algorithm`` 排序算法，默认按时间 ``chronological``；``limit`` 帖子数上限，默认 20
     - 按所选算法生成信息流，返回帖子列表及数量。
   * - ``search_posts``
     - ``keyword`` 搜索词，不区分大小写；``tags`` 可选标签，匹配任意一项即可；``limit`` 帖子数上限，默认 20；``sort_by`` 默认按时间 ``time``，也可选相关度 ``relevance`` 或热度 ``popularity``
     - 在正文和标签中搜索，返回结果、返回条数和总匹配数。

全局信息（GlobalInformationEnv）
~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~

.. list-table::
   :header-rows: 1
   :widths: 30 32 38

   * - 方法
     - 参数
     - 返回值与副作用
   * - ``get``
     - 无
     - 所有参与者共享的当前信息。
   * - ``set``
     - ``prompt`` 新的共享文本
     - 替换全局信息，返回修改前后的文本。

.. _env-tools-daily:

日常活动与出行
--------------

个人活动（EventSpace）
~~~~~~~~~~~~~~~~~~~~~~

.. list-table::
   :header-rows: 1
   :widths: 30 32 38

   * - 方法
     - 参数
     - 返回值与副作用
   * - ``start_event``
     - ``person_id`` 人员编号；``event_type`` 环境允许的活动类型，如 ``work``；``event_name`` 具体活动名称；``expected_duration_seconds`` 预计持续秒数，必须为正
     - 登记活动并返回名称、状态、起止时间。同类活动已在进行时沿用原活动。
   * - ``get_current_event``
     - ``person_id`` 人员编号
     - 进行中活动的起止时间、进度与剩余秒数。无活动时返回 ``None``。
   * - ``stop_event``
     - ``person_id`` 人员编号；``status`` 结束状态，默认 ``completed``，取消用 ``cancelled``
     - 结束当前活动，返回是否成功及原因。

城市出行（MobilitySpace）
~~~~~~~~~~~~~~~~~~~~~~~~~

.. list-table::
   :header-rows: 1
   :widths: 30 32 38

   * - 方法
     - 参数
     - 返回值与副作用
   * - ``get_person``
     - ``person_id`` 人员编号
     - 当前位置、出行状态、行程目标、周边兴趣点和居住、工作区域。
   * - ``move_to``
     - ``person_id`` 人员编号；``aoi_id_or_poi_id`` 目标区域或兴趣点编号；``mode`` 出行方式，默认驾车 ``driving``，步行用 ``walking``
     - 规划并启动行程，返回状态和预计耗时 ``eta``（仿真秒）。正在移动或规划失败时返回原因。
   * - ``find_nearby_pois``
     - ``x`` 中心点投影横坐标；``y`` 中心点投影纵坐标；``category`` 类别，传 ``None`` 表示不限；``radius`` 搜索半径（米）
     - 符合条件的兴趣点列表，含编号、名称、类别、位置和距离。
   * - ``get_poi``
     - ``poi_id`` 兴趣点编号
     - 兴趣点的编号、名称、类别和位置。
   * - ``recommend_poi_by_gravity``
     - ``person_id`` 人员编号；``category`` 可选类别；``radius`` 搜索半径，默认 1200 米；``exclude_home_work`` 是否排除居住与工作区域，默认开启
     - 抽样推荐兴趣点和出行方式，不启动行程。无候选时返回 ``no_candidates`` 及原因。

个人收支（EconomySpace）
~~~~~~~~~~~~~~~~~~~~~~~~

每满一个仿真日结算一次。先按余额计息，再发放收入、按分档税率扣税并扣除消费。跨档时只有超出分界点的收入按下一档税率计税。

.. list-table::
   :header-rows: 1
   :widths: 30 32 38

   * - 方法
     - 参数
     - 返回值与副作用
   * - ``get_person``
     - ``id`` 人员编号
     - 返回账户资料，编号不存在时抛出错误。
   * - ``get_person_currency``
     - ``id`` 人员编号
     - 账户余额。
   * - ``add_person_currency``
     - ``id`` 人员编号；``delta`` 余额变动额，负数表示扣款
     - 调整余额，返回调整前后的金额及增量。
   * - ``get_person_skill``
     - ``id`` 人员编号
     - 账户登记的技能。
   * - ``get_person_consumption``
     - ``id`` 人员编号
     - 每日消费额。
   * - ``set_person_consumption``
     - ``id`` 人员编号；``consumption`` 新的每日消费额
     - 替换每日消费额，返回新旧值。
   * - ``get_person_income``
     - ``id`` 人员编号
     - 每日收入。
   * - ``set_person_income``
     - ``id`` 人员编号；``income`` 新的每日收入
     - 替换每日收入，返回新旧值。

天气示例（WeatherEnvironment）
~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~

.. list-table::
   :header-rows: 1
   :widths: 30 32 38

   * - 方法
     - 参数
     - 返回值与副作用
   * - ``get_weather``
     - ``agent_id`` 参与者编号
     - 返回包含个人地点、共享天气和气温的文本。
   * - ``change_weather``
     - ``weather`` 天气描述；``temperature`` 摄氏温度，取整数
     - 修改共享天气与气温并返回确认文本。
   * - ``set_agent_location``
     - ``agent_id`` 参与者编号；``location`` 地点名称
     - 登记个人所在地点并返回确认文本。
   * - ``get_average_temperature``
     - 无
     - 返回当前共享气温的文本，单位为摄氏度。

.. _env-tools-psychology:

心理实验
--------

禀赋效应（EndowmentEffectEnv）
~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~

.. list-table::
   :header-rows: 1
   :widths: 30 32 38

   * - 方法
     - 参数
     - 返回值与副作用
   * - ``submit_wta_wtp``
     - ``agent_id`` 参与者编号；``item`` 物品名，取 ``pen``、``plate``、``glass`` 或 ``doll``；``wta`` 愿意出售的最低价格；``wtp`` 愿意支付的最高价格
     - 保存或覆盖该物品的估价，负数记为 0。返回估价和提交状态。
   * - ``get_my_evaluations``
     - ``agent_id`` 参与者编号
     - 本人已报价格、已完成与待评估物品。
   * - ``get_all_evaluations``
     - 无
     - 按参与者编号和物品分组的卖价与买价。

内隐联想测验（ImplicitAssociationTestEnv）
~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~

.. list-table::
   :header-rows: 1
   :widths: 30 32 38

   * - 方法
     - 参数
     - 返回值与副作用
   * - ``get_next_trial``
     - ``agent_id`` 参与者编号
     - 下一试次的编号、刺激和左右按键标签。全部完成后再查询会报错。
   * - ``submit_trial_response``
     - ``agent_id`` 参与者编号；``trial_id`` 先用 ``get_next_trial`` 取得的当前试次编号；``key_press`` 按键 ``z`` 或 ``m``；``rt`` 反应时（秒）
     - 记录反应并推进试次，返回正确标记与提交状态。
   * - ``get_my_progress``
     - ``agent_id`` 参与者编号
     - 完成数、总试次数、进度百分比和正确率。
   * - ``get_all_progress``
     - 无
     - 各参与者的完成进度和正确率。

自我提升效应（SelfEnhancementEnv）
~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~

.. list-table::
   :header-rows: 1
   :widths: 30 32 38

   * - 方法
     - 参数
     - 返回值与副作用
   * - ``submit_ranking``
     - ``agent_id`` 参与者编号；``dimension`` 自评维度，如 ``INTELLIGENCE``；``percentile`` 百分位排名，取整数
     - 登记一次自评并返回状态，数值限定在 0 至 100。同一维度不能重复提交。
   * - ``get_my_rankings``
     - ``agent_id`` 参与者编号
     - 本人排名以及已完成和剩余维度。
   * - ``get_all_rankings``
     - 无
     - 按参与者编号和自评维度分组的排名。

自我参照效应（SelfReferenceEffectEnv）
~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~

.. list-table::
   :header-rows: 1
   :widths: 30 32 38

   * - 方法
     - 参数
     - 返回值与副作用
   * - ``submit_encoding_rating``
     - ``agent_id`` 参与者编号；``trait`` 编码词表中的特质词；``identity`` 参照对象，取 ``self``、``friend`` 或 ``other``；``rating`` 1 至 5 的整数评分
     - 保存评分并返回状态，同一词和参照对象的组合不能重复提交。
   * - ``get_encoding_status``
     - ``agent_id`` 参与者编号
     - 已完成的编码词条与剩余数量。
   * - ``submit_recognition``
     - ``agent_id`` 参与者编号；``trait`` 再认词表中的特质词；``judge_type`` 见过用 ``old``，未见过用 ``new``；``rk_type`` 选 ``old`` 时必填，回忆用 ``remember``，熟悉用 ``know``
     - 记录再认判断并返回正误和状态，同一词不能重复作答。
   * - ``get_recognition_status``
     - ``agent_id`` 参与者编号
     - 已完成的再认判断与剩余数量。
   * - ``get_all_results``
     - 无
     - 分参与者返回编码评分与再认判断。

.. _env-tools-games:

博弈与决策
----------

回合制博弈中的提交结果只确认环境已登记选择。环境推进并完成结算后，再用 ``get_round_history`` 查询收益。

囚徒困境（PrisonersDilemmaEnv）
~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~

.. list-table::
   :header-rows: 1
   :widths: 30 32 38

   * - 方法
     - 参数
     - 返回值与副作用
   * - ``submit_action``
     - ``agent_name`` 参与者姓名；``action`` 合作用 ``Yes``，背叛用 ``No``
     - 登记行动并返回状态。无效选择按背叛处理，同轮最多两人提交。
   * - ``get_payoff_matrix``
     - 无
     - 按己方和对方的行动列出四种组合的收益，C 表示合作，D 表示背叛。
   * - ``get_round_history``
     - ``round_num`` 轮次编号，省略时查询全部轮次
     - 已结算的双方行动和收益列表，未匹配时为空。

公共物品博弈（PublicGoodsEnv）
~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~

.. list-table::
   :header-rows: 1
   :widths: 30 32 38

   * - 方法
     - 参数
     - 返回值与副作用
   * - ``submit_contribution``
     - ``agent_name`` 参与者姓名；``contribution`` 投入公共池的整数金额，从 0 到初始禀赋
     - 登记贡献并返回登记量和状态。同轮以最后一次为准，越界或非整数按 0 处理。
   * - ``get_round_history``
     - ``round_num`` 轮次编号，省略时查询全部轮次
     - 已结算的公共池贡献和个人收益列表，未匹配时为空。

公地悲剧（CommonsTragedyEnv）
~~~~~~~~~~~~~~~~~~~~~~~~~~~~~

.. list-table::
   :header-rows: 1
   :widths: 30 32 38

   * - 方法
     - 参数
     - 返回值与副作用
   * - ``get_pool_resources``
     - 无
     - 资源池初始总量与当前余量。
   * - ``submit_extraction``
     - ``agent_name`` 参与者姓名；``requested_extraction`` 本轮申请量，整数，从 1 到个人提取上限
     - 登记申请并返回实际登记量和状态。同轮重复提交以最后一次为准，越界或非整数按 1 处理。
   * - ``get_round_history``
     - ``round_num`` 轮次编号，省略时查询全部轮次
     - 已结算的资源变化、实际提取量和收益列表，未匹配时为空。

信任博弈（TrustGameEnv）
~~~~~~~~~~~~~~~~~~~~~~~~

.. list-table::
   :header-rows: 1
   :widths: 30 32 38

   * - 方法
     - 参数
     - 返回值与副作用
   * - ``submit_investment``
     - ``trustor_name`` 投资方姓名；``investment`` 从 0 到初始资金的整数金额
     - 登记投资并返回状态，本轮结算前不能改变金额。
   * - ``submit_return``
     - ``trustee_name`` 受托方姓名；``return_amount`` 从 0 到实际收款额的整数金额
     - 搭档投资后才能登记返还，返回提交状态。
   * - ``get_pair_data``
     - ``trustor_name`` 投资方姓名
     - 最近已结算轮次的投资、收款、返还及双方收益。至少完成一轮后可查。
   * - ``get_trustee_data``
     - ``trustee_name`` 受托方姓名
     - 从受托方查询最近已结算轮次的配对交易和收益。
   * - ``get_round_history``
     - ``round_num`` 轮次编号，省略时查询全部轮次
     - 已结算的各对交易与收益列表，未匹配时为空。
   * - ``get_pending_investment``
     - ``trustor_name`` 投资方姓名
     - 本轮待结算的投资额和放大后的收款额，尚未提交时两者为 ``None``。
   * - ``get_game_info``
     - 无
     - 配对数、初始资金、投资倍数和当前轮次等规则。
   * - ``get_trust_game_status``
     - ``agent_id`` 参与者编号
     - 查询角色、搭档及当前轮次。未设置配对时尝试自动配对，未找到本人时返回错误说明。

志愿者困境（VolunteerDilemmaEnv）
~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~

.. list-table::
   :header-rows: 1
   :widths: 30 32 38

   * - 方法
     - 参数
     - 返回值与副作用
   * - ``submit_choice``
     - ``agent_name`` 参与者姓名；``choice`` 自愿用 ``Volunteer``，旁观用 ``Stand by``
     - 登记本轮选择并返回状态。无效值按旁观处理。
   * - ``get_round_history``
     - ``round_num`` 轮次编号，省略时查询全部轮次
     - 已结算的各人选择、是否有人自愿和收益列表，未匹配时为空。

声誉捐赠博弈（ReputationGameEnv）
~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~

.. list-table::
   :header-rows: 1
   :widths: 30 32 38

   * - 方法
     - 参数
     - 返回值与副作用
   * - ``get_agent_reputation``
     - ``agent_id`` 参与者编号
     - 指定参与者的当前声誉。
   * - ``get_agent_payoff``
     - ``agent_id`` 参与者编号
     - 指定参与者的累计收益。
   * - ``execute_donation``
     - ``donor_id`` 捐赠者编号；``recipient_id`` 受赠者编号；``action`` 捐赠用 ``cooperate``，拒绝用 ``defect``
     - 更新收益与捐赠者声誉并写入行动日志，返回成本、受益额和新声誉。
   * - ``get_top_agent_summary``
     - ``top_k`` 取前几名，默认 5
     - 按收益降序列出参与者、声誉和最近行动。
   * - ``get_public_action_log``
     - ``limit`` 记录条数上限，默认 20
     - 最近的公开互动记录。
   * - ``get_population_size``
     - 无
     - 种群规模，字段为 ``population_size`` 和 ``Z``。
   * - ``get_global_statistics``
     - 无
     - 互动次数、合作次数、背叛次数及合作率。
   * - ``get_reputation_distribution``
     - 无
     - 好声誉和坏声誉的人数及好声誉占比。
   * - ``get_agent_history``
     - ``agent_id`` 参与者编号；``limit`` 记录条数上限，默认 50
     - 本人作为捐赠者或受赠者参与的最近互动。
   * - ``get_strategy_convergence_analysis``
     - ``num_periods`` 划分的时期数，默认 3
     - 分期合作趋势、收敛状态和分析。数据不足时标记为 ``insufficient_data``。
