"""Shared settings and helpers for the ShopLab API tests."""
import os
from datetime import datetime, timedelta, timezone

import requests

BASE_URL = os.environ.get("SHOPLAB_API_URL", "http://localhost:4001/api").rstrip("/")
TIMEOUT = 10

SHOPPER = {"username": "shopper", "password": "Shop123!"}
ADMIN = {"username": "admin", "password": "Admin123!"}
LOCKED = {"username": "locked", "password": "Locked123!"}

IN_STOCK_ID = 1        # Aurora Wireless Headphones, price 129.99, stock 25
OUT_OF_STOCK_ID = 4    # Echo Mini Speaker, stock 0
MISSING_ID = 99999


def url(path):
    return f"{BASE_URL}/{path.lstrip('/')}"


def login(credentials):
    return requests.post(url("auth/login"), json=credentials, timeout=TIMEOUT)


def signed_in_session(credentials):
    """A requests.Session that sends the user's Bearer token on every call."""
    response = login(credentials)
    assert response.status_code == 200, response.text
    session = requests.Session()
    session.headers["Authorization"] = f"Bearer {response.json()['token']}"
    return session


def delivery_date(days_ahead=3):
    """A delivery date the API accepts (it requires at least 2 days from now, UTC)."""
    return (datetime.now(timezone.utc) + timedelta(days=days_ahead)).date().isoformat()
