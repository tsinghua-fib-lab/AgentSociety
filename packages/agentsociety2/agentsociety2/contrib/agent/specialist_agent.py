"""Onboarding demo agent: domain specialist with a deterministic ask()."""

from __future__ import annotations

from datetime import datetime
from pathlib import Path

from agentsociety2.agent.base import AgentBase


class SpecialistAgent(AgentBase):
    """Demo agent that answers from its configured specialty (no LLM)."""

    @classmethod
    def description(cls) -> str:
        """概述入门示例中专家智能体的用途。

        :returns: 介绍按专业领域回答问题的英文简介。
        """
        return "Onboarding demo agent that answers from a configured specialty."

    @classmethod
    def init_description(cls) -> str:
        """说明如何指定专家的专业领域。

        :returns: 包含 ``specialty`` 的资料和配置示例。
        """
        return """SpecialistAgent: onboarding demo agent.

**Profile / config:**
- specialty (str): domain of expertise (also accepted in profile)

**Example:**
```json
{
  "id": 1,
  "profile": {"id": 1, "name": "Dr. Climate", "specialty": "climate science"},
  "config": {"specialty": "climate science"}
}
```
"""

    @classmethod
    def create(cls, workspace_path: Path, profile: dict, config: dict) -> None:
        """按通用智能体格式创建专家工作区。

        :param workspace_path: 工作区目录。
        :param profile: 姓名、编号及可选的专业领域。
        :param config: 专家配置，其中的 ``specialty`` 优先于个人资料。
        """
        AgentBase.create(workspace_path, profile, config)

    async def to_workspace(self, workspace_path: Path) -> None:
        """将当前仿真时间和智能体状态保存到已绑定的工作区。

        :param workspace_path: 接口保留参数，实际使用实例绑定的目录。
        """
        self.persist_agent_json(tick=None, t=self._current_time)

    async def step(self, tick: int, t: datetime) -> str:
        """响应仿真调度，示例专家仅在被提问时作答。

        :param tick: 本步时间跨度（秒）。
        :param t: 本步开始时的仿真时间。
        :returns: 固定的完成标记 ``ok``。
        """
        return "ok"

    async def ask(
        self, message: str, *, readonly: bool = True, t: datetime | None = None
    ) -> str:
        """按配置拼接自我介绍和问题原文，无需调用模型。

        :param message: 向专家提出的问题。
        :param readonly: 两种取值都不会改变智能体状态。
        :param t: 可选仿真时间，不影响示例回复。
        :returns: 包含姓名、专业领域和问题的文本。
        """
        specialty = (self._config or {}).get("specialty") or (self._profile or {}).get(
            "specialty", "general knowledge"
        )
        return (
            f"I am {self.name}, specializing in {specialty}. "
            f"Regarding your question: {message}"
        )
