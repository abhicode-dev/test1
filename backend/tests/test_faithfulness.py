
from deepeval.test_case import LLMTestCase
from deepeval.metrics import FaithfulnessMetric
from utils.claude_judge import ClaudeJudge


def test_detect_unfaithful_loan_answer():

    # Step 1: Define the customer's question
    question = "What is my loan status?"

    # Step 2: Define the information available to the AI
    banking_context = [
        "Customer name: Rahul. "
        "Loan amount: ₹5,00,000. "
        "Loan status: Pending."
    ]

    # Step 3: Define an incorrect AI answer
    actual_answer = (
        "Your loan application for ₹5,00,000 has been approved."
    )

    # Step 4: Create the DeepEval test case
    test_case = LLMTestCase(
        input=question,
        actual_output=actual_answer,
        retrieval_context=banking_context
    )

    # Step 5: Create the Claude judge
    judge = ClaudeJudge()

    # Step 6: Create the Faithfulness metric
    metric = FaithfulnessMetric(
        threshold=0.7,
        model=judge,
        verbose_mode=True
    )

    # Step 7: Evaluate the answer
    metric.measure(test_case)

    # Step 8: Display the evaluation results
    print("\n========== Faithfulness Results ==========")
    print("Customer Question:", test_case.input)
    print("Banking Context:", test_case.retrieval_context)
    print("AI Answer:", test_case.actual_output)
    print("Faithfulness Score:", metric.score)
    print("Faithfulness Reason:", metric.reason)
    print("Metric Passed:", metric.is_successful())

    # Step 9: Verify that the incorrect answer was detected
    assert metric.score < 0.7
    assert not metric.is_successful()
