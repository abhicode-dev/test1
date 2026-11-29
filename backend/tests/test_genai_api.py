
import requests


def test_banking_chat_api_returns_valid_response():

    url = "http://127.0.0.1:8000/api/ai/chat"

    payload = {
        "message": "What documents are required for a personal loan?",
        "history": [],
        "customer_id": 0
    }

    response = requests.post(url, json=payload)

    assert response.status_code == 200

    result = response.json()

    assert "answer" in result
    assert isinstance(result["answer"], str)
    assert len(result["answer"].strip()) > 0
