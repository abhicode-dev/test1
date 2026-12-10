"""Fault injection: each scenario runs enable -> execute -> compare -> disable -> recover.
MySQL is fingerprinted before and after to prove faults never touch banking data."""
import pytest

from mcp_helpers import BASE

SCENARIOS = ["slow_server", "delayed_response", "server_unavailable", "connection_dropped", "tool_execution_error", "resource_unavailable",
             "concurrency_limit", "invalid_tool_response", "malformed_json", "missing_required_field", "unexpected_response_type",
             "duplicate_response", "stale_replica_data", "tool_schema_changed", "tool_removed", "concurrent_requests"]


def test_scenario_catalogue_is_complete(api):
    assert sorted(api.ok_json(api.get("/api/mcp/faults"))["scenarios"]) == sorted(SCENARIOS)


@pytest.mark.parametrize("scenario", SCENARIOS)
def test_fault_scenario(api, banking_snapshot, scenario):
    before = banking_snapshot()
    r = api.ok_json(api.post(f"/api/mcp/faults/scenarios/{scenario}/run"))
    assert r["type"] == scenario and r["expected"]
    assert r["status"] == "PASS", r["actual"]
    assert r["recovery"]["status"] == "RECOVERED", r["recovery"]
    assert r["evidence"] is not None
    assert banking_snapshot() == before, "fault injection changed banking data"


def test_faults_are_cleared_after_scenarios(api):
    assert api.ok_json(api.get("/api/mcp/faults"))["active"] == []


def test_manual_fault_enable_and_disable(api):
    f = api.ok_json(api.post("/api/mcp/faults", {"type": "tool_execution_error", "serverId": "budget", "toolName": "get_customer_budget"}), 201)
    try:
        r = api.ok_json(api.post("/api/mcp/servers/budget/tools/get_customer_budget/call", {"arguments": {"customer_id": 1}, "retries": 0}))
        assert r["ok"] is False and r["errorCode"] == "INJECTED_FAULT" and r["structuredContent"] is None
    finally:
        api.http.delete(f"{BASE}/api/mcp/faults/{f['id']}", timeout=10)
    r = api.ok_json(api.post("/api/mcp/servers/budget/tools/get_customer_budget/call", {"arguments": {"customer_id": 1}}))
    assert r["ok"] is True and r["structuredContent"]["customer_id"] == 1


def test_invalid_fault_type_rejected(api):
    r = api.post("/api/mcp/faults", {"type": "drop_database", "serverId": "budget"})
    assert r.status_code == 400
