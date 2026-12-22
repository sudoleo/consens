"""/help/connect: who sees it, in which language, and where its addresses lead."""
import json
import re
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.api.routers import pages
from app.core.security import AuthenticationUnavailable
from app.services import connect_access, connect_hub
from main import app

ROOT = Path(__file__).resolve().parents[1]
CLOSED = [("off", "off"), ("admin", "admin"), ("all", "admin"), ("all", "off"), ("admin", "all"), ("ALLE", "all"),
          ("testers", "testers"), ("testers", "all"), ("all", "testers")]
HTML = {"Accept": "text/html"}


@pytest.fixture
def client():
    # Without the lifespan: no maintenance, no database.
    return TestClient(app, base_url="https://testserver", raise_server_exceptions=False)


@pytest.fixture
def switches(monkeypatch):
    def turn(main, chatgpt, claude="off"):
        monkeypatch.setenv("CONNECT_ACCESS", main)
        monkeypatch.setenv("CONNECT_CHATGPT", chatgpt)
        monkeypatch.setenv("CONNECT_CLAUDE", claude)
    return turn


@pytest.mark.parametrize("main, chatgpt", CLOSED)
def test_nothing_speaks_of_it_before_it_is_open_for_everyone(client, switches, main, chatgpt):
    switches(main, chatgpt, claude="all")
    assert not connect_access.open_to_everyone("chatgpt")
    for path in ("/help/connect", "/de/help/connect"):
        answer = client.get(path, headers=HTML)
        assert answer.status_code == 404 and "ChatGPT" not in answer.text
    assert "help/connect" not in client.get("/sitemap-pages.xml").text
    about, privacy = client.get("/about").text, client.get("/privacy").text
    assert "help/connect" not in about and 'id="own-plan"' not in privacy


def test_open_for_everyone_it_is_linked_and_indexed(client, switches):
    switches("all", "all")
    answer = client.get("/help/connect", headers=HTML)
    assert answer.status_code == 200
    assert 'content="index, follow"' in answer.text and "noindex" not in answer.headers.get("x-robots-tag", "")
    assert "<loc>https://www.consens.io/help/connect</loc>" in client.get("/sitemap-pages.xml").text
    assert 'href="/help/connect"' in client.get("/about").text
    assert 'id="own-plan"' in client.get("/privacy").text
    phone = answer.text.split('id="phone"')[1].split("</div>")[0]
    assert "consens.io/help/connect" in phone and 'data-link="/help/connect"' in phone


@pytest.mark.parametrize("main, chatgpt, readers", [
    ("admin", "admin", {"operator"}), ("admin", "testers", {"operator"}),
    ("testers", "testers", {"operator", "tester"}), ("all", "testers", {"operator", "tester"}),
])
def test_whoever_has_it_first_can_read_it_and_nobody_else(client, switches, monkeypatch, main, chatgpt, readers):
    switches(main, chatgpt)
    monkeypatch.setattr(pages, "verify_user_token", lambda token: token)
    monkeypatch.setattr(connect_access, "is_user_admin", lambda uid: uid == "operator")
    monkeypatch.setattr(connect_access, "is_connect_tester", lambda uid: uid == "tester")
    for path in ("/help/connect", "/de/help/connect"):
        for who in ("operator", "tester", "someone"):
            seen = client.get(path, headers={**HTML, "Cookie": f"session={who}"})
            assert seen.status_code == (200 if who in readers else 404), (path, who)
            if who in readers:
                assert "noindex" in seen.headers["x-robots-tag"] and "no-store" in seen.headers["cache-control"]
                # On a computer where nobody is signed in this page is not found, the app asks for the sign-in.
                phone = seen.text.split('id="phone"')[1].split("</div>")[0]
                assert "help/connect" not in phone and "consens.io/app" in phone and 'data-link="/app#connect"' in phone

    def unreadable(_token):
        raise AuthenticationUnavailable()

    monkeypatch.setattr(pages, "verify_user_token", unreadable)
    assert client.get("/help/connect", headers={**HTML, "Cookie": "session=operator"}).status_code == 503


def test_both_languages_and_no_word_of_the_other_provider(client, switches):
    switches("all", "all", claude="all")
    english, german = client.get("/help/connect").text, client.get("/de/help/connect").text
    assert "Connect in three steps" in english and "Verbinden in drei Schritten" in german
    assert "-en-light.avif" in english and "-de-light.avif" in german and "-en-light.avif" not in german
    for page in (english, german):
        assert "claude" not in page.split('<main id="main"')[1].split("</main>")[0].lower()
    assert 'hreflang="de" href="https://www.consens.io/de/help/connect"' in english


def test_every_error_of_the_line_has_its_place(client, switches):
    """The app links /help/connect#<code>, so a new code needs a case here."""
    switches("all", "all")
    page = client.get("/help/connect").text
    ids = re.findall(r'\sid="([^"]+)"', page)
    assert len(ids) == len(set(ids))
    closed = re.findall(r"<details>\s*<summary>(.+?)</summary>(.+?)</details>", page, re.S)
    # One line more holds the rare cases.
    assert len(closed) + 1 == page.split('<main id="main"')[1].count("<details")
    likely = page.split('<details class="guide-more">')[0]
    assert likely.split('id="help"')[1].count("<details>") <= 8
    inside = {found for _line, text in closed for found in re.findall(r'\sid="([^"]+)"', text)}
    # Inside the closed part: only then a browser without the script opens it.
    assert connect_hub.ERROR_CODES | {"not_found", "disabled", "remove"} <= inside
    assert [line for line, _text in closed[:3]] == ["Your computer isn’t reachable", "Waiting for your computer", "ChatGPT is signed out"]
    wanted = connect_hub.ERROR_CODES | {"not_found", "disabled", "remove", "connect", "help", "phone"}
    assert wanted <= set(ids), wanted - set(ids)
    assert set(re.findall(r'href="#([^"]+)"', page)) <= set(ids)


def test_a_second_plan_is_told_only_where_there_is_one(client, switches, monkeypatch):
    """With two plans the check does not go to consens (docs/connect.md "Gegenprüfung")."""
    words = "If a second plan of yours is signed in on the same computer"
    for claude, told in (("off", False), ("admin", False), ("all", True)):
        switches("all", "all", claude=claude)
        assert (words in client.get("/help/connect").text) is told
    monkeypatch.setattr(pages, "verify_user_token", lambda token: token)
    monkeypatch.setattr(connect_access, "is_user_admin", lambda uid: False)
    monkeypatch.setattr(connect_access, "is_connect_tester", lambda uid: True)
    for claude, told in (("admin", False), ("testers", True)):
        switches("testers", "all", claude=claude)
        assert (words in client.get("/help/connect", headers={"Cookie": "session=tester"}).text) is told


def test_the_invented_mistake_is_called_an_example(client, switches):
    """It stands under the name of a real model."""
    switches("all", "all")
    for path, words in (("/help/connect", "Staged example"), ("/de/help/connect", "Nachgestelltes Beispiel")):
        page = client.get(path).text
        assert f"<figcaption>{words}</figcaption>" in page
        alts = re.findall(r'<img [^>]*/check-[^>]+ alt="([^"]+)"', page)
        assert len(alts) == 4 and all(alt.startswith(words + ": ") for alt in alts)


def test_every_picture_exists_with_its_size(client, switches):
    switches("all", "all")
    sizes = json.loads((ROOT / "static/help/connect/sizes.json").read_text("utf-8"))
    names = {name.rsplit("-", 2)[0] for name in sizes}
    assert {"load-mac", "load-windows", "confirm-mac", "confirm-windows", "signin-mac", "signin-windows",
            "models", "usage", "phone", "check-wide", "check-phone"} <= names
    assert set(sizes) == {f"{name}-{language}-{theme}" for name in names for language in ("en", "de") for theme in ("light", "dark")}
    for name in sizes:
        assert (ROOT / f"static/help/connect/{name}.avif").stat().st_size < 60_000, name
    pictures = re.findall(r'<img class="guide-shot[^>]+>', client.get("/help/connect").text)
    assert len(pictures) == 2 * len(names)
    for picture in pictures:
        assert re.search(r' width="\d+" height="\d+" alt="[^"]+" loading="lazy"', picture), picture
