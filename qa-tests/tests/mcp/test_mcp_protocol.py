"""Protocol behaviour: raw JSON-RPC over Streamable HTTP (independent of any SDK), plus the
full Node protocol suite (lifecycle, capabilities, notifications, progress, cancellation,
sampling, elicitation, roots, subscriptions ...) executed through the lab API."""
import json

import pytest
import requests

from mcp_helpers import BASE, TOKEN

H = {"Content-Type": "application/json", "Accept": "application/json, text/event-stream"}


def rpc_body(resp):
    """Streamable HTTP may answer with JSON or an SSE stream; return the JSON-RPC message."""
    if resp.headers.get("Content-Type", "").startswith("text/event-stream"):
        for line in resp.text.splitlines():
            if line.startswith("data:"):
                return json.loads(line[5:].strip())
        raise AssertionError("no data event in SSE response")
    return resp.json()


@pytest.fixture
def raw_session(mcp_token):
    h = {**H, "Authorization": f"Bearer {TOKEN}"}
    r = requests.post(f"{BASE}/mcp/policy", headers=h, timeout=10, json={"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "raw", "version": "1"}}})
    assert r.status_code == 200
    init = rpc_body(r)
    sid = r.headers["Mcp-Session-Id"]
    h = {**h, "Mcp-Session-Id": sid, "Mcp-Protocol-Version": init["result"]["protocolVersion"]}
    assert requests.post(f"{BASE}/mcp/policy", headers=h, json={"jsonrpc": "2.0", "method": "notifications/initialized"}, timeout=10).status_code == 202
    yield h, init
    requests.delete(f"{BASE}/mcp/policy", headers=h, timeout=10)


def test_version_negotiation_honours_older_supported_version(raw_session):
    _, init = raw_session
    assert init["result"]["protocolVersion"] == "2025-06-18"


def test_unknown_method_is_method_not_found(raw_session):
    h, _ = raw_session
    msg = rpc_body(requests.post(f"{BASE}/mcp/policy", headers=h, json={"jsonrpc": "2.0", "id": 9, "method": "does/not_exist"}, timeout=10))
    assert msg["id"] == 9 and msg["error"]["code"] == -32601


def test_invalid_params_return_an_error_not_a_result(raw_session):
    """The spec code for schema-invalid params is -32602. @modelcontextprotocol/sdk 1.32.2 maps
    request-schema validation failures to -32603 (shared/protocol.js). We assert the request is
    rejected with a JSON-RPC error that names the bad field, and record the exact code seen."""
    h, _ = raw_session
    msg = rpc_body(requests.post(f"{BASE}/mcp/policy", headers=h, json={"jsonrpc": "2.0", "id": 10, "method": "resources/read", "params": {}}, timeout=10))
    assert msg["id"] == 10 and "result" not in msg
    assert msg["error"]["code"] in (-32602, -32603)
    assert "uri" in msg["error"]["message"]


def test_ping_returns_empty_result(raw_session):
    h, _ = raw_session
    msg = rpc_body(requests.post(f"{BASE}/mcp/policy", headers=h, json={"jsonrpc": "2.0", "id": 3, "method": "ping"}, timeout=10))
    assert msg == {"jsonrpc": "2.0", "id": 3, "result": {}}


def test_malformed_json_is_parse_error():
    r = requests.post(f"{BASE}/mcp/policy", data="{not json", headers={**H, "Authorization": f"Bearer {TOKEN}"}, timeout=10)
    assert r.status_code == 400 and r.json()["error"]["code"] == -32700


def test_request_without_session_after_init_is_rejected(mcp_token):
    r = requests.post(f"{BASE}/mcp/policy", headers={**H, "Authorization": f"Bearer {TOKEN}"}, json={"jsonrpc": "2.0", "id": 4, "method": "tools/list"}, timeout=10)
    assert r.status_code == 400


@pytest.mark.slow
def test_full_node_protocol_suite(api):
    run = api.ok_json(api.post("/api/mcp/suites/protocol/run", {"source": "pytest"}))
    failures = [f"{r['testId']}: {r['actual']}" for r in run["results"] if r["status"] == "FAIL"]
    assert run["total"] >= 30 and not failures, failures
    assert all(r["actual"] for r in run["results"])


def test_capability_matrix_labels_every_capability(api):
    matrix = api.ok_json(api.get("/api/mcp/capabilities"))["matrix"]
    allowed = {"Implemented", "Supported but not configured", "Unsupported by current implementation", "Not tested"}
    assert matrix and all(row["status"] in allowed for row in matrix)
