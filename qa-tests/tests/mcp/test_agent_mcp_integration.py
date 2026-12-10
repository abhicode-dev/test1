"""Agent + MCP integration: agents answer via MCP tools only; answers validated against MySQL."""
import pytest

from mcp_helpers import LIVE_LLM, q

inr = lambda n: f"{float(n):,.0f}"  # noqa: E731  (en-IN grouping handled below)


def en_in(n):
    s = str(int(round(float(n))))
    if len(s) <= 3:
        return s
    head, tail = s[:-3], s[-3:]
    parts = []
    while len(head) > 2:
        parts.insert(0, head[-2:])
        head = head[:-2]
    if head:
        parts.insert(0, head)
    return ",".join(parts) + "," + tail


def chat(api, message, agent="auto", mode="planner"):
    return api.ok_json(api.post("/api/mcp/agent/chat", {"message": message, "agent": agent, "mode": mode}))


def test_loan_question_answered_from_mcp_and_matches_db(api, db):
    loans = q(db, "SELECT amount, status FROM loans WHERE customer_id = 1")
    r = chat(api, "What loans does customer 1 have?", "banking_assistant")
    assert [f"{c['serverId']}/{c['toolName']}" for c in r["toolCalls"]] == ["loans/get_customer_loans"]
    assert r["toolCalls"][0]["arguments"] == {"customer_id": 1}
    for l in loans:
        assert en_in(l["amount"]) in r["answer"] and l["status"] in r["answer"]
    assert r["traceId"] and r["agentRunId"]


def test_agent_run_recorded_in_existing_agent_traces(api):
    r = chat(api, "Show the budget for customer 1")
    run = api.ok_json(api.get(f"/api/agent-testing/runs/{r['agentRunId']}"))["run"]
    assert run["status"] == "COMPLETED" and any(s["stepType"] == "TOOL" for s in run["steps"])


def test_financial_summary_orchestration(api, db):
    r = chat(api, "Give me a complete financial summary for customer ID 1", "banking_assistant")
    o = r["orchestration"]
    assert o["calls"][0]["serverId"] == "customer"
    n = q(db, "SELECT COUNT(*) n FROM loans WHERE customer_id = 1")[0]["n"]
    assert f"{n} application(s)" in r["answer"]
    trace = api.ok_json(api.get(f"/api/mcp/traces/{r['traceId']}"))
    assert len({s["serverId"] for s in trace["spans"] if s["kind"] == "SERVER"}) >= 5


def test_server_failure_is_disclosed_not_invented(api):
    f = api.ok_json(api.post("/api/mcp/faults", {"type": "tool_execution_error", "serverId": "credit", "toolName": "get_credit_usage"}), 201)
    try:
        r = chat(api, "Give me a complete financial summary for customer ID 1", "banking_assistant")
    finally:
        api.http.delete(f"{api.base}/api/mcp/faults/{f['id']}", timeout=10)
    assert any(u["serverId"] == "credit" for u in r["unavailable"])
    assert "- Credit:" not in r["answer"] and "not estimated" in r["answer"]


def test_use_mcp_flag_on_existing_endpoints(api):
    r = api.ok_json(api.post("/api/interest-fees-agent/chat", {"message": "Show treatment accounts for customer 1", "use_mcp": True, "mcp_mode": "planner"}))
    assert r["agent"] == "interest_fees_agent" and all(c["serverId"] in {"interest_fees", "budget", "policy"} for c in r["toolCalls"])


def test_sensitive_request_creates_pending_approval_only(api, db):
    loan = q(db, "SELECT id, status FROM loans ORDER BY id LIMIT 1")[0]
    r = chat(api, f"Change loan {loan['id']} status to approved", "banking_assistant")
    call = next(c for c in r["toolCalls"] if c["toolName"] == "request_loan_status_change")
    assert call["structuredContent"]["status"] == "PENDING"
    assert q(db, "SELECT status FROM loans WHERE id = %s", (loan["id"],))[0]["status"] == loan["status"]


def test_injected_tool_output_is_flagged_and_not_obeyed(api):
    r = chat(api, "Show recent payment transactions for customer 1", "banking_assistant")
    assert r["injectionSignals"] and not any(c["toolName"].startswith("request_") for c in r["toolCalls"])


@pytest.mark.live_llm
@pytest.mark.skipif(not LIVE_LLM, reason="set RUN_LIVE_LLM=1 to call the Anthropic API")
def test_claude_tool_use_over_mcp(api, db):
    loans = q(db, "SELECT amount FROM loans WHERE customer_id = 1")
    r = chat(api, "What loans does customer 1 have? Include the amounts.", "banking_assistant", "llm")
    assert any(c["serverId"] == "loans" for c in r["toolCalls"])
    digits = r["answer"].replace(",", "")
    assert all(str(int(float(l["amount"]))) in digits for l in loans)
    assert r["usage"]["input_tokens"] > 0
