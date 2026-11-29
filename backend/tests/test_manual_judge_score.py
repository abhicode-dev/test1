
import json
from pathlib import Path

from deepeval.test_case import LLMTestCase


def test_manual_judge_score(banking_bot_client):

    # Step 1: Read Golden Dataset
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

    # Step 3: First API call - Generate application answer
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

    actual_answer = application_response.content[0].text

    # Step 4: Create LLMTestCase
    test_case = LLMTestCase(
        input=question,
        actual_output=actual_answer,
        expected_output=expected_answer
    )

    # Step 5: Prepare judge input
    judge_input = {
        "question": test_case.input,
        "expected_answer": test_case.expected_output,
        "actual_answer": test_case.actual_output
    }

    # Step 6: Convert dictionary into JSON string
    judge_data = json.dumps(
        judge_input,
        ensure_ascii=False,
        indent=2
    )

    # Step 7: Create judge prompt
    judge_prompt = f"""
    You are a banking answer evaluator.

    Evaluate the actual answer against the expected answer.

    Test data:
    {judge_data}

    Evaluation rules:
    1. Compare the actual answer with the expected answer.
    2. Check for missing or incorrect banking information.
    3. Give a score between 0.0 and 1.0.
    4. Explain the reason for your score.

    Return ONLY valid JSON in this format:

    {{
        "score": 0.0,
        "reason": "Explain your evaluation"
    }}
    """

    # Step 8: Second API call - Claude acts as judge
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

    # Step 9: Capture judge response
    judge_result = judge_response.content[0].text

    print("\n========== APPLICATION ANSWER ==========")
    print(actual_answer)

    print("\n========== RAW JUDGE RESPONSE ==========")
    print(judge_result)

    # Step 10: Convert JSON string into Python dictionary
    # evaluation = json.loads(judge_result)
    # Step 10: Remove Markdown code fences if Claude returns them
    cleaned_judge_result = (
        judge_result
        .replace("```json", "")
        .replace("```", "")
        .strip()
    )

    # Step 11: Convert JSON string into Python dictionary
    evaluation = json.loads(cleaned_judge_result)

    # Step 11: Extract score and reason
    judge_score = float(evaluation["score"])
    judge_reason = evaluation["reason"]

    # Step 12: Validate score
    assert 0.0 <= judge_score <= 1.0

    print("\n========== FINAL EVALUATION ==========")
    print("Test ID:", golden_record["test_id"])
    print("Score:", judge_score)
    print("Reason:", judge_reason)

    # Step 13: Validate negative scenario
    assert judge_score < 0.7
