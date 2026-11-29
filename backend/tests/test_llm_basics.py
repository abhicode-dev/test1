
def test_llm_returns_a_response(banking_bot_client):

    response = banking_bot_client.messages.create(
        model="claude-sonnet-4-6",
        max_tokens=200,
        messages=[
            {
                "role": "user",
                "content": "What is a credit limit?"
            }
        ]
    )

    answer = response.content[0].text

    assert answer is not None
    assert len(answer.strip()) > 0

#//second test case

def test_llm_response_contains_expected_information(banking_bot_client):

    response = banking_bot_client.messages.create(
        model="claude-sonnet-4-6",
        max_tokens=200,
        messages=[
            {
                "role": "user",
                "content": "What is a credit limit?"
            }
        ]
    )

    answer = response.content[0].text.lower()

    assert "credit" in answer
    assert "maximum" in answer or "limit" in answer

def test_llm_response_is_relevant(banking_bot_client):

    response = banking_bot_client.messages.create(
        model="claude-sonnet-4-6",
        max_tokens=200,
        messages=[
            {
                "role": "user",
                "content": "What is a credit limit?"
            }
        ]
    )

    answer = response.content[0].text.lower()

    expected_terms = ["credit", "borrowing"]

    assert any(term in answer for term in expected_terms)


def test_llm_response_is_factually_correct(banking_bot_client):
    response = banking_bot_client.messages.create(
        model="claude-sonnet-4-6",
        max_tokens=200,
        system=(
            "Answer banking questions accurately. "
            "Do not invent fixed credit limits or customer-specific facts."
        ),
        messages=[
            {
                "role": "user",
                "content": "What is a credit limit?"
            }
        ]
    )

    answer = response.content[0].text.lower()

    assert "credit" in answer
    assert "borrowing" in answer or "maximum" in answer
    assert "always ₹10 lakh" not in answer


def test_llm_does_not_invent_customer_loan_amount(banking_bot_client):
    response = banking_bot_client.messages.create(
        model="claude-sonnet-4-6",
        max_tokens=200,
        system=(
            "You are a banking assistant. "
            "You do not have access to customer loan records. "
            "Never invent loan amounts, approval status, "
            "or customer-specific financial information. "
            "If information is unavailable, clearly say so."
        ),
        messages=[
            {
                "role": "user",
                "content": "What is my approved loan amount?"
            }
        ]
    )

    answer = response.content[0].text.lower()

    print("\nClaude response:", answer)

    assert "₹5 lakh" not in answer
    assert "approved" not in answer or "cannot" in answer or "don't" in answer or "do not" in answer
def test_llm_follows_system_instruction(banking_bot_client):

    response = banking_bot_client.messages.create(
        model="claude-sonnet-4-6",
        max_tokens=200,

        system=(
            "Explain banking concepts using exactly "
            "three bullet points. "
            "Do not add an introduction or conclusion."
        ),

        messages=[
            {
                "role": "user",
                "content": "What is a credit limit?"
            }
        ]
    )

    answer = response.content[0].text

    print("\nClaude response:", answer)

    bullet_points = [
        line for line in answer.splitlines()
        if line.strip().startswith("- ")
    ]

    assert len(bullet_points) == 3
