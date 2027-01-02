"""/help/connect: who sees it, in which language, and where its addresses lead."""
import json
import re
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.api.routers import pages
from app.core.security import AuthenticationUnavailable
from app.services import connect_access, connect_hub, connect_review
from app.services.user_settings import UserSettings
from main import app

ROOT = Path(__file__).resolve().parents[1]
CLOSED = [("off", "all"), ("admin", "admin"), ("all", "admin"), ("all", "off"), ("admin", "all"), ("ALLE", "all"),
          ("testers", "testers"), ("testers", "all"), ("all", "testers")]
# What the switches CONNECT_CHATGPT and CONNECT_CLAUDE say, and whose names then stand on the pages.
OPEN = [("all", "all", {"Claude", "ChatGPT"}), ("all", "off", {"ChatGPT"}), ("all", "admin", {"ChatGPT"}), ("testers", "all", {"Claude"}), ("off", "all", {"Claude"})]
LANGUAGES = ("", "/de")
# The systems the program can be downloaded for; the others connect with the line for the terminal.
DOWNLOADS = [(), ("mac",), ("windows",), ("mac", "windows")]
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


@pytest.fixture(autouse=True)
def downloads(monkeypatch):
    def offer(*systems):
        for system in ("mac", "mac_intel", "windows"):
            monkeypatch.setenv(f"CONNECT_APP_{system.upper()}_URL", f"https://downloads.example/{system}" if system in systems else "")
    offer()
    return offer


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
    assert "@Image" not in privacy and "a computer you connect" not in terms


@pytest.mark.parametrize("chatgpt, claude, plans", OPEN)
def test_open_for_everyone_it_is_linked_and_indexed(client, switches, chatgpt, claude, plans):
    switches("all", chatgpt, claude)
    answer = client.get("/help/connect", headers=HTML)
    assert answer.status_code == 200
    assert 'content="index, follow"' in answer.text and "noindex" not in answer.headers.get("x-robots-tag", "")
    assert "<loc>https://www.consens.io/help/connect</loc>" in client.get("/sitemap-pages.xml").text
    phone = answer.text.split('id="phone"')[1].split("</div>")[0]
    assert "consens.io/help/connect" in phone and 'data-link="/help/connect"' in phone


@pytest.mark.parametrize("systems", DOWNLOADS)
@pytest.mark.parametrize("prefix, load, line", [
    ("", "Download the app", "Copy the line"),
    ("/de", "Programm laden", "Zeile kopieren")])
def test_the_first_steps_are_the_way_there_is(client, switches, downloads, prefix, load, line, systems):
    switches("all", "all", "all")
    downloads(*systems)
    steps = between(client.get(prefix + "/help/connect").text, '<ol class="guide-steps">', '<li id="signin">')
    for system, terminal in (("mac", "Terminal"), ("windows", "PowerShell")):
        there = system in systems
        assert re.findall(rf'<h3 class="on-{system}">(.+?)</h3>', steps) == [load if there else line]
        words = " ".join(re.findall(rf'<p class="on-{system}">(.+?)</p>', steps))
        assert (f"“{terminal}”" in words or f"„{terminal}“" in words) is not there
        shown = set(re.findall(rf"connect/(\w+)-{system}-", steps))
        assert shown == ({"load"} if there else {"line"})
    assert ("Microsoft Store" in steps) is ("windows" in systems)


@pytest.mark.parametrize("systems", DOWNLOADS)
@pytest.mark.parametrize("chatgpt, claude, plans", OPEN)
def test_nothing_tells_of_an_app_nobody_can_download(client, switches, downloads, chatgpt, claude, plans, systems):
    switches("all", chatgpt, claude)
    downloads(*systems)
    page = between(client.get("/help/connect").text, '<main id="main"', "</main>")
    # What only the app has: its icon and menu, its place on the computer.
    of_the_app = r"small app|consens icon|menu bar|taskbar|Resume|Quit|Trash|Settings › Apps|Microsoft Store"
    assert bool(re.search(of_the_app, page)) is bool(systems)
    assert ('id="desktop_window"' in page) is bool(systems)
    assert ("Trash" in page) is ("mac" in systems) and ("Settings › Apps" in page) is ("windows" in systems)
    account = between(page, 'id="account">', "</p>")
    assert "Click “Cancel” in the consens window." in account and "If the terminal asks" in account
    # Whoever connected in the terminal finds the way out of it in every case.
    remove = page.split('<div id="remove">')[1]
    assert "consens-connect uninstall" in remove and "consens-connect.cmd" in remove
    assert ("Claude Code stays" in remove) is ("Claude" in plans) and remove.count("Claude Code stays") < 2
    assert "Settings › Connections in consens" in between(page, 'id="update_required">', "</p>")


def test_the_download_for_intel_alone_is_no_download(downloads):
    downloads("mac_intel")
    assert connect_access.app_downloads() == {}
    downloads("mac", "mac_intel")
    assert set(connect_access.app_downloads()) == {"mac", "mac_intel"}


@pytest.mark.parametrize("systems", DOWNLOADS)
def test_the_other_pages_do_not_wait_for_a_download(client, switches, downloads, systems):
    switches("all", "all", "all")
    downloads(*systems)
    assert 'id="own-plan"' in client.get("/privacy").text and "a computer you connect" in client.get("/terms").text
    assert 'href="/help/connect"' in client.get("/about").text and "/help/connect</loc>" in client.get("/sitemap-pages.xml").text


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
    assert all(day in between(page, 'class="site-footer"', "</footer>") for page, day in ((privacy, "2027"), (terms, "24")))


@pytest.mark.parametrize("chatgpt, claude, plans", OPEN)
def test_claude_stands_there_by_name_alone(client, switches, chatgpt, claude, plans):
    """Anthropic's terms: no logo, no partnership, and the sign-in is theirs."""
    switches("all", chatgpt, claude)
    page = between(client.get("/help/connect").text, '<main id="main"', "</main>")
    assert "claude.png" not in page and "Continue with Claude" not in page and "Sign in with Claude" not in page
    if "Claude" in plans:
        assert "consens is independent of Anthropic." in page and 'id="claude_missing"' in page
        assert "sign in with Anthropic" in page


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
                target = "/app?lang=de#connect" if path.startswith("/de/") else "/app#connect"
                assert "help/connect" not in phone and "consens.io/app" in phone and f'data-link="{target}"' in phone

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


@pytest.mark.parametrize("chatgpt, claude, plans", OPEN)
def test_account_requirements_are_visible_before_download(client, switches, chatgpt, claude, plans):
    switches("all", chatgpt, claude)
    guide = between(client.get("/de/help/connect").text, '<p class="lead">', "</p>")
    assert ("ChatGPT Free geht ohne Abo" in guide) is ("ChatGPT" in plans)
    assert ("Abo mit Claude Code" in guide) is ("Claude" in plans)
    # The home page says it per plan, open, in the same section as the button.
    home = between(client.get("/de").text, 'id="own-plan-title"', "</section>")
    assert "<details" not in home
    assert ("Auch ChatGPT Free geht" in home) is ("ChatGPT" in plans)
    assert ("Du brauchst ein bezahltes Abo, etwa Pro, und Claude Code" in home) is ("Claude" in plans)


def test_both_languages(client, switches):
    switches("all", "all", claude="all")
    english, german = client.get("/help/connect").text, client.get("/de/help/connect").text
    assert "Connect in four steps" in english and "Verbinden in vier Schritten" in german
    assert "-en-light.avif" in english and "-de-light.avif" in german and "-en-light.avif" not in german
    assert 'hreflang="de" href="https://www.consens.io/de/help/connect"' in english


@pytest.mark.parametrize("systems", DOWNLOADS)
@pytest.mark.parametrize("chatgpt, claude, plans", OPEN)
def test_every_error_of_the_line_has_its_place(client, switches, downloads, chatgpt, claude, plans, systems):
    """The app links /help/connect#<code>, so a new code needs a case here."""
    switches("all", chatgpt, claude)
    downloads(*systems)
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
    wanted = connect_hub.ERROR_CODES | {"not_found", "disabled", "remove", "connect", "help", "phone", "line"}
    assert wanted <= set(ids), wanted - set(ids)
    assert set(re.findall(r'href="#([^"]+)"', page)) <= set(ids)


@pytest.mark.parametrize("prefix, warning", [("", "Check what changed"), ("/de", "Prüfe, was sich geändert hat")])
def test_session_loss_help_warns_before_continuing(client, switches, prefix, warning):
    switches("all", "all", "all")
    page = client.get(prefix + "/help/connect").text
    assert warning in between(page, '<p id="session_uncertain">', "</p>")


@pytest.mark.parametrize("prefix, action", [("", "Create a copy and send"), ("/de", "Kopie erstellen und senden")])
def test_unfinished_copy_help_names_the_action_in_the_chat(client, switches, prefix, action):
    switches("all", "all", "all")
    page = client.get(prefix + "/help/connect").text
    assert action in between(page, '<p id="copy_incomplete">', "</p>")
    direct = "Direkt im Projekt arbeiten" if prefix else "Work in the project directly"
    assert direct in between(page, '<p id="copy_large">', "</p>")


def test_a_second_plan_is_told_only_where_there_is_one(client, switches, monkeypatch):
    """Only then another plan of the reader can check (docs/connect.md "Prüfer")."""
    words = {"/help/connect": "Your other plan, the same plan or consens can check", "/privacy": "all of this goes to a second provider"}
    for claude, told in (("off", False), ("admin", False), ("all", True)):
        switches("all", "all", claude=claude)
        for path, word in words.items():
            assert (word in client.get(path).text) is told, path
        assert ("<p class=\"guide-small\">The same plan or consens can check." in client.get("/help/connect").text) is not told
    monkeypatch.setattr(pages, "verify_user_token", lambda token: token)
    monkeypatch.setattr(connect_access, "is_user_admin", lambda uid: False)
    monkeypatch.setattr(connect_access, "is_connect_tester", lambda uid: True)
    for claude, told in (("admin", False), ("testers", True)):
        switches("testers", "all", claude=claude)
        assert (words["/help/connect"] in client.get("/help/connect", headers={"Cookie": "session=tester"}).text) is told


def test_what_is_said_about_the_reviewers_is_what_they_do(client, switches):
    """What goes to a reviewer from the computer is held against the notice in tests/connect/privacy.test.mjs."""
    switches("all", "all", claude="all")
    privacy, guide = (client.get(path).text for path in ("/privacy", "/help/connect"))
    # Nobody checks until one is chosen, and the choice is all that is stored of it.
    choice = {name for name in UserSettings.model_fields if name.startswith("plan_checker")}
    assert choice == {"plan_checker", "plan_checker_known", "plan_checker_depth", "plan_checker_claude", "plan_checker_chatgpt", "plan_checker_gemini"}
    assert all(UserSettings.model_fields[name].default is None for name in choice)
    assert "Nothing is checked by itself until you choose." in guide
    assert "Which reviewer you chose, with its model and depth, is stored with the settings of your account." in privacy
    # test_connect_review.py: nothing of it is stored or logged, and the result goes after this time.
    assert connect_review.KEEP_SECONDS == 60 * 60 and "memory for at most one hour" in privacy
    # The three depths by the names the app gives them.
    picker = (ROOT / "static/js/model-picker.js").read_text("utf-8")
    question = re.search(r"<summary>What do (\w+), (\w+) and (\w+) mean\?</summary>", guide).groups()
    assert all(re.search(rf"['\"]{name}['\"]", picker) for name in question) and len(connect_access.CHECK_DEPTHS) == 2
    assert all(f"“{name}”" in privacy for name in question[1:])
    # "You can switch this off in the settings."
    assert "findings_to_agent" in UserSettings.model_fields and 'id="findingsToAgentSwitch"' in (ROOT / "templates/index.html").read_text("utf-8")


def test_the_invented_mistake_is_called_an_example(client, switches):
    """It stands under the name of a real model."""
    switches("all", "all")
    for path, words in (("/help/connect", "Staged example"), ("/de/help/connect", "Nachgestelltes Beispiel")):
        page = client.get(path).text
        assert f"<figcaption>{words}</figcaption>" in page
        alts = re.findall(r'<img [^>]*/check-[^>]+ alt="([^"]+)"', page)
        assert len(alts) == 4 and all(alt.startswith(words + ": ") for alt in alts)


@pytest.mark.parametrize("systems", DOWNLOADS)
@pytest.mark.parametrize("chatgpt, claude, plans", OPEN)
def test_every_picture_exists_with_its_size(client, switches, downloads, chatgpt, claude, plans, systems):
    switches("all", chatgpt, claude)
    downloads(*systems)
    sizes = json.loads((ROOT / "static/help/connect/sizes.json").read_text("utf-8"))
    names = {name.rsplit("-", 2)[0] for name in sizes}
    # These show a plan, so one of the wrong plan must never stand in for a missing one.
    planned = {"finish-mac", "finish-windows", "load-mac", "load-windows", "signin-mac", "signin-windows", "models", "usage"}
    alone = planned | {"phone", "check-wide", "check-phone"}
    first = {f"{name}-{system}" for name in ("load", "confirm", "line", "terminal") for system in ("mac", "windows")}
    base = alone | first
    assert names == {"choose-both"} | base | {f"{name}-both" for name in planned} | {f"{name}-claude" for name in alone}
    assert set(sizes) == {f"{name}-{language}-{theme}" for name in names for language in ("en", "de") for theme in ("light", "dark")}
    for name in sizes:
        assert (ROOT / f"static/help/connect/{name}.avif").stat().st_size < 60_000, name
    pictures = re.findall(r'<img class="guide-shot[^>]+>', client.get("/help/connect").text)
    for picture in pictures:
        assert re.search(r' width="\d+" height="\d+" alt="[^"]+" loading="lazy"', picture), picture
    shown = {re.search(r"/static/help/connect/(.+?)-en-(?:light|dark)\.avif", picture).group(1) for picture in pictures}
    # Each system has the two pictures of its own way.
    base -= {f"{name}-{system}" for system in ("mac", "windows") for name in (("line", "terminal") if system in systems else ("load", "confirm"))}
    alone, planned = alone & base, planned & base
    assert len(pictures) == 2 * (len(base) + (len(plans) == 2)) == 2 * len(shown)
    if plans == {"ChatGPT"}:
        assert shown == base
    elif plans == {"Claude"}:
        assert shown == {f"{name}-claude" for name in alone} | base - alone
    else:
        assert shown == {"choose-both"} | {f"{name}-both" for name in planned} | base - planned


def test_a_busy_computer_is_explained_as_the_program_works():
    """The program decides by the computer's memory how many run (connect/slots.mjs), and what it refuses waits its turn (connect-outbox.js)."""
    guide = (ROOT / "templates/help_connect.html").read_text(encoding="utf-8")
    busy = re.search(r'<p id="busy">(.+?)</p>', guide).group(1)
    assert "no fixed limit" in busy and "memory" in busy and "starts by itself" in busy


@pytest.mark.parametrize("systems", DOWNLOADS)
def test_setup_troubleshooting_links_and_handbook_follow_the_available_downloads(client, switches, downloads, systems):
    from app.services import handbook
    switches("all", "all", "all")
    downloads(*systems)
    guide = client.get("/help/connect").text
    for anchor in ("login", "browser", "installation", "background", "models_missing", "openai", "claude_login", "copy_line"):
        assert f'id="{anchor}"' in guide
    assert "use the link below the button" not in guide
    assert "privaterelay.appleid.com" in guide
    german = client.get("/de/help/connect").text
    assert 'href="/app?lang=de#connect"' in german and 'data-link="/de/help/connect"' in german
    assert ('href="#remove_line"' if systems else 'href="#remove"') in guide.split('id="copy_line">')[1].split('</p>')[0]
    text = handbook.text_of(handbook.sections()["connect-computer"], handbook.Reader())
    assert ("Microsoft Store" in text) == ("windows" in systems)
    assert ("Mac download" in text) == ("mac" in systems)
    assert "PowerShell" in text and "Terminal" in text
    read = lambda section: handbook.text_of(handbook.sections()[section], handbook.Reader())
    assert ("Microsoft Store" in read("finish-plan-setup")) == ("windows" in systems)
    assert ("Mac download" in read("finish-plan-setup")) == ("mac" in systems)
    assert ("Command and Space to open consens" in read("computer-offline")) == ("mac" in systems)
    assert ("search for consens in Start" in read("computer-offline")) == ("windows" in systems)
    assert ("menu bar" in read("plan-access")) == ("mac" in systems)
    assert ("taskbar" in read("plan-access")) == ("windows" in systems)
    assert ("menu bar" in guide) == ("mac" in systems)
    assert ("taskbar" in guide) == ("windows" in systems)
    if not systems:
        assert "desktop program" not in guide and "small app" not in read("desktop-app")


@pytest.mark.parametrize("prefix, each, linux, both", [
    ("", "On a Mac you download the app. On Windows and Linux you paste one line once. You keep working in your browser.",
     "On Linux, click “Connect this computer”", "Apple silicon and Intel"),
    ("/de", "Auf dem Mac lädst du die App. Unter Windows und Linux fügst du einmal eine Zeile ein. Du arbeitest weiter im Browser.",
     "Klicke unter Linux auf „Diesen Computer verbinden“", "Apple-Chip und mit Intel")])
@pytest.mark.parametrize("systems", DOWNLOADS)
def test_an_app_for_the_mac_alone_leaves_the_line_to_windows_and_linux(client, switches, downloads, prefix, each, linux, both, systems):
    switches("all", "all", "all")
    downloads(*systems)
    page = client.get(prefix + "/help/connect").text
    alone = "mac" in systems and "windows" not in systems
    assert [text in page for text in (each, linux, "data-linux", "<span>Windows, Linux</span>")] == [alone] * 4
    # One download for every Mac, unless the other one has a link of its own.
    assert (both in between(page, '<li id="download">', '<li id="signin">')) is ("mac" in systems)
    from app.services import handbook
    devices = handbook.text_of(handbook.sections()["devices"], handbook.Reader())
    assert ("On a Mac it is an app to download" in devices) is alone


def test_the_intel_link_is_explained_only_when_it_exists(client, switches, downloads):
    switches("all", "all", "all")
    downloads("mac", "mac_intel")
    assert "use the link below the button" in client.get("/help/connect").text


@pytest.mark.parametrize("access", ["all", "testers"])
def test_setup_privacy_and_admin_counts_in_both_languages(client, switches, access):
    switches(access, "all", "all")
    for lang, words, privacy in (("en", "First successful plan answer", "furthest step"), ("de", "Erste erfolgreiche Abo-Antwort", "den am weitesten erreichten Schritt")):
        headers = {"Accept-Language": lang}
        admin = client.get("/admin", headers=headers).text
        assert words in admin
        assert ("Ablehnung in der App" if lang == "de" else "decline in the app") in admin
        assert ("keine Personen" if lang == "de" else "not people") in admin
        assert ("Kopplung fehlgeschlagen" if lang == "de" else "Pairing failed") in admin
        assert privacy in client.get("/privacy", headers=headers).text


@pytest.mark.parametrize("prefix, furthest", [("", "furthest step"), ("/de", "den am weitesten erreichten Schritt")])
def test_guide_shows_the_four_steps_and_privacy_explains_exits(client, switches, prefix, furthest):
    switches("all", "all", "all")
    page = client.get(prefix + "/help/connect").text
    steps = between(page, '<ol class="guide-steps">', '</ol>')
    assert len(re.findall(r'<li(?: id="[^"]+")?>', steps)) == 4
    for word in (["Weiter mit ChatGPT", "Loslegen", "Dieses Gerät", "Erlauben"] if prefix else
                 ["Continue with ChatGPT", "Get started", "This device", "Allow"]):
        assert word in page
    assert furthest in client.get(prefix + "/privacy").text


@pytest.mark.parametrize("prefix, action, update", [
    ("", "Numbers match – connect account", "latest version"),
    ("/de", "Zahl stimmt – Konto verbinden", "aktuelle Version"),
])
def test_desktop_window_help_names_the_confirmation_and_the_next_step(client, switches, downloads, prefix, action, update):
    switches("all", "all", "all")
    downloads("mac", "windows")
    page = client.get(prefix + "/help/connect").text
    assert action in between(page, '<div id="confirm"', '</details>')
    assert update in between(page, '<p id="desktop_window">', '</p>')
