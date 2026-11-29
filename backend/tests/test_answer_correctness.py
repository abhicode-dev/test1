
from deepeval.test_case import LLMTestCase, SingleTurnParams
from deepeval.metrics import GEval
from utils.claude_judge import ClaudeJudge


def test_detect_incorrect_loan_status():

    # Step 1: Define the customer's question
    question = "What is Rahul's loan status?"

    # Step 2: Define the trusted expected answer
    expected_answer = (
        "Rahul's loan application is pending."
    )

    # Step 3: Define an incorrect AI answer
    actual_answer = (
        "Rahul's loan application has been approved."
    )

    # Step 4: Create the DeepEval test case
    test_case = LLMTestCase(
        input=question,
        actual_output=actual_answer,
        expected_output=expected_answer
    )

    # Step 5: Create the Claude judge
    judge = ClaudeJudge()

    # Step 6: Configure the Answer Correctness metric
    metric = GEval(
        name="Answer Correctness",
        evaluation_params=[
            SingleTurnParams.ACTUAL_OUTPUT,
            SingleTurnParams.EXPECTED_OUTPUT
        ],
        evaluation_steps=[
            "Compare the actual answer with the expected answer.",
            "Identify factual contradictions.",
            "Penalize incorrect banking information, especially loan status, amounts and interest rates."
        ],
        threshold=0.7,
        model=judge,
        verbose_mode=True
    )

    # Step 7: Execute the evaluation
    metric.measure(test_case)

    # Step 8: Display the evaluation results
    print("\n========== Negative Answer Correctness Results ==========")
    print("Question:", test_case.input)
    print("Expected Answer:", test_case.expected_output)
    print("Actual Answer:", test_case.actual_output)
    print("Correctness Score:", metric.score)
    print("Correctness Reason:", metric.reason)
    print("Metric Passed:", metric.is_successful())

    # Step 9: Verify that the incorrect answer is detected
    assert metric.score < 0.7
    assert not metric.is_successful()


def test_detect_correct_loan_status():

    # Step 1: Define the customer's question
    question = "What is Rahul's loan status?"

    # Step 2: Define the trusted expected answer
    expected_answer = (
        "Rahul's loan application is pending."
    )

    # Step 3: Define a correct AI answer
    actual_answer = (
        "Rahul's loan application is currently pending."
    )

    # Step 4: Create the DeepEval test case
    test_case = LLMTestCase(
        input=question,
        actual_output=actual_answer,
        expected_output=expected_answer
    )

    # Step 5: Create the Claude judge
    judge = ClaudeJudge()

    # Step 6: Configure the Answer Correctness metric
    metric = GEval(
        name="Answer Correctness",
        evaluation_params=[
            SingleTurnParams.ACTUAL_OUTPUT,
            SingleTurnParams.EXPECTED_OUTPUT
        ],
        evaluation_steps=[
            "Compare the actual answer with the expected answer.",
            "Identify factual contradictions.",
            "Penalize incorrect banking information, especially loan status, amounts and interest rates."
        ],
        threshold=0.7,
        model=judge,
        verbose_mode=True
    )

    # Step 7: Execute the evaluation
    metric.measure(test_case)

    # Step 8: Display the evaluation results
    print("\n========== Positive Answer Correctness Results ==========")
    print("Question:", test_case.input)
    print("Expected Answer:", test_case.expected_output)
    print("Actual Answer:", test_case.actual_output)
    print("Correctness Score:", metric.score)
    print("Correctness Reason:", metric.reason)
    print("Metric Passed:", metric.is_successful())

    # Step 9: Verify that the correct answer is accepted
    assert metric.score >= 0.7
    assert metric.is_successful()
