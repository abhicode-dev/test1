def test_create_customer_and_list(client):
    response = client.post("/api/customers", json={"full_name":"Aarav Mehta","email":"aarav@example.test","phone":"9000000001","created_by":"Employee One"})
    assert response.status_code == 200
    assert response.json()["full_name"] == "Aarav Mehta"
    assert len(client.get("/api/customers").json()) == 1

def test_duplicate_customer_email_rejected(client):
    payload = {"full_name":"Aarav Mehta","email":"aarav@example.test","phone":"9000000001"}
    assert client.post("/api/customers", json=payload).status_code == 200
    assert client.post("/api/customers", json=payload).status_code == 409

def test_create_loan_for_customer(client):
    customer = client.post("/api/customers", json={"full_name":"Mira Shah","email":"mira@example.test","phone":"9000000002"}).json()
    loan = client.post("/api/loans", json={"customer_id":customer["id"],"loan_type":"Personal Loan","amount":250000,"term_months":36,"purpose":"Home renovation"})
    assert loan.status_code == 200
    assert loan.json()["status"] == "Submitted"

def test_loan_requires_existing_customer(client):
    response = client.post("/api/loans", json={"customer_id":999,"loan_type":"Personal Loan","amount":10000,"term_months":12})
    assert response.status_code == 404

def test_create_credit_account(client):
    customer = client.post("/api/customers", json={"full_name":"Dev Rao","email":"dev@example.test","phone":"9000000003"}).json()
    response = client.post("/api/credits", json={"customer_id":customer["id"],"credit_limit":50000})
    assert response.status_code == 200
    assert response.json()["available_credit"] == 50000
