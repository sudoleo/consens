"""The iPhone app keeps the document of /app and starts with it
(ios/ConsensKit StartPage, docs/ios-app.md): it must name no account, and
carry what the app checks before it keeps one."""
import re
from unittest.mock import patch

from fastapi.testclient import TestClient

from app.core.i18n_middleware import _STARTER_MARKER
from main import app


def _page(**headers):
    with patch("app.api.routers.pages.get_commit_short", return_value="7368e00"), \
            patch("app.api.routers.pages.starter_questions.pick_curated", return_value=[]):
        return TestClient(app).get("/app", headers={"Accept-Language": "en", **headers})


def test_the_document_is_the_same_for_every_account():
    guest = _page()
    signed_in = _page(Cookie="consens_app=1; session=somebody", Authorization="Bearer somebody")
    assert guest.status_code == signed_in.status_code == 200
    assert _STARTER_MARKER in guest.text
    assert guest.text == signed_in.text
    assert "set-cookie" not in signed_in.headers


def test_it_carries_what_the_app_asks_for():
    page = _page()
    assert page.headers["content-type"].startswith("text/html")
    assert page.headers["content-security-policy"]
    assert re.search(r'data-app-build="[0-9a-f]{7,40}"', page.text)
    assert re.search(r'<html[^>]*\slang="[a-z]{2}', page.text)
    assert re.search(r'src="/static/[^"\s]+\.js', page.text)
