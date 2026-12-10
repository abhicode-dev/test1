"""Performance: controlled load with real latency percentiles and enforced safety limits."""
import pytest


def test_load_test_reports_real_percentiles(api):
    r = api.ok_json(api.post("/api/mcp/performance/run", {"serverId": "policy", "requests": 60, "concurrency": 6, "slaP95Ms": 5000}))
    inv = r["invocation"]
    assert inv["samples"] == 60 and r["errorCount"] == 0
    assert inv["minMs"] <= inv["p50Ms"] <= inv["p95Ms"] <= inv["maxMs"]
    assert inv["p99Ms"] is None, "P99 must not be reported below 100 samples"
    assert sum(b["count"] for b in r["histogram"]) == 60
    assert r["status"] == "PASS" and r["run"]["id"]


def test_safety_limits_are_enforced(api):
    r = api.ok_json(api.post("/api/mcp/performance/run", {"serverId": "budget", "requests": 30, "concurrency": 999}))
    assert r["concurrency"] == r["limits"]["maxConcurrency"] == 20
    assert r["maxObservedInFlight"] <= 20


@pytest.mark.parametrize("tool", ["request_payment_action", "request_loan_status_change"])
def test_state_changing_tools_cannot_be_load_tested(api, tool):
    server = "payments" if "payment" in tool else "loans"
    r = api.post("/api/mcp/performance/run", {"serverId": server, "toolName": tool, "requests": 5})
    assert r.status_code == 400 and "read-only" in r.json()["detail"]


def test_tight_sla_is_reported_as_failure(api):
    r = api.ok_json(api.post("/api/mcp/performance/run", {"serverId": "customer", "requests": 25, "concurrency": 5, "slaP95Ms": 1}))
    assert r["status"] == "FAIL" and "SLA 1 ms" in r["verdict"]
