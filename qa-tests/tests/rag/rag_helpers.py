"""Helpers shared by the RAG suites: the golden dataset (server/src/rag/rag_golden.json)."""
from __future__ import annotations

import json
import sys
from pathlib import Path

# Re-use the HTTP / MCP helpers from the MCP suites (no duplication).
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "mcp"))

ROOT = Path(__file__).resolve().parents[3]
GOLDEN = json.loads((ROOT / "server" / "src" / "rag" / "rag_golden.json").read_text(encoding="utf-8"))["cases"]


def golden(category: str | None = None, answerable: bool | None = None):
    cases = GOLDEN
    if category:
        cases = [c for c in cases if c["category"] == category]
    if answerable is True:
        cases = [c for c in cases if c.get("expected_doc_ids")]
    if answerable is False:
        cases = [c for c in cases if c.get("expect_declines")]
    return cases
