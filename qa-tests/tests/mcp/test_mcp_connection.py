"""Connection & lifecycle: real initialize handshakes from the Python MCP SDK, auth failures,
and the lab's connect / disconnect / reconnect management with real session ids."""
from unittest import mock

import pytest
import requests

from mcp_helpers import BASE, SERVER_IDS, mcp_session, run

INIT = {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "pytest-raw", "version": "1"}}}
HDRS = {"Content-Type": "application/json", "Accept": "application/json, text/event-stream"}


@pytest.mark.parametrize("server_id", SERVER_IDS)
def test_python_sdk_initialize_handshake(server_id, mcp_token):
    async def go():
        async with mcp_session(server_id) as (session, init, get_sid):
            return init, get_sid()
    init, sid = run(go)
    assert init.protocolVersion == "2025-11-25"
    assert init.serverInfo.name == f"northstar-{server_id}"
    assert init.capabilities.tools is not None and init.capabilities.logging is not None
    assert sid and len(sid) >= 16


@pytest.mark.parametrize("token,expected", [(None, "missing bearer token"), ("nsb_lab_admin_" + "0" * 48, "invalid bearer token")])
def test_http_auth_failures_are_401_jsonrpc_errors(token, expected):
    headers = dict(HDRS)
    if token:
        headers["Authorization"] = f"Bearer {token}"
    r = requests.post(f"{BASE}/mcp/customer", json=INIT, headers=headers, timeout=10)
    assert r.status_code == 401
    assert "Bearer" in r.headers.get("WWW-Authenticate", "")
    body = r.json()
    assert body["jsonrpc"] == "2.0" and expected in body["error"]["message"].lower()


def test_unknown_server_is_404():
    r = requests.post(f"{BASE}/mcp/not_a_server", json=INIT, headers=HDRS, timeout=10)
    assert r.status_code == 404


def test_managed_connect_disconnect_reconnect_changes_real_session(api):
    first = api.ok_json(api.post("/api/mcp/servers/budget/connect", {"transport": "http"}))
    assert first["status"] == "CONNECTED" and first["sessionId"] and first["protocolVersion"] == "2025-11-25"
    down = api.ok_json(api.post("/api/mcp/servers/budget/disconnect"))
    assert down["status"] == "DISCONNECTED" and down["sessionId"] is None
    again = api.ok_json(api.post("/api/mcp/servers/budget/reconnect", {"transport": "http"}))
    assert again["status"] == "CONNECTED" and again["sessionId"] != first["sessionId"]


def test_stdio_connection_reports_child_pid(api):
    d = api.ok_json(api.post("/api/mcp/servers/policy/connect", {"transport": "stdio"}))
    try:
        assert d["transport"] == "stdio" and isinstance(d["pid"], int) and d["status"] == "CONNECTED"
        ping = api.ok_json(api.post("/api/mcp/servers/policy/ping"))
        assert ping["ok"] is True and ping["latencyMs"] >= 0
    finally:
        api.post("/api/mcp/servers/policy/connect", {"transport": "http"})


def test_result_reporter_payload_is_well_formed():
    """Mocking: the session reporter must send a valid ingest payload without a live server."""
    import conftest
    with mock.patch.dict("os.environ", {"MCP_PYTEST_NO_REPORT": "0"}), mock.patch("conftest.requests.post") as post:
        post.return_value.status_code = 201
        post.return_value.text = "{}"
        conftest._results.append({"testId": "x", "name": "x", "status": "PASS"})
        try:
            conftest.pytest_sessionfinish(None, 0)
        finally:
            conftest._results.pop()
        payload = post.call_args.kwargs["json"]
        assert payload["source"] == "pytest" and payload["suite"] == "pytest-mcp"
        assert all(r["status"] in {"PASS", "FAIL", "SKIP"} for r in payload["results"])
