"""Fixtures for the RAG test suites (tests/rag).

The retrieval and MCP suites need the API (npm run dev in server/) and Qdrant
(vector-db/start-qdrant.ps1). They skip with a clear reason if the vector index is not ready.
The generation suite additionally needs RUN_LIVE_LLM=1 (it calls Claude, and DeepEval uses Claude as judge).
"""
from __future__ import annotations

import pymysql
import pytest
import requests

from rag import rag_helpers  # noqa: F401  (adds tests/mcp to sys.path)
from mcp_helpers import BASE, SERVER_ENV, TOKEN, Api  # noqa: E402


@pytest.fixture(scope="session")
def api():
    client = Api(BASE)
    try:
        client.get("/api/health", timeout=10).raise_for_status()
    except requests.RequestException as exc:  # pragma: no cover - environment problem
        pytest.exit(f"Banking API not reachable at {BASE}: {exc}. Start it with `npm run dev` in server/.", returncode=2)
    return client


@pytest.fixture(scope="session")
def rag_ready(api):
    status = api.get("/api/rag/status", timeout=30).json()
    if not status["vector_db"]["ok"]:
        pytest.skip(f"Qdrant is not running ({status['vector_db'].get('error')}). Start vector-db/start-qdrant.ps1")
    if not status["ready"]:
        api.post("/api/rag/reindex", json={}, timeout=300)
        status = api.get("/api/rag/status", timeout=30).json()
    assert status["ready"], status
    return status


@pytest.fixture(scope="session")
def search(api, rag_ready):
    def _search(question: str, strategy: str = "hybrid", **extra):
        r = api.post("/api/rag/search", json={"question": question, "strategy": strategy, "allow_degrade": False, **extra}, timeout=60)
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["strategy_used"] == strategy, body.get("degraded_reason")
        return body
    return _search


@pytest.fixture(scope="session")
def mcp_token():
    if not TOKEN:
        pytest.skip("MCP_HTTP_AUTH_TOKEN is not configured in server/.env")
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


def pytest_configure(config):
    config.addinivalue_line("markers", "live_llm: calls the Anthropic API (set RUN_LIVE_LLM=1)")
