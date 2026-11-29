
import json
from pathlib import Path

from deepeval.test_case import LLMTestCase


def test_manual_judge_all_golden_records(banking_bot_client):

    # Step 1: Read the Golden Dataset
    dataset_path = (
        Path(__file__).parent.parent
        / "test_data"
        / "golden_dataset.json"
    )

    with open(dataset_path, "r", encoding="utf-8") as file:
        golden_dataset = json.load(file)

    # Step 2: Prepare banking context for each test case
    banking_contexts = {
        "TC001": "Customer: Rahul. Loan status: Pending.",
        "TC002": "Customer: Rahul. Loan amount: ₹5,00,000.",
        "TC003": "Customer: Rahul. Loan interest rate: 10%.",
        "TC004": "Customer: Priya. Loan status: Approved.",
        "TC005": "Customer: Priya. Approved loan amount: ₹8,00,000."
    }

    # Step 3: Create a list to store all evaluation results
    evaluation_results = []

    # Step 4: Loop through every Golden Dataset record
    for golden_record in golden_dataset:

        test_id = golden_record["test_id"]
        question = golden_record["input"]
        expected_answer = golden_record["expected_output"]

        banking_context = banking_contexts[test_id]

        print(f"\n========== PROCESSING {test_id} ==========")

        # Step 5: First API call - Generate application answer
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

        # Step 6: Store question, actual answer and expected answer
        test_case = LLMTestCase(
            input=question,
            actual_output=actual_answer,
            expected_output=expected_answer
        )

        # Step 7: Prepare data for the judge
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

        # Step 8: Prepare the judge prompt
        judge_prompt = f"""
        You are a banking answer evaluator.

        Evaluate whether the actual answer correctly answers the question.

        Test data:
        {judge_data}

        Evaluation rules:
        1. Compare the meaning of the actual answer with the expected answer.
        2. Accept different wording if the banking information is correct.
        3. Penalize missing or incorrect banking information.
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

        judge_result = judge_response.content[0].text

        # Step 10: Clean and parse the judge response
        cleaned_judge_result = (
            judge_result
            .replace("```json", "")
            .replace("```", "")
            .strip()
        )

        evaluation = json.loads(cleaned_judge_result)

        judge_score = float(evaluation["score"])
        judge_reason = evaluation["reason"]

        # Step 11: Validate the score and determine the result
        assert 0.0 <= judge_score <= 1.0

        test_status = (
            "PASS" if judge_score >= 0.7 else "FAIL"
        )

        # Step 12: Store this test case's result
        evaluation_results.append({
            "test_id": test_id,
            "question": question,
            "actual_answer": actual_answer,
            "score": judge_score,
            "reason": judge_reason,
            "status": test_status
        })

        print("Question:", question)
        print("Expected Answer:", expected_answer)
        print("Actual Answer:", actual_answer)
        print("Judge Score:", judge_score)
        print("Judge Reason:", judge_reason)
        print("Test Status:", test_status)

    # Step 13: Print the consolidated report
    print("\n========== FINAL EVALUATION REPORT ==========")

    for result in evaluation_results:
        print(
            result["test_id"],
            "| Score:", result["score"],
            "| Status:", result["status"]
        )

    passed_count = sum(
        1 for result in evaluation_results
        if result["status"] == "PASS"
    )

    failed_count = len(evaluation_results) - passed_count

    print("\nTotal Test Cases:", len(evaluation_results))
    print("Passed:", passed_count)
    print("Failed:", failed_count)

    # Step 14: Fail the pytest test if any case scored below threshold
    assert failed_count == 0, (
        f"{failed_count} Golden Dataset test case(s) failed evaluation."
    )
