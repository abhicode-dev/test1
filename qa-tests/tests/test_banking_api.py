"""Positive API checks for the Express + MySQL application.
Start the Node API and MySQL before running these tests.
Set BANKING_API_URL if the API is not on localhost:3001.
"""
import os
import requests

BASE = os.getenv('BANKING_API_URL', 'http://127.0.0.1:3001')


def test_health_reports_mysql_connection():
    response = requests.get(f'{BASE}/api/health', timeout=10)
    assert response.status_code == 200
    assert response.json()['database'] == 'mysql'


def test_dashboard_returns_banking_counts():
    response = requests.get(f'{BASE}/api/dashboard', timeout=10)
    assert response.status_code == 200
    data = response.json()
    assert {'customers', 'loans', 'credits'} <= data.keys()


def test_ai_lab_lists_expected_modules():
    response = requests.get(f'{BASE}/api/ai-lab/modules', timeout=10)
    assert response.status_code == 200
    ids = {item['id'] for item in response.json()['modules']}
    assert {'golden_dataset', 'geval', 'rag', 'llm_judge', 'agent_testing', 'document_intelligence'} <= ids
