"""Transport tests: STDIO and Streamable HTTP suites (Node), plus HTTP-level checks."""
import pytest
import requests

from mcp_helpers import BASE, TOKEN


@pytest.mark.slow
@pytest.mark.parametrize("transport,minimum", [("stdio", 8), ("http", 8)])
def test_transport_suite(api, transport, minimum):
    run = api.ok_json(api.post("/api/mcp/suites/transport/run", {"transport": transport, "source": "pytest"}))
    failures = [f"{r['testId']}: {r['actual']}" for r in run["results"] if r["status"] == "FAIL"]
    assert run["total"] >= minimum and not failures, failures


def test_get_stream_without_session_is_rejected(mcp_token):
    r = requests.get(f"{BASE}/mcp/customer", headers={"Accept": "text/event-stream", "Authorization": f"Bearer {TOKEN}"}, timeout=10)
    assert r.status_code == 400


def test_unknown_session_id_is_404(mcp_token):
    r = requests.post(f"{BASE}/mcp/customer", headers={"Content-Type": "application/json", "Accept": "application/json, text/event-stream", "Authorization": f"Bearer {TOKEN}", "Mcp-Session-Id": "00000000-0000-0000-0000-000000000000"},
                      json={"jsonrpc": "2.0", "id": 1, "method": "tools/list"}, timeout=10)
    assert r.status_code == 404
