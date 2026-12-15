import pytest
import requests

from shoplab import SHOPPER, TIMEOUT, BASE_URL, signed_in_session, url


@pytest.fixture(scope="session", autouse=True)
def api_is_up():
    """Stop the whole run with a clear message if the ShopLab server is not running."""
    try:
        health = requests.get(url("health"), timeout=TIMEOUT)
    except requests.ConnectionError:
        pytest.exit(f"ShopLab API is not reachable at {BASE_URL}. Start the server first.", returncode=2)
    assert health.status_code == 200, health.text


@pytest.fixture(autouse=True)
def reset_data():
    """Every test starts from the seed data (stock, carts, orders, sessions)."""
    response = requests.post(url("test/reset"), timeout=TIMEOUT)
    assert response.status_code == 200 and response.json() == {"reset": True}


@pytest.fixture
def shopper_session():
    """A requests session signed in as 'shopper'."""
    session = signed_in_session(SHOPPER)
    yield session
    session.close()
