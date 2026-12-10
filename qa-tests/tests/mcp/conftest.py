"""Shared fixtures for the MCP pytest suites.

* Real MCP client: the official *Python* MCP SDK talks Streamable HTTP to the Node MCP servers
  (cross-SDK interoperability). It authenticates with MCP_HTTP_AUTH_TOKEN from server/.env, which
  acts as the least-privilege principal configured in MCP_HTTP_AUTH_PRINCIPAL.
* MySQL oracle: read-only queries validate business data independently of the API.
* Results of every test are posted to /api/mcp/test-runs (source "pytest") so they appear in
  the MCP Testing Lab reports. An HTTP 200 alone never makes a test pass.
"""
from __future__ import annotations

import os
import time

import pymysql
import pytest
import requests

from mcp_helpers import BASE, PRINCIPAL, SERVER_ENV, TOKEN, Api, q

@pytest.fixture(scope="session")
def api():
    client = Api(BASE)
    try:
        health = client.get("/api/health", timeout=10).json()
    except requests.RequestException as exc:  # pragma: no cover - environment problem
        pytest.exit(f"Banking API not reachable at {BASE}: {exc}. Start it with `npm run dev` in server/.", returncode=2)
    assert health.get("database") == "mysql"
    return client


@pytest.fixture(scope="session")
def mcp_token():
    if not TOKEN:
        pytest.skip("MCP_HTTP_AUTH_TOKEN is not configured in server/.env (see .env.example)")
    return TOKEN


@pytest.fixture(scope="session")
def db():
    conn = pymysql.connect(
        host=SERVER_ENV.get("MYSQL_HOST", "localhost"), port=int(SERVER_ENV.get("MYSQL_PORT", 3306)),
        user=SERVER_ENV.get("MYSQL_USER", "root"), password=SERVER_ENV.get("MYSQL_PASSWORD", ""),
        database=SERVER_ENV.get("MYSQL_DATABASE", "banking_ai_test_lab"), cursorclass=pymysql.cursors.DictCursor, autocommit=True,
    )
    yield conn
    conn.close()


@pytest.fixture
def banking_snapshot(db):
    """Fingerprint of real banking tables; tests that inject faults assert it is unchanged."""
    def snap():
        return {
            "loans": q(db, "SELECT id, status, amount FROM loans ORDER BY id"),
            "credit": q(db, "SELECT id, credit_limit, available_credit FROM credit_accounts ORDER BY id"),
            "customers": q(db, "SELECT COUNT(*) n FROM customers")[0]["n"],
            "payments": q(db, "SELECT COUNT(*) n FROM payment_transactions")[0]["n"],
        }
    return snap


# ----------------------------------------------------------------------------- result reporting

_results: list[dict] = []
_started = time.perf_counter()


def pytest_configure(config):
    config.addinivalue_line("markers", "live_llm: calls the Anthropic API (set RUN_LIVE_LLM=1)")
    config.addinivalue_line("markers", "slow: long-running test")


def pytest_runtest_logreport(report):
    if report.when == "call" or (report.when == "setup" and report.outcome != "passed"):
        status = {"passed": "PASS", "failed": "FAIL", "skipped": "SKIP"}[report.outcome]
        module = report.nodeid.split("::")[0].split("/")[-1].replace(".py", "")
        _results.append({
            "testId": report.nodeid[-80:], "name": report.nodeid.split("::")[-1][:200], "category": module.replace("test_", "")[:40],
            "status": status, "severity": "MEDIUM", "latencyMs": round(report.duration * 1000, 2),
            "expected": "pytest assertions pass", "actual": (str(report.longrepr)[-1500:] if report.outcome != "passed" else "assertions passed"),
        })


def build_payload(results, duration_s):
    return {"suite": "pytest-mcp", "source": "pytest", "results": results, "durationMs": round(duration_s * 1000, 2), "notes": f"pytest principal={PRINCIPAL}"}


def pytest_sessionfinish(session, exitstatus):
    if not _results or os.getenv("MCP_PYTEST_NO_REPORT") == "1":
        return
    try:
        r = requests.post(f"{BASE}/api/mcp/test-runs", json=build_payload(_results, time.perf_counter() - _started), timeout=30)
        print(f"\n[mcp] stored pytest run: HTTP {r.status_code} {r.text[:120]}")
    except requests.RequestException as exc:
        print(f"\n[mcp] could not store pytest results: {exc}")
