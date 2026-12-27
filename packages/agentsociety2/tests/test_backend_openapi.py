"""验证 Swagger / ReDoc 文档完整性及其与实际接口契约的一致性。"""

from pathlib import Path
from typing import Any

import pytest
from fastapi.openapi.utils import get_openapi
from fastapi.testclient import TestClient

from agentsociety2 import __version__
from agentsociety2.backend.app import app

_DISPLAY_KEYS = {
    "title",
    "description",
    "summary",
    "example",
    "examples",
    "tags",
    "externalDocs",
}


def _without_display_metadata(value: Any, property_names: bool = False) -> Any:
    if isinstance(value, dict):
        return {
            key: _without_display_metadata(item, key in {"properties", "schemas"})
            for key, item in value.items()
            if property_names or key not in _DISPLAY_KEYS
        }
    if isinstance(value, list):
        return [_without_display_metadata(item) for item in value]
    return value


@pytest.fixture()
def schema(monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    monkeypatch.setattr(app, "openapi_schema", None)
    return app.openapi()


def test_openapi_documents_every_operation_and_parameter(
    schema: dict[str, Any],
) -> None:
    tags = {tag["name"] for tag in schema["tags"]}
    assert len(tags) == 7
    assert all(tag.get("description") for tag in schema["tags"])
    for operations in schema["paths"].values():
        for operation in operations.values():
            assert operation.get("summary")
            assert operation.get("description")
            assert set(operation["tags"]) <= tags
            assert not any(
                marker in operation["description"]
                for marker in (":param", ":returns:", ":raises", ":meth:", "``")
            )
            for parameter in operation.get("parameters", []):
                assert parameter.get("description"), parameter["name"]
                assert "example" in parameter, parameter["name"]


def test_documentation_preserves_the_generated_api_contract(
    schema: dict[str, Any],
) -> None:
    baseline = get_openapi(title=app.title, version=app.version, routes=app.routes)
    assert _without_display_metadata(schema["paths"]) == _without_display_metadata(
        baseline["paths"]
    )
    assert _without_display_metadata(
        schema["components"]["schemas"]
    ) == _without_display_metadata(baseline["components"]["schemas"])


def test_request_fields_and_health_example_are_explained(
    schema: dict[str, Any],
) -> None:
    models = schema["components"]["schemas"]
    assert models["ExperimentArtifact"]["properties"]["type"]["enum"] == [
        "ask",
        "intervene",
        "questionnaire",
    ]
    assert set(models["ArtifactContent"]["required"]) == {"name", "content"}
    artifact = (
        "/api/v1/experiments/{hypothesis_id}/{experiment_id}/artifacts/{artifact_name}"
    )
    assert "413" in schema["paths"][artifact]["get"]["responses"]
    for path in (
        "/api/v1/agent-skills/create",
        "/api/v1/agent-skills/import",
        "/api/v1/agent-skills/scan",
        "/api/v1/custom/test",
    ):
        body = schema["paths"][path]["post"]["requestBody"]["content"][
            "application/json"
        ]
        name = body["schema"]["$ref"].rsplit("/", 1)[-1]
        for field in models[name]["properties"].values():
            assert field.get("description")
    example = schema["paths"]["/health"]["get"]["responses"]["200"]["content"][
        "application/json"
    ]["example"]
    with TestClient(app, base_url="http://127.0.0.1") as client:
        response = client.get("/health")
        assert response.status_code == 200
        assert response.json() == example == {"status": "healthy"}


def test_root_returns_service_metadata():
    with TestClient(app, base_url="http://localhost") as client:
        response = client.get("/")
    assert response.status_code == 200
    body = response.json()
    assert isinstance(__version__, str) and __version__
    assert body["version"] == app.version == __version__
    assert body["status"] == "running"
    assert "endpoints" in body


def test_docs_use_the_proxy_prefix_and_schema_cache(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(app, "openapi_schema", None)
    monkeypatch.setattr(app, "servers", [])
    with TestClient(
        app, base_url="http://127.0.0.1", root_path="/proxy/13339"
    ) as client:
        for path in ("/docs", "/redoc"):
            response = client.get("/proxy/13339" + path)
            assert response.status_code == 200
            assert "/proxy/13339/openapi.json" in response.text
        html = client.get("/proxy/13339/docs").text
        assert "/proxy/13339/docs-assets/api-docs.css" in html
        assert "/proxy/13339/docs-assets/api-docs.js" in html
        assert 'href="/proxy/13339/redoc"' in html
        for asset in ("api-docs.css", "api-docs.js"):
            asset_response = client.get(f"/proxy/13339/docs-assets/{asset}")
            assert asset_response.status_code == 200
            assert len(asset_response.content) > 100
        assert client.get("/proxy/13339/docs/oauth2-redirect").status_code == 200
        response = client.get("/proxy/13339/openapi.json")
        assert response.status_code == 200
        assert response.json()["servers"] == [{"url": "/proxy/13339"}]
        assert app.openapi() is app.openapi()


@pytest.mark.parametrize("token_configured", [False, True])
def test_schema_describes_backend_bearer_auth(monkeypatch, token_configured):
    monkeypatch.setenv("BACKEND_TOKEN", "fixture" if token_configured else "")
    monkeypatch.setattr(app, "openapi_schema", None)
    schema = app.openapi()
    assert (
        schema["components"]["securitySchemes"]["BackendBearer"]["scheme"] == "bearer"
    )
    assert {"BackendBearer": []} in schema["security"]
    assert ({} in schema["security"]) is not token_configured


def test_docs_load_local_assets_through_a_prefix_stripping_proxy():
    """代理剥离前缀时，文档与试调仍使用浏览器当前目录。"""
    with TestClient(app, base_url="http://127.0.0.1") as client:
        for page, asset in (
            ("docs", "swagger-ui-bundle.js"),
            ("redoc", "redoc.standalone.js"),
        ):
            html = client.get("/" + page).text
            assert "./openapi.json" in html
            assert "./docs-assets/" + asset in html
            assert client.get("/docs-assets/" + asset).status_code == 200
        assert {"url": "."} in client.get("/openapi.json").json()["servers"]


def test_schema_describes_response_fields_without_overwriting_model_metadata(
    schema: dict[str, Any],
) -> None:
    models = schema["components"]["schemas"]
    for model, definition in models.items():
        for name, field in definition.get("properties", {}).items():
            assert field.get("description"), f"{model}.{name}"

    assert "产物" in models["ExperimentArtifact"]["properties"]["type"]["description"]
    assert "校验" in models["ValidationError"]["properties"]["type"]["description"]
    assert (
        "智能体类"
        in models["ModuleCatalog"]["properties"]["agent_count"]["description"]
    )
    assert "SKILL.md" in models["CreateRequest"]["properties"]["body"]["description"]


def test_module_queries_skip_custom_discovery_and_hide_loaded_custom_classes(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    from agentsociety2.registry import get_registry, modules

    class BuiltIn:
        @classmethod
        def description(cls):
            return "内置模块"

        @classmethod
        def init_description(cls):
            return "初始化说明"

    class Custom(BuiltIn):
        _is_custom = True

    registry = get_registry()
    monkeypatch.setenv("WORKSPACE_PATH", str(tmp_path))
    monkeypatch.setattr(registry, "_workspace_path", tmp_path)
    monkeypatch.setattr(registry, "_builtin_loaded", True)
    monkeypatch.setattr(registry, "_custom_loaded", False)
    monkeypatch.setattr(registry, "_agent_modules", {"A": BuiltIn})
    monkeypatch.setattr(registry, "_env_modules", {"E": BuiltIn})
    scans = []

    def scan(path, target):
        scans.append(path)
        target.register_agent_module("CA", Custom, is_custom=True)
        target.register_env_module("CE", Custom, is_custom=True)

    monkeypatch.setattr(modules, "scan_and_register_custom_modules", scan)
    with TestClient(app, base_url="http://127.0.0.1") as client:

        def query(path, **params):
            response = client.get("/api/v1/" + path, params=params)
            assert response.status_code == 200, response.text
            return response.json()

        def check_builtin():
            combined = query("modules/all", include_custom=False)
            agents = query("modules/agent_classes", include_custom=False)
            envs = query("modules/env_module_classes", include_custom=False)
            prefill = query(
                "custom/classes", workspace_path=str(tmp_path), include_custom=False
            )
            assert (
                combined["agent_count"]
                == agents["count"]
                == prefill["agent_count"]
                == 1
            )
            assert (
                combined["env_module_count"]
                == envs["count"]
                == prefill["env_module_count"]
                == 1
            )
            assert agents["agents"] == combined["agents"]
            assert envs["modules"] == combined["env_modules"]
            assert combined["agents"]["A"]["description"] == "内置模块"

        check_builtin()
        assert scans == []
        combined = query("modules/all")
        assert combined["agent_count"] == combined["env_module_count"] == 2
        custom = query("custom/list")
        assert custom["agents"] == [combined["agents"]["CA"]]
        assert custom["envs"] == [combined["env_modules"]["CE"]]
        check_builtin()
        assert scans == [tmp_path]


def test_documented_error_responses_cover_access_and_upload_limits(schema):
    from agentsociety2.backend.routers.agent_skills import MAX_SKILL_ZIP_BYTES

    for operations in schema["paths"].values():
        for operation in operations.values():
            assert "Bearer" in operation["responses"]["401"]["description"]
            assert operation["responses"]["403"]["description"]
    upload = schema["paths"]["/api/v1/agent-skills/upload"]["post"]
    assert (
        f"{MAX_SKILL_ZIP_BYTES // (1024 * 1024)} MiB"
        in upload["responses"]["413"]["description"]
    )


def test_custom_catalog_does_not_replace_builtins_or_publish_invalid_text(monkeypatch):
    from agentsociety2.registry import get_registry, modules

    class BuiltIn:
        pass

    class Custom:
        _is_custom = True

        @classmethod
        def description(cls):
            return ["wrong type"]

        @classmethod
        def init_description(cls):
            return {"option": 1}

    registry = get_registry()
    monkeypatch.setattr(registry, "_builtin_loaded", True)
    monkeypatch.setattr(registry, "_custom_loaded", True)
    monkeypatch.setattr(registry, "_agent_modules", {"A": BuiltIn})
    monkeypatch.setattr(registry, "_env_modules", {"E": BuiltIn})
    for name, register in [
        ("A", registry.register_agent_module),
        ("E", registry.register_env_module),
    ]:
        with pytest.raises(ValueError, match=name):
            register(name, Custom, is_custom=True)
    assert registry.list_agent_modules(include_custom=False) == [("A", BuiltIn)]
    assert registry.list_env_modules(include_custom=False) == [("E", BuiltIn)]
    item = modules.describe_module("C", Custom, fallback="C")
    assert item["description"] == "C"
    assert item["init_description"] == ""
