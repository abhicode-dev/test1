
from deepeval.test_case import LLMTestCase
from deepeval.metrics import AnswerRelevancyMetric
from utils.claude_judge import ClaudeJudge


def test_create_deepeval_test_case(banking_bot_client):

    # Step 1: Define the user's question
    question = "What is a credit limit?"

    # Step 2: Send the question to Claude
    response = banking_bot_client.messages.create(
        model="claude-sonnet-4-6",
        max_tokens=200,
        messages=[
            {
                "role": "user",
                "content": question
            }
        ]
    )

    # Step 3: Extract Claude's actual response
    actual_answer = response.content[0].text

    # Step 4: Create a DeepEval test case
    test_case = LLMTestCase(
        input=question,
        actual_output=actual_answer,
        expected_output=(
            "A credit limit is the maximum permitted "
            "borrowing amount on a credit account."
        )
    )

    # Step 5: Create the Claude judge
    judge = ClaudeJudge()

    # Step 6: Create the evaluation metric
    metric = AnswerRelevancyMetric(
        threshold=0.7,
        model=judge,
        verbose_mode=True
    )

    # Step 7: Evaluate the test case
    metric.measure(test_case)

    # Step 8: Display evaluation results
    print("\n========== DeepEval Results ==========")
    print("Question:", test_case.input)
    print("Actual Answer:", test_case.actual_output)
    print("Evaluation Score:", metric.score)
    print("Evaluation Reason:", metric.reason)
    print("Evaluation Passed:", metric.is_successful())

    # Step 9: Validate the evaluation
    assert metric.score is not None
    assert metric.is_successful()
