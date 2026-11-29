
import json
from pathlib import Path

from deepeval.test_case import LLMTestCase


def test_manual_judge_positive(banking_bot_client):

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

    # Step 3: Prepare banking context
    banking_context = """
    Customer name: Rahul
    Loan amount: ₹5,00,000
    Loan status: Pending.
    """

    # Step 4: First API call - Generate application answer
    application_response = banking_bot_client.messages.create(
        model="claude-sonnet-4-6",
        max_tokens=200,
        system="You are a banking assistant. Answer using only the supplied banking context.",
        messages=[
            {
                "role": "user",
                "content": f"""
                Banking context:
                {banking_context}

                Customer question:
                {question}
                """
            }
        ]
    )

    actual_answer = application_response.content[0].text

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

    # Step 7: Convert dictionary into JSON text
    judge_data = json.dumps(
        judge_input,
        ensure_ascii=False,
        indent=2
    )

    # Step 8: Create judge prompt
    judge_prompt = f"""
    You are a banking answer evaluator.

    Evaluate whether the actual answer correctly answers the question.

    Test data:
    {judge_data}

    Evaluation rules:
    1. Compare the meaning of the actual answer with the expected answer.
    2. Accept different wording if the banking information is correct.
    3. Check that the loan status is not missing or incorrect.
    4. Give a score between 0.0 and 1.0.
    5. Explain the reason for your score.

    Return ONLY valid JSON in this format:

    {{
        "score": 0.0,
        "reason": "Explain your evaluation"
    }}
    """

    # Step 9: Second API call - Claude acts as judge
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

    # Step 10: Capture judge response
    judge_result = judge_response.content[0].text

    print("\n========== APPLICATION ANSWER ==========")
    print(actual_answer)

    print("\n========== RAW JUDGE RESPONSE ==========")
    print(judge_result)

    # Step 11: Clean Markdown code fences
    cleaned_judge_result = (
        judge_result
        .replace("```json", "")
        .replace("```", "")
        .strip()
    )

    # Step 12: Parse JSON response
    evaluation = json.loads(cleaned_judge_result)

    # Step 13: Extract score and reason
    judge_score = float(evaluation["score"])
    judge_reason = evaluation["reason"]

    # Step 14: Validate score range
    assert 0.0 <= judge_score <= 1.0

    print("\n========== FINAL EVALUATION ==========")
    print("Test ID:", golden_record["test_id"])
    print("Expected Answer:", expected_answer)
    print("Actual Answer:", actual_answer)
    print("Score:", judge_score)
    print("Reason:", judge_reason)

    # Step 15: Validate positive scenario
    assert judge_score >= 0.7
