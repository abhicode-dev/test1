
def test_retrieves_correct_customer_record():

    # PART 1: Banking records
    banking_records = [
        {
            "customer_id": "CUST001",
            "customer_name": "Rahul",
            "loan_amount": 500000,
            "loan_status": "Pending"
        },
        {
            "customer_id": "CUST002",
            "customer_name": "Priya",
            "loan_amount": 800000,
            "loan_status": "Approved"
        },
        {
            "customer_id": "CUST003",
            "customer_name": "Amit",
            "loan_amount": 300000,
            "loan_status": "Rejected"
        }
    ]

    # PART 2: Customer question
    customer_id = "CUST001"

    # PART 3: Simulated retrieval
    retrieved_records = [
        record for record in banking_records
        if record["customer_id"] == customer_id
    ]

    # PART 4: Verify retrieval
    assert len(retrieved_records) == 1

    retrieved_record = retrieved_records[0]

    assert retrieved_record["customer_name"] == "Rahul"
    assert retrieved_record["loan_status"] == "Pending"

    print("Retrieved Record:", retrieved_record)
    print("Retrieval Accuracy Test: PASSED")
