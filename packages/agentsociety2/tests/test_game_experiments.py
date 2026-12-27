"""Game experiment entry points use strict workspace and settlement contracts."""

from datetime import datetime
from types import SimpleNamespace

import pytest

from agentsociety2.config.llm_dispatcher import LLMClient
from agentsociety2.contrib.agent.commons_tragedy_agent import CommonsTragedyAgent
from agentsociety2.contrib.agent.public_goods_agent import PublicGoodsAgent
from agentsociety2.contrib.env.prisoners_dilemma import PrisonersDilemmaEnv
from agentsociety2.contrib.env.trust_game import TrustGameEnv
from experiments._games import GAMES, game_configuration


def test_every_game_builds_explicit_workspace_specs():
    for game in GAMES:
        count = 2 if game in {"prisoners_dilemma", "trust_game"} else 4
        env, specs = game_configuration(game, count, rounds=3)
        assert env
        assert [spec["id"] for spec in specs] == list(range(1, count + 1))
        assert all(spec["profile"]["name"] for spec in specs)
        assert all(spec["config"]["num_rounds"] == 3 for spec in specs)


def test_games_reject_invalid_player_counts():
    with pytest.raises(ValueError, match="exactly two"):
        game_configuration("prisoners_dilemma", 3, rounds=1)
    with pytest.raises(ValueError, match="even number"):
        game_configuration("trust_game", 3, rounds=1)


@pytest.mark.asyncio
async def test_trust_game_requires_both_explicit_decisions():
    env = TrustGameEnv(num_pairs=1, initial_funds=10, multiplication_factor=3)
    env.set_partner_mapping(
        {"Alice_Trustor_G1": "Bob_Trustee_G1", "Bob_Trustee_G1": "Alice_Trustor_G1"}
    )
    await env.init(datetime.now())

    with pytest.raises(ValueError, match="Wait for"):
        await env.submit_return("Bob_Trustee_G1", 0)
    with pytest.raises(ValueError, match="Unknown trustor"):
        await env.submit_investment("Alice", 5)
    with pytest.raises(ValueError, match="between zero"):
        await env.submit_investment("Alice_Trustor_G1", 11)

    await env.submit_investment("Alice_Trustor_G1", 5)
    await env.step(1, datetime.now())
    assert env.round_history == []
    await env.submit_return("Bob_Trustee_G1", 4)
    await env.step(1, datetime.now())
    assert env.round_history[0]["trustor_investments"] == {"Alice_Trustor_G1": 5}
    assert env.round_history[0]["trustee_returns"] == {"Bob_Trustee_G1": 4}


@pytest.mark.asyncio
async def test_prisoners_dilemma_credits_the_same_players_after_restore(tmp_path):
    now = datetime(2026, 1, 1)
    env = PrisonersDilemmaEnv()
    await env.init(now)
    await env.submit_action("Zoe", "Yes")
    await env.submit_action("Ada", "Yes")
    with pytest.raises(ValueError, match="two players"):
        await env.submit_action("Pat", "Yes")
    await env.submit_action("Zoe", "No")
    await env.step(1, now)
    await env.to_workspace(tmp_path)

    restored = PrisonersDilemmaEnv()
    await restored.init(now)
    assert await restored.restore(tmp_path)
    await restored.submit_action("Zoe", "Yes")
    await restored.step(1, now)
    for row in restored.round_history:
        assert (row["agent_a_name"], row["agent_b_name"]) == ("Ada", "Zoe")
    assert [
        (
            r["agent_a_action"],
            r["agent_b_action"],
            r["agent_a_payoff"],
            r["agent_b_payoff"],
        )
        for r in restored.round_history
    ] == [
        ("Yes", "No", env.payoff_cd, env.payoff_dc),
        ("No", "Yes", env.payoff_dc, env.payoff_cd),
    ]


@pytest.mark.asyncio
async def test_only_agent_b_submits_on_first_round():
    now = datetime(2026, 1, 1)
    env = PrisonersDilemmaEnv()
    await env.init(now)
    await env.submit_action("Agent B", "Yes")
    await env.step(1, now)
    row = env.round_history[0]
    assert (row["agent_a_name"], row["agent_b_name"]) == ("Agent A", "Agent B")
    assert (row["agent_a_action"], row["agent_b_action"]) == ("No", "Yes")


@pytest.mark.parametrize(
    "name,expected,opponent",
    [
        ("Ada", [("No", "Yes"), ("Yes", "No")], "Zoe"),
        ("Zoe", [("Yes", "No"), ("No", "Yes")], "Ada"),
    ],
)
def test_agent_reads_each_round_by_recorded_name(name, expected, opponent):
    from agentsociety2.contrib.agent.prisoners_dilemma_agent import (
        PrisonersDilemmaAgent,
    )

    agent = PrisonersDilemmaAgent()
    agent._name = name
    # Older replays can alternate slots from one round to the next.
    rows = [
        {
            "agent_a_name": a,
            "agent_b_name": b,
            "agent_a_action": "Yes",
            "agent_b_action": "No",
        }
        for a, b in [("Zoe", "Ada"), ("Ada", "Zoe")]
    ]
    partner = agent._sync_history(rows)
    assert agent.history == expected
    assert partner == opponent


def test_llm_client_repr_never_contains_api_key():
    client = LLMClient("model", "https://example.test/v1", "top-secret")
    assert "top-secret" not in repr(client)


@pytest.mark.asyncio
async def test_completion_text_retries_empty_responses_without_default_action():
    agent = CommonsTragedyAgent()
    agent._name = "Agent A"
    responses = iter(
        [
            SimpleNamespace(choices=[]),
            SimpleNamespace(
                choices=[SimpleNamespace(message=SimpleNamespace(content=""))]
            ),
            SimpleNamespace(
                choices=[
                    SimpleNamespace(message=SimpleNamespace(content="valid decision"))
                ]
            ),
        ]
    )

    async def complete(*args, **kwargs):
        return next(responses)

    agent.acompletion = complete
    assert await agent._completion_text([]) == "valid decision"


@pytest.mark.parametrize(
    ("answer", "expected"),
    [
        ('```json\n{"meta":{"round":2},"current_pool_resources":0}\n```', 0),
        ("There are 42 units remaining.", 42),
        ('{"current_pool_resources":19,}', 19),
    ],
)
def test_pool_resources_response(answer, expected):
    assert CommonsTragedyAgent()._parse_pool_resources(answer) == expected


def test_pool_resources_uses_structured_result_before_summary():
    assert (
        CommonsTragedyAgent()._parse_pool_resources(
            "Round 1, initial pool 100", {"current_pool_resources": 0}
        )
        == 0
    )


@pytest.mark.parametrize(
    "answer", ["No result", '{"initial_pool_resources":100}', "Round 3: 21 units"]
)
def test_missing_pool_resources_never_invents_an_amount(answer):
    with pytest.raises(ValueError):
        CommonsTragedyAgent()._parse_pool_resources(answer)


def test_pool_resources_follow_react_tool_results_and_ignore_the_clock():
    from agentsociety2.contrib.env.commons_tragedy import GetPoolResourcesResponse

    agent = CommonsTragedyAgent()
    text = "[Friday, 2026-01-02 12:34:56] 42 units available"
    assert agent._parse_pool_resources(text, {"status": "success"}) == 42
    for value in [
        GetPoolResourcesResponse(current_pool_resources=0, initial_pool_resources=100),
        {"current_pool_resources": 0},
    ]:
        result = {"get_pool_resources": value, "status": "success"}
        assert agent._parse_pool_resources(text, result) == 0
    with pytest.raises(RuntimeError, match="get_pool_resources"):
        agent._parse_pool_resources("42", {"status": "error"})


def _public_goods_agent() -> PublicGoodsAgent:
    agent = PublicGoodsAgent()
    agent._name = "Alice"
    agent._profile = {"name": "Alice", "personality": "cooperative"}
    agent.num_rounds = 2
    agent.num_agents = 2
    agent.initial_endowment = 20
    agent.public_pool_multiplier = 1.6
    agent.min_contribution = 0
    agent.max_contribution = 20
    agent.history = []
    return agent


async def test_contribution_decision_requests_a_bounded_response() -> None:
    agent = _public_goods_agent()
    request: dict = {}

    async def completion(messages, **kwargs):
        request.update(kwargs)
        message = SimpleNamespace(content="12 - Support the shared fund.")
        return SimpleNamespace(choices=[SimpleNamespace(message=message)])

    agent.acompletion = completion  # type: ignore[method-assign]
    contribution, explanation = await agent._decide_contribution(1, [])

    assert contribution == 12
    assert explanation == "Support the shared fund."
    assert request["max_tokens"] == 2048


@pytest.mark.parametrize(
    ("content", "finish_reason"), [("", "stop"), ("20 - incomplete", "length")]
)
async def test_incomplete_decision_is_retried_before_parsing(content, finish_reason):
    agent = _public_goods_agent()
    budgets = []

    async def completion(messages, **kwargs):
        budgets.append(kwargs["max_tokens"])
        return SimpleNamespace(
            choices=[
                SimpleNamespace(
                    message=SimpleNamespace(
                        content=content if len(budgets) == 1 else "12 - Cooperate."
                    ),
                    finish_reason=finish_reason if len(budgets) == 1 else "stop",
                )
            ]
        )

    agent.acompletion = completion  # type: ignore[method-assign]
    assert await agent._decide_contribution(1, []) == (12, "Cooperate.")
    assert budgets == [2048, 4096]


async def test_empty_decisions_fail_after_bounded_retries_without_a_default_contribution():
    agent = _public_goods_agent()
    budgets = []

    async def completion(messages, **kwargs):
        budgets.append(kwargs["max_tokens"])
        return SimpleNamespace(choices=[])

    agent.acompletion = completion  # type: ignore[method-assign]
    with pytest.raises(
        RuntimeError, match="empty or truncated responses after 3 attempts"
    ):
        await agent._decide_contribution(1, [])
    assert budgets == [2048, 4096, 8192]
