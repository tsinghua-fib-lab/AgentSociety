"""用本机 OAuth 服务和临时签发的证书验证旧版登录链路。"""

from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest import IsolatedAsyncioTestCase
from unittest.mock import patch

import jwt
from aiohttp import web
from aiohttp.test_utils import TestServer
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

with patch("requests.get", return_value=SimpleNamespace(status_code=200)):
    from agentsociety.webapi.app import _try_load_commercial_features


class CasdoorTests(IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        cls.key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        now = datetime.now(timezone.utc)
        name = x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME, "localhost")])
        cert = (
            x509.CertificateBuilder()
            .subject_name(name)
            .issuer_name(name)
            .public_key(cls.key.public_key())
            .serial_number(x509.random_serial_number())
            .not_valid_before(now - timedelta(minutes=1))
            .not_valid_after(now + timedelta(hours=1))
            .sign(cls.key, hashes.SHA256())
        )
        cls.pem = cert.public_bytes(serialization.Encoding.PEM).decode()

    async def asyncSetUp(self):
        self.lookups = []
        self.claims = {
            "sub": "user-1",
            "aud": "client",
            "exp": datetime.now(timezone.utc) + timedelta(minutes=5),
        }
        self.token = jwt.encode(self.claims, self.key, algorithm="RS256")

        async def exchange(request):
            self.form = dict(await request.post())
            if self.form["code"] == "unavailable":
                return web.Response(status=503)
            if self.form["code"] == "denied":
                return web.json_response({"error": "invalid_grant"})
            return web.json_response({"access_token": self.token})

        async def lookup(request):
            self.lookups.append(dict(request.query))
            return web.json_response({"status": "ok", "data": {"id": "user-1"}})

        provider = web.Application()
        provider.router.add_post("/api/login/oauth/access_token", exchange)
        provider.router.add_get("/api/get-user", lookup)
        server = TestServer(provider)
        await server.start_server()
        self.addAsyncCleanup(server.close)

        app = FastAPI()
        config = {
            "enabled": True,
            "client_id": "client",
            "client_secret": "test-only",
            "application_name": "test",
            "certificate": self.pem,
            "endpoint": str(server.make_url("/")),
        }
        _try_load_commercial_features(
            app, {"auth": {"enabled": True, "casdoor": config}}
        )
        app.get("/tenant")(app.state.get_tenant_id)
        self.client = AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test"
        )
        self.addAsyncCleanup(self.client.aclose)

    async def test_signin_and_cached_tenant(self):
        res = await self.client.post("/api/signin?code=valid&state=test")
        self.assertEqual(res.json(), {"token": self.token})
        self.assertEqual(
            self.form,
            {
                "client_id": "client",
                "client_secret": "test-only",
                "grant_type": "authorization_code",
                "code": "valid",
            },
        )
        for _ in range(2):
            res = await self.client.get(
                "/tenant", headers={"Authorization": f"Bearer {self.token}"}
            )
            self.assertEqual(res.json(), "user-1")
        self.assertEqual(
            self.lookups,
            [{"clientId": "client", "clientSecret": "test-only", "userId": "user-1"}],
        )

    async def test_invalid_tokens_rejected_before_lookup(self):
        other_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        for claims, key in [
            (self.claims, other_key),
            (dict(self.claims, exp=1), self.key),
            (dict(self.claims, aud="other"), self.key),
            ({"aud": "client", "sub": "user-1"}, self.key),
            ({"aud": "client", "exp": self.claims["exp"]}, self.key),
        ]:
            self.token = jwt.encode(claims, key, algorithm="RS256")
            login = await self.client.post("/api/signin?code=valid")
            self.assertEqual(login.status_code, 401)
            auth = await self.client.get(
                "/tenant", headers={"Authorization": f"Bearer {self.token}"}
            )
            self.assertEqual(auth.status_code, 401)
        self.assertEqual(self.lookups, [])

    async def test_provider_errors(self):
        for code, status in [("denied", 401), ("unavailable", 502)]:
            result = await self.client.post("/api/signin", params={"code": code})
            self.assertEqual(result.status_code, status)
            self.assertNotIn("test-only", result.text)
