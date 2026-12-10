Society 模块
=============

本页用于查编排器的初始化、时间推进、查询与干预接口。按配置文件运行实验见 :doc:`/cli`，交互片段见 :doc:`/interaction`。

AgentSociety
------------

.. autoclass:: agentsociety2.society.AgentSociety
   :members:
   :undoc-members:
   :show-inheritance:

AgentSocietyHelper
------------------

.. autoclass:: agentsociety2.society.helper.AgentSocietyHelper
   :members:
   :undoc-members:
   :show-inheritance:

PlanStep
--------

.. autoclass:: agentsociety2.society.helper.PlanStep
   :members:

问卷输入与结果
--------------

.. autoclass:: agentsociety2.society.questionnaire.Questionnaire
   :members:

.. autoclass:: agentsociety2.society.questionnaire.QuestionnaireResponse
   :members:

.. autoclass:: agentsociety2.society.questionnaire.AgentQuestionnaireResult
   :no-members:
   :no-special-members:

.. autoclass:: agentsociety2.society.questionnaire.QuestionnaireAnswer
   :no-members:
   :no-special-members:
   :undoc-members:

运行清单与批次核验
------------------

.. autofunction:: agentsociety2.society.provenance.collect_sampling_temperatures

.. autofunction:: agentsociety2.society.provenance.write_run_manifest

.. autofunction:: agentsociety2.society.replications.verify_run
