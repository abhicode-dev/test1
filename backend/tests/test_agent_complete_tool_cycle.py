
import json


def test_agent_complete_tool_cycle(banking_bot_client):

    # PART 1: Simulated banking function
    def get_loan_status(customer_id):

        banking_records = {
            "CUST001": {
                "customer_name": "Rahul",
                "loan_status": "Pending"
            },
            "CUST002": {
                "customer_name": "Priya",
                "loan_status": "Approved"
            }
        }

        return banking_records.get(customer_id)

    # PART 2: Define tools available to Claude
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

    # PART 3: Start the conversation
    messages = [
        {
            "role": "user",
            "content": "Check Rahul's loan status. His customer ID is CUST001."
        }
    ]

    # PART 4: First API call - Claude selects a tool
    first_response = banking_bot_client.messages.create(
        model="claude-sonnet-4-6",
        max_tokens=300,
        system="You are a banking assistant. Use the appropriate banking tool to answer the customer's request.",
        tools=tools,
        tool_choice={"type": "auto"},
        messages=messages
    )

    # PART 5: Find Claude's tool request
    tool_use_blocks = [
        block for block in first_response.content
        if block.type == "tool_use"
    ]

    assert tool_use_blocks, "Claude did not request a tool."

    tool_call = tool_use_blocks[0]

    print("\n========== AGENT TOOL CYCLE ==========")
    print("Selected Tool:", tool_call.name)
    print("Tool Arguments:", tool_call.input)

    # PART 6: Execute the selected Python function
    assert tool_call.name == "get_loan_status"

    tool_result = get_loan_status(
        tool_call.input["customer_id"]
    )

    assert tool_result is not None

    print("Python Tool Result:", tool_result)

    # PART 7: Add Claude's tool request to conversation history
    messages.append(
        {
            "role": "assistant",
            "content": first_response.content
        }
    )

    # PART 8: Send the Python function result back to Claude
    messages.append(
        {
            "role": "user",
            "content": [
                {
                    "type": "tool_result",
                    "tool_use_id": tool_call.id,
                    "content": json.dumps(tool_result)
                }
            ]
        }
    )

    # PART 9: Second API call - Claude generates final answer
    final_response = banking_bot_client.messages.create(
        model="claude-sonnet-4-6",
        max_tokens=300,
        system="You are a banking assistant. Answer the customer using the tool result provided.",
        tools=tools,
        messages=messages
    )

    final_answer = "\n".join(
        block.text for block in final_response.content
        if block.type == "text"
    )

    print("Claude Final Answer:", final_answer)

    # PART 10: Validate the final answer
    assert "pending" in final_answer.lower(), (
        "Claude did not correctly communicate the loan status."
    )

    print("Complete Agent Tool Cycle: PASSED")
