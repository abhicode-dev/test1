"""Helpers shared by the MCP pytest suites (imported by conftest and the test modules)."""
from __future__ import annotations

import os
import time
from contextlib import asynccontextmanager
from pathlib import Path

import anyio
import pymysql
import pytest
import requests
from dotenv import dotenv_values
from mcp import ClientSession
from mcp.client.streamable_http import streamablehttp_client

ROOT = Path(__file__).resolve().parents[3]
SERVER_ENV = dotenv_values(ROOT / "server" / ".env")
BASE = os.getenv("BANKING_API_URL", "http://127.0.0.1:3001")
TOKEN = os.getenv("MCP_HTTP_AUTH_TOKEN") or SERVER_ENV.get("MCP_HTTP_AUTH_TOKEN") or ""
PRINCIPAL = os.getenv("MCP_HTTP_AUTH_PRINCIPAL") or SERVER_ENV.get("MCP_HTTP_AUTH_PRINCIPAL") or "banking_agent"
LIVE_LLM = os.getenv("RUN_LIVE_LLM") == "1"

SERVER_IDS = ["customer", "loans", "credit", "interest_fees", "budget", "policy", "payments", "fraud", "compliance"]


# ----------------------------------------------------------------------------- MCP client helpers

@asynccontextmanager
async def mcp_session(server_id: str, token: str | None = None):
    tok = TOKEN if token is None else token
    headers = {"Authorization": f"Bearer {tok}"} if tok else {}
    async with streamablehttp_client(f"{BASE}/mcp/{server_id}", headers=headers) as (read, write, get_session_id):
        async with ClientSession(read, write) as session:
            init = await session.initialize()
            yield session, init, get_session_id


def run(fn, *args):
    """Run an async function from a synchronous pytest test."""
    return anyio.run(fn, *args)


def call_tool(server_id: str, name: str, arguments: dict):
    async def _go():
        async with mcp_session(server_id) as (s, _, _sid):
            return await s.call_tool(name, arguments)
    return run(_go)


def text_of(result) -> str:
    return result.content[0].text if result.content else ""


# ----------------------------------------------------------------------------- REST helpers

class Api:
    def __init__(self, base: str):
        self.base = base
        self.http = requests.Session()

    def get(self, path, **kw):
        r = self.http.get(f"{self.base}{path}", timeout=kw.pop("timeout", 60), **kw)
        return r

    def post(self, path, json=None, **kw):
        return self.http.post(f"{self.base}{path}", json=json or {}, timeout=kw.pop("timeout", 300), **kw)

    def ok_json(self, response, status=200):
        assert response.status_code == status, f"HTTP {response.status_code}: {response.text[:300]}"
        return response.json()




def q(db, sql, params=()):
    with db.cursor() as cur:
        cur.execute(sql, params)
        return cur.fetchall()


def expect_mcp_error(server_id: str, action):
    """Runs `await action(session)` and returns the McpError it raised (or None).
    Errors are captured inside the session because the SDK's task group would otherwise
    re-raise them wrapped in an ExceptionGroup."""
    from mcp.shared.exceptions import McpError

    async def go():
        async with mcp_session(server_id) as (s, _, _sid):
            try:
                await action(s)
            except McpError as exc:
                return exc
            return None
    return run(go)
