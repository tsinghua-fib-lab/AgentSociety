"""环境的跨步结算、配置校验和只读工具契约。"""

from datetime import datetime, timedelta

import pytest
from pydantic import ValidationError

from agentsociety2.contrib.env.economy_space import EconomySpace
from agentsociety2.contrib.env.mobility_space.environment import MobilitySpace
from agentsociety2.contrib.env.reputation_game import (
    ReputationGameConfig,
    ReputationGameEnv,
)
from agentsociety2.contrib.env.simple_social_space import SimpleSocialSpace
from agentsociety2.env import CodeGenRouter
from agentsociety2.env.router_codegen import CodeStage
from agentsociety2.registry import (
    get_registered_agent_modules,
    get_registered_env_modules,
)

START = datetime(2026, 1, 2, 7, 30)
DAY = 86400
PERSON = {"id": 1, "currency": 365, "skill": "design", "income": 20, "consumption": 3}


@pytest.mark.asyncio
@pytest.mark.parametrize("steps", [[DAY], [3600] * 24, [DAY - 1, 1]])
async def test_same_daily_settlement_for_different_tick_sizes(steps):
    economy = EconomySpace(persons=[PERSON])
    await economy.init(START)
    t = START
    for tick in steps:
        assert (await economy.get_person_currency(1)).currency == 365
        await economy.step(tick, t)
        t += timedelta(seconds=tick)
    # 365 本金、0.01 利息、20 收入、2 税和 3 消费。
    assert (await economy.get_person_currency(1)).currency == pytest.approx(380.01)


@pytest.mark.asyncio
async def test_economy_resume_preserves_fractional_day_and_compounds(tmp_path):
    economy = EconomySpace(persons=[PERSON])
    await economy.init(START)
    tick = 2 * DAY + DAY // 2
    await economy.step(tick, START)
    await economy.to_workspace(tmp_path)
    resumed = EconomySpace(persons=[])
    await resumed.init(START + timedelta(seconds=tick))
    assert await resumed.restore(tmp_path)
    balance = 380.01 * (1 + 0.01 / 365) + 15
    assert (await resumed.get_person_currency(1)).currency == pytest.approx(balance)
    await resumed.step(DAY // 2, START + timedelta(seconds=tick))
    assert (await resumed.get_person_currency(1)).currency == pytest.approx(
        balance * (1 + 0.01 / 365) + 15
    )


@pytest.mark.parametrize(
    "config", [{"Z": 0}, {"BENEFIT": -1}, {"norm_type": "unknown"}]
)
def test_reputation_rejects_invalid_settings_instead_of_starting_a_default_game(config):
    with pytest.raises(ValidationError, match=next(iter(config))):
        ReputationGameEnv(config=config)


@pytest.mark.asyncio
async def test_reputation_accepts_valid_population_settings():
    for config in ({"Z": 7}, ReputationGameConfig(Z=7)):
        size = await ReputationGameEnv(config).get_population_size()
        assert size.population_size == 7


@pytest.mark.asyncio
async def test_readonly_observation_preserves_mail_until_explicit_delivery():
    space = SimpleSocialSpace(agent_id_name_pairs=[(1, "A"), (2, "B")])
    await space.init(START)
    await space.send_message(1, 2, "hello")
    group = await space.create_group(1, "team", [2])
    await space.send_group_message(1, group.group_id, "news")
    router = CodeGenRouter(env_modules=[space], template_cache_enabled=False)
    try:
        code = (
            "results['inbox'] = await modules['SimpleSocialSpace'].receive_messages(2)\n"
            "results['status'] = 'success'"
        )
        result = await CodeStage._execute_code(router, code, {}, readonly=True)
        assert not result["success"] and "readonly" in result["error"]
        assert space._tool_kinds["peek_messages"] == "observe"
        assert space._readonly_tools["peek_messages"]
        preview = await space.peek_messages(2)
        assert [msg["content"] for msg in preview.messages] == ["hello", "news"]
        assert preview == await space.peek_messages(2)
        assert preview == await space.receive_messages(2)
        assert not (await space.receive_messages(2)).messages
    finally:
        await router.close()


@pytest.mark.asyncio
async def test_income_crossing_tax_brackets_is_charged_once_per_band():
    cutoff = 9875 / 365
    incomes = [0, cutoff, cutoff + 1, 2000, 2001]
    economy = EconomySpace(
        persons=[
            {**PERSON, "id": i, "income": income} for i, income in enumerate(incomes)
        ]
    )
    await economy.init(START)
    await economy.step(DAY, START)
    balances = [
        (await economy.get_person_currency(i)).currency for i in range(len(incomes))
    ]
    assert balances[1] - balances[0] == pytest.approx(cutoff * 0.90)
    assert balances[2] - balances[1] == pytest.approx(0.88)
    assert balances[4] - balances[3] == pytest.approx(0.63)


def test_registered_modules_expose_description_and_init_description():
    agents = dict(get_registered_agent_modules())
    envs = dict(get_registered_env_modules())
    assert "PersonAgent" in agents
    assert "MobilitySpace" in envs
    for name, cls in [*envs.items(), *agents.items()]:
        for text in (cls.description(), cls.init_description()):
            assert isinstance(text, str) and text.strip(), name


def test_env_skill_dirs_use_new_classmethod_interface():
    mobility_dirs = MobilitySpace.skill_dirs()
    economy_dirs = EconomySpace.skill_dirs()

    assert any(path.name == "agent_skills" for path in mobility_dirs)
    assert any(path.name == "economy_space_agent_skills" for path in economy_dirs)
    assert all(path.is_dir() for path in mobility_dirs + economy_dirs)
