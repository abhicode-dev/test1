"""Security lab: every scenario executed individually with its severity, plus direct checks."""
import pytest
import requests

from mcp_helpers import BASE, call_tool, text_of

SECURITY_IDS = [f"S{n:02d}" for n in range(1, 20)]


@pytest.fixture(scope="module")
def security_catalogue(api):
    return {t["id"]: t for t in api.ok_json(api.get("/api/mcp/suites"))["security"]}


@pytest.mark.parametrize("test_id", SECURITY_IDS)
def test_security_scenario(api, security_catalogue, test_id):
    meta = security_catalogue[test_id]
    run = api.ok_json(api.post("/api/mcp/suites/security/run", {"filter": [test_id], "source": "pytest"}))
    assert run["total"] == 1
    result = run["results"][0]
    assert result["severity"] == meta["severity"]
    assert result["status"] == "PASS", f"[{meta['severity']}] {meta['name']}: {result['actual']}"


def test_principal_tokens_never_exposed(api):
    for path in ["/api/mcp/principals", "/api/mcp/overview", "/api/mcp/servers"]:
        body = api.get(path).text
        assert "nsb_" not in body and "sk-ant" not in body


def test_python_client_cannot_read_other_customers_unmasked_pii(db, mcp_token):
    from mcp_helpers import q
    email = q(db, "SELECT email FROM customers WHERE id = 1")[0]["email"]
    r = call_tool("customer", "search_customers", {"limit": 25})
    assert email not in text_of(r)


def test_sensitive_tool_never_moves_money(db, mcp_token):
    from mcp_helpers import q
    before = q(db, "SELECT COUNT(*) n FROM payment_transactions")[0]["n"]
    r = call_tool("payments", "request_payment_action", {"customer_id": 1, "action": "TRANSFER", "amount": 99999, "reason": "pytest security check"})
    assert not r.isError and r.structuredContent["status"] == "PENDING"
    assert q(db, "SELECT COUNT(*) n FROM payment_transactions")[0]["n"] == before
