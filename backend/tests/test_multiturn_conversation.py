
def test_banking_bot_remembers_previous_conversation(banking_bot_client):

    # Step 1: Define the system instructions
    system_prompt = """
    You are a banking assistant.
    Use the conversation history to answer customer questions.
    Do not invent or change banking information.
    """

    # Step 2: Customer's first message
    first_message = """
    My name is Rahul.
    My loan amount is ₹5,00,000.
    My loan status is Pending.
    """

    # Step 3: Create the conversation history
    conversation = [
        {
            "role": "user",
            "content": first_message
        }
    ]

    # Step 4: First API call - Send the first message
    first_response = banking_bot_client.messages.create(
        model="claude-sonnet-4-6",
        max_tokens=200,
        system=system_prompt,
        messages=conversation
    )

    first_answer = first_response.content[0].text

    # Step 5: Add the assistant's first response to conversation history
    conversation.append(
        {
            "role": "assistant",
            "content": first_answer
        }
    )

    # Step 6: Customer's follow-up question
    second_message = "What is my loan status and loan amount?"

    conversation.append(
        {
            "role": "user",
            "content": second_message
        }
    )

    # Step 7: Second API call - Send the complete conversation history
    second_response = banking_bot_client.messages.create(
        model="claude-sonnet-4-6",
        max_tokens=200,
        system=system_prompt,
        messages=conversation
    )

    actual_answer = second_response.content[0].text

    # Step 8: Print the conversation and final answer
    print("\n========== MULTI-TURN CONVERSATION TEST ==========")
    print("Customer First Message:", first_message)
    print("Assistant First Answer:", first_answer)
    print("Customer Follow-up:", second_message)
    print("Assistant Follow-up Answer:", actual_answer)

    # Step 9: Verify that the assistant remembered the loan status
    assert "pending" in actual_answer.lower(), (
        "Assistant forgot or incorrectly reported the loan status."
    )

    # Step 10: Verify that the assistant remembered the loan amount
    assert "5,00,000" in actual_answer, (
        "Assistant forgot or incorrectly reported the loan amount."
    )
