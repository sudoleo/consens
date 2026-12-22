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
CLOSED = [("off", "all"), ("admin", "admin"), ("all", "admin"), ("all", "off"), ("admin", "all"), ("ALLE", "all"),
          ("testers", "testers"), ("testers", "all"), ("all", "testers")]
# What the switches CONNECT_CHATGPT and CONNECT_CLAUDE say, and whose names then stand on the pages.
OPEN = [("all", "all", {"Claude", "ChatGPT"}), ("all", "off", {"ChatGPT"}), ("all", "admin", {"ChatGPT"}), ("testers", "all", {"Claude"}), ("off", "all", {"Claude"})]
LANGUAGES = ("", "/de")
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


def named(text):
    """Whose plan a page speaks of: each provider goes by the name of its product or its own."""
    return {plan for plan, names in {"Claude": "Claude|Anthropic", "ChatGPT": "ChatGPT|OpenAI"}.items() if re.search(names, text)}


def between(page, start, end):
    return page.split(start, 1)[1].split(end, 1)[0]


@pytest.mark.parametrize("main, provider", CLOSED)
def test_nothing_speaks_of_it_before_it_is_open_for_everyone(client, switches, main, provider):
    switches(main, provider, claude=provider)
    assert connect_access.public_plans() == ""
    for path in ("/help/connect", "/de/help/connect"):
        answer = client.get(path, headers=HTML)
        assert answer.status_code == 404 and not named(answer.text)
    assert "help/connect" not in client.get("/sitemap-pages.xml").text
    about, privacy, terms = (client.get(path).text for path in ("/about", "/privacy", "/terms"))
    assert "help/connect" not in about and 'id="own-plan"' not in privacy
    assert "22 December 2026" not in privacy + terms and "a computer you connect" not in terms


@pytest.mark.parametrize("chatgpt, claude, plans", OPEN)
def test_open_for_everyone_it_is_linked_and_indexed(client, switches, chatgpt, claude, plans):
    switches("all", chatgpt, claude)
    answer = client.get("/help/connect", headers=HTML)
    assert answer.status_code == 200
    assert 'content="index, follow"' in answer.text and "noindex" not in answer.headers.get("x-robots-tag", "")
    assert "<loc>https://www.consens.io/help/connect</loc>" in client.get("/sitemap-pages.xml").text
    phone = answer.text.split('id="phone"')[1].split("</div>")[0]
    assert "consens.io/help/connect" in phone and 'data-link="/help/connect"' in phone


@pytest.mark.parametrize("prefix", LANGUAGES)
@pytest.mark.parametrize("chatgpt, claude, plans", OPEN)
def test_every_page_names_the_open_plans_and_no_other(client, switches, prefix, chatgpt, claude, plans):
    switches("all", chatgpt, claude)
    guide, about, privacy, terms = (client.get(prefix + path).text for path in ("/help/connect", "/about", "/privacy", "/terms"))
    link = re.search(rf'<a href="{prefix}/help/connect">([^<]+)</a>', about).group(1)
    for text in (between(guide, "<title>", "</title>"), re.search(r'name="description" content="([^"]+)"', guide).group(1),
                 re.search(r'property="og:title" content="([^"]+)"', guide).group(1), between(guide, "<h1>", "</h1>"),
                 between(guide, '<main id="main"', "</main>"), link, between(privacy, '<li id="own-plan">', "</li>"),
                 re.search(r"<li>[^<]*consens\.io (?:is independent of|ist unabhängig von)[^<]*</li>", terms).group(0)):
        assert named(text) == plans, text[:200]
    assert "22" in between(privacy, 'class="site-footer"', "</footer>") and "22" in between(terms, 'class="site-footer"', "</footer>")


@pytest.mark.parametrize("chatgpt, claude, plans", OPEN)
def test_claude_stands_there_by_name_alone(client, switches, chatgpt, claude, plans):
    """Anthropic's terms: no logo, no partnership, and the sign-in is theirs."""
    switches("all", chatgpt, claude)
    page = between(client.get("/help/connect").text, '<main id="main"', "</main>")
    assert "claude.png" not in page and "Continue with Claude" not in page and "Sign in with Claude" not in page
    if "Claude" in plans:
        assert "consens is independent of Anthropic." in page and 'id="claude_missing"' in page
        assert "sign in there with Anthropic" in page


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


def test_whoever_has_it_first_reads_about_the_own_plans(client, switches, monkeypatch):
    monkeypatch.setattr(pages, "verify_user_token", lambda token: token)
    monkeypatch.setattr(connect_access, "is_user_admin", lambda uid: False)
    monkeypatch.setattr(connect_access, "is_connect_tester", lambda uid: uid == "tester")
    for chatgpt, claude, plans in (("testers", "testers", {"Claude", "ChatGPT"}), ("testers", "off", {"ChatGPT"}), ("admin", "testers", {"Claude"})):
        switches("testers", chatgpt, claude)
        seen = client.get("/help/connect", headers={**HTML, "Cookie": "session=tester"})
        assert named(between(seen.text, '<main id="main"', "</main>")) == plans


def test_both_languages(client, switches):
    switches("all", "all", claude="all")
    english, german = client.get("/help/connect").text, client.get("/de/help/connect").text
    assert "Connect in three steps" in english and "Verbinden in drei Schritten" in german
    assert "-en-light.avif" in english and "-de-light.avif" in german and "-en-light.avif" not in german
    assert 'hreflang="de" href="https://www.consens.io/de/help/connect"' in english


@pytest.mark.parametrize("chatgpt, claude, plans", OPEN)
def test_every_error_of_the_line_has_its_place(client, switches, chatgpt, claude, plans):
    """The app links /help/connect#<code>, so a new code needs a case here."""
    switches("all", chatgpt, claude)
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
    assert [line for line, _text in closed[:3]] == ["Your computer isn’t reachable", "Waiting for your computer",
                                                    " or ".join(sorted(plans, reverse=True)) + " is signed out"]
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


@pytest.mark.parametrize("chatgpt, claude, plans", OPEN)
def test_every_picture_exists_with_its_size(client, switches, chatgpt, claude, plans):
    switches("all", chatgpt, claude)
    sizes = json.loads((ROOT / "static/help/connect/sizes.json").read_text("utf-8"))
    names = {name.rsplit("-", 2)[0] for name in sizes}
    # These show a plan, so one of the wrong plan must never stand in for a missing one.
    planned = {"load-mac", "load-windows", "signin-mac", "signin-windows", "models", "usage"}
    alone = planned | {"phone", "check-wide", "check-phone"}
    base = alone | {"confirm-mac", "confirm-windows"}
    assert names == base | {f"{name}-both" for name in planned} | {f"{name}-claude" for name in alone}
    assert set(sizes) == {f"{name}-{language}-{theme}" for name in names for language in ("en", "de") for theme in ("light", "dark")}
    for name in sizes:
        assert (ROOT / f"static/help/connect/{name}.avif").stat().st_size < 60_000, name
    pictures = re.findall(r'<img class="guide-shot[^>]+>', client.get("/help/connect").text)
    for picture in pictures:
        assert re.search(r' width="\d+" height="\d+" alt="[^"]+" loading="lazy"', picture), picture
    shown = {re.search(r"/static/help/connect/(.+?)-en-(?:light|dark)\.avif", picture).group(1) for picture in pictures}
    assert len(pictures) == 2 * len(base) == 2 * len(shown)
    if plans == {"ChatGPT"}:
        assert shown == base
    elif plans == {"Claude"}:
        assert shown == {f"{name}-claude" for name in alone} | base - alone
    else:
        assert shown == {f"{name}-both" for name in planned} | base - planned
