from datetime import datetime, timedelta, timezone
from functools import cached_property

import aiohttp
import jwt
from cryptography import x509
from cryptography.hazmat.primitives.asymmetric.rsa import RSAPublicKey
from fastapi import HTTPException
from pydantic import BaseModel
from starlette.requests import Request

__all__ = [
    "CasdoorConfig",
    "auth_bearer_token",
]

ROLE = None  # "agentsociety:user"
DEMO_USER_TOKEN = "DEMO_USER_TOKEN"
DEMO_USER_ID = "DEMO"


class CasdoorConfig(BaseModel):
    enabled: bool = False
    client_id: str
    client_secret: str
    application_name: str
    endpoint: str = "https://login.fiblab.net"
    org_name: str = "fiblab"
    certificate: str


class Casdoor:
    def __init__(self, config: CasdoorConfig):
        self.enabled = config.enabled
        self.config = config
        self.endpoint = config.endpoint.rstrip("/")
        self._user_cache = {}
        self._cache_expiry = {}

    async def _request(self, method: str, path: str, **kwargs) -> dict:
        """访问配置的 Casdoor 服务，禁止将客户端凭据转发至重定向地址。"""
        try:
            async with (
                aiohttp.ClientSession(
                    timeout=aiohttp.ClientTimeout(total=10)
                ) as session,
                session.request(
                    method, self.endpoint + path, allow_redirects=False, **kwargs
                ) as response,
            ):
                if response.status in (400, 401, 403, 404):
                    raise HTTPException(status_code=401, detail="Unauthorized")
                if response.status != 200:
                    raise HTTPException(status_code=502, detail="Casdoor unavailable")
                data = await response.json()
        except (aiohttp.ClientError, TimeoutError, ValueError):
            raise HTTPException(status_code=502, detail="Casdoor unavailable") from None
        if not isinstance(data, dict):
            raise HTTPException(status_code=502, detail="Invalid Casdoor response")
        return data

    async def exchange_code(self, code: str) -> str:
        """用一次性授权码换取已验证的访问令牌。

        :param code: 登录回调携带的授权码。
        :returns: 当前应用的访问令牌。
        :raises HTTPException: 授权被拒绝或上游不可用。
        """
        result = await self._request(
            "POST",
            "/api/login/oauth/access_token",
            data={
                "grant_type": "authorization_code",
                "client_id": self.config.client_id,
                "client_secret": self.config.client_secret,
                "code": code,
            },
        )
        token = result.get("access_token")
        if result.get("error") or not isinstance(token, str):
            raise HTTPException(status_code=401, detail="Unauthorized")
        self.subject(token)
        return token

    @cached_property
    def _public_key(self) -> RSAPublicKey:
        try:
            certificate = x509.load_pem_x509_certificate(
                self.config.certificate.encode()
            )
            key = certificate.public_key()
            if isinstance(key, RSAPublicKey):
                return key
        except ValueError:
            pass
        raise HTTPException(status_code=503, detail="Invalid Casdoor certificate")

    def subject(self, token: str) -> str:
        """用配置的证书验证签名、应用和有效期，返回用户 ID。

        :param token: Casdoor 签发的 JWT。
        :raises HTTPException: 令牌无效或证书配置错误。
        """
        try:
            claims = jwt.decode(
                token,
                self._public_key,
                algorithms=["RS256"],
                audience=self.config.client_id,
                options={"require": ["sub", "exp"]},
            )
        except (jwt.InvalidTokenError, TypeError, ValueError):
            raise HTTPException(status_code=401, detail="Unauthorized") from None
        if not claims["sub"]:
            raise HTTPException(status_code=401, detail="Unauthorized")
        return claims["sub"]

    async def get_user_by_id(self, user_id: str):
        now = datetime.now(timezone.utc)
        if user_id in self._user_cache and self._cache_expiry[user_id] > now:
            return self._user_cache[user_id]

        result = await self._request(
            "GET",
            "/api/get-user",
            params={
                "userId": user_id,
                "clientId": self.config.client_id,
                "clientSecret": self.config.client_secret,
            },
        )
        user = result.get("data")
        if (
            result.get("status") != "ok"
            or not isinstance(user, dict)
            or not user.get("id")
        ):
            return None
        self._user_cache[user_id] = user
        self._cache_expiry[user_id] = now + timedelta(seconds=5)
        return user


async def auth_bearer_token(request: Request):
    casdoor: Casdoor = request.app.state.casdoor
    if not casdoor.enabled:
        return "dev"

    authorization = request.headers.get("Authorization")
    if authorization is None:
        # try to get authorization from form
        form = await request.form()
        authorization = form.get("authorization")
        if authorization is None or not isinstance(authorization, str):
            # 401 Unauthorized
            raise HTTPException(status_code=401, detail="Unauthorized")

    if not authorization.startswith("Bearer "):
        # 401 Unauthorized
        raise HTTPException(status_code=401, detail="Unauthorized")
    token = authorization[7:]
    if token == DEMO_USER_TOKEN:
        return DEMO_USER_ID
    user = await casdoor.get_user_by_id(casdoor.subject(token))
    if user is None:
        raise HTTPException(status_code=401, detail="Unauthorized")
    if ROLE is None:
        return user["id"]
    roles = user.get("roles") or []
    for role in roles:
        if role["name"] == ROLE and role["isEnabled"]:
            return user["id"]
    # 403 Forbidden
    raise HTTPException(status_code=403, detail="Forbidden")
