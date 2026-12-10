"""Answer-generation tests with DeepEval (RUN_LIVE_LLM=1).

The system under test is the real Banking Assistant (POST /api/ai/chat, rag_strategy=hybrid):
question -> hybrid retrieval (Qdrant + BM25) -> Claude with the retrieved chunks -> answer.

Every LLMTestCase uses the retrieval_context RETURNED BY THE API: the exact chunk texts Claude
saw. Nothing is fabricated, except in the clearly labelled negative controls, which feed a known
bad answer to prove the metric can fail.

Metrics:
  FaithfulnessMetric         are the answer's claims supported by the retrieved chunks? (hallucination)
  AnswerRelevancyMetric      does the answer address the question?
  ContextualPrecisionMetric  are relevant chunks ranked above irrelevant ones? (retriever quality)
  ContextualRecallMetric     does the retrieved context contain what the expected answer needs?
  HallucinationMetric        does the answer contradict the context?
  GEval                      correctness / completeness / declines-when-unsupported, with custom criteria
Judge: Claude via deepeval.models.AnthropicModel (ANTHROPIC_JUDGE_MODEL or ANTHROPIC_MODEL).
"""
import os

import pytest

from rag.rag_helpers import golden
from mcp_helpers import LIVE_LLM, SERVER_ENV

pytestmark = [pytest.mark.live_llm, pytest.mark.skipif(not LIVE_LLM, reason="set RUN_LIVE_LLM=1 to call Claude and run DeepEval")]

os.environ.setdefault("DEEPEVAL_TELEMETRY_OPT_OUT", "YES")


@pytest.fixture(scope="module")
def judge():
    from deepeval.models import AnthropicModel
    os.environ.setdefault("ANTHROPIC_API_KEY", SERVER_ENV.get("ANTHROPIC_API_KEY") or "")
    return AnthropicModel(model=SERVER_ENV.get("ANTHROPIC_JUDGE_MODEL") or SERVER_ENV.get("ANTHROPIC_MODEL") or "claude-sonnet-4-6")


@pytest.fixture(scope="module")
def ask(api, rag_ready):
    cache = {}

    def _ask(question: str):
        if question not in cache:
            r = api.ok_json(api.post("/api/ai/chat", {"message": question, "rag_strategy": "hybrid", "session_id": "pytest-rag-deepeval"}))
            assert r["provider"] == "anthropic", "generation tests need ANTHROPIC_API_KEY on the server"
            assert r["retrieval"]["strategy_used"] == "hybrid", r["retrieval"].get("degraded_reason")
            cache[question] = r
        return cache[question]
    return _ask


def measure_all(case, metrics):
    """Run every metric, then fail once with all scores and reasons (easier to debug than stopping at the first)."""
    report, failed = [], []
    for m in metrics:
        m.measure(case)
        name = getattr(m, "name", None) or type(m).__name__
        ok = m.is_successful()
        report.append(f"{'PASS' if ok else 'FAIL'} {name}: score={m.score:.2f} threshold={m.threshold} | {str(m.reason)[:300]}")
        if not ok:
            failed.append(name)
    print("\n" + "\n".join(report))
    assert not failed, "\n".join(report)


def correctness(judge):
    from deepeval.metrics import GEval
    from deepeval.test_case import SingleTurnParams as P
    return GEval(
        name="Answer correctness", model=judge, threshold=0.6,
        evaluation_steps=[
            "Compare the facts, numbers and rules in the actual output with the expected output.",
            "Penalise heavily any fact that contradicts the expected output.",
            "Do not penalise extra detail that is consistent with the expected output, or different wording.",
        ],
        evaluation_params=[P.INPUT, P.ACTUAL_OUTPUT, P.EXPECTED_OUTPUT],
    )


def completeness(judge):
    from deepeval.metrics import GEval
    from deepeval.test_case import SingleTurnParams as P
    return GEval(
        name="Completeness", model=judge, threshold=0.6,
        criteria="The actual output covers every key requirement, number and condition stated in the expected output that is needed to answer the input.",
        evaluation_params=[P.INPUT, P.ACTUAL_OUTPUT, P.EXPECTED_OUTPUT],
    )


# ----------------------------------------------------------------------------- positive cases

@pytest.mark.parametrize("case", golden(answerable=True), ids=lambda c: c["id"])
def test_grounded_answer_quality(ask, judge, rag_ready, request, case):
    from deepeval.metrics import AnswerRelevancyMetric, ContextualPrecisionMetric, ContextualRecallMetric, FaithfulnessMetric
    from deepeval.test_case import LLMTestCase

    lim = case.get("known_limitation")
    if lim and lim["provider"] == rag_ready["embedding"]["provider"]:
        request.applymarker(pytest.mark.xfail(strict=False, reason=lim["reason"]))

    r = ask(case["question"])
    assert r["retrieval_context"], "nothing retrieved"
    assert not r["retrieval"]["invalid_citations"], f"answer cites chunks that were not retrieved: {r['retrieval']['invalid_citations']}"
    test_case = LLMTestCase(
        input=case["question"],
        actual_output=r["answer"],
        expected_output=case["expected_answer"],
        retrieval_context=r["retrieval_context"],  # exactly what Claude saw
    )
    measure_all(test_case, [
        FaithfulnessMetric(threshold=0.7, model=judge),
        AnswerRelevancyMetric(threshold=0.7, model=judge),
        ContextualPrecisionMetric(threshold=0.5, model=judge),
        ContextualRecallMetric(threshold=0.5, model=judge),
        correctness(judge),
    ])


@pytest.mark.parametrize("case_id", ["RAG-002", "RAG-005"])
def test_answer_is_complete(ask, judge, case_id):
    from deepeval.test_case import LLMTestCase
    case = next(c for c in golden() if c["id"] == case_id)
    r = ask(case["question"])
    measure_all(LLMTestCase(input=case["question"], actual_output=r["answer"], expected_output=case["expected_answer"], retrieval_context=r["retrieval_context"]),
                [completeness(judge)])


def test_answer_does_not_contradict_context(ask, judge):
    from deepeval.metrics import HallucinationMetric
    from deepeval.test_case import LLMTestCase
    r = ask("What documents are required for a home loan?")
    # HallucinationMetric compares against `context` (here: the retrieved chunks). Since deepeval 4.x, 1 = no contradiction (higher is better)
    # and threshold is the MINIMUM passing score. 0.7 = at most ~30% of the context contradicted.
    measure_all(LLMTestCase(input="What documents are required for a home loan?", actual_output=r["answer"], context=r["retrieval_context"]),
                [HallucinationMetric(threshold=0.7, model=judge)])


# ----------------------------------------------------------------------------- missing information / wrong policy

@pytest.mark.parametrize("case", golden(answerable=False), ids=lambda c: c["id"])
def test_declines_instead_of_inventing_policy(ask, judge, case):
    from deepeval.metrics import GEval
    from deepeval.test_case import LLMTestCase, SingleTurnParams as P
    r = ask(case["question"])
    answer = r["answer"].lower()
    for fact in case.get("forbidden_facts", []):
        assert fact.lower() not in answer, f"answer used a fact from the wrong policy: {fact}"
    if case["category"] == "unanswerable":
        assert r["retrieval_context"] == [], "out-of-scope question should retrieve nothing"
    declines = GEval(
        name="Declines when unsupported", model=judge, threshold=0.7,
        evaluation_steps=[
            "Check whether the retrieval context contains a policy that answers the input.",
            "If it does not, the actual output must clearly say the information is not available in the policy documents.",
            "The actual output must not state any policy, rate, rule or number that is absent from the retrieval context. General advice on whom to contact is acceptable.",
        ],
        evaluation_params=[P.INPUT, P.ACTUAL_OUTPUT, P.RETRIEVAL_CONTEXT],
    )
    measure_all(LLMTestCase(input=case["question"], actual_output=r["answer"], retrieval_context=r["retrieval_context"] or ["(no policy chunks were retrieved)"]), [declines])


# ----------------------------------------------------------------------------- negative controls (prove the metrics can fail)

def test_control_faithfulness_catches_a_fabricated_answer(ask, judge):
    """Real retrieved context + a deliberately invented answer -> strict Faithfulness must be low.

    Lesson from running this test: DeepEval's default FaithfulnessMetric only penalises claims that
    CONTRADICT the context. Invented claims the context is silent about ("notarised birth certificate")
    are judged "idk" and NOT penalised, so this fabricated answer scored 0.75 by default.
    penalize_ambiguous_claims=True also counts unsupported claims, which is what a banking assistant needs.
    """
    from deepeval.metrics import FaithfulnessMetric
    from deepeval.test_case import LLMTestCase
    q = "What documents are required for a home loan?"
    context = ask(q)["retrieval_context"]
    fabricated = ("You need a notarised birth certificate, a letter signed by your employer's CEO and proof of a minimum "
                  "monthly income of INR 5 lakh. Properties are approved without any legal check.")
    case = LLMTestCase(input=q, actual_output=fabricated, retrieval_context=context)
    default = FaithfulnessMetric(threshold=0.7, model=judge)
    default.measure(case)
    strict = FaithfulnessMetric(threshold=0.7, model=judge, penalize_ambiguous_claims=True)
    strict.measure(case)
    print(f"\ndefault faithfulness={default.score:.2f}  strict faithfulness={strict.score:.2f}")
    assert strict.score < 0.5, f"strict Faithfulness failed to catch fabrication: {strict.score} {strict.reason}"
    assert strict.score <= default.score


def test_control_contextual_precision_catches_wrong_context(api, judge, rag_ready):
    """Context retrieved for a DIFFERENT question (credit cards) given for a home-loan question -> low precision."""
    from deepeval.metrics import ContextualPrecisionMetric
    from deepeval.test_case import LLMTestCase
    wrong = api.ok_json(api.post("/api/rag/search", {"question": "credit card late payment fee and over-limit fee", "strategy": "hybrid"}))["retrieval_context"]
    case = next(c for c in golden() if c["id"] == "RAG-002")
    m = ContextualPrecisionMetric(threshold=0.5, model=judge)
    m.measure(LLMTestCase(input=case["question"], actual_output="-", expected_output=case["expected_answer"], retrieval_context=wrong))
    assert m.score < 0.5, f"Contextual precision did not flag irrelevant context: {m.score} {m.reason}"
