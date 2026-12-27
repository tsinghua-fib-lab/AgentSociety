"""通过本地 ASGI 与内存 SQLite 验证模板更新。"""

from types import SimpleNamespace
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock, patch

from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

# 屏蔽旧版 SDK 导入时的连通性检测。
with patch("requests.get", return_value=SimpleNamespace(status_code=200)):
    from agentsociety.webapi.api.agent_template import router
    from agentsociety.webapi.models.agent_template import AgentTemplateDB


class AgentTemplateTests(IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        engine = create_async_engine("sqlite+aiosqlite:///:memory:")
        self.addAsyncCleanup(engine.dispose)
        async with engine.begin() as conn:
            await conn.run_sync(AgentTemplateDB.__table__.create)

        self.app = FastAPI()
        self.app.include_router(router, prefix="/api")
        self.app.state.get_tenant_id = AsyncMock(return_value="tenant")
        self.app.state.read_only = False
        self.app.state.get_db = async_sessionmaker(engine, expire_on_commit=False)
        self.client = AsyncClient(
            transport=ASGITransport(app=self.app), base_url="http://test"
        )
        self.addAsyncCleanup(self.client.aclose)
        template = {
            "name": "Residents",
            "agent_type": "citizen",
            "agent_class": "CitizenAgent",
            "agent_params": {"enable_cognition": False, "max_plan_steps": 0},
            "blocks": {"MobilityBlock": {"search_limit": 50}},
            "memory_distributions": {
                "name": {
                    "type": "choice",
                    "choices": ["A", "B"],
                    "weights": [0.4, 0.6],
                },
                "age": {"type": "uniform_int", "min_value": 18, "max_value": 60},
                "score": {"type": "normal", "mean": 0.0, "std": 1.0},
            },
        }
        response = await self.client.post("/api/agent-templates", json=template)
        response.raise_for_status()
        self.path = "/api/agent-templates/" + response.json()["data"]["id"]
        self.template = template

    async def test_update_preserves_all_distributions_and_parameters(self):
        updated = {**self.template, "name": "Residents 2"}
        updated["memory_distributions"]["score"]["std"] = 2.5
        response = await self.client.put(self.path, json=updated)
        response.raise_for_status()
        saved = (await self.client.get(self.path)).json()["data"]
        for key, value in updated.items():
            self.assertEqual(saved[key], value, key)
        listing = (await self.client.get("/api/agent-templates")).json()["data"]
        self.assertEqual([item["id"] for item in listing], [saved["id"]])

    async def test_rejected_update_keeps_original_template(self):
        updated = {**self.template, "name": "Changed"}
        self.app.state.read_only = True
        response = await self.client.put(self.path, json=updated)
        self.assertEqual(response.status_code, 403)
        self.app.state.read_only = False
        self.app.state.get_tenant_id.return_value = "other"
        response = await self.client.put(self.path, json=updated)
        self.assertEqual(response.status_code, 404)
        self.app.state.get_tenant_id.return_value = "tenant"
        saved = (await self.client.get(self.path)).json()["data"]
        self.assertEqual(saved["name"], self.template["name"])
