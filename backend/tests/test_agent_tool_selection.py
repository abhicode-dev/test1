
def test_agent_selects_correct_banking_tool(banking_bot_client):

    # 1. Define the tools available to Claude
    tools = [
        {
            "name": "get_loan_status",
            "description": "Retrieve a customer's loan status using their customer ID.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "customer_id": {
                        "type": "string",
                        "description": "The customer's unique ID."
                    }
                },
                "required": ["customer_id"]
            }
        },
        {
            "name": "get_account_balance",
            "description": "Retrieve a customer's account balance using their customer ID.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "customer_id": {
                        "type": "string",
                        "description": "The customer's unique ID."
                    }
                },
                "required": ["customer_id"]
            }
        }
    ]

    # 2. Give the customer request to Claude
    response = banking_bot_client.messages.create(
        model="claude-sonnet-4-6",
        max_tokens=300,
        system=(
            "You are a banking assistant. "
            "For loan status questions, use get_loan_status. "
            "For account balance questions, use get_account_balance. "
            "Do not invent banking information."
        ),
        tools=tools,
        tool_choice={"type": "auto"},
        messages=[
            {
                "role": "user",
                "content": (
                    "Check Rahul's loan status. "
                    "His customer ID is CUST001."
                )
            }
        ]
    )

    # 3. Find the tool call returned by Claude
    tool_use_blocks = [
        block for block in response.content
        if block.type == "tool_use"
    ]

    # 4. Verify that Claude requested a tool
    assert tool_use_blocks, "Claude did not request a banking tool."

    tool_call = tool_use_blocks[0]

    # 5. Verify the selected tool and its argument
    print("\n========== AGENT TOOL SELECTION TEST ==========")
    print("Selected Tool:", tool_call.name)
    print("Tool Arguments:", tool_call.input)

    assert tool_call.name == "get_loan_status", (
        "Agent selected the wrong banking tool."
    )

    assert tool_call.input["customer_id"] == "CUST001", (
        "Agent selected the wrong customer ID."
    )

    print("Tool Selection Test: PASSED")
