"""Contract & schema testing: baselines, compatibility, and breaking-change detection."""
import pytest

from mcp_helpers import SERVER_IDS


@pytest.fixture(scope="module")
def baselines(api):
    captured = api.ok_json(api.post("/api/mcp/contract/baselines"))["captured"]
    assert set(captured) == set(SERVER_IDS)
    return captured


@pytest.mark.parametrize("server_id", SERVER_IDS)
def test_current_tools_match_baseline(api, baselines, server_id):
    cmp = api.ok_json(api.get(f"/api/mcp/contract/compare/{server_id}"))["comparison"]
    assert len(cmp) == baselines[server_id]
    assert all(c["status"] == "UNCHANGED" and c["baselineHash"] == c["currentHash"] for c in cmp)


@pytest.mark.parametrize("mutation,status,breaking", [
    ("add_required_param", "BREAKING", True),
    ("change_param_type", "BREAKING", True),
    ("add_optional_param", "COMPATIBLE_CHANGE", False),
    ("change_description", "COMPATIBLE_CHANGE", False),
    ("remove_tool", "REMOVED", True),
])
def test_change_classification_on_private_instance(api, mutation, status, breaking):
    r = api.ok_json(api.post("/api/mcp/contract/preview", {"serverId": "loans", "toolName": "get_customer_loans", "mutation": mutation}))
    assert r["diff"]["status"] == status and r["diff"]["breaking"] is breaking
    assert r["listChangedNotifications"] >= 1
    # the live server is untouched by a preview
    live = api.ok_json(api.get("/api/mcp/contract/compare/loans"))["comparison"]
    assert all(c["status"] == "UNCHANGED" for c in live)


def test_contract_lint_suite_has_no_failures(api):
    run = api.ok_json(api.post("/api/mcp/suites/contract/run", {"source": "pytest"}))
    assert run["total"] >= 30 and run["failed"] == 0, [r for r in run["results"] if r["status"] == "FAIL"]
