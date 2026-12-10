"""Tool discovery through the protocol (tools/list), schema quality and annotations."""
import pytest

from mcp_helpers import mcp_session, run

EXPECTED = {
    "customer": {"lookup_customer", "search_customers", "get_customer_profile", "summarize_customer_with_llm"},
    "loans": {"get_customer_loans", "get_loan_details", "check_loan_status", "request_loan_status_change", "get_approval_status"},
    "credit": {"get_credit_limit", "get_credit_usage"},
    "interest_fees": {"list_customer_treatment_accounts", "get_treatment_account", "request_treatment_action", "get_approval_status"},
    "budget": {"get_customer_budget"},
    "policy": {"search_banking_policy", "get_policy_details", "retrieve_policy_context"},
    "payments": {"get_payment_history", "get_payment_status", "request_payment_action", "get_approval_status"},
    "fraud": {"get_transaction_details", "get_suspicious_activity", "open_fraud_case_draft"},
    "compliance": {"get_compliance_policy", "get_audit_information", "read_compliance_document", "generate_compliance_report"},
}


def list_tools(server_id):
    async def go():
        async with mcp_session(server_id) as (s, _, _sid):
            return (await s.list_tools()).tools
    return run(go)


@pytest.mark.parametrize("server_id", sorted(EXPECTED))
def test_tools_listed_with_schemas(server_id, mcp_token):
    tools = list_tools(server_id)
    assert {t.name for t in tools} == EXPECTED[server_id]
    for t in tools:
        assert t.inputSchema["type"] == "object"
        assert t.outputSchema and t.outputSchema["type"] == "object", f"{t.name} has no outputSchema"
        assert len(t.description or "") >= 20
        if t.name.startswith("request_"):
            assert t.annotations.readOnlyHint is False and t.annotations.destructiveHint is False
        else:
            assert t.annotations.readOnlyHint is True


def test_discovery_api_includes_safety_scan_and_lint(api):
    d = api.ok_json(api.get("/api/mcp/servers/loans/discover?force=true"))
    assert all(t["safety"]["safe"] for t in d["tools"])
    assert all(entry["passed"] for entry in d["lint"])


def test_runtime_tool_addition_is_discovered(api):
    try:
        api.ok_json(api.post("/api/mcp/servers/loans/reset"))
        api.ok_json(api.post("/api/mcp/servers/loans/connect", {"transport": "http"}))
        api.ok_json(api.get("/api/mcp/servers/loans/discover?force=true"))
        api.ok_json(api.post("/api/mcp/mutations", {"serverId": "loans", "type": "add_tool"}), 201)
        import time; time.sleep(0.5)
        assert "get_loan_eligibility_preview" in api.ok_json(api.get("/api/mcp/servers/loans"))["tools"]
    finally:
        api.post("/api/mcp/mutations/reset", {"serverId": "loans"})
