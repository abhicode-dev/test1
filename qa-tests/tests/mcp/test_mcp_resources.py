"""Resources: list (with pagination), templates, read, and invalid URIs."""
import pytest
from mcp_helpers import expect_mcp_error, mcp_session, run


def test_policy_resources_paginate_to_complete_list(mcp_token):
    async def go():
        async with mcp_session("policy") as (s, _, _sid):
            uris, cursor, pages = [], None, 0
            while True:
                page = await s.list_resources(cursor=cursor) if cursor else await s.list_resources()
                pages += 1
                uris += [str(r.uri) for r in page.resources]
                cursor = page.nextCursor
                if not cursor:
                    return uris, pages
    uris, pages = run(go)
    assert pages >= 2, "expected more than one page"
    assert len(uris) == len(set(uris)) == 9
    assert all(u.startswith("policy://banking/POL") for u in uris)


def test_invalid_cursor_is_rejected(mcp_token):
    err = expect_mcp_error("policy", lambda s: s.list_resources(cursor="not-a-real-cursor"))
    assert err is not None and err.error.code == -32602


def test_templates_and_read_customer_profile(db, mcp_token):
    async def go():
        async with mcp_session("customer") as (s, _, _sid):
            templates = (await s.list_resource_templates()).resourceTemplates
            content = await s.read_resource("customer://1/profile")
            return templates, content
    templates, content = run(go)
    assert any(t.uriTemplate == "customer://{customer_id}/profile" for t in templates)
    body = content.contents[0]
    assert body.mimeType == "application/json" and '"full_name"' in body.text


@pytest.mark.parametrize("uri", ["customer://999999/profile", "customer://abc/profile", "unknown://thing"])
def test_invalid_resource_uris_fail(uri, mcp_token):
    err = expect_mcp_error("customer", lambda s: s.read_resource(uri))
    assert err is not None, f"{uri} returned content"
    assert err.error.code in (-32602, -32002), err.error
