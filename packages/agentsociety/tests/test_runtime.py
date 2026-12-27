"""在不访问外部服务的情况下验证旧版源码安装和稀疏检索。"""

from tempfile import TemporaryDirectory
from unittest import IsolatedAsyncioTestCase
from unittest.mock import patch

from fastembed import SparseTextEmbedding
from httpx import ASGITransport, AsyncClient

with patch.dict("os.environ", HF_HUB_OFFLINE="1"):
    from agentsociety.configs import EnvConfig
    from agentsociety.vectorstore import VectorStore
    from agentsociety.webapi import app as webapi


class SourceInstallTests(IsolatedAsyncioTestCase):
    def test_missing_enabled_provider_does_not_fall_back_to_default_tenant(self):
        with self.assertRaisesRegex(RuntimeError, "authentication"):
            webapi.create_app(
                "sqlite+aiosqlite:///:memory:",
                False,
                EnvConfig(db={}),
                commercial={"auth": {"enabled": True}},
            )

    async def test_api_runs_before_frontend_build(self):
        with TemporaryDirectory() as root, patch.object(webapi, "_parent_dir", root):
            env = EnvConfig(db={}, home_dir=root)
            app = webapi.create_app("sqlite+aiosqlite:///:memory:", False, env)
            async with (
                app.router.lifespan_context(app),
                AsyncClient(
                    transport=ASGITransport(app=app), base_url="http://test"
                ) as client,
            ):
                for path, expected in [
                    ("/api/openapi.json", 200),
                    ("/api/agent-templates", 200),
                    ("/", 404),
                ]:
                    self.assertEqual((await client.get(path)).status_code, expected)


class SearchTests(IsolatedAsyncioTestCase):
    async def test_bm25_filter_and_delete(self):
        with TemporaryDirectory() as directory:
            embedding = SparseTextEmbedding(
                "Qdrant/bm25",
                specific_model_path=directory,
                local_files_only=True,
                stopwords=set(),
            )
            store = VectorStore(embedding)
            self.addCleanup(store._client.close)
            ids = await store.add_documents(["river park", "lake boat"], {"day": 2})
            await store.add_documents(["city park"], {"day": 1})
            hits = await store.similarity_search("park", filter={"day": {"gte": 2}})
            self.assertEqual([hit[0] for hit in hits], ["river park"])
            await store.delete_documents(ids)
            hits = await store.similarity_search("park")
            self.assertEqual([hit[0] for hit in hits], ["city park"])
