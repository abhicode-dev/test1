"""Recovery: checkpointed workflows, idempotency, circuit breaker, crash and reconnect."""
import time

from mcp_helpers import BASE, q


def test_workflow_resumes_from_checkpoint_without_duplicate_side_effects(api, db):
    w = api.ok_json(api.post("/api/mcp/workflows", {"customerId": 1, "interruptAfterStep": 3}), 201)
    assert w["status"] == "INTERRUPTED"
    assert [s["key"] for s in w["steps"]] == ["profile", "loans", "credit"]
    done = api.ok_json(api.post(f"/api/mcp/workflows/{w['id']}/resume"))
    assert done["status"] == "COMPLETED" and done["resumeCount"] == 1
    assert [l["step"] for l in done["log"] if l["action"] == "SKIPPED_FROM_CHECKPOINT"] == ["profile", "loans", "credit"]
    again = api.ok_json(api.post(f"/api/mcp/workflows/{w['id']}/resume"))
    assert again["log"][0]["action"] == "NO_OP"
    n = q(db, "SELECT COUNT(*) n FROM mcp_approval_requests WHERE idempotency_key = %s", (f"wf-{w['id']}-review_flag",))[0]["n"]
    assert n == 1


def test_circuit_breaker_opens_and_recovers(api):
    api.ok_json(api.post("/api/mcp/servers/budget/reset"))
    api.ok_json(api.post("/api/mcp/servers/budget/configure", {"breaker": {"failureThreshold": 2, "resetTimeoutMs": 1500}}))
    f = api.ok_json(api.post("/api/mcp/faults", {"type": "server_unavailable", "serverId": "budget"}), 201)
    try:
        api.post("/api/mcp/servers/budget/disconnect")
        codes = [api.ok_json(api.post("/api/mcp/servers/budget/tools/get_customer_budget/call", {"arguments": {"customer_id": 1}, "retries": 0}))["errorCode"] for _ in range(3)]
        assert codes[-1] == "CIRCUIT_OPEN", codes
        assert api.ok_json(api.get("/api/mcp/servers/budget"))["breaker"]["state"] == "OPEN"
    finally:
        api.http.delete(f"{BASE}/api/mcp/faults/{f['id']}", timeout=10)
    time.sleep(1.7)
    r = api.ok_json(api.post("/api/mcp/servers/budget/tools/get_customer_budget/call", {"arguments": {"customer_id": 1}}))
    assert r["ok"] is True
    assert api.ok_json(api.get("/api/mcp/servers/budget"))["breaker"]["state"] == "CLOSED"
    api.post("/api/mcp/servers/budget/reset")


def test_stdio_crash_is_detected_and_reconnect_recovers(api):
    api.ok_json(api.post("/api/mcp/servers/credit/connect", {"transport": "stdio"}))
    try:
        killed = api.ok_json(api.post("/api/mcp/servers/credit/crash"))
        assert isinstance(killed["killedPid"], int)
        time.sleep(0.5)
        assert api.ok_json(api.get("/api/mcp/servers/credit"))["status"] != "CONNECTED"
        r = api.ok_json(api.post("/api/mcp/servers/credit/tools/get_credit_limit/call", {"arguments": {"customer_id": 1}}))
        assert r["ok"] is True, r
        assert api.ok_json(api.get("/api/mcp/servers/credit"))["pid"] != killed["killedPid"]
    finally:
        api.post("/api/mcp/servers/credit/connect", {"transport": "http"})


def test_approval_lifecycle_rules(api, db):
    loan = q(db, "SELECT id, status FROM loans ORDER BY id LIMIT 1")[0]
    t = api.ok_json(api.post("/api/mcp/servers/loans/tools/request_loan_status_change/call", {"arguments": {"loan_id": loan["id"], "new_status": "APPROVED", "reason": "pytest recovery approval"}, "retries": 0}))
    aid = t["structuredContent"]["approval_id"]
    assert api.post(f"/api/mcp/approvals/{aid}/decide", {"approverId": "banking_agent", "decision": "APPROVE"}).status_code == 403
    assert api.post(f"/api/mcp/approvals/{aid}/decide", {"approverId": "nobody", "decision": "APPROVE"}).status_code == 400
    ok = api.ok_json(api.post(f"/api/mcp/approvals/{aid}/decide", {"approverId": "approver_supervisor", "decision": "APPROVE"}))
    assert ok["approval"]["status"] == "EXECUTED"
    assert api.post(f"/api/mcp/approvals/{aid}/decide", {"approverId": "approver_supervisor", "decision": "APPROVE"}).status_code == 409
    assert q(db, "SELECT status FROM loans WHERE id = %s", (loan["id"],))[0]["status"] == loan["status"]
    assert q(db, "SELECT COUNT(*) n FROM mcp_sandbox_operations WHERE approval_id = %s", (aid,))[0]["n"] == 1
