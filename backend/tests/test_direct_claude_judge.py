#
# from anthropic import Anthropic
#
#
# def test_banking_answer_with_direct_judge():
#
#     # STEP 1: Create Anthropic client
#     client = Anthropic()
#
#     # STEP 2: Ask Claude to generate the banking answer
#     question = "What is Rahul's loan status?"
#
#     application_response = client.messages.create(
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
#     # STEP 3: Extract the actual answer
#     actual_answer = application_response.content[0].text
#
#     print("\n========== APPLICATION AI ANSWER ==========")
#     print(actual_answer)
#
#     # STEP 4: Prepare expected answer
#     expected_answer = "Rahul's loan application is pending."
#
#     # STEP 5: Create evaluation prompt for Claude
#     judge_prompt = f"""
#     You are a banking answer evaluator.
#
#     Question:
#     {question}
#
#     Expected Answer:
#     {expected_answer}
#
#     Actual Answer:
#     {actual_answer}
#
#     Evaluate whether the actual answer matches the expected answer.
#
#     Give a score between 0 and 1.
#     Explain your reason.
#     """
#
#     # STEP 6: Make the second Claude API call (Judge)
#     judge_response = client.messages.create(
#         model="claude-sonnet-4-6",
#         max_tokens=500,
#         messages=[
#             {
#                 "role": "user",
#                 "content": judge_prompt
#             }
#         ]
#     )
#
#     # STEP 7: Extract judge's evaluation
#     judge_result = judge_response.content[0].text
#
#     print("\n========== JUDGE EVALUATION ==========")
#     print(judge_result)
#
#     # STEP 8: Basic test assertion
#     assert actual_answer.strip() != ""
#     assert judge_result.strip() != ""



from anthropic import Anthropic
from deepeval.test_case import LLMTestCase


def test_banking_answer_with_llm_test_case():

    # STEP 1: Create Anthropic client
    client = Anthropic()

    # STEP 2: Ask Claude to generate the application answer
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

    # STEP 3: Prepare expected answer
    expected_answer = "Rahul's loan application is pending."

    # STEP 4: Create DeepEval test case
    test_case = LLMTestCase(
        input=question,
        actual_output=actual_answer,
        expected_output=expected_answer
    )

    print("\n========== TEST CASE ==========")
    print("Question:", test_case.input)
    print("Expected:", test_case.expected_output)
    print("Actual:", test_case.actual_output)

    # STEP 5: Prepare judge prompt using test case values
    judge_prompt = f"""
    You are a banking answer evaluator.

    Question:
    {test_case.input}

    Expected Answer:
    {test_case.expected_output}

    Actual Answer:
    {test_case.actual_output}

    Compare the actual answer with the expected answer.
    Identify factual contradictions.
    Give a correctness score between 0 and 1.
    Explain your reason.
    """

    # STEP 6: Call Claude directly as the judge
    judge_response = client.messages.create(
        model="claude-sonnet-4-6",
        max_tokens=500,
        messages=[
            {
                "role": "user",
                "content": judge_prompt
            }
        ]
    )

    # STEP 7: Extract judge response
    judge_result = judge_response.content[0].text

    print("\n========== JUDGE RESULT ==========")
    print(judge_result)

    # STEP 8: Basic assertions
    assert test_case.actual_output.strip() != ""
    assert judge_result.strip() != ""
