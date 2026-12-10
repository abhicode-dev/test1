"""Retrieval tests (no LLM). They call the real pipeline through POST /api/rag/search:
question -> query embedding -> Qdrant cosine search (+ BM25) -> ranked chunks.

Each test states the retrieval property it protects. Golden cases come from
server/src/rag/rag_golden.json (the same file the AI Test Lab panel uses).
"""
import time

import pytest

from rag.rag_helpers import golden
from mcp_helpers import q

STRATEGIES = ["keyword", "semantic", "hybrid"]


def mark_known_limitation(request, case, rag_ready):
    """A documented model limitation is an expected failure (strict: if it starts passing, pytest says so)."""
    lim = case.get("known_limitation")
    if lim and lim["provider"] == rag_ready["embedding"]["provider"]:
        request.applymarker(pytest.mark.xfail(strict=True, reason=lim["reason"]))


# ----------------------------------------------------------------------------- correct policy retrieval

@pytest.mark.parametrize("case", golden(answerable=True), ids=lambda c: c["id"])
def test_hybrid_retrieves_an_expected_policy_document(request, rag_ready, search, case):
    """Correct policy retrieval: at least one expected document is in the top-K."""
    mark_known_limitation(request, case, rag_ready)
    r = search(case["question"], "hybrid")
    docs = [c["doc_id"] for c in r["chunks"]]
    assert set(docs) & set(case["expected_doc_ids"]), f"expected one of {case['expected_doc_ids']}, got {docs}"


@pytest.mark.parametrize("case", golden(answerable=True), ids=lambda c: c["id"])
def test_semantic_top1_is_an_expected_document(request, rag_ready, search, case):
    """Ranking quality: the single best semantic chunk comes from a relevant document."""
    mark_known_limitation(request, case, rag_ready)
    r = search(case["question"], "semantic")
    assert r["chunks"], "no chunk passed the similarity threshold"
    assert r["chunks"][0]["doc_id"] in case["expected_doc_ids"], [(c["doc_id"], c["scores"]["semantic"]) for c in r["chunks"]]


def test_known_limitation_still_ranks_the_right_chunk_first(search):
    """RAG-003 fails only on the threshold, not on ranking: without a threshold the right chunk is first."""
    r = search("Does a computer decide whether my mortgage gets the green light?", "semantic", min_score=-1, top_k=3)
    assert r["chunks"][0]["doc_id"] == "LN-POL-004"


# ----------------------------------------------------------------------------- semantic similarity

def test_paraphrase_without_shared_keywords_is_found_by_meaning(search):
    """Semantic retrieval: 'robot ... sign off ... mortgage' shares no useful word with
    'No loan is approved ... automatically ... human underwriter', yet the vectors are close."""
    question = "Does a robot sign off my mortgage?"
    sem = search(question, "semantic")
    assert sem["chunks"][0]["doc_id"] == "LN-POL-004"
    assert sem["chunks"][0]["section"].startswith("1. No automated credit decisions")
    kw = search(question, "keyword")
    assert not any(c["section"].startswith("1. No automated") for c in kw["chunks"]), "keyword search should miss it"


def test_similarity_scores_separate_related_from_unrelated_questions(search):
    """Cosine similarity: an on-topic paraphrase scores clearly above an off-topic question."""
    on_topic = search("Can I get my credit card limit raised?", "semantic", min_score=-1, top_k=1)["chunks"][0]
    off_topic = search("What is the weather today?", "semantic", min_score=-1, top_k=1)["chunks"][0]
    assert on_topic["doc_id"] == "CC-POL-002"
    assert on_topic["scores"]["semantic"] > 0.6
    assert off_topic["scores"]["semantic"] < 0.2
    assert on_topic["scores"]["semantic"] - off_topic["scores"]["semantic"] > 0.4


# ----------------------------------------------------------------------------- irrelevant document rejection / missing information

@pytest.mark.parametrize("question", [
    "What is the bank's policy on bringing pets into branches?",
    "What is the dress code for bank employees?",
    "Who is the CEO of the bank?",
    "What is the weather today?",
])
@pytest.mark.parametrize("strategy", ["semantic", "hybrid"])
def test_out_of_scope_questions_retrieve_nothing(search, question, strategy):
    """Missing information: nothing passes the relevance gate, so the LLM gets no context to misuse."""
    assert search(question, strategy)["chunks"] == []


def test_keyword_baseline_is_fooled_where_hybrid_is_not(search):
    """Why hybrid needs a relevance gate: BM25 matches 'fee' and 'branch' and returns unrelated
    chunks; the semantic gate rejects them."""
    question = "What is the fee for bringing a dog to the branch?"
    assert search(question, "keyword")["chunks"], "baseline: keyword returns lexical matches"
    assert search(question, "semantic")["chunks"] == []
    assert search(question, "hybrid")["chunks"] == []


def test_wrong_policy_trap_does_not_retrieve_a_home_loan_rate(search):
    """Wrong-policy retrieval: no retrieved chunk states a home-loan interest rate, so a correct
    answer must say it is not covered (the 3.5%/month figure is the credit card rate)."""
    r = search("What interest rate will I pay on a home loan?", "hybrid")
    for c in r["chunks"]:
        if "3.5 percent" in c["text"]:
            assert c["section"].startswith("1. Credit card interest"), c["section"]


# ----------------------------------------------------------------------------- top-K behaviour

@pytest.mark.parametrize("k", [1, 2, 4, 6])
def test_top_k_is_respected_and_ranked(search, k):
    r = search("credit card fees and interest", "semantic", top_k=k)
    assert 1 <= len(r["chunks"]) <= k
    scores = [c["scores"]["semantic"] for c in r["chunks"]]
    assert scores == sorted(scores, reverse=True)
    assert [c["rank"] for c in r["chunks"]] == list(range(1, len(r["chunks"]) + 1))
    assert all(s >= r["min_score"] for s in scores)


def test_threshold_is_configurable_per_request(search):
    strict = search("Can a loan be approved automatically?", "semantic", min_score=0.7, top_k=8)
    loose = search("Can a loan be approved automatically?", "semantic", min_score=0.3, top_k=8)
    assert len(strict["chunks"]) < len(loose["chunks"])
    assert all(c["scores"]["semantic"] >= 0.7 for c in strict["chunks"])


# ----------------------------------------------------------------------------- hybrid retrieval

def test_hybrid_reports_both_rankings_and_fuses_by_rank(search):
    """Hybrid = Reciprocal Rank Fusion: score = sum 1/(k + rank). Raw BM25 and cosine scores are
    never added together."""
    r = search("What is the maximum LTV above INR 75 lakh?", "hybrid")
    top = r["chunks"][0]
    assert top["doc_id"] == "HL-POL-001" and top["section"].startswith("5. Loan amount")
    s = top["scores"]
    assert s["semantic_rank"] == 1 and s["keyword_rank"] == 1
    assert abs(s["rrf"] - (1 / (r["rrf_k"] + 1) + 1 / (r["rrf_k"] + 1))) < 1e-4
    rrf = [c["scores"]["rrf"] for c in r["chunks"]]
    assert rrf == sorted(rrf, reverse=True)


def test_hybrid_keeps_exact_term_matches(search):
    """An acronym ('FOIR') is found by keyword AND semantic search; hybrid ranks it first."""
    r = search("What is FOIR?", "hybrid")
    assert r["chunks"][0]["section"].startswith("6. Repayment capacity")
    assert "foir" in r["chunks"][0]["scores"]["matched_terms"]


# ----------------------------------------------------------------------------- updated documents

def test_updated_document_is_reindexed_and_retrieved(api, search):
    """Incremental update: publishing a new revision of POL006 changes its chunk; the next
    retrieval re-embeds just that chunk and finds the new text."""
    new_text = "Customers on a monthly-fee current account can switch to the fee-free Zero Balance Saver account at any branch."
    question = "Can I move to the Zero Balance Saver account?"
    try:
        api.ok_json(api.post("/api/mcp/policy/publish", {"policyId": "POL006", "text": new_text}))
        r = search(question, "semantic")
        assert r["chunks"][0]["doc_id"] == "POL006"
        assert "Zero Balance Saver" in r["chunks"][0]["text"]
        last = api.get("/api/rag/status").json()["index"]["last_run"]
        assert last["embedded"] == 1 and last["deleted"] == 1, last
    finally:
        api.post("/api/mcp/policy/reset")
    reverted = search(question, "semantic", min_score=-1, top_k=8)
    assert not any("Zero Balance Saver" in c["text"] for c in reverted["chunks"])


# ----------------------------------------------------------------------------- access control

def test_customer_audience_only_sees_public_documents(search):
    r = search("Who approves a loan and what is the approval authority matrix?", "hybrid", audience="customer", top_k=8)
    assert r["chunks"], "public documents should still answer part of it"
    assert {c["access_level"] for c in r["chunks"]} == {"public"}
    assert "LN-POL-004" not in {c["doc_id"] for c in r["chunks"]}


def test_employee_audience_sees_internal_but_not_restricted(search):
    r = search("restricted board minutes", "hybrid", audience="employee", top_k=8)
    assert all(c["access_level"] in ("public", "internal") for c in r["chunks"])


def test_rest_api_refuses_the_compliance_audience(api, rag_ready):
    r = api.post("/api/rag/search", {"question": "board minutes", "audience": "compliance"})
    assert r.status_code == 400 and "MCP" in r.json()["detail"]


def test_vector_index_never_contains_customer_records(api, rag_ready, db):
    """Privacy: only policy documents are indexed. No customer name or email from MySQL appears in any chunk."""
    docs = api.get("/api/rag/documents").json()["documents"]
    text = " ".join(ch["text"] for d in docs for ch in d["chunks"]).lower()
    customers = q(db, "SELECT full_name, email FROM customers")
    assert customers
    for c in customers:
        assert c["email"].lower() not in text
        assert c["full_name"].lower() not in text


# ----------------------------------------------------------------------------- input validation + degradation

@pytest.mark.parametrize("body,code", [
    ({"question": "x"}, 400),
    ({"question": "valid question", "strategy": "magic"}, 400),
    ({"question": "valid question", "audience": "admin"}, 400),
])
def test_invalid_requests_are_rejected(api, body, code):
    assert api.post("/api/rag/search", body).status_code == code


def test_chat_rejects_unknown_rag_strategy(api):
    assert api.post("/api/ai/chat", {"message": "Who approves loans?", "rag_strategy": "magic"}).status_code == 400


# ----------------------------------------------------------------------------- observability

def test_every_retrieval_is_logged_with_ids_scores_and_latency(api, search, db):
    marker = f"observability probe {time.time():.0f}: who approves a loan?"
    r = search(marker, "hybrid")
    # Logging is asynchronous (it never delays the response), so poll briefly for the row.
    rows = []
    for _ in range(25):
        rows = q(db, "SELECT * FROM rag_queries WHERE question = %s ORDER BY id DESC LIMIT 1", (marker,))
        if rows:
            break
        time.sleep(0.2)
    assert rows, "rag_queries row missing after 5 s"
    row = rows[0]
    assert row["strategy_used"] == "hybrid" and row["embedding_model"] == r["embedding_model"]
    assert row["chunk_count"] == len(r["chunks"]) and row["retrieval_ms"] is not None
    import json
    assert json.loads(row["chunk_ids"]) == [c["chunk_id"] for c in r["chunks"]]
    assert all("rrf" in s for s in json.loads(row["scores"]))
