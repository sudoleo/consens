"""Gemini as the third plan, in every place where a plan stands, and in none
of them for an account it is not open to. The computer is the one of
test_connect_frontend.py; nothing reaches Google.
"""
import re

import pytest
from playwright.sync_api import expect
from test_connect_access import Station, fits, picture
from test_connect_frontend import (
    CHATS,
    DESKTOP,
    MAC,
    MENU,
    PHONE,
    VIEWS,
    Computer,
    _iso,
    device,
    limits,
    open_app,
    open_models,
    phase4_server,  # noqa: F401 - pytest finds the server here
    pick,
    provider,
    settled,
    shot,
    side,
    suffix,
    turn,
)

ALL = ("claude", "chatgpt", "gemini")
FLASH = f"plan:gemini:gemini-3.5-flash#{MAC}"
SIDE = "Gemini, über dein Abo"


def gemini(state="ready", detail="", used=(0.25, 0.5)):
    ready = state in ("ready", "limited")
    return {
        "state": state, "detail": detail, "account": "m…k@g…l.com" if ready else "", "plan": "",
        "models": [{"id": "gemini-3.5-flash", "label": "Gemini 3.5 Flash", "efforts": ["low", "medium", "high"], "default": True}] if ready else [],
        "usage": [{"window": "five_hour", "used": used[0], "resets_at": _iso(hours=2, minutes=10)},
                  {"window": "seven_day", "used": used[1], "resets_at": _iso(days=3)}] if ready and used else [],
        "usage_at": _iso(minutes=-1) if ready and used else "",
    }


def open_plans(page):
    """The computers in the settings, on a phone one page further."""
    if page.viewport_size["width"] < 700:
        page.locator("#toggleSidebarButton").click()
    page.locator("#editSystemPromptBtn").click()
    page.locator("#settingsTabConnections").click()
    if page.viewport_size["width"] < 700:
        page.locator('[data-settings-open-page="ownPlansSettings"]').click()
    group = page.locator("#ownPlansSettings")
    expect(group.locator(".connect-device").first).to_be_visible()
    return group


@VIEWS
def test_a_ready_plan_has_every_place_the_others_have(browser, phase4_server, view):  # noqa: F811
    context, page = open_app(browser, phase4_server, Computer(device(gemini=gemini()), access=ALL), view)
    menu = page.locator(MENU)
    try:
        open_models(page)
        expect(menu.get_by_role("tab")).to_have_count(4)
        side(page, SIDE).click()
        expect(menu.locator(".model-picker-status")).to_have_text("Läuft auf MacBook Pro")
        expect(menu.locator('[data-picker-level="models"]')).to_contain_text("Gemini 3.5 Flash")
        expect(menu.locator('[data-picker-level="limits"]')).to_contain_text("50 % übrig")
        settled(menu)
        shot(page, f"gemini-menue-{suffix(view)}")
        menu.get_by_role("button", name="Zu Gemini wechseln").click()
        expect(menu).to_have_count(0)
        expect(page.locator(".agent-model-picker .model-picker-display")).to_have_attribute(
            "title", "Gemini 3.5 Flash antwortet über dein Gemini-Abo auf MacBook Pro")
        if view[0] < 700:
            expect(page.locator("#composerModelPicker")).to_contain_text("Gemini-Abo")
        else:
            page.locator("#quotaTrigger").click()
            assert "50 %" in [group for group in limits(page) if group[0].startswith("Gemini")][0]
            shot(page, f"gemini-limits-{suffix(view)}")
            page.keyboard.press("Escape")
        group = open_plans(page)
        expect(group.locator(".connect-plan-value")).to_have_text(["39 % übrig", "39 % übrig", "50 % übrig"])
        assert group.locator("img").evaluate_all("signs => signs.map(sign => sign.complete && sign.naturalWidth > 0)") == [True] * 3
        row = group.get_by_role("button", name=re.compile("Gemini"))
        row.click()
        details = group.locator(".connect-plan-details")
        expect(details.get_by_role("link", name="Nutzung verwalten")).to_have_attribute("href", re.compile("^https://antigravity.google/"))
        # Signed in at Google's own program: there is nothing to sign out of here.
        expect(details.get_by_role("button")).to_have_count(0)
        shot(page, f"gemini-einstellungen-{suffix(view)}")
        assert page.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth")
    finally:
        context.close()


def test_nothing_is_promised_that_gemini_cannot_do(browser, phase4_server):  # noqa: F811
    """The reviewer's terms, summarizing the chat and the page Usage say what holds for the plan that answers."""
    row = CHATS[0]["id"]
    full = turn(7, "Fass die Nebenkosten zusammen", "Die Nebenkosten sind gestiegen.")
    full["agent_context"] = {"used": 142_000, "window": 200_000}
    for model, turns, refines in ((FLASH, False, False), (f"plan:claude:opus#{MAC}", True, True)):
        chosen = model.split("#")[0]
        full["agent_settings"].update(model_id=chosen, selection={"model_id": chosen, "reasoning_effort": "medium"})
        computer = Computer({**device(gemini=gemini()), "check": 3, "shorten": True}, chats=CHATS, turns={row: [full]}, access=ALL)
        context, page = open_app(browser, phase4_server, computer)
        menu = page.locator(MENU)
        try:
            page.wait_for_function("() => (window.bookmarksData || []).length === 3")
            page.evaluate("id => window.openBookmark(id)", f"pc_{MAC}_{row}")
            expect(page.get_by_text("Die Nebenkosten sind gestiegen.")).to_be_visible()
            pick(page, model)
            assert page.evaluate("() => App.connect.room().can") is refines
            page.evaluate("() => { App.planChecker.start('other'); }")
            assert page.evaluate("() => [App.planChecker.view().turns, App.planChecker.refines()]") == [turns, refines]
            open_models(page)
            menu.locator('[data-picker-level="checker"]').click()
            settled(menu)
            assert ("prüft" in menu.locator(".model-picker-checker-note").first.inner_text() if turns
                    else menu.locator(".model-picker-checker-note").count() == 0)
            menu.locator('[data-picker-level="checker:consens"]').click()
            words = " ".join(menu.locator(".model-picker-checker-words p").all_inner_texts())
            assert ("verbessert" in words) is refines, words
            shot(page, f"gemini-pruefer-{'claude' if refines else 'gemini'}")
        finally:
            context.close()


NATIVE_MENU = """() => {
    const plain = rows => (rows || []).filter(Boolean).map(({ title, detail, mark, children }) =>
        ({ title, detail: detail || "", mark: mark || "", children: plain(children) }));
    const { picks, reviewers, limits } = App.nativeModelMenu(document.getElementById("agentModelDropdown"));
    return Object.fromEntries(Object.entries({ picks, reviewers, limits }).map(([key, row]) => [key, plain([row])[0]]));
}"""


def rows_of(row):
    """Every row below this one."""
    return [found for child in row["children"] for found in (child, *rows_of(child))]


def test_the_menu_of_the_iphone_app_has_it_too(browser, phase4_server):  # noqa: F811
    computer = Computer({**device(gemini=gemini()), "check": 3}, access=ALL)
    context, page = open_app(browser, phase4_server, computer, PHONE)
    try:
        pick(page, FLASH)
        menu = page.evaluate(NATIVE_MENU)
        assert {(row["title"], row["mark"], row["detail"].replace("\u00a0", " ")) for row in menu["picks"]["children"]} >= {
            ("Gemini 3.5 Flash", "gemini", "Gemini · 50 % übrig")}
        whole = next(row for row in menu["picks"]["children"] if row["children"])
        assert "Nutzt dein Gemini-Abo" in [row["title"] for row in whole["children"]]
        assert "50 %" in menu["limits"]["detail"]
        # A plan of its own reads the answer, its own models last.
        assert [row["mark"] for row in rows_of(menu["reviewers"]) if row["mark"]][-1] == "gemini"
        assert "verbessert" not in str(menu)
    finally:
        context.close()


STATES = {
    "old": (None, "Das consens-Programm dort ist veraltet", None),
    "absent": (gemini("absent"), "Antigravity CLI fehlt noch", "/docs/cli/getting-started"),
    "outdated": (gemini("error", "update_required"), "Antigravity CLI ist veraltet", "/docs/cli/getting-started"),
    "signed_out": (gemini("signed_out", "signed_out"), "Noch nicht angemeldet", "/docs/cli/authentication"),
    "unnamed": (gemini("signed_out", "account_unnamed"), "Dort einmal ab- und wieder anmelden", "/docs/cli/authentication"),
    "not_eligible": (gemini("signed_out", "not_eligible"), "Nicht mit diesem Konto", None),
}


@pytest.mark.parametrize("state", STATES)
def test_what_is_missing_has_its_word_and_its_guide(browser, phase4_server, state):  # noqa: F811
    said, words, guide = STATES[state]
    for view in (DESKTOP, PHONE):
        context, page = open_app(browser, phase4_server, Computer(device(gemini=said), access=ALL), view)
        try:
            row = open_plans(page).locator(".connect-plan", has_text="Gemini")
            expect(row).to_contain_text(words)
            expect(row.get_by_role("button")).to_have_count(0)
            if guide:
                expect(row.get_by_role("link", name="Gemini: So geht’s")).to_have_attribute("href", f"https://antigravity.google{guide}")
            else:
                expect(row.get_by_role("link")).to_have_count(0)
            shot(page, f"gemini-{state}-{suffix(view)}")
        finally:
            context.close()


def able(**providers):
    """A computer that can put Google's program there and open its sign-in."""
    return {**device(**providers), "access": 1, "installs": 2}


@pytest.mark.parametrize("state, label", [("absent", "Einrichten"), ("signed_out", "Anmelden"), ("unnamed", "Neu anmelden"),
                                          ("not_eligible", "Anderes Konto"), ("outdated", None)])
def test_a_computer_that_can_do_it_has_a_button_for_it(browser, phase4_server, state, label):  # noqa: F811
    for view in (DESKTOP, PHONE):
        context, page = open_app(browser, phase4_server, Station(able(gemini=STATES[state][0]), access=ALL), view)
        try:
            row = open_plans(page).locator(".connect-plan", has_text="Gemini")
            if state == "absent":
                expect(row).to_contain_text("Mit einem privaten Google-Konto kannst du Gemini kostenlos nutzen")
            expect(row.get_by_role("button")).to_have_count(1 if label else 0)
            expect(row.get_by_role("link")).to_have_count(0 if label else 1)
            if label:
                expect(row.get_by_role("button")).to_contain_text(label)
                row.get_by_role("button").click()
                expect(page.locator("#connectDialog").get_by_role("button", name=re.compile("^Gemini: "))).to_be_visible()
            shot(page, f"gemini-kann-{state}-{suffix(view)}")
        finally:
            context.close()


def noticed(page, state):
    """The window holds on to what it asked for until the computer has said so once. Only then does the next word of the computer count at once."""
    page.wait_for_function("state => App.connect.devices()[0].providers.gemini.state === state", arg=state)


@VIEWS
def test_gemini_is_put_there_and_signed_in_to_from_here(browser, phase4_server, view):  # noqa: F811
    """Each only after its click and signed. What Google's page asks for never comes back here."""
    station = Station(able(gemini=gemini("absent")), access=ALL, known="allowed")
    context, page = open_app(browser, phase4_server, station, view, handheld=view[0] < 700)
    dialog = page.locator("#connectDialog")
    press = lambda name: dialog.get_by_role("button", name=f"Gemini: {name}").click()  # noqa: E731
    now = lambda *said: station.devices[0]["providers"].update(gemini=gemini(*said))  # noqa: E731
    try:
        page.evaluate("id => { App.connectSetup.open({ device: id }); }", MAC)
        expect(dialog).to_contain_text("Antigravity CLI kommt direkt von Google.")
        expect(dialog).not_to_contain_text("nur für dein Benutzerkonto")
        picture(page, "gemini-1-fehlt", view)
        assert not [call for call in station.calls if "gemini" in call[1]], "nothing before the click"
        # Refused once: said there, and the window goes on looking.
        station.refuse["POST /providers/gemini/install"] = (503, {"code": "device_offline"})
        press("Installieren")
        expect(dialog.locator(".connect-foot .is-error")).to_be_visible()
        station.refuse.clear()
        now("signed_out", "signed_out")
        expect(dialog.get_by_role("button", name="Gemini: Anmelden")).to_be_visible(timeout=8000)
        now("absent")
        expect(dialog.get_by_role("button", name="Gemini: Installieren")).to_be_visible(timeout=8000)
        press("Installieren")
        expect(dialog).to_contain_text("Wird eingerichtet")
        assert "POST /providers/gemini/install" in station.signed
        noticed(page, "installing")
        picture(page, "gemini-2-kommt", view)
        now("absent", "disk_full")
        expect(dialog).to_contain_text("Auf diesem Computer ist kein Platz mehr.", timeout=8000)
        expect(dialog.get_by_role("link", name="So geht’s")).to_have_attribute("href", "https://antigravity.google/docs/cli/getting-started")
        press("Installieren")
        expect(dialog).to_contain_text("Wird eingerichtet")
        noticed(page, "installing")
        now("signed_out", "signed_out")
        expect(dialog.get_by_role("button", name="Gemini: Anmelden")).to_be_visible(timeout=8000)
        expect(dialog.locator(".connect-command")).to_have_count(0)
        picture(page, "gemini-3-anmelden", view)
        assert "POST /providers/gemini/login" not in station.signed, "nobody is sent to Google's page unasked"
        press("Anmelden")
        expect(dialog.get_by_role("button", name="Gemini: Erneut öffnen")).to_be_visible()
        noticed(page, "signing_in")
        assert "POST /providers/gemini/login" in station.signed
        picture(page, "gemini-4-wartet", view)
        now("signed_out", "provider_error")
        expect(dialog).to_contain_text("Melde dich erneut bei Google an.", timeout=8000)
        expect(dialog.locator(".connect-command")).not_to_be_visible()
        help_link = dialog.get_by_text("Anmeldung per Befehl")
        expect(help_link).to_have_css("list-style-type", "none")
        help_link.click()
        expect(dialog.locator(".connect-command")).to_be_visible()
        expect(dialog.locator(".connect-command code")).to_have_text('PATH="$HOME/.local/bin:$PATH" agy login')
        picture(page, "gemini-5-klappt-nicht", view)
        assert fits(page)
        help_link.press("Enter")
        expect(dialog.locator(".connect-command")).not_to_be_visible()
        press("Anmelden")
        expect(dialog.locator(".connect-command")).to_have_count(0)
        noticed(page, "signing_in")
        now()
        expect(dialog).to_contain_text("Alles bereit", timeout=8000)
        picture(page, "gemini-6-bereit", view)
        assert fits(page)
    finally:
        context.close()


@VIEWS
def test_google_verification_returns_to_the_same_account_without_a_terminal(browser, phase4_server, view):  # noqa: F811
    station = Station(able(gemini=gemini("signed_out", "signed_out")), access=ALL, known="allowed")
    context, page = open_app(browser, phase4_server, station, view, handheld=view[0] < 700)
    dialog = page.locator("#connectDialog")
    try:
        group = open_plans(page)
        group.locator(".connect-plan", has_text="Gemini").get_by_role("button").click()
        expect(dialog).to_contain_text("Bei Google heißt die App Antigravity")
        expect(dialog.get_by_role("button", name="Loslegen")).to_have_count(0)
        picture(page, "gemini-anmelden", view)
        dialog.get_by_role("button", name="Gemini: Anmelden").click()
        expect(dialog.get_by_role("button", name="Gemini: Erneut öffnen")).to_be_visible()
        noticed(page, "signing_in")
        station.devices[0]["providers"]["gemini"] = gemini("signed_out", "verification_required")
        expect(dialog.get_by_role("heading", name="Google-Konto bestätigen")).to_be_visible(timeout=8000)
        expect(dialog).to_contain_text("MacBook Pro")
        expect(dialog).to_contain_text("QR-Code")
        expect(dialog.locator(".connect-command")).to_have_count(0)
        expect(dialog.get_by_role("button", name="Loslegen")).to_have_count(0)
        picture(page, "gemini-bestaetigen", view)
        assert fits(page)
        page.keyboard.press("Escape")
        row = group.locator(".connect-plan", has_text="Gemini")
        expect(row).to_contain_text("Bestätigung bei Google nötig")
        row.get_by_role("button").click()
        again = dialog.get_by_role("button", name="Neu anmelden", exact=True)
        again.click()
        expect(dialog.get_by_role("button", name="Gemini: Erneut öffnen")).to_be_visible()
        noticed(page, "signing_in")
        station.devices[0]["providers"]["gemini"] = gemini("signed_out", "verification_pending")
        expect(dialog).to_contain_text("Schon bestätigt?", timeout=8000)
        picture(page, "gemini-warten", view)
        dialog.get_by_role("button", name="Bestätigung öffnen").click()
        expect(dialog.get_by_role("heading", name="Google-Konto bestätigen")).to_be_visible()
        again.click()
        expect(dialog.get_by_role("button", name="Gemini: Erneut öffnen")).to_be_visible()
        noticed(page, "signing_in")
        station.devices[0]["providers"]["gemini"] = gemini()
        expect(dialog).to_contain_text("Alles bereit", timeout=8000)
        assert station.signed.count("POST /providers/gemini/login") == 4
    finally:
        context.close()


def test_verification_can_be_reopened_or_renewed_in_english(browser, phase4_server):  # noqa: F811
    station = Station(able(gemini=gemini("signed_out", "verification_closed")), access=ALL)
    context, page = open_app(browser, phase4_server, station, (320, 640, "light"), language="en", handheld=True)
    dialog = page.locator("#connectDialog")
    try:
        page.evaluate("id => { App.connectSetup.open({ device: id }); }", MAC)
        dialog.get_by_role("button", name="Gemini: Continue").click()
        expect(dialog).to_contain_text("Open Google’s verification page on MacBook Pro")
        assert "POST /providers/gemini/login" not in station.signed
        dialog.get_by_role("button", name="Open verification").click()
        expect(dialog).to_contain_text("QR code")
        assert fits(page)
        station.devices[0]["providers"]["gemini"] = gemini("signed_out", "verification_expired")
        expect(dialog).to_contain_text("Verification link expired", timeout=8000)
        expect(dialog.get_by_role("button", name="Open verification")).to_have_count(0)
        dialog.get_by_role("button", name="Sign in again").click()
        expect(dialog.get_by_role("button", name="Gemini: Open again")).to_be_visible()
    finally:
        context.close()


def test_two_programs_that_are_missing_share_one_line(browser, phase4_server):  # noqa: F811
    station = Station(able(claude=provider("claude", "absent"), gemini=gemini("absent")), access=ALL)
    context, page = open_app(browser, phase4_server, station, PHONE)
    dialog = page.locator("#connectDialog")
    try:
        page.evaluate("id => { App.connectSetup.open({ device: id }); }", MAC)
        expect(dialog).to_contain_text("Die Programme kommen direkt von Anthropic und Google.")
        expect(dialog).not_to_contain_text("nur für dein Benutzerkonto")
        expect(dialog.get_by_role("button", name=re.compile(": Installieren$"))).to_have_count(2)
        dialog.get_by_role("button", name="Gemini: Installieren").click()
        expect(dialog).to_contain_text("Antigravity CLI kommt direkt von Google")
        expect(dialog.get_by_role("button", name="Claude: Installieren")).to_be_visible()
        shot(page, "gemini-beide-fehlen")
        assert fits(page)
    finally:
        context.close()


def test_a_stopped_message_names_gemini(browser, phase4_server):  # noqa: F811
    row = CHATS[0]["id"]
    for code, title in (("signed_out", "Gemini ist abgemeldet"), ("limit_reached", "Dein Gemini-Abo ist aufgebraucht"), ("session_uncertain", "Die Antwort von Gemini ist abgebrochen")):
        stopped = turn(7, "Fass die Nebenkosten zusammen", "", failure={"code": code, **({"resets_at": _iso(hours=2)} if code == "limit_reached" else {})})
        stopped["agent_settings"].update(model_id="plan:gemini:gemini-3.5-flash", label="Gemini 3.5 Flash", selection={"model_id": "plan:gemini:gemini-3.5-flash", "reasoning_effort": "medium"})
        context, page = open_app(browser, phase4_server, Computer(device(gemini=gemini()), chats=CHATS, turns={row: [stopped]}, access=ALL))
        try:
            page.wait_for_function("() => (window.bookmarksData || []).length === 3")
            page.evaluate("id => window.openBookmark(id)", f"pc_{MAC}_{row}")
            expect(page.locator("#agentPlanCard .plan-card-title")).to_have_text(title)
            shot(page, f"gemini-karte-{code}")
        finally:
            context.close()


def test_a_computer_that_is_away_keeps_the_pick(browser, phase4_server):  # noqa: F811
    computer = Computer(device(gemini=gemini()), access=ALL)
    context, page = open_app(browser, phase4_server, computer)
    try:
        pick(page, FLASH)
        computer.devices[0]["online"] = False
        page.evaluate("() => App.connect.load({ force: true })")
        chip = page.locator(".agent-model-picker .model-picker-display")
        expect(chip).to_have_attribute("title", re.compile("MacBook Pro ist nicht erreichbar"))
        expect(chip).to_contain_text("Gemini 3.5 Flash")
        shot(page, "gemini-offline")
    finally:
        context.close()


@VIEWS
def test_an_account_without_it_sees_nothing_of_it(browser, phase4_server, view):  # noqa: F811
    """Not even where its computer already speaks of it."""
    seen = []
    for providers in ({}, {"gemini": gemini()}):
        context, page = open_app(browser, phase4_server, Computer(device(**providers)), view)
        try:
            assert page.evaluate("() => [App.connect.allowed(), App.connect.connectLabel()]") == [["claude", "chatgpt"], "Connect Claude or ChatGPT"]
            open_models(page)
            expect(page.locator(MENU).get_by_role("tab")).to_have_count(3)
            tabs = page.locator(MENU).inner_text()
            page.keyboard.press("Escape")
            if view[0] > 700:
                page.locator("#quotaTrigger").click()
                left = limits(page)
                page.keyboard.press("Escape")
            else:
                left = None
            group = open_plans(page)
            expect(group.locator(".connect-plan")).to_have_count(2)
            seen.append([tabs, left, group.inner_text()])
            assert "Gemini" not in group.inner_text()
            assert "Gemini" not in str(left)
        finally:
            context.close()
    assert seen[0] == seen[1]
