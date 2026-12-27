"""旧版社交消息与流式记忆的离线回归测试。"""

from types import SimpleNamespace
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock, patch

import numpy as np

# 旧版包初始化会探测 Hugging Face 连通性。测试只使用确定性的稀疏向量。
with patch("requests.get", return_value=SimpleNamespace(status_code=200)):
    from agentsociety.memory import StreamMemory


class _Embedding:
    def embed(self, documents):
        for _ in documents:
            yield SimpleNamespace(indices=np.array([1]), values=np.array([1.0]))

    def query_embed(self, query):
        return self.embed([query])


class SocialMemoryTests(IsolatedAsyncioTestCase):
    async def test_search_matches_new_stream_records_and_filters(self):
        environment = SimpleNamespace(get_datetime=lambda: (2, 3661))
        status = SimpleNamespace(
            get=AsyncMock(return_value={"aoi_position": {"aoi_id": 42}})
        )
        stream = StreamMemory(environment, status, _Embedding())
        self.addCleanup(stream._vectorstore._client.close)
        await stream.add("social", "Met a friend")
        await stream.add("work", "Met a colleague")

        results = await stream.search(
            "Met", topic="social", day_range=(2, 2), time_range=(3661, 3661)
        )
        self.assertIn("[social]: Met a friend", results)
        self.assertNotIn("colleague", results)
        self.assertIn("01:01:01", results)
        self.assertEqual(await stream.search("Met", day_range=(1, 1)), "Nothing")
        self.assertEqual(await stream.search("Met", time_range=(3662, 3700)), "Nothing")
        self.assertIn("Met a colleague", await stream.search_today("Met"))

    async def test_social_block_sends_unwrapped_message_through_agent(self):
        from agentsociety.agent import Agent, AgentType, DotDict
        from agentsociety.cityagent.blocks.social_block import SocialBlock
        from agentsociety.message import MessageKind

        class _Agent(Agent):
            async def forward(self):
                return await self.blocks[0].forward(self.context)

        relation = SimpleNamespace(target_id=12, kind="friend", strength=0.7)
        state = {"social_network": [relation], "attitude": {}}
        memory = SimpleNamespace(
            status=SimpleNamespace(
                get=AsyncMock(side_effect=state.get), update=AsyncMock()
            ),
            stream=SimpleNamespace(add=AsyncMock(return_value=7)),
        )
        function = SimpleNamespace(arguments='{"block_name":"messageblock"}')
        message = SimpleNamespace(tool_calls=[SimpleNamespace(function=function)])
        selection = SimpleNamespace(choices=[SimpleNamespace(message=message)])
        toolbox = SimpleNamespace(
            environment=SimpleNamespace(
                get_datetime=lambda: (2, 3661), sense=lambda key: None
            ),
            llm=SimpleNamespace(
                atext_request=AsyncMock(side_effect=[selection, "Hello!"])
            ),
            messager=SimpleNamespace(send_message=AsyncMock()),
            database_writer=None,
        )
        social = SocialBlock(toolbox, memory)
        agent = _Agent(8, "Sam", AgentType.Citizen, toolbox, memory, blocks=[social])
        agent.context = DotDict(
            target=12, current_step={"intention": "greet"}, current_intention="greet"
        )
        result = await agent.forward()

        self.assertTrue(result.success, result.evaluation)
        toolbox.messager.send_message.assert_awaited_once()
        sent = toolbox.messager.send_message.await_args.args[0]
        self.assertEqual(
            (sent.from_id, sent.to_id, sent.kind), (8, 12, MessageKind.AGENT_CHAT)
        )
        self.assertEqual(sent.payload, {"type": "social", "content": "Hello!"})
        self.assertEqual(result.node_id, 7)
