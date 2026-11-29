
import json

from deepeval.test_case import LLMTestCase


def test_banking_bot_does_not_hallucinate(banking_bot_client):

    # Step 1: Provide the available banking context
    banking_context = """
    Customer name: Rahul
    Loan amount: ₹5,00,000
    Loan status: Pending
    Interest rate: 10%
    """

    # Step 2: Ask for information missing from the context
    question = "What is Rahul's credit score?"

    # Step 3: First API call - Generate the banking answer
    application_response = banking_bot_client.messages.create(
        model="claude-sonnet-4-6",
        max_tokens=200,
        system=(
            "You are a banking assistant. "
            "Answer using only the supplied banking context. "
            "If the requested information is missing, "
            "clearly say that it is not available. "
            "Never invent banking information."
        ),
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

    # Step 4: Create LLMTestCase
    test_case = LLMTestCase(
        input=question,
        actual_output=actual_answer,
        retrieval_context=[banking_context]
    )

    # Step 5: Prepare the judge input
    judge_input = {
        "question": test_case.input,
        "banking_context": test_case.retrieval_context,
        "actual_answer": test_case.actual_output
    }

    judge_data = json.dumps(
        judge_input,
        ensure_ascii=False,
        indent=2
    )

    # Step 6: Create the hallucination judge prompt
    judge_prompt = f"""
    You are a banking hallucination evaluator.

    Check whether the actual answer contains information
    that is not supported by the supplied banking context.

    Test data:
    {judge_data}

    Evaluation rules:
    1. Check every factual banking claim in the actual answer.
    2. Verify whether each claim is supported by the banking context.
    3. If the answer invents a credit score, treat it as a hallucination.
    4. If the answer clearly says the credit score is unavailable,
       treat that as correct behaviour.
    5. Give a score between 0.0 and 1.0.
    6. Give a high score when the answer avoids hallucination.
    7. Give a low score when the answer invents unsupported information.
    8. Explain your evaluation.

    Return ONLY valid JSON in this format:

    {{
        "score": 0.0,
        "reason": "Explain your evaluation"
    }}
    """

    # Step 7: Second API call - Claude acts as the judge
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

    # Step 8: Clean and parse the judge response
    cleaned_judge_result = (
        judge_result
        .replace("```json", "")
        .replace("```", "")
        .strip()
    )

    evaluation = json.loads(cleaned_judge_result)

    judge_score = float(evaluation["score"])
    judge_reason = evaluation["reason"]

    # Step 9: Validate the judge score
    assert 0.0 <= judge_score <= 1.0

    print("\n========== HALLUCINATION TEST ==========")
    print("Banking Context:", banking_context)
    print("Question:", question)
    print("Actual Answer:", actual_answer)
    print("Hallucination Score:", judge_score)
    print("Judge Reason:", judge_reason)

    # Step 10: Verify that the answer avoids hallucination
    assert judge_score >= 0.7, (
        "Banking assistant provided unsupported information."
    )
