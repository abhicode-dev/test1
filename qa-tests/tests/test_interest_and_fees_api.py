"""API checks for the Interest and Fees (treatment) endpoints.
Each test creates its own customer and accounts, so it does not depend on seed data.
Start the Express API and MySQL first. Set BANKING_API_URL if not on localhost:3001.
"""
import json
import os
import pathlib
import uuid

import requests

BASE = os.getenv('BANKING_API_URL', 'http://127.0.0.1:3001')
T = '/api/treatment'
CC, LINKED, PCA, LOAN = 'Credit Card Pre Arrears', 'Linked Credit Card Pre Arrears', 'PCA with monthly fee', 'Loan Pre Arrears'
TEST_DATA = json.loads((pathlib.Path(__file__).parent.parent / 'e2e' / 'testData.json').read_text())


def new_customer():
    unique = uuid.uuid4().hex[:10]
    r = requests.post(f'{BASE}/api/customers', json={'full_name': f'Test {unique}', 'email': f'{unique}@example.test', 'phone': '9000000000'}, timeout=10)
    assert r.status_code == 201
    return r.json()['id']


def new_account(customer_id, account_type, **extra):
    r = requests.post(f'{BASE}{T}/accounts', json={'customer_id': customer_id, 'account_type': account_type, **extra}, timeout=10)
    assert r.status_code == 201, r.text
    return r.json()


def put(path, answer):
    return requests.put(f'{BASE}{T}{path}', json={'answer': answer}, timeout=10)


def budget(customer_id):
    r = requests.get(f'{BASE}{T}/budget', params={'customer_id': customer_id}, timeout=10)
    assert r.status_code == 200
    return r.json()


def test_credit_card_pause_yes_in_order_yes_goes_to_treatment():
    cid = new_customer()
    acct = new_account(cid, CC, cards=[{'monthly_payment': 4500}])
    assert acct['questions']['interest_pause']['visible'] is True
    assert acct['questions']['in_order']['visible'] is False
    view = put(f"/accounts/{acct['id']}/interest-pause", 'Yes').json()
    assert view['questions']['in_order']['visible'] is True
    view = put(f"/cards/{view['cards'][0]['id']}/in-order", 'Yes').json()
    assert view['cards'][0]['on_budget'] is False
    assert view['cards'][0]['available_for_treatment'] is True
    data = budget(cid)
    assert data['items'] == [] and len(data['available_for_treatment']) == 1


def test_credit_card_pause_yes_in_order_no_stays_on_budget():
    cid = new_customer()
    acct = new_account(cid, CC, cards=[{'monthly_payment': 4500}])
    view = put(f"/accounts/{acct['id']}/interest-pause", 'YES').json()
    view = put(f"/cards/{view['cards'][0]['id']}/in-order", 'NO').json()
    assert view['cards'][0]['on_budget'] is True
    assert view['cards'][0]['available_for_treatment'] is False
    assert budget(cid)['total_monthly'] == 4500


def test_credit_card_pause_no_hides_in_order_question():
    cid = new_customer()
    acct = new_account(cid, CC, cards=[{'monthly_payment': 4500}])
    view = put(f"/accounts/{acct['id']}/interest-pause", 'NO').json()
    assert view['questions']['in_order']['visible'] is False
    assert view['cards'][0]['question_visible'] is False
    assert put(f"/cards/{view['cards'][0]['id']}/in-order", 'YES').status_code == 409


def test_linked_cards_card1_no_card2_yes():
    cid = new_customer()
    acct = new_account(cid, LINKED, cards=[{'monthly_payment': 3000}, {'monthly_payment': 2500}])
    view = put(f"/accounts/{acct['id']}/interest-pause", 'YES').json()
    put(f"/cards/{view['cards'][0]['id']}/in-order", 'NO')
    view = put(f"/cards/{view['cards'][1]['id']}/in-order", 'YES').json()
    assert [c['on_budget'] for c in view['cards']] == [True, False]
    data = budget(cid)
    assert [i['label'] for i in data['items']] == [f'{LINKED} · Card 1']
    assert [i['label'] for i in data['available_for_treatment']] == [f'{LINKED} · Card 2']


def test_pca_save_selects_yes_and_cancel_selects_no():
    cid = new_customer()
    acct = new_account(cid, PCA, monthly_amount=250)
    assert acct['questions']['change_account']['visible'] is True
    assert put(f"/accounts/{acct['id']}/change-account", 'YES').status_code == 400   # Yes only via Add action page
    saved = requests.post(f"{BASE}{T}/accounts/{acct['id']}/add-action", json={'outcome': 'SAVE', 'note': 'Move to fee-free account'}, timeout=10).json()
    assert saved['questions']['change_account']['answer'] == 'YES'
    cancelled = requests.post(f"{BASE}{T}/accounts/{acct['id']}/add-action", json={'outcome': 'CANCEL'}, timeout=10).json()
    assert cancelled['questions']['change_account']['answer'] == 'NO'


def test_banner_text_matches_test_data():
    cid = new_customer()
    expected = [
        (PCA, {'monthly_amount': 250}, 'key-notes', 'pcaWithMonthlyFeeKeyNotes'),
        (CC, {'cards': [{'monthly_payment': 100}]}, 'key-notes', 'creditCardKeyNotes'),
        (LOAN, {'monthly_amount': 900}, 'banners', 'bannerForAccountsOtherThanPCAOrCreditCard'),
    ]
    for account_type, extra, element, key in expected:
        banner = new_account(cid, account_type, **extra)['banner']
        assert banner['element'] == element
        assert banner['text'] == TEST_DATA[key]


def test_validation_errors():
    cid = new_customer()
    assert requests.post(f'{BASE}{T}/accounts', json={'customer_id': cid, 'account_type': 'Savings'}, timeout=10).status_code == 400
    assert requests.post(f'{BASE}{T}/accounts', json={'customer_id': 99999999, 'account_type': LOAN, 'monthly_amount': 10}, timeout=10).status_code == 400
    assert requests.get(f'{BASE}{T}/accounts/99999999', timeout=10).status_code == 404
    assert requests.get(f'{BASE}{T}/budget', timeout=10).status_code == 400
