"""End-to-end API flow: search a product -> add to cart -> checkout and pay.

In ShopLab the payment step is POST /api/orders with paymentMethod card, upi or cod
(the card form is browser-only; the API records the method on the order).
"""
import pytest
import requests

from shoplab import ADMIN, TIMEOUT, delivery_date, signed_in_session, url

ADDRESS = "221B Baker Street, Bengaluru 560001"


# ---------- step helpers (each one asserts its own step) ----------

def search_product(session, query, **filters):
    response = session.get(url("products"), params={"q": query, **filters}, timeout=TIMEOUT)
    assert response.status_code == 200, response.text
    items = response.json()["items"]
    assert items, f"search for {query!r} returned no products"
    return items


def get_product(session, product_id):
    response = session.get(url(f"products/{product_id}"), timeout=TIMEOUT)
    assert response.status_code == 200, response.text
    return response.json()


def add_to_cart(session, product_id, quantity):
    response = session.post(url("cart/items"), json={"productId": product_id, "quantity": quantity}, timeout=TIMEOUT)
    assert response.status_code == 201, response.text
    return response.json()


def get_cart(session, coupon=None):
    params = {"coupon": coupon} if coupon else None
    response = session.get(url("cart"), params=params, timeout=TIMEOUT)
    assert response.status_code == 200, response.text
    return response.json()


def checkout(session, payment_method, coupon=None, **overrides):
    body = {
        "address": ADDRESS,
        "paymentMethod": payment_method,
        "deliveryDate": delivery_date(),
        "acceptTerms": True,
        **({"couponCode": coupon} if coupon else {}),
        **overrides,
    }
    return session.post(url("orders"), json=body, timeout=TIMEOUT)


def cheapest_in_stock(session, query):
    items = search_product(session, query, inStock="true", sort="price-asc")
    return items[0]


# ---------- happy path: the whole journey ----------

@pytest.mark.parametrize("payment_method", ["card", "upi"])
def test_search_add_to_cart_and_pay(shopper_session, payment_method):
    # 1. Search
    results = search_product(shopper_session, "headphones")
    assert all("headphones" in f"{p['name']} {p['description']} {' '.join(p['tags'])}".lower() for p in results)
    chosen = results[0]

    # 2. Product details
    product = get_product(shopper_session, chosen["id"])
    assert product["stock"] >= 2
    stock_before = product["stock"]

    # 3. Add to cart
    cart = add_to_cart(shopper_session, product["id"], 2)
    assert [(i["productId"], i["quantity"]) for i in cart["items"]] == [(product["id"], 2)]
    expected_subtotal = round(product["price"] * 2, 2)
    assert cart["subtotal"] == pytest.approx(expected_subtotal, abs=0.01)

    # 4. Review the cart with a coupon (10% off)
    priced = get_cart(shopper_session, coupon="SAVE10")
    assert priced["couponError"] is None
    assert priced["discount"] == pytest.approx(expected_subtotal * 0.10, abs=0.01)
    assert priced["total"] == pytest.approx(priced["subtotal"] + priced["shipping"] - priced["discount"], abs=0.01)

    # 5. Checkout and pay
    response = checkout(shopper_session, payment_method, coupon="SAVE10")
    assert response.status_code == 201, response.text
    order = response.json()
    assert order["id"].startswith("ORD-")
    assert order["status"] == "Processing"
    assert order["paymentMethod"] == payment_method
    assert order["address"] == ADDRESS
    assert order["deliveryDate"] == delivery_date()
    assert order["total"] == pytest.approx(priced["total"], abs=0.01)
    assert order["discount"] == pytest.approx(priced["discount"], abs=0.01)
    assert [(i["productId"], i["quantity"]) for i in order["items"]] == [(product["id"], 2)]

    # 6. After payment: cart is empty, stock went down, order is in the history
    assert get_cart(shopper_session)["items"] == []
    assert get_product(shopper_session, product["id"])["stock"] == stock_before - 2
    history = shopper_session.get(url("orders"), timeout=TIMEOUT).json()
    assert order["id"] in [o["id"] for o in history]
    fetched = shopper_session.get(url(f"orders/{order['id']}"), timeout=TIMEOUT)
    assert fetched.status_code == 200 and fetched.json()["total"] == order["total"]


def test_order_with_several_products_and_free_shipping_coupon(shopper_session):
    first = cheapest_in_stock(shopper_session, "laptop stand")
    second = cheapest_in_stock(shopper_session, "smartwatch")
    add_to_cart(shopper_session, first["id"], 1)
    add_to_cart(shopper_session, second["id"], 1)

    cart = get_cart(shopper_session, coupon="FREESHIP")
    assert {i["productId"] for i in cart["items"]} == {first["id"], second["id"]}
    assert cart["shipping"] == 0

    response = checkout(shopper_session, "card", coupon="FREESHIP")
    assert response.status_code == 201, response.text
    order = response.json()
    assert len(order["items"]) == 2
    assert order["total"] == pytest.approx(first["price"] + second["price"], abs=0.01)


# ---------- payment method rules ----------

def test_cash_on_delivery_allowed_below_500(shopper_session):
    product = cheapest_in_stock(shopper_session, "laptop stand")   # 39.50
    add_to_cart(shopper_session, product["id"], 1)
    cart = get_cart(shopper_session)
    assert cart["total"] < 500
    assert cart["shipping"] == 5                                     # paid shipping under 150

    response = checkout(shopper_session, "cod")
    assert response.status_code == 201, response.text
    assert response.json()["paymentMethod"] == "cod"


def test_cash_on_delivery_refused_from_500(shopper_session):
    product = get_product(shopper_session, 2)                        # Pulse Smartwatch, 199.00
    add_to_cart(shopper_session, product["id"], 3)                   # 597.00
    response = checkout(shopper_session, "cod")
    assert response.status_code == 400
    assert response.json()["error"] == "Cash on delivery is only available for orders below 500"
    assert len(get_cart(shopper_session)["items"]) == 1              # cart is kept


def test_unknown_payment_method_is_rejected(shopper_session):
    add_to_cart(shopper_session, 1, 1)
    response = checkout(shopper_session, "bitcoin")
    assert response.status_code == 400
    assert response.json()["fields"]["paymentMethod"] == "Choose card, upi or cod"


# ---------- checkout validation ----------

def test_checkout_with_empty_cart_fails(shopper_session):
    response = checkout(shopper_session, "card")
    assert response.status_code == 400
    assert "Cart is empty" in response.text      # body is HTML today, see the known-bug test below


@pytest.mark.xfail(
    strict=True,
    reason="Known ShopLab bug: errors thrown inside placeOrder (empty cart, coupon rules, stock) skip the "
           "wrap() handler in server.js because they are thrown synchronously, so Express answers with "
           "an HTML error page instead of JSON {error}. Remove this mark once the server is fixed.",
)
def test_checkout_errors_are_returned_as_json(shopper_session):
    response = checkout(shopper_session, "card")
    assert response.status_code == 400
    assert response.headers["Content-Type"].startswith("application/json")
    assert response.json() == {"error": "Cart is empty"}


def test_checkout_reports_every_invalid_field(shopper_session):
    add_to_cart(shopper_session, 1, 1)
    response = checkout(
        shopper_session, "card",
        address="short", deliveryDate=delivery_date(0), acceptTerms=False,
    )
    assert response.status_code == 400
    body = response.json()
    assert body["error"] == "Validation failed"
    assert set(body["fields"]) == {"address", "deliveryDate", "acceptTerms"}
    assert get_cart(shopper_session)["items"], "a failed checkout must not empty the cart"


def test_coupon_below_minimum_blocks_checkout(shopper_session):
    product = cheapest_in_stock(shopper_session, "laptop stand")   # 39.50, FLAT20 needs 100
    add_to_cart(shopper_session, product["id"], 1)
    assert get_cart(shopper_session, coupon="FLAT20")["couponError"] == "Coupon requires a subtotal of at least 100"
    response = checkout(shopper_session, "card", coupon="FLAT20")
    assert response.status_code == 400
    assert "Coupon requires a subtotal of at least 100" in response.text
    assert len(get_cart(shopper_session)["items"]) == 1              # cart is kept


def test_checkout_requires_sign_in():
    response = requests.post(url("orders"), json={"paymentMethod": "card"}, timeout=TIMEOUT)
    assert response.status_code == 401


# ---------- after payment ----------

def test_cancel_order_restores_stock(shopper_session):
    stock_before = get_product(shopper_session, 1)["stock"]
    add_to_cart(shopper_session, 1, 3)
    order = checkout(shopper_session, "upi").json()
    assert get_product(shopper_session, 1)["stock"] == stock_before - 3

    response = shopper_session.post(url(f"orders/{order['id']}/cancel"), timeout=TIMEOUT)
    assert response.status_code == 200
    assert response.json()["status"] == "Cancelled"
    assert get_product(shopper_session, 1)["stock"] == stock_before


def test_shipped_order_cannot_be_cancelled(shopper_session):
    add_to_cart(shopper_session, 1, 1)
    order = checkout(shopper_session, "card").json()
    admin = signed_in_session(ADMIN)
    shipped = admin.patch(url(f"orders/{order['id']}/status"), json={"status": "Shipped"}, timeout=TIMEOUT)
    assert shipped.status_code == 200

    response = shopper_session.post(url(f"orders/{order['id']}/cancel"), timeout=TIMEOUT)
    assert response.status_code == 400
    assert response.json()["error"] == f"Order {order['id']} is Shipped and can no longer be cancelled"


def test_customer_cannot_see_another_customers_order(shopper_session):
    admin = signed_in_session(ADMIN)
    add_to_cart(admin, 1, 1)
    admin_order = checkout(admin, "card").json()
    response = shopper_session.get(url(f"orders/{admin_order['id']}"), timeout=TIMEOUT)
    assert response.status_code == 404
