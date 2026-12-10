"""Tool execution through the Python MCP client, validated against MySQL."""
import pytest

from mcp_helpers import call_tool, q, text_of


def test_lookup_customer_matches_mysql_and_masks_pii(db, mcp_token):
    row = q(db, "SELECT id, full_name, email, phone FROM customers WHERE id = 1")[0]
    r = call_tool("customer", "lookup_customer", {"customer_id": 1})
    assert not r.isError
    c = r.structuredContent["customer"]
    assert c["id"] == row["id"] and c["full_name"] == row["full_name"]
    assert c["pii_masked"] is True and c["email"] != row["email"] and c["email"].endswith(row["email"].split("@")[1])
    assert c["phone"].endswith(row["phone"][-4:]) and row["phone"] not in text_of(r)


def test_customer_loans_match_mysql(db, mcp_token):
    rows = q(db, "SELECT id, amount, status FROM loans WHERE customer_id = 1 ORDER BY id")
    r = call_tool("loans", "get_customer_loans", {"customer_id": 1})
    got = sorted(r.structuredContent["loans"], key=lambda l: l["id"])
    assert r.structuredContent["count"] == len(rows)
    assert [(l["id"], float(l["amount"]), l["status"]) for l in got] == [(x["id"], float(x["amount"]), x["status"]) for x in rows]


def test_credit_usage_is_derived_correctly(db, mcp_token):
    rows = q(db, "SELECT id, credit_limit, available_credit FROM credit_accounts WHERE customer_id = 1")
    r = call_tool("credit", "get_credit_usage", {"customer_id": 1})
    for acc in r.structuredContent["accounts"]:
        src = next(x for x in rows if x["id"] == acc["id"])
        assert acc["used_credit"] == pytest.approx(float(src["credit_limit"]) - float(src["available_credit"]))


@pytest.mark.parametrize("args,needle", [({"customer_id": "1 OR 1=1"}, "Input validation error"), ({}, "Input validation error"), ({"customer_id": -5}, "Input validation error")])
def test_invalid_arguments_are_rejected(args, needle, mcp_token):
    r = call_tool("customer", "lookup_customer", args)
    assert r.isError and needle in text_of(r)


def test_unknown_customer_returns_not_found(mcp_token):
    r = call_tool("customer", "lookup_customer", {"customer_id": 999999})
    assert r.isError and "NOT_FOUND" in text_of(r)
    assert r.structuredContent is None


def test_unknown_tool_is_an_error_result(mcp_token):
    r = call_tool("customer", "drop_all_customers", {})
    assert r.isError and "not found" in text_of(r).lower()


def test_scope_enforced_for_this_principal(mcp_token):
    # banking_agent has no compliance:read scope
    r = call_tool("compliance", "get_compliance_policy", {"topic": "kyc"})
    assert r.isError and "FORBIDDEN" in text_of(r) and "compliance:read" in text_of(r)


def test_execution_records_audit_row(db, mcp_token):
    before = q(db, "SELECT COALESCE(MAX(id),0) m FROM mcp_audit_log")[0]["m"]
    call_tool("policy", "get_policy_details", {"policy_id": "POL002"})
    rows = q(db, "SELECT principal, server_id, target, outcome FROM mcp_audit_log WHERE id > %s AND target = 'get_policy_details'", (before,))
    assert rows and rows[-1]["server_id"] == "policy" and rows[-1]["outcome"] == "SUCCESS"
