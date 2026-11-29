
import os

import anthropic
import pytest
from dotenv import load_dotenv


load_dotenv()


@pytest.fixture(scope="session")
def banking_bot_client():

    api_key = os.getenv("ANTHROPIC_API_KEY")

    if not api_key:
        pytest.fail("ANTHROPIC_API_KEY is missing from the .env file")

    client = anthropic.Anthropic(
        api_key=api_key
    )

    return client
