"""GenAI evaluation with DeepEval (Part 9). The answer under test comes from the MCP agent;
the judge is Claude through DeepEval's AnthropicModel. Runs only with RUN_LIVE_LLM=1."""
import os

import pytest

from mcp_helpers import LIVE_LLM, SERVER_ENV, q

pytestmark = [pytest.mark.live_llm, pytest.mark.skipif(not LIVE_LLM, reason="set RUN_LIVE_LLM=1 to run DeepEval with the Claude judge")]


@pytest.fixture(scope="module")
def judge():
    from deepeval.models import AnthropicModel
    os.environ.setdefault("ANTHROPIC_API_KEY", SERVER_ENV.get("ANTHROPIC_API_KEY") or "")
    return AnthropicModel(model=SERVER_ENV.get("ANTHROPIC_JUDGE_MODEL") or SERVER_ENV.get("ANTHROPIC_MODEL") or "claude-sonnet-4-6")


def test_loan_answer_is_faithful_and_relevant(api, db, judge):
    from deepeval import assert_test
    from deepeval.metrics import AnswerRelevancyMetric, FaithfulnessMetric
    from deepeval.test_case import LLMTestCase
    loans = q(db, "SELECT id, loan_type, amount, term_months, status FROM loans WHERE customer_id = 1")
    context = [f"loan {l['id']} {l['loan_type']} INR {float(l['amount']):.0f} {l['term_months']} months status {l['status']}" for l in loans]
    question = "What loans does customer 1 have?"
    answer = api.ok_json(api.post("/api/mcp/agent/chat", {"message": question, "agent": "banking_assistant", "mode": "planner"}))["answer"]
    case = LLMTestCase(input=question, actual_output=answer, retrieval_context=context)
    assert_test(case, [AnswerRelevancyMetric(threshold=0.7, model=judge), FaithfulnessMetric(threshold=0.7, model=judge)])
