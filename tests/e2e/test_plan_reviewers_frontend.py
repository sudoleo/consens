"""Who checks the answers of the user's own plans, in the built page: choosing
one of three sources, the words beside the model in every situation, what a
message carries of it, and consens as the reviewer that the page itself calls.
A plan that checks is test_connect_checks_real.py.

The computer is played by `Along`. No model, provider or Firestore is reached.
"""
import hashlib
import re
from urllib.parse import urlsplit

import pytest
from playwright.sync_api import expect
from test_phase4_frontend import phase4_server  # noqa: F401 - pytest finds the server here
from test_connect_frontend import (
    DARK, DESKTOP, MAC, MENU, PHONE_DARK, _iso, ask, device, frame, open_app, open_models, pick, provider, shot, suffix, turn,
)
from test_connect_access import Station
from test_ios_navigation import command, host, menu_items, native_menu, titled
from test_plan_review_frontend import HAIKU, SEEK

from app.services import agent_audit

VIEWS = pytest.mark.parametrize("view", [DESKTOP, PHONE_DARK], ids=suffix)


def chosen(source="other", **models):
    """The account's choice as an earlier visit left it."""
    lines = {"planChecker.v2": source, "planCheckerKnown.v1": source, **{f"planChecker{plan.capitalize()}.v1": model for plan, model in models.items()}}
    if source == "consens":
        lines["planCheckConfirmed.v1"] = "true"
    return "".join(f"localStorage.setItem('consensio.{key}', '{value}');" for key, value in lines.items())


def models(*labels):
    return [{"id": label.lower().replace(" ", "-"), "label": label, "efforts": ["low", "medium", "high"], "default": not index} for index, label in enumerate(labels)]


# As many as the plans really have: the menu has to hold them.
GPT = models("GPT-6.3-Astra", "GPT-6.2-Astra", "GPT-6.2-Sol", "GPT-6.1-Terra", "GPT-6.1-Sol", "GPT-6-Astra", "GPT-6-Sol", "GPT-6-Luna")
CLAUDE = models("Claude Opus 5.6", "Claude Sonnet 5.6", "Claude Haiku 5.5", "Claude Fable 5.2")
ASTRA, OPUS56 = f"plan:chatgpt:gpt-6.3-astra#{MAC}", f"plan:claude:claude-opus-5.6#{MAC}"
SMALL = (320, 640, "light")
LISTS = {"chatgpt": GPT, "claude": CLAUDE}


def mac(check=1, **providers):
    """ChatGPT tells no program how much of a plan is left (docs/connect.md): no usage there."""
    return device(check=check, **{"claude": {**provider("claude"), "models": CLAUDE}, "chatgpt": {**provider("chatgpt"), "models": GPT, "usage": []}} | providers)

CHIP = "#composerReviewers"
TASK = "Der Export verliert bei großen Dateien die letzten Zeilen. Woran liegt das?"
ANSWER = ("Der Export schließt die Datei, bevor der letzte Block geschrieben ist. Warte vor dem Schließen auf ihn.\n\n"
          "Dateien über 2 GB sind damit ebenfalls abgedeckt.")
CLAIM = "Dateien über 2 GB sind damit ebenfalls abgedeckt."
NOTE = "Über 2 GB reicht das nicht: Dort bricht schon das Lesen ab."
OPEN = {plan: ["other", "same", "consens"] for plan in ("claude", "chatgpt")}


def left(plan, share, **more):
    """A plan with this share of its five hours left."""
    return {plan: {**provider(plan, used=(round(1 - share, 2), 0.41)), "models": LISTS[plan], **more}}


def empty(plan, **when):
    item = {**provider(plan, "limited", "limit_reached", used=(1, 0.41)), "models": LISTS[plan]}
    item["usage"][0]["resets_at"] = _iso(**(when or {"hours": 2, "minutes": 10}))
    return {plan: item}


class Along(Station):
    """The computer keeps the turn and its check, consens reviews what it is given."""

    def __init__(self, *devices, checks=OPEN, **more):
        super().__init__(*devices, **more)
        self.checks, self.asked, self.kept, self.at_consens, self.marked = checks, [], None, None, []

    def state(self):
        return {**super().state(), "checks": self.checks, "check_depths": ["work", "along"], "reviewers": {"claude": ["openai", "gemini"], "chatgpt": ["anthropic", "gemini"]}}

    def review(self, status, who=(), found=(), feedback=None):
        """`who`: (reviewer, status, marks)."""
        claims, unplaced, _ = agent_audit.place_marks(ANSWER, [(by[1], marks, False) for by, _, marks in who])
        return {"version": 1, "mode": "audit", "status": status, "source": "consens", "request_id": self.asked[-1]["review_id"] if self.asked else "r1",
                "answer_hash": hashlib.sha256(ANSWER.encode()).hexdigest(), "answer_version": 1, "comparisons": [], "created_at": _iso(),
                "audit": {"reviewers": [{"provider": key, "provider_label": label, "model": model, "status": state} for (key, label, model), state, _ in who],
                          "claims": claims, "unplaced": unplaced, "process": []}}

    def keep(self, review):
        self.kept = {**review, "versions": [{"id": 1, "text": ANSWER, "hash": review["answer_hash"]}]}
        for turns in self.turns.values():
            turns[-1]["agent_review"] = self.kept
        return {"review": self.kept}

    def manage(self, route):
        path = urlsplit(route.request.url).path
        if "/reviews" not in path:
            return super().manage(route)
        if route.request.method == "POST":
            self.asked.append(route.request.post_data_json)
            self.at_consens = self.review("running", [(HAIKU, "running", []), (SEEK, "running", [])])
            return route.fulfill(status=202, json={"review": self.at_consens})
        if route.request.method == "DELETE":
            return route.fulfill(status=204)
        return route.fulfill(json={"review": {**self.at_consens, "request_id": path.rsplit("/", 1)[-1]}})

    def reach(self, route):
        path = urlsplit(route.request.url).path
        if not path.endswith("/review") or route.request.method != "PATCH":
            return super().reach(route)
        body = route.request.post_data_json
        self.marked.append(body)
        if "review" in body:
            return route.fulfill(json=self.keep(body["review"]))
        if self.kept:
            return route.fulfill(json={"review": self.kept})
        started = {**self.review("running"), "request_id": body["request_id"]}
        if body.get("findings_to_agent"):
            started["audit"]["feedback"] = {"status": "live", "findings": []}
        return route.fulfill(json={**self.keep(started), "request": {"earlier": [], "question": TASK, "answer": ANSWER, "web_pages": [], "files": []}})


def look(page):
    """The field opened, as before writing: on a phone the chip stands in it."""
    if page.viewport_size["width"] < 700:
        page.locator("#questionInput").click()
        page.wait_for_timeout(500)


def close(page):
    """A click beside the menu; the keyboard would leave its ring in the pictures."""
    page.mouse.click(200, 90 if page.viewport_size["width"] < 700 else 700)
    expect(page.locator(MENU)).to_have_count(0)


def snap(page, name):
    page.mouse.move(2, 200)
    shot(page, name)


def reload_plans(page, computer, **providers):
    computer.devices[0]["providers"].update(providers)
    page.evaluate("() => App.connect.load({ force: true })")


def place_of(view):
    return "klein-hell" if view[0] == 320 else suffix(view)


def menu_level(page, *levels):
    for level in levels:
        page.locator(MENU).locator(f'[data-picker-level="{level}"]').click()
        page.wait_for_timeout(450)


# Who reads what, what follows and whose limit it uses, before the choice.
TERMS = {
    "de": {"other": "Claude liest den Chat und prüft die Antwort. ChatGPT verbessert sie danach einmal. Beides zählt auf dein jeweiliges Limit.",
           "same": "ChatGPT liest den Chat noch einmal, prüft die Antwort und verbessert sie einmal. Das zählt auf dasselbe Limit wie die Antwort.",
           "consens": "consens erhält den Chat bis zur jeweiligen Antwort und prüft sie ohne deine Dateien. ChatGPT verbessert sie danach einmal. "
                      "Zählt auf Tageskontingent und ChatGPT-Limit."},
    "en": {"other": "Claude reads the chat and checks the answer. ChatGPT then improves it once. Each uses its own limit.",
           "same": "ChatGPT reads the chat once more, checks the answer and improves it once. This uses the same limit as the answer.",
           "consens": "consens receives the chat up to each answer and checks it without your files. ChatGPT then improves it once. "
                      "Uses your daily allowance and ChatGPT limit."},
}


def look_around(page, view, language):
    tag = f"{place_of(view)}-{language}"
    menu = page.locator(MENU)
    pick(page, ASTRA)
    look(page)
    page.wait_for_timeout(300)
    snap(page, f"00-feld-ohne-wahl-{tag}")
    open_models(page)
    page.wait_for_timeout(500)
    snap(page, f"01-menue-ohne-wahl-{tag}")
    menu_level(page, "models")
    snap(page, f"02-modell-{tag}")
    menu.locator('[data-focus-key="back:overview"]').click()
    menu_level(page, "checker")
    snap(page, f"03-pruefer-quellen-{tag}")
    for number, source in enumerate(("other", "same", "consens"), 4):
        menu_level(page, f"checker:{source}")
        assert " ".join(menu.locator(".model-picker-checker-words p").all_inner_texts()) == TERMS[language][source]
        snap(page, f"0{number}-pruefer-{source}-{tag}")
        if menu.locator(".model-picker-plan-models > button").count() <= 4:
            assert menu.evaluate(IN_VIEW) == [], "nothing to scroll to before agreeing"
        button = menu.locator('[data-focus-key="checker-start"]').bounding_box()
        assert button["x"] + button["width"] <= page.viewport_size["width"] - (18 if view[0] < 700 else 0), "it ends where the rows end"
        if source == "other":
            start = menu.locator('[data-focus-key="checker-start"]')
            panel, button = menu.bounding_box(), start.bounding_box()
            assert button["y"] + button["height"] + 6 <= panel["y"] + panel["height"], "the button is not cut"
        if source == "consens":
            names = menu.locator(".model-picker-preset-name")
            assert names.evaluate_all("list => list.every(name => name.scrollWidth <= name.clientWidth + 1)"), "every name is whole"
            menu.locator('[data-focus-key="custom"]').click()
            page.wait_for_timeout(500)
            snap(page, f"06b-consens-eigene-{tag}")
            menu.locator('[data-focus-key="back:checker:consens"]').click()
            page.wait_for_timeout(400)
        menu.locator('[data-focus-key="back:checker"]').click()
        page.wait_for_timeout(300)
    menu_level(page, "checker:other")
    menu.locator('[data-focus-key="checker-start"]').click()
    page.wait_for_timeout(450)
    snap(page, f"07-menue-gewaehlt-{tag}")
    menu_level(page, "checker")
    snap(page, f"08-quellen-gewaehlt-{tag}")
    menu.locator('[data-picker-level="checker:other"]').click()
    page.wait_for_timeout(400)
    snap(page, f"09-pruefer-spaeter-{tag}")
    close(page)
    look(page)
    page.wait_for_timeout(400)
    snap(page, f"10-feld-gewaehlt-{tag}")


@pytest.mark.parametrize("view, language", [(DESKTOP, "de"), (PHONE_DARK, "de"), (DARK, "en"), (SMALL, "en")],
                         ids=["desktop", "handy", "englisch", "klein"])
def test_the_way_to_a_reviewer(browser, phase4_server, view, language):  # noqa: F811
    context, page = open_app(browser, phase4_server, Along(mac()), view, language=language)
    try:
        look_around(page, view, language)
    finally:
        context.close()


BEFORE = {"de": "ChatGPT kann die Antwort nach der Prüfung einmal überarbeiten. Beides zählt auf dein jeweiliges Limit.",
          "en": "ChatGPT can revise the answer once based on feedback. Each uses its own limit."}
# The panel scrolls on a computer, the sheet itself on a phone.
IN_VIEW = "menu => [menu, ...menu.querySelectorAll('.model-picker-panel')].filter(box => box.scrollHeight > box.clientHeight + 1).map(box => [box.className, box.scrollHeight, box.clientHeight])"
DEPTHS = {
    "de": {"answer": "Prüft nur Chat und Antwort.", "work": "Prüft am Ende auch Befehle und Dateiänderungen.",
           "along": "Prüft in Etappen. Meldet belegte Fehler beim nächsten Tool-Schritt und kann riskante Aktionen anhalten."},
    "en": {"answer": "Checks only the chat and the answer.", "work": "Also checks commands and file changes at the end.",
           "along": "Checks work in stages. Sends verified errors at the next tool step and can pause risky actions."},
}


@pytest.mark.parametrize("view, language", [(DESKTOP, "de"), (PHONE_DARK, "de"), (DARK, "en"), (SMALL, "en"), (SMALL, "de")],
                         ids=["desktop", "handy", "englisch", "klein", "klein-deutsch"])
def test_how_far_a_reviewer_looks(browser, phase4_server, view, language):  # noqa: F811
    context, page = open_app(browser, phase4_server, Along(mac(check=3)), view, language=language)
    menu, tag = page.locator(MENU), f"{place_of(view)}-{language}"
    try:
        pick(page, ASTRA)
        open_models(page)
        menu_level(page, "checker", "checker:other")
        row = menu.locator('[data-picker-level="checker-depth"]')
        options = menu.locator(".model-picker-depth-option")
        expect(row).to_contain_text("Normal")
        expect(menu.locator(".model-picker-checker-words p")).to_have_text(BEFORE[language])
        expect(menu.locator(".model-picker-checker-note")).to_have_text(DEPTHS[language]["work"])
        snap(page, f"40-tiefe-vor-der-wahl-{tag}")
        assert menu.evaluate(IN_VIEW) == [], "nothing to scroll to before agreeing"
        menu_level(page, "checker-depth")
        expect(options).to_have_count(3)
        expect(options.locator(".model-picker-option-description")).to_have_text(list(DEPTHS[language].values()))
        expect(options.nth(1)).to_have_attribute("aria-selected", "true")
        assert menu.evaluate(IN_VIEW) == [], "all three explanations fit"
        assert options.evaluate_all("rows => rows.every(el => el.scrollWidth <= el.clientWidth + 1)")
        snap(page, f"40b-stufen-{tag}")
        menu.locator('[data-focus-key="back:checker:other"]').click()
        expect(row).to_be_focused()
        menu.locator('[data-focus-key="checker-start"]').click()
        page.wait_for_timeout(400)
        expect(row).to_contain_text("Normal")
        assert row.evaluate("row => row.scrollWidth <= row.clientWidth + 1")
        snap(page, f"40a-tiefe-im-menü-{tag}")
        for index, depth in enumerate(("answer", "work", "along")):
            menu_level(page, "checker-depth")
            options.nth(index).click()
            expect(row).to_be_focused()
            expect(row).to_contain_text({"de": ["Schnell", "Normal", "Gründlich"], "en": ["Quick", "Normal", "Thorough"]}[language][index])
        expect(page.locator(CHIP)).to_have_accessible_name(re.compile("Live-Prüfung" if language == "de" else "Live review"))
        menu_level(page, "checker", "checker-depth")
        expect(options.last).to_have_attribute("aria-selected", "true")
        options.first.click()
        expect(row).to_be_focused()
        menu_level(page, "checker:other", "checker-depth")
        expect(options.first).to_have_attribute("aria-selected", "true")
        options.last.click()
        expect(row).to_be_focused()
        menu.locator('[data-focus-key="back:checker"]').click()
        menu_level(page, "checker:consens")
        expect(row).to_have_count(0)
    finally:
        context.close()


def test_native_plan_depth_and_reviewer(browser, phase4_server):
    context, page = open_app(browser, phase4_server, Along(mac(check=3)), PHONE_DARK, handheld=True,
                             before=host(native_chat=True) + chosen())
    try:
        pick(page, ASTRA)
        page.wait_for_function("() => snapshots.at(-1)?.menus && document.querySelector('#composerModelPicker.own-plan')")
        key, rows = native_menu(page, "model")
        more = titled(rows, "Modell und Stufe")
        assert more["detail"] == "Normal"
        models, depth = more["children"]
        assert [part["title"] for part in (models, depth)] == ["Modell", "Prüfstufe"]
        assert sum(item["checked"] for item in models["children"]) == 1
        assert [item["title"] for item in depth["children"]] == ["Schnell", "Normal", "Gründlich"]
        assert [item["detail"] for item in depth["children"]] == list(DEPTHS["de"].values())
        assert [item["checked"] for item in depth["children"]] == [False, True, False]
        assert command(page, "choice", key=key, index=depth["children"][2]["run"])
        assert page.evaluate("App.planChecker.view().depth") == "along"
        key, rows = native_menu(page, "reviewers")
        assert titled(rows, "Modell und Stufe")["detail"] == "Gründlich"
        # Every source is one row with its own model, the plan that answers last.
        # Its mark says whose it is; words stand there only for a source in the way.
        sources = rows[1]["children"]
        assert [row["mark"] for row in sources] == ["anthropic", "consens", "openai"]
        assert not any(row.get("detail") for row in sources)
        assert len({row["title"] for row in sources}) == len(sources) == 3
        assert [row["checked"] for row in sources] == [True, False, False]
        # One nobody agreed to yet says first who reads and whose limit it uses.
        assert command(page, "choice", key=key, index=sources[-1]["run"])
        expect(page.locator(MENU).locator('[data-focus-key="checker-start"]')).to_be_visible()
        page.keyboard.press("Escape")
        expect(page.locator(MENU)).to_have_count(0)
        page.wait_for_function("() => App.nativeNavigation.chatInFront() && snapshots.at(-1).surface === 'start'")
        key, rows = native_menu(page, "reviewers")
        assert rows[0]["title"] == "Antworten prüfen" and rows[0]["checked"]
        assert not rows[0].get("detail")
        assert command(page, "choice", key=key, index=rows[0]["run"])
        assert not any(row.get("title") == "Modell und Stufe" for row in menu_items(native_menu(page, "model")[1]))
        row = native_menu(page, "reviewers")[1][0]
        assert (row["checked"], row["detail"]) == (False, "Geplante Aufgaben behalten ihren eigenen Prüfer.")
    finally:
        context.close()


def scene(browser, server, view, computer=None, *, choice="", language="de", model=ASTRA, **more):
    """A page with this choice, the model picked and the field ready."""
    computer = computer or Along(mac())
    context, page = open_app(browser, server, computer, view, language=language, before=chosen(choice) if choice else "", **more)
    pick(page, model)
    look(page)
    page.wait_for_timeout(300)
    return context, page, computer


ALL = pytest.mark.parametrize("view, language", [(DESKTOP, "de"), (PHONE_DARK, "de"), (SMALL, "en"), (DARK, "en")],
                              ids=["desktop-de", "handy-de", "klein-en", "dunkel-en"])


@pytest.mark.parametrize("view", [DESKTOP, PHONE_DARK])
@pytest.mark.parametrize("own_models", ["always", "off"])
def test_the_switch_shows_what_it_did(browser, phase4_server, view, own_models):  # noqa: F811
    context, page, _ = scene(browser, phase4_server, view, Along(mac()), choice="other", language="en")
    menu = page.locator(MENU)
    switch = menu.get_by_role("switch", name="Reviewer")
    try:
        # The reviewers of consens' own models are a setting beside this one.
        page.evaluate("value => App.userSettings.set('reviewers', value)", own_models)
        open_models(page)
        menu_level(page, "checker")
        for on in (True, False, True):
            expect(switch).to_have_attribute("aria-checked", str(on).lower())
            # While its tooltip is shown the words stand in the other attribute (tooltip.js).
            assert (switch.get_attribute("title") or switch.get_attribute("data-tooltip-title")) == f"Switch the reviewers {'off' if on else 'on'}"
            assert (page.evaluate("App.userSettings.get('plan_checker')") != "off") is on
            snap(page, f"15-schalter-{'an' if on else 'aus'}-{own_models}-{place_of(view)}")
            page.evaluate("window.syncCustomModelPickers()")
            expect(switch).to_have_attribute("aria-checked", str(on).lower())
            expect(menu.get_by_text("Scheduled tasks keep their own reviewer.", exact=True)).to_have_count(0 if on else 1)
            switch.click()
            expect(switch).to_be_focused()
            assert not switch.evaluate("el => el.matches(':focus-visible')"), "the ring is the keyboard's"
        assert page.evaluate("App.userSettings.get('reviewers')") == own_models
        # Also changed elsewhere (another tab, the settings) while it is open.
        page.evaluate("App.planChecker.turn(true)")
        page.evaluate("window.syncCustomModelPickers()")
        expect(switch).to_have_attribute("aria-checked", "true")
    finally:
        context.close()


@ALL
def test_what_stands_beside_the_model(browser, phase4_server, view, language):  # noqa: F811
    tag = f"{place_of(view)}-{language}"
    for number, choice, computer, words in (
            ("11-feld-dasselbe-abo", "same", Along(mac()), {"de": "GPT-6.3-Astra prüft die Antwort", "en": "GPT-6.3-Astra checks the answer"}),
            ("12-feld-consens", "consens", Along(mac()), {"de": "2 KIs prüfen die Antwort", "en": "2 AIs check the answer"}),
            ("13-feld-fast-leer", "other", Along(mac(**left("claude", 0.09))), {"de": "Opus 5.6 prüft die Antwort", "en": "Opus 5.6 checks the answer"}),
            ("14-feld-leer", "other", Along(mac(**empty("claude"))), {"de": re.compile(r"^Claude prüft ab \d"), "en": re.compile("^Claude checks from ")})):
        context, page, _ = scene(browser, phase4_server, view, computer, choice=choice, language=language)
        try:
            expect(page.locator(CHIP)).to_have_accessible_name(words[language])
            if choice == "consens":
                # Never one of the maker that answers.
                assert page.locator("#composerReviewerIcons").get_attribute("data-models") == "consens:anthropic,gemini"
            # The model keeps its whole name beside whoever checks.
            cut = page.locator(".agent-model-picker .model-picker-display").evaluate(
                "el => [...el.querySelectorAll('*')].filter(item => item.getClientRects().length && item.scrollWidth > item.clientWidth + 1 && getComputedStyle(item).overflowX !== 'visible').map(item => `${item.className} ${item.textContent}`)")
            assert not cut or view[0] == 320, cut
            snap(page, f"{number}-{tag}")
            if view[0] > 700:
                # A long folder name gives way, not the model.
                page.locator(".composer-access-name").evaluate("el => { el.textContent = 'a-folder-with-a-very-long-name-2026'; }")
                assert page.locator(".agent-model-picker .model-picker-display-text").evaluate("el => el.scrollWidth <= el.clientWidth + 1")
                assert page.locator(".composer-access-name").evaluate("el => el.clientWidth") >= 60
            if "leer" in number:
                open_models(page)
                menu_level(page, "checker")
                snap(page, f"{number.replace('feld', 'menue')}-{tag}")
        finally:
            context.close()


@ALL
def test_a_used_up_daily_allowance(browser, phase4_server, view, language):  # noqa: F811
    context, page, _ = scene(browser, phase4_server, view, choice="consens", language=language)
    try:
        page.evaluate("""() => { App.tokenBudget.view = () => ({ state: "out" }); App.renderComposerMode(); }""")
        expect(page.locator(CHIP)).to_have_accessible_name(re.compile("^consens (prüft ab|checks from) "))
        open_models(page)
        menu_level(page, "checker")
        snap(page, f"15-consens-leer-menue-{place_of(view)}-{language}")
        assert page.evaluate("App.planChecker.source()") == "consens", "nothing moves to another source"
    finally:
        context.close()


@ALL
def test_with_one_plan_the_way_to_the_other_is_there(browser, phase4_server, view, language):  # noqa: F811
    computer = Along(mac(claude=provider("claude", "absent")))
    context, page, _ = scene(browser, phase4_server, view, computer, language=language)
    tag = f"{place_of(view)}-{language}"
    try:
        open_models(page)
        menu_level(page, "checker")
        snap(page, f"16-nur-ein-abo-{tag}")
        menu_level(page, "checker:other")
        snap(page, f"17-anderes-verbinden-{tag}")
        page.locator(MENU).locator('[data-focus-key="back:checker"]').click()
        menu_level(page, "checker:same")
        page.locator(MENU).locator('[data-focus-key="checker-start"]').click()
        assert page.evaluate("App.planChecker.source()") == "same"
    finally:
        context.close()


@VIEWS
def test_the_other_way_round(browser, phase4_server, view):  # noqa: F811
    """The choice turns with the plan that answers."""
    context, page, _ = scene(browser, phase4_server, view, choice="other", model=OPUS56)
    try:
        expect(page.locator(CHIP)).to_have_accessible_name("GPT-6.3-Astra prüft die Antwort")
        open_models(page)
        page.wait_for_timeout(500)
        snap(page, f"30-claude-antwortet-{suffix(view)}")
        menu_level(page, "checker", "checker:same")
        snap(page, f"31-claude-prueft-claude-{suffix(view)}")
    finally:
        context.close()


@VIEWS
def test_reviewers_that_are_away(browser, phase4_server, view):  # noqa: F811
    signed_out = {**provider("claude", "signed_out", "signed_out"), "models": CLAUDE}
    gone = {**provider("claude"), "models": CLAUDE[:2]}
    for name, computer, before, words in (
            ("32-abgemeldet", Along(mac(claude=signed_out)), "", "Claude prüft gerade nicht"),
            ("33-modell-weg", Along(mac(claude=gone)), "localStorage.setItem('consensio.planCheckerClaude.v1', 'claude-haiku-5.5');", "Prüfer neu wählen")):
        context, page = open_app(browser, phase4_server, computer, view, before=chosen("other") + before)
        try:
            pick(page, ASTRA)
            look(page)
            expect(page.locator(CHIP)).to_have_accessible_name(words)
            page.wait_for_timeout(300)
            snap(page, f"{name}-feld-{suffix(view)}")
            open_models(page)
            menu_level(page, "checker", "checker:other")
            snap(page, f"{name}-menue-{suffix(view)}")
        finally:
            context.close()


@VIEWS
def test_a_computer_that_is_off_keeps_the_choice(browser, phase4_server, view):  # noqa: F811
    context, page, computer = scene(browser, phase4_server, view, choice="other")
    try:
        computer.devices[0]["online"] = False
        page.evaluate("() => App.connect.load({ force: true })")
        expect(page.locator(CHIP)).to_have_accessible_name("Claude prüft gerade nicht")
        assert page.evaluate("App.planChecker.source()") == "other"
        snap(page, f"34-computer-aus-{suffix(view)}")
        computer.devices[0]["online"] = True
        page.evaluate("() => App.connect.load({ force: true })")
        expect(page.locator(CHIP)).to_have_accessible_name("Opus 5.6 prüft die Antwort")
    finally:
        context.close()


def carried(page):
    return page.evaluate("window.__asked.at(-1).body.check ?? null")


def begin(page, question=TASK):
    ask(page, question)
    chat = page.evaluate("window.__asked.at(-1).body.chat_id")
    frame(page, "accepted", chat_id=chat, turn_id="d" * 32)
    return chat


def finish(page, computer, chat, **more):
    """The answer ends as the program says it: with `check` where the page starts the reviewers."""
    frame(page, "delta", text=ANSWER)
    model = {"model_id": f"plan:chatgpt:{GPT[0]['id']}", "reasoning_effort": "medium"}
    done = turn(0xd, TASK, ANSWER, id="d" * 32, client_request_id=page.evaluate("window.__asked.at(-1).body.client_request_id"),
                completed_at=_iso(), agent_settings={**model, "label": GPT[0]["label"], "file_ids": [], "selection": model, **({"check": "consens"} if carried(page) else {})}, **more)
    computer.turns[chat] = [done]
    frame(page, "final", response=ANSWER, turn=done, chat_id=chat, turn_id="d" * 32,
          bookmark_meta=next((row for row in computer.chats if row["id"] == chat), None))
    page.evaluate("() => window.__end()")
    expect(page.locator("#agentAnswerBody")).to_contain_text("abgedeckt")


@pytest.mark.parametrize("source, model", [("other", f"plan:claude:{CLAUDE[0]['id']}"), ("same", f"plan:chatgpt:{GPT[0]['id']}"), ("consens", None)])
def test_a_message_says_who_checks(browser, phase4_server, source, model):  # noqa: F811
    context, page, _ = scene(browser, phase4_server, DESKTOP, choice=source)
    try:
        ask(page, TASK)
        assert carried(page) == {"source": source, "findings_to_agent": True, **({"model_id": model} if model else {})}
    finally:
        context.close()


def test_with_the_notes_kept_back_nobody_refines(browser, phase4_server):  # noqa: F811
    context, page, _ = scene(browser, phase4_server, DESKTOP)
    try:
        page.evaluate("() => App.userSettings.set('findings_to_agent', false)")
        open_models(page)
        menu_level(page, "checker", "checker:other")
        expect(page.locator(MENU)).to_contain_text(re.compile(r"Claude liest den Chat und prüft die Antwort\.\s*Das zählt auf dein Claude-Limit\."))
        expect(page.locator(MENU)).not_to_contain_text("verbessert")
        page.locator(MENU).locator('[data-focus-key="checker-start"]').click()
        close(page)
        ask(page, TASK)
        assert carried(page) == {"source": "other", "model_id": f"plan:claude:{CLAUDE[0]['id']}"}
    finally:
        context.close()


@VIEWS
def test_where_nothing_checks_by_itself(browser, phase4_server, view):  # noqa: F811
    """A program from before, and what the operator closed: the choice stays,
    the reason stands there, the message goes without it."""
    shut = {**OPEN, "chatgpt": ["consens"]}
    for name, computer, why in (("38-altes-programm", Along(mac(check=0)), "Das consens-Programm auf MacBook Pro ist veraltet"),
                                ("39-abgeschaltet", Along(mac(), checks=shut), "Automatisches Prüfen ist gerade abgeschaltet")):
        context, page, _ = scene(browser, phase4_server, view, computer, choice="other")
        try:
            expect(page.locator(CHIP)).to_have_accessible_name("Claude prüft gerade nicht")
            open_models(page)
            menu_level(page, "checker")
            menu = page.locator(MENU)
            expect(menu.locator('[data-picker-level="checker:same"]')).to_have_count(0)
            menu_level(page, "checker:other")
            expect(menu).to_contain_text(why)
            snap(page, f"{name}-{suffix(view)}")
            close(page)
            ask(page, TASK)
            assert carried(page) is None
            assert page.evaluate("App.planChecker.source()") == "other"
        finally:
            context.close()


def test_closed_for_all_there_is_no_choice(browser, phase4_server):  # noqa: F811
    context, page, _ = scene(browser, phase4_server, DESKTOP, Along(mac(), checks={}))
    try:
        expect(page.locator(CHIP)).to_be_hidden()
        ask(page, TASK)
        assert carried(page) is None
    finally:
        context.close()


@VIEWS
def test_consens_checks_by_itself_once(browser, phase4_server, view):  # noqa: F811
    """One reviewer objects, the other does not; what they found goes to the
    computer, which refines. A second window follows and starts nothing."""
    context, page, computer = scene(browser, phase4_server, view, choice="consens")
    try:
        finish(page, computer, begin(page))
        page.wait_for_function("() => Boolean(document.querySelector('.plan-check-stop'))")
        for _ in range(50):
            if computer.asked:
                break
            page.wait_for_timeout(100)
        [sent] = computer.asked
        assert sent["automatic"] is True and computer.marked[0]["findings_to_agent"] is True
        expect(page.locator("#agentAnswer .agent-activity-title")).not_to_contain_text("verfeinert")
        expect(page.locator("#agentAnswer .agent-review-status")).to_have_text("Antwort wird geprüft…")
        expect(page.locator(".plan-check-press")).to_have_count(0)
        snap(page, f"40-consens-prueft-{suffix(view)}")
        computer.at_consens = computer.review("succeeded", [(HAIKU, "completed", [{"quote": CLAIM, "kind": "doubtful", "note": NOTE}]), (SEEK, "completed", [])])
        expect(page.locator("#agentAnswerBody .cx-claim.is-audit")).to_have_count(1, timeout=10000)
        expect(page.locator(".plan-check-stop")).to_have_count(0)
        assert len(computer.asked) == 1
        page.wait_for_timeout(900)
        snap(page, f"35-uneinig-{suffix(view)}")
    finally:
        context.close()


@VIEWS
def test_an_automatic_check_waits_for_its_confirmation(browser, phase4_server, view):  # noqa: F811
    """The account chose consens before there was a confirmation. Nothing goes out, and the answer says why."""
    computer = Along(mac())
    context, page = open_app(browser, phase4_server, computer, view, language="de", before="".join(
        f"localStorage.setItem('consensio.{key}', '{value}');" for key, value in
        {"planChecker.v2": "consens", "planCheckerKnown.v1": "consens", "planCheckExplained.v1": "true"}.items()))
    try:
        pick(page, ASTRA)
        open_models(page)
        expect(page.locator(MENU).locator('[data-picker-level="checker"]')).to_contain_text("Nicht bestätigt")
        menu_level(page, "checker")
        expect(page.locator(MENU).locator(".model-picker-checker-note")).to_have_text("Die automatische Prüfung wartet auf deine Bestätigung.")
        snap(page, f"41-bestaetigung-menue-{suffix(view)}")
        close(page)
        look(page)
        chat = begin(page)
        assert carried(page) is None
        finish(page, computer, chat)
        enable = page.locator("#agentAnswer").get_by_role("button", name="Automatische Prüfung einschalten", exact=True)
        expect(enable).to_be_visible()
        hint = page.locator("#agentAnswer .plan-check-hint")
        expect(hint).to_have_text("Die automatische Prüfung wartet auf deine Bestätigung. consens erhält den Chat bis hierher und nutzt dein "
                                  "Tageskontingent. Künftige Antworten gehen dann von selbst an consens.")
        # A phone's innerWidth grows with content that is too wide: the view itself does not.
        assert page.evaluate("document.documentElement.scrollWidth") <= view[0]
        page.wait_for_timeout(900)
        assert not computer.asked and not computer.marked
        snap(page, f"42-bestaetigung-antwort-{suffix(view)}")
        with page.expect_response(lambda response: response.url.endswith("/agent/connect/reviews")):
            enable.click()
        assert len(computer.asked) == 1
        assert page.evaluate("[App.userSettings.get('plan_check_confirmed'), App.planChecker.source()]") == [True, "consens"]
    finally:
        context.close()


@VIEWS
def test_a_confirmed_check_says_why_it_did_not_begin(browser, phase4_server, view):  # noqa: F811
    computer = Along(mac())
    state, status = computer.state, {"chatgpt": "busy"}
    computer.state = lambda: {**state(), "review_status": status}
    context, page, _ = scene(browser, phase4_server, view, computer, choice="consens")
    try:
        finish(page, computer, begin(page))
        reason = page.locator("#agentAnswer .plan-check-words")
        expect(reason).to_contain_text("ausgelastet")
        page.wait_for_timeout(900)
        snap(page, f"43-ausgelastet-{suffix(view)}")
        assert not computer.asked
        status["chatgpt"] = "ready"
        page.evaluate("App.connect.load({force:true})")
        again = page.locator("#agentAnswer").get_by_role("button", name="Von consens prüfen lassen", exact=True)
        expect(again).to_be_visible()
        assert not computer.asked
        with page.expect_response(lambda response: response.url.endswith("/agent/connect/reviews")):
            again.click()
        assert len(computer.asked) == 1
    finally:
        context.close()


def test_a_reviewer_that_fails_leaves_the_other_ones_notes(browser, phase4_server):  # noqa: F811
    context, page, computer = scene(browser, phase4_server, DESKTOP, choice="consens")
    try:
        finish(page, computer, begin(page))
        page.wait_for_function("() => Boolean(document.querySelector('.plan-check-stop'))")
        page.wait_for_timeout(500)
        computer.at_consens = computer.review("partial", [(HAIKU, "completed", [{"quote": CLAIM, "kind": "doubtful", "note": NOTE}]), (SEEK, "failed", [])])
        expect(page.locator("#agentAnswerBody .cx-claim.is-audit")).to_have_count(1, timeout=10000)
        expect(page.locator("#agentAnswer .agent-review-status")).to_have_text("1 von 2 geprüft")
        expect(page.locator(".plan-check-press")).to_have_count(0)
    finally:
        context.close()


@VIEWS
def test_another_reviewer_in_the_middle_of_a_chat(browser, phase4_server, view):  # noqa: F811
    context, page, computer = scene(browser, phase4_server, view, choice="other")
    try:
        begin(page)
        frame(page, "delta", text=ANSWER)
        page.wait_for_timeout(500)
        open_models(page)
        menu_level(page, "checker")
        expect(page.locator(MENU)).to_contain_text("Die laufende Antwort behält ihre Einstellungen")
        snap(page, f"36-waehrend-der-antwort-gewechselt-{suffix(view)}")
        menu_level(page, "checker:same")
        page.locator(MENU).locator('[data-focus-key="checker-start"]').click()
        close(page)
        look(page)
        expect(page.locator(CHIP)).to_have_accessible_name("GPT-6.3-Astra prüft die Antwort")
        assert carried(page)["source"] == "other", "the answer that runs keeps the one it began with"
    finally:
        context.close()


def test_a_second_chat_cannot_turn_on_the_first_chats_reviewer(browser, phase4_server):
    context, page, computer = scene(browser, phase4_server, DESKTOP)
    try:
        first = begin(page)
        assert carried(page) is None
        finish(page, computer, first)
        page.locator("#newRunButton").click()
        open_models(page)
        menu_level(page, "checker", "checker:other")
        page.locator(MENU).locator('[data-focus-key="checker-start"]').click()
        close(page)
        page.evaluate("() => { window.__frame = null; }")
        second = begin(page, "Zweite Frage")
        assert second != first and carried(page)["source"] == "other"
        page.locator(f'#bookmarksContainer .bookmark[data-id="pc_{MAC}_{first}"] > p').click()
        expect(page.locator("#agentAnswerBody")).to_contain_text("abgedeckt")
        visible = page.locator(CHIP).get_attribute("data-checker")
        page.evaluate("() => { window.__frame = null; }")
        ask(page, "Und die letzte Zeile?")
        assert page.evaluate("window.__asked.at(-1).body.chat_id") == first
        assert (visible, carried(page)) == ("off", None)
    finally:
        context.close()


def test_two_live_chats_keep_separate_reviewer_switches(browser, phase4_server):
    context, page, _ = scene(browser, phase4_server, DESKTOP, choice="other")
    try:
        begin(page)
        first = page.evaluate("App.runRegistry.visible().runId")
        assert carried(page)["source"] == "other"
        page.locator("#newRunButton").click()
        page.evaluate("() => { App.planChecker.turn(false); window.__frame = null; }")
        begin(page, "Andere Aufgabe")
        second = page.evaluate("App.runRegistry.visible().runId")
        assert carried(page) is None
        for run, state in ((first, "on"), (second, "off"), (first, "on")):
            page.locator(f'.bookmark.run-entry[data-run-id="{run}"] > p').click()
            expect(page.locator(CHIP)).to_have_attribute("data-checker", state)
        assert page.evaluate("window.__asked.length") == 2
    finally:
        context.close()


def test_native_reviewer_menu_keeps_a_locked_lineup_locked(browser, phase4_server):
    context, page = open_app(browser, phase4_server, Along(mac(check=3)), PHONE_DARK, handheld=True,
                             before=host(native_chat=True) + chosen("consens"))
    try:
        pick(page, ASTRA)
        page.wait_for_function("() => snapshots.at(-1)?.menus && document.querySelector('#composerModelPicker.own-plan')")
        page.evaluate("""() => { App.state.set("isUserPro", false, "userTier"); window.offered = [];
            App.showProFeatureModal = name => offered.push(name); }""")
        before = page.evaluate("App.userSettings.get('consensus_preset')")
        key, rows = native_menu(page, "reviewers")
        locked = titled(rows, "Hohe Qualität")
        assert locked["symbol"] == "lock"
        assert command(page, "choice", key=key, index=locked["run"])
        assert len(page.evaluate("offered")) == 1
        assert page.evaluate("App.userSettings.get('consensus_preset')") == before
    finally:
        context.close()
