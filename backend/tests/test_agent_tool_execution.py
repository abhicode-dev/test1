
def test_agent_executes_loan_status_tool():

    # Simulated banking function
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

    # Simulated tool request from Claude
    tool_call = {
        "name": "get_loan_status",
        "input": {
            "customer_id": "CUST001"
        }
    }

    # Execute the selected tool
    if tool_call["name"] == "get_loan_status":

        tool_result = get_loan_status(
            tool_call["input"]["customer_id"]
        )

    # Verify the tool execution result
    print("\n========== TOOL EXECUTION TEST ==========")
    print("Selected Tool:", tool_call["name"])
    print("Tool Result:", tool_result)

    assert tool_result is not None
    assert tool_result["customer_name"] == "Rahul"
    assert tool_result["loan_status"] == "Pending"

    print("Tool Execution Test: PASSED")
