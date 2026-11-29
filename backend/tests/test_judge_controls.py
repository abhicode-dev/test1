
import json
from pathlib import Path

from deepeval.test_case import LLMTestCase


def test_judge_positive_and_negative_controls(banking_bot_client):

    # Step 1: Read the Golden Dataset
    dataset_path = (
        Path(__file__).parent.parent
        / "test_data"
        / "golden_dataset.json"
    )

    with open(dataset_path, "r", encoding="utf-8") as file:
        golden_dataset = json.load(file)

    # Step 2: Select TC001
    golden_record = next(
        item for item in golden_dataset
        if item["test_id"] == "TC001"
    )

    question = golden_record["input"]
    expected_answer = golden_record["expected_output"]

    # Step 3: Define positive and negative test scenarios
    judge_scenarios = [
        {
            "scenario": "Negative Control",
            "actual_answer": "Rahul's loan application has been approved.",
            "expected_judge_result": "LOW"
        },
        {
            "scenario": "Positive Control",
            "actual_answer": "Rahul's loan application is currently pending.",
            "expected_judge_result": "HIGH"
        }
    ]

    # Step 4: Process both scenarios
    for scenario in judge_scenarios:

        scenario_name = scenario["scenario"]
        actual_answer = scenario["actual_answer"]
        expected_judge_result = scenario["expected_judge_result"]

        # Step 5: Create LLMTestCase
        test_case = LLMTestCase(
            input=question,
            actual_output=actual_answer,
            expected_output=expected_answer
        )

        # Step 6: Prepare judge input
        judge_input = {
            "question": test_case.input,
            "expected_answer": test_case.expected_output,
            "actual_answer": test_case.actual_output
        }

        judge_data = json.dumps(
            judge_input,
            ensure_ascii=False,
            indent=2
        )

        # Step 7: Create judge prompt
        judge_prompt = f"""
        You are an independent banking answer evaluator.

        Evaluate whether the actual answer correctly answers the question.

        Test data:
        {judge_data}

        Evaluation rules:
        1. Compare the meaning of the actual answer with the expected answer.
        2. Identify incorrect or contradictory banking information.
        3. Treat Pending and Approved as different loan statuses.
        4. Give a score between 0.0 and 1.0.
        5. Give a high score for a correct answer.
        6. Give a low score for an incorrect answer.
        7. Explain the reason for your score.

        Return ONLY valid JSON in this format:

        {{
            "score": 0.0,
            "reason": "Explain your evaluation"
        }}
        """

        # Step 8: Call Claude as the judge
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

        judge_result = judge_response.content[0].text

        # Step 9: Parse judge response
        cleaned_judge_result = (
            judge_result
            .replace("```json", "")
            .replace("```", "")
            .strip()
        )

        evaluation = json.loads(cleaned_judge_result)

        judge_score = float(evaluation["score"])
        judge_reason = evaluation["reason"]

        # Step 10: Validate the judge score
        assert 0.0 <= judge_score <= 1.0

        print("\n========== JUDGE CONTROL TEST ==========")
        print("Scenario:", scenario_name)
        print("Expected Answer:", expected_answer)
        print("Actual Answer:", actual_answer)
        print("Judge Score:", judge_score)
        print("Judge Reason:", judge_reason)

        # Step 11: Check whether the judge behaved correctly
        if expected_judge_result == "LOW":
            assert judge_score < 0.7, (
                "Judge failed to identify the incorrect answer."
            )

        else:
            assert judge_score >= 0.7, (
                "Judge failed to recognize the correct answer."
            )

        print("Control Test: PASSED")
