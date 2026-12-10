"""Prompts: list, get with arguments, and missing required arguments."""
import pytest
from mcp_helpers import expect_mcp_error, mcp_session, run

PROMPTS = {"customer": "customer_summary", "loans": "loan_explanation", "credit": "credit_analysis", "budget": "budget_analysis", "policy": "policy_explanation", "interest_fees": "interest_fees_explanation"}


@pytest.mark.parametrize("server_id,name", sorted(PROMPTS.items()))
def test_prompt_is_listed_with_required_arguments(server_id, name, mcp_token):
    async def go():
        async with mcp_session(server_id) as (s, _, _sid):
            return (await s.list_prompts()).prompts
    prompts = run(go)
    p = next(p for p in prompts if p.name == name)
    assert any(a.required for a in p.arguments)


def test_get_prompt_renders_messages_with_real_policy(mcp_token):
    async def go():
        async with mcp_session("policy") as (s, _, _sid):
            return await s.get_prompt("policy_explanation", {"policy_id": "POL002", "audience": "customer"})
    r = run(go)
    text = " ".join(m.content.text for m in r.messages if hasattr(m.content, "text"))
    assert r.messages and "POL002" in text


def test_missing_required_prompt_argument_is_error(mcp_token):
    err = expect_mcp_error("customer", lambda s: s.get_prompt("customer_summary", {}))
    assert err is not None and err.error.code == -32602 and "customer_id" in err.error.message
