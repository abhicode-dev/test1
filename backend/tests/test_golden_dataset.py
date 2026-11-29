# import json
# from pathlib import Path
#
#
# def test_read_golden_dataset():
#
#     dataset_path = Path(__file__).parent.parent / "test_data" / "golden_dataset.json"
#
#     with open(dataset_path, "r", encoding="utf-8") as file:
#         golden_dataset = json.load(file)
#
#     print("\n========== GOLDEN DATASET ==========")
#
#     for test_case in golden_dataset:
#         print("Test ID:", test_case["test_id"])
#         print("Question:", test_case["input"])
#         print("Expected Answer:", test_case["expected_output"])
#         print("-----------------------------------")
#
#     assert len(golden_dataset) == 5


# import json
# from pathlib import Path
#
# from deepeval.metrics import GEval
# from deepeval.test_case import LLMTestCase, SingleTurnParams
# from deepeval.models import DeepEvalBaseLLM
#
#
# def test_send_golden_question_to_claude(banking_bot_client):
#
#     # Step 1: Read Golden Dataset
#     dataset_path = (
#         Path(__file__).parent.parent
#         / "test_data"
#         / "golden_dataset.json"
#     )
#
#     with open(dataset_path, "r", encoding="utf-8") as file:
#         golden_dataset = json.load(file)
#
#     # Step 2: Select TC001
#     golden_record = next(
#         item for item in golden_dataset
#         if item["test_id"] == "TC001"
#     )
#
#     question = golden_record["input"]
#     expected_answer = golden_record["expected_output"]
#
#     # Step 3: Generate answer using Claude
#     response = banking_bot_client.messages.create(
#         model="claude-sonnet-4-6",
#         max_tokens=200,
#         messages=[
#             {
#                 "role": "user",
#                 "content": question
#             }
#         ]
#     )
#
#     actual_answer = response.content[0].text
#
#     # Step 4: Create DeepEval test case
#     test_case = LLMTestCase(
#         input=question,
#         actual_output=actual_answer,
#         expected_output=expected_answer
#     )
#
#     # Step 5: Configure Claude as the judge directly
#     class ClaudeJudge(DeepEvalBaseLLM):
#
#         def __init__(self):
#             self.client = banking_bot_client
#
#         def load_model(self):
#             return self.client
#
#         def generate(self, prompt: str) -> str:
#             response = self.client.messages.create(
#                 model="claude-sonnet-4-6",
#                 max_tokens=1024,
#                 messages=[
#                     {
#                         "role": "user",
#                         "content": prompt
#                     }
#                 ]
#             )
#             return response.content[0].text
#
#         async def a_generate(self, prompt: str) -> str:
#             return self.generate(prompt)
#
#         def get_model_name(self) -> str:
#             return "Claude Sonnet 4.6"
#
#     # Step 6: Create judge object
#     judge = ClaudeJudge()
#
#     # Step 7: Configure Answer Correctness
#     metric = GEval(
#         name="Answer Correctness",
#         evaluation_params=[
#             SingleTurnParams.ACTUAL_OUTPUT,
#             SingleTurnParams.EXPECTED_OUTPUT
#         ],
#         evaluation_steps=[
#             "Compare the actual answer with the expected answer.",
#             "Check whether the actual answer provides the requested banking information.",
#             "Penalize missing or incorrect banking information, especially loan status, amounts and interest rates."
#         ],
#         threshold=0.7,
#         model=judge,
#         verbose_mode=True
#     )
#
#     # Step 8: Execute evaluation
#     metric.measure(test_case)
#
#     # Step 9: Display results
#     print("\n========== GOLDEN DATASET TEST ==========")
#     print("Test ID:", golden_record["test_id"])
#     print("Input:", question)
#     print("Expected Answer:", expected_answer)
#     print("Actual Answer:", actual_answer)
#
#     print("\n========== EVALUATION RESULTS ==========")
#     print("Score:", metric.score)
#     print("Reason:", metric.reason)
#     print("Metric Passed:", metric.is_successful())
#
#     assert metric.score is not None
#     assert not metric.is_successful()



import json
from pathlib import Path

from deepeval.test_case import LLMTestCase


def test_send_golden_question_to_claude(banking_bot_client):

    # Step 1: Locate the Golden Dataset
    dataset_path = (
        Path(__file__).parent.parent
        / "test_data"
        / "golden_dataset.json"
    )

    # Step 2: Read the Golden Dataset
    with open(dataset_path, "r", encoding="utf-8") as file:
        golden_dataset = json.load(file)

    # Step 3: Select TC001
    golden_record = next(
        item for item in golden_dataset
        if item["test_id"] == "TC001"
    )

    question = golden_record["input"]
    expected_answer = golden_record["expected_output"]

    # Step 4: First API call - Generate answer using Claude
    application_response = banking_bot_client.messages.create(
        model="claude-sonnet-4-6",
        max_tokens=200,
        messages=[
            {
                "role": "user",
                "content": question
            }
        ]
    )

    # Capture Claude's generated answer
    actual_answer = application_response.content[0].text

    # Step 5: Create DeepEval test case
    test_case = LLMTestCase(
        input=question,
        actual_output=actual_answer,
        expected_output=expected_answer
    )

    # Step 6: Create the judge prompt
    judge_prompt = f"""
    You are a banking answer evaluator.

    Compare the actual answer with the expected answer.

    Question: {test_case.input}

    Expected Answer: {test_case.expected_output}

    Actual Answer: {test_case.actual_output}

    Evaluation rules:
    1. Check whether the actual answer matches the expected answer.
    2. Identify missing or incorrect banking information.
    3. Give a score between 0 and 1.
    4. Give a reason for your score.

    Return your evaluation in this format:

    Score: <score>
    Reason: <reason>
    """

    # Step 7: Second API call - Claude acts as judge
    judge_response = banking_bot_client.messages.create(
        model="claude-sonnet-4-6",
        max_tokens=500,
        messages=[
            {
                "role": "user",
                "content": judge_prompt
            }
        ]
    )

    # Step 8: Capture judge's evaluation
    judge_result = judge_response.content[0].text

    # Step 9: Display all results
    print("\n========== GOLDEN DATASET TEST ==========")
    print("Test ID:", golden_record["test_id"])
    print("Question:", test_case.input)
    print("Expected Answer:", test_case.expected_output)
    print("Actual Answer:", test_case.actual_output)

    print("\n========== JUDGE RESULTS ==========")
    print(judge_result)

    # Step 10: Basic assertion
    assert judge_result.strip() != ""
