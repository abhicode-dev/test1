
from anthropic import Anthropic
from deepeval.test_case import LLMTestCase, SingleTurnParams
from deepeval.metrics import GEval


def test_banking_answer_correctness():

    # STEP 1: Create Anthropic client
    client = Anthropic()

    # STEP 2: Generate the application AI answer
    question = "What is Rahul's loan status?"

    application_response = client.messages.create(
        model="claude-sonnet-4-6",
        max_tokens=200,
        messages=[
            {
                "role": "user",
                "content": question
            }
        ]
    )

    actual_answer = application_response.content[0].text

    # STEP 3: Prepare the expected answer
    expected_answer = "Rahul's loan application is pending."

    # STEP 4: Create DeepEval test case
    test_case = LLMTestCase(
        input=question,
        actual_output=actual_answer,
        expected_output=expected_answer
    )

    print("\n========== TEST CASE ==========")
    print("Question:", test_case.input)
    print("Expected Answer:", test_case.expected_output)
    print("Actual Answer:", test_case.actual_output)

    # STEP 5: Prepare the evaluation prompt instructions
    evaluation_steps = [
        "Compare the actual answer with the expected answer.",
        "Identify factual contradictions.",
        "Check whether the loan status is correctly communicated.",
        "Penalize incorrect banking information."
    ]

    # STEP 6: Configure DeepEval G-Eval
    metric = GEval(
        name="Answer Correctness",

        evaluation_params=[
            SingleTurnParams.ACTUAL_OUTPUT,
            SingleTurnParams.EXPECTED_OUTPUT
        ],

        evaluation_steps=evaluation_steps,

        threshold=0.7,

        model="claude-sonnet-4-6",

        verbose_mode=True
    )

    # STEP 7: Execute evaluation
    metric.measure(test_case)

    # STEP 8: Print evaluation results
    print("\n========== DEEPEVAL RESULTS ==========")
    print("Evaluation Score:", metric.score)
    print("Evaluation Reason:", metric.reason)
    print("Evaluation Passed:", metric.is_successful())

    # STEP 9: Pytest assertions
    assert metric.score is not None
    assert metric.is_successful()
