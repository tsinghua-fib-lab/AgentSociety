"""代码生成的输出预算、截断处理与执行状态校验。"""

from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from agentsociety2.env.router_codegen import (
    AskContext,
    CodeGenRouter,
    CodeStage,
    LLMCodegenProvider,
    SummaryStage,
)


def _router(finish_reason, content, budget=16384):
    router = CodeGenRouter([], template_cache_enabled=False, max_codegen_tokens=budget)
    router._tools_pyi_dict[(True, None)] = ""
    router._tools_pyi_dict[(True, "observe")] = ""
    router._code_provider_chain = [LLMCodegenProvider()]
    router.acompletion_with_system_prompt = AsyncMock(
        return_value=_response(finish_reason, content)
    )
    return router


def _response(finish_reason, content):
    return SimpleNamespace(
        choices=[
            SimpleNamespace(
                finish_reason=finish_reason,
                message=SimpleNamespace(content=content),
            )
        ],
        usage=SimpleNamespace(prompt_tokens=120, completion_tokens=4096),
    )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "content", [None, "```python\nresults['status'] = 'success'\n```"]
)
async def test_truncation_never_executes_even_syntactically_valid_code(
    monkeypatch, content
):
    router = _router("length", content)
    execute = AsyncMock()
    monkeypatch.setattr(CodeStage, "_execute_code", execute)
    ctx = AskContext(
        ctx={}, instruction="read state", readonly=True, template_mode=False
    )
    result = await CodeStage().process(ctx, router)
    assert result.early_return[0]["status"] == "error"
    assert "finish_reason=length" in result.early_return[1]
    assert result.token_usage_responses == [
        {"input_tokens": 120, "output_tokens": 4096}
    ]
    router.acompletion_with_system_prompt.assert_awaited_once()
    execute.assert_not_awaited()
    assert not result.execution_attempted


@pytest.mark.asyncio
async def test_initialization_truncation_preserves_cost_and_fails_without_retry(
    monkeypatch,
):
    router = _router("length", "results = {}")
    execute = AsyncMock()
    monkeypatch.setattr(CodeStage, "_execute_code", execute)
    with pytest.raises(ValueError, match="finish_reason=length"):
        await router._generate_initialization_code_with_retry("observe", {}, "observe")
    assert router._cache_stats.total_input_tokens == 120
    assert router._cache_stats.total_output_tokens == 4096
    router.acompletion_with_system_prompt.assert_awaited_once()
    execute.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize("budget", [8192, 16384])
async def test_complete_code_uses_explicit_configured_budget(budget):
    router = _router("stop", "```python\nresults['status'] = 'success'\n```", budget)
    ctx = AskContext(
        ctx={}, instruction="read state", readonly=True, template_mode=False
    )
    code = await LLMCodegenProvider().get_code(ctx, router)
    assert code == "results['status'] = 'success'"
    assert ctx.codegen_error is None
    assert (
        router.acompletion_with_system_prompt.await_args.kwargs["max_tokens"] == budget
    )


def test_codegen_budget_must_be_positive():
    with pytest.raises(ValueError, match="max_codegen_tokens"):
        CodeGenRouter([], max_codegen_tokens=0)


def test_prompt_example_passes_the_same_safety_check_as_generated_code():
    router = SimpleNamespace(_tools_pyi_dict={(True, None): ""}, _modules={})
    prompt = LLMCodegenProvider._build_prompt(router, "Observe", {}, True)
    example = prompt.split(
        "## Example (imitate the print style, not the exact tools)\n", 1
    )[1]
    example = example.split("\nYour generated code:", 1)[0]
    assert CodeStage._validate_code_safety(CodeGenRouter, example) == (True, "")


@pytest.mark.parametrize(
    "body",
    [
        'print("unknown")',
        'name = ctx.get("sender_name", "unknown")\nprint(name)',
        'results["location"] = "unknown"\nprint("Location unavailable")',
    ],
)
def test_unknown_business_data_does_not_reject_successful_code(body):
    code = body + '\nresults["status"] = "success"'
    assert CodeStage._validate_code_safety(CodeGenRouter, code) == (True, "")


@pytest.mark.parametrize(
    "code",
    [
        'results["status"] = "unknown"',
        'outcome = "unknown"\nresults["status"] = outcome',
    ],
)
def test_unknown_execution_status_remains_invalid(code):
    valid, reason = CodeStage._validate_code_safety(CodeGenRouter, code)
    assert not valid
    assert "unknown" in reason


async def test_dynamic_unknown_status_still_fails_without_summary():
    from datetime import datetime

    router = SimpleNamespace(_final_summary_enabled=False, t=datetime(2026, 11, 2))
    context = AskContext(ctx={}, instruction="read", readonly=True, template_mode=False)
    context.success_data = {
        "results": {"status": "unknown"},
        "status": "unknown",
        "process_text": "",
    }
    result = await SummaryStage().process(context, router)
    assert result.results["status"] == "fail"


async def test_truncated_code_is_discarded_and_correction_has_room_to_finish():
    code = "print('Ready')\nresults['status'] = 'success'"
    router = _router("length", code)
    ctx = AskContext(ctx={}, instruction="Observe", readonly=True, template_mode=False)
    result, usage = await LLMCodegenProvider._call_llm(router, ctx)
    assert result == ""
    assert usage == {"input_tokens": 120, "output_tokens": 4096}
    assert "max_codegen_tokens=16384" in ctx.codegen_error

    ctx.retry_count = 1
    router.acompletion_with_system_prompt.return_value = _response("stop", code)
    result, _ = await LLMCodegenProvider._call_llm(router, ctx)
    assert result == code
    assert [
        call.kwargs["max_tokens"]
        for call in router.acompletion_with_system_prompt.call_args_list
    ] == [16384, 16384]
