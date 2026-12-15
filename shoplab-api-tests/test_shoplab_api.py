"""API tests for the ShopLab practice store (Express, in-memory data).

Run against a running ShopLab server:
    pip install -r requirements.txt
    pytest -v                                   # default http://localhost:4001/api
    set SHOPLAB_API_URL=http://host:4001/api    # Windows, to point elsewhere

Every test session starts with POST /api/test/reset, so the seed data is the same each run.
"""
import os

import pytest
import requests

BASE_URL = os.environ.get("SHOPLAB_API_URL", "http://localhost:4001/api").rstrip("/")
TIMEOUT = 10

SHOPPER = {"username": "shopper", "password": "Shop123!"}
ADMIN = {"username": "admin", "password": "Admin123!"}
LOCKED = {"username": "locked", "password": "Locked123!"}

IN_STOCK_ID = 1        # Aurora Wireless Headphones, price 129.99, stock 25
OUT_OF_STOCK_ID = 4    # Echo Mini Speaker, stock 0
MISSING_ID = 99999


# ---------- fixtures ----------

@pytest.fixture(scope="session", autouse=True)
def reset_data():
    """Fail fast if the server is down, then restore the seed data."""
    try:
        health = requests.get(f"{BASE_URL}/health", timeout=TIMEOUT)
    except requests.ConnectionError:
        pytest.exit(f"ShopLab API is not reachable at {BASE_URL}. Start the server first.", returncode=2)
    assert health.status_code == 200
    reset = requests.post(f"{BASE_URL}/test/reset", timeout=TIMEOUT)
    assert reset.status_code == 200 and reset.json() == {"reset": True}


def login(credentials):
    return requests.post(f"{BASE_URL}/auth/login", json=credentials, timeout=TIMEOUT)


@pytest.fixture
def shopper_session():
    """A requests session signed in as 'shopper' with an empty cart."""
    response = login(SHOPPER)
    assert response.status_code == 200, response.text
    session = requests.Session()
    session.headers["Authorization"] = f"Bearer {response.json()['token']}"
    session.delete(f"{BASE_URL}/cart", timeout=TIMEOUT)
    yield session
    session.delete(f"{BASE_URL}/cart", timeout=TIMEOUT)
    session.close()


# ---------- health ----------

def test_health_reports_ok_and_seeded_products():
    response = requests.get(f"{BASE_URL}/health", timeout=TIMEOUT)
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "ok"
    assert body["products"] > 0
    assert body["aiMode"] in {"auto", "claude", "offline"}


# ---------- authentication ----------

@pytest.mark.parametrize("credentials, role", [(SHOPPER, "customer"), (ADMIN, "admin")])
def test_login_returns_token_and_user(credentials, role):
    response = login(credentials)
    assert response.status_code == 200
    body = response.json()
    assert body["token"].count(".") == 2          # username.issuedAt.signature
    assert body["user"]["username"] == credentials["username"]
    assert body["user"]["role"] == role
    assert "password" not in body["user"]


@pytest.mark.parametrize(
    "payload, status, error",
    [
        ({"username": "shopper", "password": "wrong"}, 401, "Invalid username or password"),
        ({"username": "nobody", "password": "Shop123!"}, 401, "Invalid username or password"),
        ({"username": "shopper"}, 400, "Username and password are required"),
        ({}, 400, "Username and password are required"),
        (LOCKED, 423, "This account is locked"),
    ],
    ids=["wrong-password", "unknown-user", "missing-password", "empty-body", "locked-account"],
)
def test_login_rejects_bad_credentials(payload, status, error):
    response = login(payload)
    assert response.status_code == status
    assert response.json()["error"] == error
    assert "token" not in response.json()


def test_cart_requires_authentication():
    assert requests.get(f"{BASE_URL}/cart", timeout=TIMEOUT).status_code == 401
    forged = {"Authorization": "Bearer c2hvcHBlcg.123.not-a-real-signature"}
    assert requests.get(f"{BASE_URL}/cart", headers=forged, timeout=TIMEOUT).status_code == 401


def test_logout_revokes_token():
    token = login(SHOPPER).json()["token"]
    headers = {"Authorization": f"Bearer {token}"}
    assert requests.get(f"{BASE_URL}/cart", headers=headers, timeout=TIMEOUT).status_code == 200
    assert requests.post(f"{BASE_URL}/auth/logout", headers=headers, timeout=TIMEOUT).status_code == 204
    assert requests.get(f"{BASE_URL}/cart", headers=headers, timeout=TIMEOUT).status_code == 401


# ---------- catalogue ----------

def test_product_list_shape_and_pagination():
    response = requests.get(f"{BASE_URL}/products", params={"page": 1, "pageSize": 5}, timeout=TIMEOUT)
    assert response.status_code == 200
    body = response.json()
    assert body["page"] == 1 and body["pageSize"] == 5
    assert len(body["items"]) == min(5, body["total"])
    for product in body["items"]:
        assert {"id", "name", "category", "brand", "price", "stock", "rating"} <= product.keys()
        assert product["price"] > 0


def test_products_sorted_by_price_ascending():
    items = requests.get(f"{BASE_URL}/products", params={"sort": "price-asc"}, timeout=TIMEOUT).json()["items"]
    prices = [p["price"] for p in items]
    assert prices == sorted(prices)


def test_products_filtered_by_max_price_and_stock():
    params = {"maxPrice": 50, "inStock": "true"}
    items = requests.get(f"{BASE_URL}/products", params=params, timeout=TIMEOUT).json()["items"]
    assert items, "expected at least one in-stock product under 50"
    assert all(p["price"] <= 50 and p["stock"] > 0 for p in items)


def test_product_detail_includes_reviews():
    response = requests.get(f"{BASE_URL}/products/{IN_STOCK_ID}", timeout=TIMEOUT)
    assert response.status_code == 200
    body = response.json()
    assert body["id"] == IN_STOCK_ID
    assert body["name"] == "Aurora Wireless Headphones"
    assert isinstance(body["reviews"], list)


def test_unknown_product_returns_404():
    response = requests.get(f"{BASE_URL}/products/{MISSING_ID}", timeout=TIMEOUT)
    assert response.status_code == 404
    assert response.json()["error"] == "Product not found"


# ---------- cart ----------

def test_add_to_cart_calculates_totals(shopper_session):
    response = shopper_session.post(f"{BASE_URL}/cart/items", json={"productId": IN_STOCK_ID, "quantity": 2}, timeout=TIMEOUT)
    assert response.status_code == 201
    cart = response.json()
    assert len(cart["items"]) == 1
    line = cart["items"][0]
    assert line["productId"] == IN_STOCK_ID and line["quantity"] == 2
    assert line["lineTotal"] == pytest.approx(line["price"] * 2, abs=0.01)
    assert cart["subtotal"] == pytest.approx(line["lineTotal"], abs=0.01)
    assert cart["shipping"] == 0                  # free shipping from 150
    assert cart["total"] == pytest.approx(cart["subtotal"] + cart["shipping"] - cart["discount"], abs=0.01)


def test_adding_same_product_twice_merges_quantity(shopper_session):
    for _ in range(2):
        shopper_session.post(f"{BASE_URL}/cart/items", json={"productId": IN_STOCK_ID, "quantity": 1}, timeout=TIMEOUT)
    cart = shopper_session.get(f"{BASE_URL}/cart", timeout=TIMEOUT).json()
    assert [(i["productId"], i["quantity"]) for i in cart["items"]] == [(IN_STOCK_ID, 2)]


@pytest.mark.parametrize(
    "payload, status, error",
    [
        ({"productId": OUT_OF_STOCK_ID, "quantity": 1}, 400, "Echo Mini Speaker is out of stock"),
        ({"productId": IN_STOCK_ID, "quantity": 0}, 400, "Quantity must be a positive whole number"),
        ({"productId": IN_STOCK_ID, "quantity": 1.5}, 400, "Quantity must be a positive whole number"),
        ({"productId": IN_STOCK_ID, "quantity": 1000}, 400, "Only 25 left in stock"),
        ({"productId": MISSING_ID, "quantity": 1}, 404, "Product not found"),
    ],
    ids=["out-of-stock", "zero-quantity", "fractional-quantity", "over-stock", "unknown-product"],
)
def test_add_to_cart_validation(shopper_session, payload, status, error):
    response = shopper_session.post(f"{BASE_URL}/cart/items", json=payload, timeout=TIMEOUT)
    assert response.status_code == status
    assert response.json()["error"] == error
    assert shopper_session.get(f"{BASE_URL}/cart", timeout=TIMEOUT).json()["items"] == []


def test_invalid_coupon_is_reported_without_discount(shopper_session):
    shopper_session.post(f"{BASE_URL}/cart/items", json={"productId": IN_STOCK_ID, "quantity": 1}, timeout=TIMEOUT)
    cart = shopper_session.get(f"{BASE_URL}/cart", params={"coupon": "NOT-A-CODE"}, timeout=TIMEOUT).json()
    assert cart["couponError"] == "Invalid coupon code"
    assert cart["discount"] == 0


def test_remove_item_empties_cart(shopper_session):
    shopper_session.post(f"{BASE_URL}/cart/items", json={"productId": IN_STOCK_ID, "quantity": 1}, timeout=TIMEOUT)
    response = shopper_session.delete(f"{BASE_URL}/cart/items/{IN_STOCK_ID}", timeout=TIMEOUT)
    assert response.status_code == 200
    cart = response.json()
    assert cart["items"] == [] and cart["subtotal"] == 0 and cart["total"] == 0
