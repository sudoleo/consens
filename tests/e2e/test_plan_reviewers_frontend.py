"""Who checks the answers of the user's own plans, in the built page: choosing
one of three sources, the words beside the model in every situation, the pause,
and what stands under the answer.

The computer is played by `Along`. No model, provider or Firestore is reached.
"""
import re

import pytest
from playwright.sync_api import expect
from test_phase4_frontend import phase4_server  # noqa: F401 - pytest finds the server here
from test_connect_frontend import (
    DARK, DESKTOP, MAC, MENU, OPUS as WRITE_CLAUDE, PHONE_DARK, SOL, _iso, ask, device, frame, open_app, open_models, pick, provider, shot, suffix, turn,
)
from test_connect_access import FOLDERS, Station
from test_plan_review_frontend import OPUS

from app.services import agent_audit

VIEWS = pytest.mark.parametrize("view", [DESKTOP, PHONE_DARK], ids=suffix)


def chosen(source="other", **models):
    """The account's choice as an earlier visit left it."""
    lines = {"planChecker.v2": source, "planCheckerKnown.v1": source, **{f"planChecker{plan.capitalize()}.v1": model for plan, model in models.items()}}
    return "".join(f"localStorage.setItem('consensio.{key}', '{value}');" for key, value in lines.items())


def models(*labels):
    return [{"id": label.lower().replace(" ", "-"), "label": label, "efforts": ["low", "medium", "high"], "default": not index} for index, label in enumerate(labels)]


# As many as the plans really have: the menu has to hold them.
GPT = models("GPT-6.3-Astra", "GPT-6.2-Astra", "GPT-6.2-Sol", "GPT-6.1-Terra", "GPT-6.1-Sol", "GPT-6-Astra", "GPT-6-Sol", "GPT-6-Luna")
CLAUDE = models("Claude Opus 5.6", "Claude Sonnet 5.6", "Claude Haiku 5.5", "Claude Fable 5.2")
ASTRA, OPUS56 = f"plan:chatgpt:gpt-6.3-astra#{MAC}", f"plan:claude:claude-opus-5.6#{MAC}"
SMALL = (320, 640, "light")
GPT_ASTRA = ("openai", "GPT-6.3-Astra", {"model": "gpt-6.3-astra", "label": "GPT-6.3-Astra"})
LISTS = {"chatgpt": GPT, "claude": CLAUDE}


def mac(**providers):
    """ChatGPT tells no program how much of a plan is left (docs/connect.md): no usage there."""
    return device(**{"claude": {**provider("claude"), "models": CLAUDE}, "chatgpt": {**provider("chatgpt"), "models": GPT, "usage": []}} | providers)

CHIP = "#composerReviewers"
TASK = "Der Export verliert bei großen Dateien die letzten Zeilen. Finde den Fehler und behebe ihn."
ANSWER = ("Der Fehler ist behoben. Der Export hat die Datei geschlossen, bevor der letzte Block geschrieben war. "
          "Jetzt wartet er darauf.\n\n"
          "Geändert habe ich nur `export.py`. Alle 42 Tests laufen durch. "
          "Dateien über 2 GB sind damit ebenfalls abgedeckt.")
CLAIM = "Dateien über 2 GB sind damit ebenfalls abgedeckt."
NOTE = "Kein Test und kein Schritt hat eine Datei über 2 GB geprüft. Der größte Testfall hat 80 MB."
STEP = "Der neue Test prüft nur, dass eine Datei entsteht. Dass keine Zeile fehlt, prüft er nicht."
HOLD = {"id": "a1b2c3d4e5f6", "kind": "review", "timeout_seconds": 43200, "model": "Opus 5.6", "command": "rm -rf ./exports && python export.py --all",
        "reason": "Der Befehl löscht den ganzen Ordner mit den Exporten. Du hast nur nach dem Fehler gefragt.", "ran": False}


def step(number, name, **more):
    return {"version": 1, "step_id": "work", "id": f"tool{number}", "kind": "tool", "name": name, "status": "succeeded", **more}


WORK = [step(1, "vm_read_file", path="export.py"),
        step(2, "vm_exec", command="pytest tests/test_export.py", exit_code=1, output="1 failed, 41 passed"),
        step(3, "vm_edit_file", path="export.py"),
        step(4, "vm_exec", command="pytest", exit_code=0, output="42 passed")]
NOW = {**WORK[3], "status": "running", "output": "", "exit_code": None}


def left(plan, share, **more):
    """A plan with this share of its five hours left."""
    return {plan: {**provider(plan, used=(round(1 - share, 2), 0.41)), "models": LISTS[plan], **more}}


def empty(plan, **when):
    item = {**provider(plan, "limited", "limit_reached", used=(1, 0.41)), "models": LISTS[plan]}
    item["usage"][0]["resets_at"] = _iso(**(when or {"hours": 2, "minutes": 10}))
    return {plan: item}


def checked(status, *, found=True, work=True, until=None, by=OPUS, usage=None, live=True, source="plan", **failure):
    """The check as the program on the computer writes it down."""
    key, label, model = by
    state = {"succeeded": "completed", "running": "running"}.get(status, "failed")
    marks = [{"quote": CLAIM, "kind": "doubtful", "note": NOTE}] if found else []
    claims, unplaced, _ = agent_audit.place_marks(ANSWER, [(label, marks, False)])
    process = [{"model": label, "kind": "incomplete", "note": STEP, "entry": 6, "entry_kind": "tool", "entry_name": "vm_edit_file", "live": True}]
    return {"version": 1, "mode": "audit", "status": status, "source": source, "live": live, "request_id": "live-1", "answer_hash": "a" * 64,
            "answer_version": 1, "comparisons": [], "created_at": _iso(), "versions": [{"id": 1, "text": ANSWER, "hash": "a" * 64}],
            **({"checked_until": until} if until else {}),
            "audit": {"reviewers": [{"provider": key, "provider_label": label, "model": model, "status": state,
                                     **({"usage": usage} if usage else {}),
                                     **({"failure": failure} if failure else {})}],
                      "claims": claims, "unplaced": unplaced, "process": process if work else []}}


class Along(Station):
    """The follow-up of a running check, and the answer to a pause."""
    review = None
    held = None

    def reach(self, route):
        path = route.request.url.split("?")[0]
        if path.endswith("/live") and self.review:
            done = self.review["status"] != "running"
            return route.fulfill(json={"known": True, "done": done, "last_seq": 1, "more": False,
                                       "events": [{"seq": 1, "type": "final" if done else "accepted", "data": {"review": self.review}}]})
        if path.endswith("/hold"):
            self.held = route.request.post_data_json
            return route.fulfill(json={"status": "ok"})
        return super().reach(route)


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


def begin(page, computer, steps=(*WORK[:3], NOW), question=TASK):
    ask(page, question)
    chat = page.evaluate("window.__asked[0]")["body"]["chat_id"]
    frame(page, "accepted", chat_id=chat, turn_id="d" * 32)
    for item in steps:
        frame(page, "activity", **item)
    page.wait_for_timeout(700)
    return chat


def finish(page, computer, chat, review, plan="chatgpt"):
    frame(page, "delta", text=ANSWER)
    first = LISTS[plan][0]
    settings = {"model_id": f"plan:{plan}:{first['id']}", "label": first["label"], "reasoning_effort": "medium", "file_ids": [],
                "selection": {"model_id": f"plan:{plan}:{first['id']}", "reasoning_effort": "medium"}}
    done = turn(0xd, TASK, ANSWER, plan, id="d" * 32, client_request_id=page.evaluate("window.__asked[0]")["body"]["client_request_id"],
                agent_activity=WORK, agent_review=review, agent_settings=settings)
    computer.turns[chat] = [done]
    computer.review = review
    frame(page, "final", response=ANSWER, turn=done, chat_id=chat, turn_id="d" * 32,
          bookmark_meta=next(row for row in computer.chats if row["id"] == chat))
    page.evaluate("() => window.__end()")
    expect(page.locator("#agentAnswerBody")).to_contain_text("abgedeckt")
    page.wait_for_timeout(1200)


def place_of(view):
    return "klein-hell" if view[0] == 320 else suffix(view)


def menu_level(page, *levels):
    for level in levels:
        page.locator(MENU).locator(f'[data-picker-level="{level}"]').click()
        page.wait_for_timeout(450)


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
        snap(page, f"0{number}-pruefer-{source}-{tag}")
        button = menu.locator('[data-focus-key="checker-start"]').bounding_box()
        assert button["x"] + button["width"] <= page.viewport_size["width"] - (18 if view[0] < 700 else 0), "it ends where the rows end"
        if source == "other":
            start = menu.locator('[data-focus-key="checker-start"]')
            panel, button = menu.bounding_box(), start.bounding_box()
            assert button["y"] + button["height"] + 6 <= panel["y"] + panel["height"], "the button is not cut"
            menu.locator('[data-focus-key="checker-why"]').click()
            page.wait_for_timeout(500)
            assert abs(menu.bounding_box()["height"] - panel["height"]) < 2, "the menu stands still"
            snap(page, f"04b-warum-{tag}")
            menu.locator('[data-focus-key="back:checker:other"]').click()
            page.wait_for_timeout(400)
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


@ALL
def test_what_stands_beside_the_model(browser, phase4_server, view, language):  # noqa: F811
    tag = f"{place_of(view)}-{language}"
    for number, choice, computer, words in (
            ("11-feld-dasselbe-abo", "same", Along(mac()), {"de": "GPT-6.3-Astra prüft mit", "en": "GPT-6.3-Astra checks along"}),
            ("12-feld-consens", "consens", Along(mac()), {"de": "2 KIs prüfen die Antwort", "en": "2 AIs check the answer"}),
            ("13-feld-fast-leer", "other", Along(mac(**left("claude", 0.09))), {"de": "Opus 5.6 prüft die Antwort", "en": "Opus 5.6 checks the answer"}),
            ("14-feld-leer", "other", Along(mac(**empty("claude"))), {"de": re.compile(r"^Claude prüft ab \d"), "en": re.compile("^Claude checks from ")})):
        context, page, _ = scene(browser, phase4_server, view, computer, choice=choice, language=language)
        try:
            expect(page.locator(CHIP)).to_have_accessible_name(words[language])
            # The model keeps its whole name beside whoever checks.
            cut = page.locator(".agent-model-picker .model-picker-display").evaluate(
                "el => [...el.querySelectorAll('*')].filter(item => item.getClientRects().length && item.scrollWidth > item.clientWidth + 1 && getComputedStyle(item).overflowX !== 'visible').map(item => `${item.className} ${item.textContent}`)")
            assert not cut or view[0] == 320, cut
            snap(page, f"{number}-{tag}")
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


@ALL
def test_from_the_work_to_the_result(browser, phase4_server, view, language):  # noqa: F811
    context, page, computer = scene(browser, phase4_server, view, choice="other", language=language)
    tag = f"{place_of(view)}-{language}"
    try:
        chat = begin(page, computer)
        page.wait_for_timeout(1500)
        snap(page, f"20-arbeit-laeuft-{tag}")
        finish(page, computer, chat, checked("running", found=False, work=False))
        expect(page.locator("#agentAnswer .plan-check-run")).to_be_visible()
        snap(page, f"21-antwort-wird-geprueft-{tag}")
        computer.review = checked("succeeded", usage={"under": 0.02})
        mark = page.locator("#agentAnswerBody .cx-claim")
        expect(mark).to_have_text(CLAIM)
        expect(page.locator(".plan-check-press")).to_have_count(0)
        page.wait_for_timeout(1200)
        snap(page, f"22-ergebnis-{tag}")
        page.locator('#agentAnswer .agent-evidence-link[data-section="differences"]').click()
        if view[0] < 700:
            page.get_by_role("button", name=re.compile("^(Alle 2 Anmerkungen|All 2 notes)")).click()
        expect(page.locator(".agent-evidence-footer .agent-review-used").last).to_be_visible()
        page.wait_for_timeout(700)
        snap(page, f"23-anmerkungen-{tag}")
    finally:
        context.close()


@pytest.mark.parametrize("name, choice, review", [
    ("24-ohne-einwand-claude", "other", {"usage": {"under": 0.01}}),
    ("25-ohne-einwand-dasselbe-abo", "same", {"by": GPT_ASTRA, "usage": {"work": 0.09}}),
    ("26-ohne-einwand-chatgpt", "other", {"by": GPT_ASTRA, "usage": {"cached": 0.8}}),
    ("27-ohne-einwand-consens", "consens", {"usage": {"allowance": 0.02}, "live": False, "source": "consens"}),
], ids=["claude", "dasselbe", "chatgpt", "consens"])
@VIEWS
def test_without_objections_it_says_what_it_used(browser, phase4_server, view, name, choice, review):  # noqa: F811
    writes = "claude" if "chatgpt" in name else "chatgpt"
    context, page, computer = scene(browser, phase4_server, view, choice=choice, model=OPUS56 if writes == "claude" else ASTRA)
    try:
        chat = begin(page, computer)
        finish(page, computer, chat, checked("succeeded", found=False, work=False, **review), plan=writes)
        page.locator("#agentAnswer .agent-activity-title").click()
        used = page.locator(".agent-activity-insight .agent-review-used").first
        expect(used).to_be_visible()
        used.scroll_into_view_if_needed()
        page.wait_for_timeout(500)
        snap(page, f"{name}-{suffix(view)}")
    finally:
        context.close()


@ALL
def test_a_risky_step_waits_for_the_user(browser, phase4_server, view, language):  # noqa: F811
    context, page, computer = scene(browser, phase4_server, view, choice="other", language=language)
    try:
        begin(page, computer, [*WORK[:3], step(9, "vm_exec", command=HOLD["command"], status="cancelled")])
        frame(page, "activity", version=1, kind="hold", id=f"hold/hold-{HOLD['id']}", state="waiting", halt="harm", reviewer="Opus 5.6")
        expect(page.locator(".agent-hold-step:visible")).to_contain_text("Pausiert von Opus 5.6" if language == "de" else "Paused by Opus 5.6")
        frame(page, "hold", hold={**HOLD, "at": _iso()})
        card = page.locator("#agentHold .agent-hold-card")
        expect(card).to_contain_text("löscht den ganzen Ordner")
        page.wait_for_timeout(700)
        snap(page, f"28-angehalten-{place_of(view)}-{language}")
        card.locator(".agent-hold-continue").click()
        expect(card).to_have_count(0)
        assert computer.held["action"] == "continue" and computer.held["id"] == HOLD["id"]
    finally:
        context.close()


@VIEWS
def test_a_limit_that_ends_during_the_work_leaves_the_work_alone(browser, phase4_server, view):  # noqa: F811
    context, page, computer = scene(browser, phase4_server, view, choice="other")
    try:
        chat = begin(page, computer)
        reload_plans(page, computer, **empty("claude"))
        reset = computer.devices[0]["providers"]["claude"]["usage"][0]["resets_at"]
        finish(page, computer, chat, checked("failed", found=False, until=_iso(minutes=-6), code="limit_reached", resets_at=reset))
        expect(page.locator("#agentAnswer .plan-check-words")).to_have_text(
            re.compile(r"^Claude hat bis \d\d:\d\d mitgeprüft und kann ab .*\d\d:\d\d die fertige Antwort prüfen\.$"))
        snap(page, f"29-limit-waehrenddessen-leer-{suffix(view)}")
        assert not [path for _, path in computer.calls if "/reviews" in path], "nothing goes to consens by itself"
    finally:
        context.close()


@VIEWS
def test_the_other_way_round(browser, phase4_server, view):  # noqa: F811
    """The choice turns with the plan that answers."""
    context, page, _ = scene(browser, phase4_server, view, choice="other", model=OPUS56)
    try:
        expect(page.locator(CHIP)).to_have_accessible_name("GPT-6.3-Astra prüft mit")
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
        page.wait_for_timeout(800)
        expect(page.locator(CHIP)).to_have_accessible_name("Opus 5.6 prüft mit")
        snap(page, f"34-computer-aus-{suffix(view)}")
    finally:
        context.close()


@VIEWS
def test_two_reviewers_that_disagree(browser, phase4_server, view):  # noqa: F811
    """consens' two: one objects, the other does not. Both are named, nobody decides for the reader."""
    context, page, computer = scene(browser, phase4_server, view, choice="consens")
    try:
        chat = begin(page, computer)
        review = checked("succeeded", work=False, live=False, source="consens", usage={"allowance": 0.02})
        review["audit"]["reviewers"].append({"provider": "openai", "provider_label": "OpenAI", "model": {"model": "luna", "label": "GPT-6 Luna"}, "status": "completed"})
        finish(page, computer, chat, review)
        page.locator('#agentAnswer .agent-evidence-link[data-section="differences"]').click()
        page.wait_for_timeout(600)
        if view[0] < 700 and page.get_by_role("button", name=re.compile("^Alle ")).count():
            page.get_by_role("button", name=re.compile("^Alle ")).first.click()
        page.wait_for_timeout(700)
        snap(page, f"35-uneinig-{suffix(view)}")
    finally:
        context.close()


@VIEWS
def test_another_reviewer_in_the_middle_of_a_chat(browser, phase4_server, view):  # noqa: F811
    context, page, computer = scene(browser, phase4_server, view, choice="other")
    try:
        chat = begin(page, computer)
        page.wait_for_timeout(800)
        open_models(page)
        menu_level(page, "checker")
        expect(page.locator(MENU)).to_contain_text("Die laufende Antwort behält ihre Einstellungen")
        snap(page, f"36-waehrend-der-antwort-gewechselt-{suffix(view)}")
        menu_level(page, "checker:same")
        page.locator(MENU).locator('[data-focus-key="checker-start"]').click()
        close(page)
        look(page)
        expect(page.locator(CHIP)).to_have_accessible_name("GPT-6.3-Astra prüft mit")
        finish(page, computer, chat, checked("succeeded", found=False, work=False, usage={"under": 0.01}))
        # What was running was checked by the one it began with.
        assert page.evaluate("App.agentChat.openChat()") == f"pc_{MAC}_{chat}"
        snap(page, f"37-danach-{suffix(view)}")
    finally:
        context.close()
