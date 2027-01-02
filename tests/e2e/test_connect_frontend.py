"""Own plans in the built page (docs/connect.md): set-up, model menu, chats on
the user's computer, settings.

The computer is played by `Computer`: the server's routes for it and its own
chats, as the contract describes them. Nothing here reaches consens' models, a
provider or Firestore.
"""
import json
import os
import re
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

import pytest
from playwright.sync_api import expect
from test_ios_navigation import host, menu_items, native_menu
from test_phase4_frontend import phase4_server, _json, _real_firebase_page, _route_account_settings  # noqa: F401 - pytest finds the server here

from app.services.llm.agent_client import agent_model_options

SITE = "https://www.consens.io"
MAC = "a1b2c3d4e5f60718"
DESKTOP = (1280, 860, "light")
DARK = (1280, 860, "dark")
PHONE = (390, 844, "light")
PHONE_DARK = (390, 844, "dark")


def midday():
    """A zone where it is around noon right now: "in two hours" is today there, at whatever hour the tests run."""
    hours = datetime.now(timezone.utc).hour - 12
    return f"Etc/GMT{hours:+d}" if hours else "Etc/GMT"


def _iso(**delta):
    return (datetime.now(timezone.utc) + timedelta(**delta)).isoformat()


BUDGET = {"limit": 660000, "used": 251000, "remaining": 409000}
MODELS = {
    "claude": [
        {"id": "opus", "label": "Claude Opus 5.6", "efforts": ["low", "medium", "high"], "default": True},
        {"id": "sonnet", "label": "Claude Sonnet 5.2", "efforts": ["low", "medium", "high"], "default": False},
    ],
    "chatgpt": [
        {"id": "gpt-5.6-sol", "label": "GPT-5.6 Sol", "efforts": ["low", "medium", "high", "xhigh"], "default": True},
        {"id": "gpt-5.6-terra", "label": "GPT-5.6 Terra", "efforts": ["low", "medium", "high"], "default": False},
    ],
}


def provider(plan, state="ready", detail="", used=(0.38, 0.61)):
    ready = state in ("ready", "limited")
    return {
        "state": state, "detail": detail, "models": MODELS[plan] if ready else [],
        "account": "m…k@g…l.com" if ready else "", "plan": {"claude": "max", "chatgpt": "plus"}[plan] if ready else "",
        "usage": [{"window": "five_hour", "used": used[0], "resets_at": _iso(hours=2, minutes=10)},
                  {"window": "seven_day", "used": used[1], "resets_at": _iso(days=3)}] if ready else [],
        "usage_at": _iso(minutes=-1) if ready else "",
    }


def device(id=MAC, name="MacBook Pro", online=True, platform="mac", check=3, **providers):
    return {**({"check": check} if check else {}), "id": id, "name": name, "platform": {"mac": "macos"}.get(platform, platform), "version": "1.0.0", "online": online,
            "last_seen_at": _iso(minutes=0 if online else -140), "update_required": False,
            "providers": {"claude": provider("claude"), "chatgpt": provider("chatgpt"), **providers}}


def chat_row(number, title, **more):
    return {"id": f"{number:032x}", "title": title, "query": title, "title_source": "", "mode": "Agent",
            "pinned": False, "pinned_at": None, "timestamp": _iso(hours=-number * 5), "archived": False, **more}


def turn(number, question, answer, plan="chatgpt", failure=None, **more):
    model = MODELS[plan][0]
    return {
        "id": f"{number:032x}", "question": question, "consensus": answer, "assistant_response": answer, "mode": "Agent",
        "execution_mode": "agent", "status": "failed" if failure else "completed", "client_request_id": f"req-{number}",
        "created_at": _iso(minutes=-5), "completed_at": _iso(minutes=-4), "position": number, "agent_activity": [],
        "agent_settings": {"model_id": f"plan:{plan}:{model['id']}", "label": model["label"], "reasoning_effort": "medium",
                           "file_ids": [], "selection": {"model_id": f"plan:{plan}:{model['id']}", "reasoning_effort": "medium"}},
        **({"agent_failure": failure} if failure else {}), **more,
    }


# The live answer stays open until the test ends it, so the stream is played
# inside the page: Playwright can only fulfil a request as a whole.
STREAM = r"""
(() => {
  const original = window.fetch;
  window.fetch = (url, options = {}) => {
    if (!/^\/connect\/d\/[^/]+\/agent$/.test(String(url)) || options.method !== 'POST') return original(url, options);
    (window.__asked ||= []).push({ url, body: JSON.parse(options.body), headers: { ...options.headers } });
    if (window.__refuse) {
      const { status, ...body } = window.__refuse;
      return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
    }
    let seq = 0;
    const encoder = new TextEncoder();
    const stream = new ReadableStream({ start(controller) {
      window.__frame = (type, data) => controller.enqueue(encoder.encode(`id: ${++seq}\nevent: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`));
      window.__end = () => { try { controller.close(); } catch (_) { /* already over */ } };
      options.signal?.addEventListener('abort', () => { try { controller.error(new DOMException('Stopped', 'AbortError')); } catch (_) { /* over */ } });
    } });
    return Promise.resolve(new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }));
  };
})();
"""


def setup_lines(code):
    """The same lengths and line breaks in the browser fixtures and the illustrated guide."""
    script = f"{SITE}/static/connect/install.sh"
    unix = (
        f"if command -v curl >/dev/null; then curl -fsSL {script} | sh -s -- {code}; "
        f"elif command -v wget >/dev/null; then wget -qO- {script} | sh -s -- {code}; "
        "else echo 'Bitte curl oder wget installieren. / Please install curl or wget.' >&2; fi"
    )
    windows = (
        "if ($ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage') { "
        "Write-Error 'PowerShell ist eingeschraenkt. Frage deine IT. / PowerShell is restricted. Ask IT.' "
        f"}} else {{ & ([scriptblock]::Create((irm {SITE}/static/connect/install.ps1))) {code} }}"
    )
    return {"mac": unix, "linux": unix, "windows": windows}


class Computer:
    """The server's routes for the user's computers, and one computer's chats."""

    def __init__(self, *devices, chats=(), turns=None, access=("claude", "chatgpt"), saved=(), consent=True, apps=None, mail=False):
        self.saved, self.consent, self.apps = list(saved), consent, apps or {}
        self.devices, self.chats, self.turns, self.access = list(devices), list(chats), dict(turns or {}), access
        self.step = self.reason = ""
        self.pairing, self.calls, self.uploads, self.notes, self.help, self.mail = "waiting", [], [], [], False, mail

    def routes(self):
        return {
            "**/user_status": lambda route: _json(route, {
                "tier": "free", "is_pro": False, "agent_access": True, "ai_consent": self.consent, "connect": {plan: True for plan in self.access}}),
            "**/bookmarks?limit*": lambda route: _json(route, {"status": "success", "bookmarks": self.saved, "pinned": [],
                                                               "has_more": False, "next_cursor": None}),
            "**/agent/connect": lambda route: _json(route, self.state()),
            "**/agent/connect/**": self.manage,
            "**/connect/d/**": self.reach,
        }

    def state(self):
        return {"enabled": bool(self.access), "providers": list(self.access), "checks": {plan: ["other", "same", "consens"] for plan in self.access}, "devices": self.devices, "apps": self.apps, "mail": self.mail,
                **({"help": True} if self.help else {})}

    def manage(self, route):
        method, path = route.request.method, urlsplit(route.request.url).path
        self.calls.append((method, path))
        if path.endswith("/pairings"):
            code = "K7RQM-4WXTH"
            number = self.calls.count(("POST", path))
            return _json(route, {"pairing_id": f"p{number}", "code": code, "expires_at": _iso(minutes=10),
                                 "commands": setup_lines(code)}, 201)
        if path.endswith("/setup-mail"):
            return _json(route, {"status": "sent"})
        if "/pairings/" in path:
            if method == "DELETE" or self.reason:
                self.pairing = "expired"
            return _json(route, {"status": self.pairing, "device_id": self.devices[-1]["id"] if self.pairing == "connected" else None,
                                 **({"step": self.step} if self.step else {}), **({"reason": self.reason} if self.reason else {})})
        found = next((item for item in self.devices if item["id"] == path.split("/")[4]), None)
        if path.endswith("/login"):
            found["providers"]["chatgpt"] = provider("chatgpt", "signing_in")
            return _json(route, {"status": "sent"})
        if path.endswith("/logout"):
            found["providers"]["chatgpt"] = provider("chatgpt", "signed_out", "signed_out")
            return _json(route, {"status": "sent"})
        if method == "DELETE":
            self.devices.remove(found)
        if method == "PATCH":
            found["name"] = json.loads(route.request.post_data)["name"]
        return _json(route, {"status": "ok"})

    def reach(self, route):
        request = route.request
        parts = urlsplit(request.url)
        _, _, _, owner, *rest = parts.path.split("/")
        self.calls.append((request.method, parts.path))
        computer = next((item for item in self.devices if item["id"] == owner), None)
        if not computer:
            return _json(route, {"error": "x", "code": "not_found"}, 404)
        if not computer["online"]:
            return _json(route, {"error": "x", "code": "device_offline"}, 503)
        path = "/".join(rest)
        if path == "bookmarks":
            limit = int(parse_qs(parts.query).get("limit", ["35"])[0])
            return _json(route, {"status": "success", "bookmarks": [c for c in self.chats if not c["pinned"]][:limit],
                                 "pinned": [c for c in self.chats if c["pinned"]], "has_more": False, "next_cursor": None})
        if path == "chats":
            row = chat_row(0xc0 + len(self.chats), json.loads(request.post_data)["title"] or "New", timestamp=_iso())
            self.chats.insert(0, row)
            # A program names a project of every chat from the start (connect/access.mjs publicProject).
            return _json(route, {"status": "success", "chat": {"id": row["id"], "project": {"id": "", "name": "", "access": "own"}}}, 201)
        row = next((c for c in self.chats if c["id"] == rest[1]), None) if len(rest) > 1 and rest[0] in ("bookmarks", "chats") else None
        if path.endswith("/conversation"):
            return _json(route, {"status": "success", "chat_id": rest[1], "turns": self.turns.get(rest[1], []), "has_more": False,
                                 "next_cursor": None, "running": None})
        if path.endswith("/title") or path.endswith("/pin"):
            row.update(json.loads(request.post_data))
            return _json(route, {"status": "success", "bookmark": row})
        if request.method == "DELETE":
            self.chats.remove(row)
            return _json(route, {"status": "success", "folder_kept": True})
        if rest[0] == "files" and request.method == "PUT":
            name = unquote(request.headers.get("x-file-name", ""))
            self.uploads.append({"url": request.url, "name": name, "bytes": request.post_data_buffer})
            return _json(route, {"file": {"id": rest[2], "name": name, "mime": "text/plain", "size": len(request.post_data_buffer)}})
        if rest[0] == "files":
            return _json(route, {"files": []})
        if path.endswith("/notes"):
            self.notes.append(json.loads(request.post_data))
            return _json(route, {"status": "added", "id": self.notes[-1]["note_id"]})
        if path.endswith("/live"):
            return _json(route, {"known": False, "done": False, "events": [], "last_seq": 0, "more": False})
        return _json(route, {"status": "success"})


IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Safari/604.1"


# The page asks the browser which computer it runs on, in both ways: without an
# answer of our own these tests would only pass on a Mac.
MAC_BROWSER = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36"
ON_A_MAC = """for (const [name, value] of [['platform', 'MacIntel'], ['userAgentData', undefined]])
  Object.defineProperty(navigator, name, { get: () => value, configurable: true });"""


class Screen:
    """The browser with the context options of one view, for the shared page helper."""

    def __init__(self, browser, server, view, language, agent):
        width, height, theme = view
        phone = width < 700
        self.browser, self.server, self.language = browser, server, language
        self.options = {"viewport": {"width": width, "height": height}, "device_scale_factor": 2, "color_scheme": theme,
                        "has_touch": phone, "is_mobile": phone, **({"user_agent": agent} if agent else {})}

    def new_context(self, **_options):
        context = self.browser.new_context(**self.options, timezone_id=midday())
        context.add_cookies([{"name": "consens_lang", "value": self.language, "url": self.server}])
        return context


def open_app(browser, server, computer, view=DESKTOP, *, language="de", handheld=False, agent="", before="", path="/app", extra=None,
             uid="account-a", ready="() => App.connect?.fresh() === true"):
    def routes(page):
        page.route("**/agent/models", lambda route: _json(route, {**agent_model_options(), "token_budget": BUDGET}))
        page.route("**/agent/budget", lambda route: _json(route, {"token_budget": BUDGET}))
        page.route("**/agent/watches*", lambda route: _json(route, {"watches": [], "intervals": ["daily"], "active_count": 0, "active_limit": 2}))
        page.route("**/agent/google/connections", lambda route: _json(route, {"configured": False, "connections": []}))
        for pattern, handler in computer.routes().items():
            page.route(pattern, handler)
        if extra:
            extra(page)

    theme = f"localStorage.setItem('theme', {json.dumps(view[2])});"
    context, page = _real_firebase_page(Screen(browser, server, view, language, IPHONE if handheld else agent or MAC_BROWSER), server, uid, path=path,
                                        init_script=("" if agent else ON_A_MAC) + theme + STREAM + before, before_goto=routes)
    page.wait_for_function(ready)
    return context, page


def shot(page, name):
    folder = os.environ.get("AGENT_SCREENSHOTS")
    if not folder:
        return
    Path(folder).mkdir(parents=True, exist_ok=True)
    if page.locator("#connectDialog[open]").count():
        page.mouse.move(2, 2)  # no button of the window as it looks under the mouse
    page.wait_for_timeout(450)
    page.screenshot(path=str(Path(folder) / f"{name}.png"))


def unfold(place):
    """Opens the lists of changed files in `place`."""
    place.locator(".file-fold").first.wait_for()
    closed = place.locator('.file-fold[aria-expanded="false"]:visible')
    while closed.count():
        closed.first.click()
    expect(place.locator("[data-disclosing]")).to_have_count(0)


def reading(page, name):
    """A helper where it is read: beside the chat where there is room for it, else in its window."""
    return page.get_by_role("dialog", name=name).or_(page.get_by_role("complementary", name=name))


def at_rest(window):
    """It has come in: a window rises on its own, beside the chat the whole panel moves."""
    # A progress update can replace a transition while the panel opens.
    # Its cancelled animation rejects finished, the replacement still counts.
    window.evaluate("""async node => {
        const panel = node.closest('#connectPanel, dialog') || node;
        for (;;) {
            const active = panel.getAnimations({ subtree: true }).filter(motion =>
                motion.playState === 'running' && motion.effect.getTiming().iterations !== Infinity);
            if (!active.length) return;
            await Promise.all(active.map(motion => motion.finished.catch(error => {
                if (error.name !== 'AbortError') throw error;
            })));
        }
    }""")


def suffix(view):
    return f"{'handy' if view[0] < 700 else 'desktop'}-{'dunkel' if view[2] == 'dark' else 'hell'}"


def choose(page, model_id):
    page.evaluate("id => App.agentChat.choosePlan(id)", model_id)


CHATS = [chat_row(1, "Mietvertrag prüfen", provider="claude", timestamp=_iso(minutes=-20)),
         chat_row(2, "Ausgaben für November auswerten", provider="chatgpt", timestamp=_iso(days=-3)),
         chat_row(3, "Bewerbung kürzen", provider="claude", timestamp=_iso(days=-4))]
SAVED = [chat_row(11, "Wärmepumpe im Altbau", timestamp=_iso(minutes=-10)), chat_row(12, "Nachtzug oder Flug", timestamp=_iso(days=-3, hours=-2))]


VIEWS = pytest.mark.parametrize("view", [DESKTOP, DARK, PHONE, PHONE_DARK], ids=suffix)
OPUS = f"plan:claude:opus#{MAC}"
SOL = f"plan:chatgpt:gpt-5.6-sol#{MAC}"


def pick(page, model_id):
    """What a click on a model of the menu does, without the way through it."""
    page.evaluate("id => App.agentChat.choosePlan(App.connect.entry(id))", model_id)


def ask(page, question):
    field = page.locator("#questionInput")
    field.click()
    field.fill(question)
    page.locator("#sendButton").click()
    page.wait_for_function("() => Boolean(window.__frame)")


def frame(page, event, /, **data):
    page.evaluate("([event, data]) => window.__frame(event, data)", [event, data])


def leaks(page):
    """Every address the page asked, and whatever it sent with it."""
    seen = []
    page.on("request", lambda request: seen.append((request.method, urlsplit(request.url).path, request.post_data or "")))
    return seen


BESIDE = ":is(#composerModelPicker, #composerReviewers):visible"
MENU = ".model-picker-menu.is-open"
LIMITS = "#sidebarQuota.is-open"


def open_models(page):
    if page.viewport_size["width"] < 700:
        page.locator("#questionInput").click()
    page.locator(".agent-model-picker .model-picker-display").click()


def settled(menu):
    """Its place once it has stopped moving."""
    menu.evaluate("el => Promise.all(el.getAnimations({ subtree: true }).map(move => move.finished.catch(() => null)))")
    return menu.bounding_box()


def side(page, name):
    return page.locator(MENU).get_by_role("tab", name=name)


@VIEWS
def test_model_menu_has_the_plans_beside_consens(browser, phase4_server, view):
    context, page = open_app(browser, phase4_server, Computer(device(), chats=CHATS), view)
    menu = page.locator(MENU)
    try:
        open_models(page)
        expect(menu.get_by_role("tab")).to_have_count(3)
        expect(side(page, "Modelle von consens")).to_have_attribute("aria-selected", "true")
        expect(menu).to_contain_text("Prüfer")
        shot(page, f"menue-consens-{suffix(view)}")
        box = settled(menu)
        side(page, "Claude, über dein Abo").click()
        expect(menu.locator(".model-picker-status")).to_have_text("Läuft auf MacBook Pro")
        expect(menu.locator('[data-picker-level="models"]')).to_contain_text("Opus 5.6")
        left = menu.locator('[data-picker-level="limits"]')
        expect(left).to_contain_text("39 % übrig")
        expect(left).to_contain_text(re.compile("Wieder voll "))
        now = settled(menu)
        if view[0] > 700:
            field = page.locator(".chat-input-container").bounding_box()
            assert menu.locator(".model-picker-panel").evaluate("el => el.scrollHeight <= el.clientHeight"), "all of it shows"
            assert abs(now["x"] + now["width"] - field["x"] - field["width"]) < 1.5, "it ends where the field ends"
        assert abs(now["height"] - box["height"]) < (2 if view[0] > 700 else 60) and abs(now["y"] - box["y"]) < (2 if view[0] > 700 else 60)
        menu.get_by_role("button", name="Zu Claude wechseln").click()
        expect(menu).to_have_count(0)
        # The field names the mark, the model and its level, and no reviewer until one is chosen.
        # A phone's start page has the field without a model: the line under the greeting names the plan.
        if view[0] > 700:
            expect(page.locator(BESIDE)).to_have_count(0)
        else:
            expect(page.locator("#composerModelPicker")).to_contain_text("Claude-Abo")
        chip = page.locator(".agent-model-picker .model-picker-display")
        expect(chip).to_have_attribute("title", "Opus 5.6 antwortet über dein Claude-Abo auf MacBook Pro")
        # Hidden on a phone's start it has no name of its own there.
        expect(chip).to_have_attribute("aria-label", re.compile("Claude-Abo auf MacBook Pro"))
        assert "prüf" not in chip.get_attribute("aria-label")
        shot(page, f"eingabefeld-{suffix(view)}")
        open_models(page)
        expect(side(page, "Claude, über dein Abo")).to_have_attribute("aria-selected", "true")
        expect(menu).to_contain_text("Nachdenken")
        shot(page, f"menue-claude-{suffix(view)}")
        side(page, "ChatGPT, über dein Abo").click()
        expect(menu.locator('[data-picker-level="models"]')).to_contain_text("GPT-5.6 Sol")
        expect(menu.get_by_role("button", name="Zu ChatGPT wechseln")).to_be_visible()
        expect(menu.locator(".model-picker-plan-title")).to_have_text("Nutzt dein ChatGPT-Abo")
        shot(page, f"menue-chatgpt-{suffix(view)}")
        side(page, "Modelle von consens").click()
        expect(menu.locator(".model-picker-plan-title")).to_have_text("Nutzt dein Kontingent bei consens")
        # The same rows as on a plan's side: who answers, and who checks.
        rows = menu.locator(".model-picker-plan-rows")
        expect(rows).to_contain_text("Modell")
        expect(rows).to_contain_text("Prüfer")
        shot(page, f"menue-consens-{suffix(view)}")
        assert page.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth")
    finally:
        context.close()


@VIEWS
@pytest.mark.parametrize("language", ["de", "en"])
def test_model_menu_fits_with_chatgpt_alone(browser, phase4_server, view, language):
    """What most accounts see: one plan, two models. No line is cut off,
    whatever the foot and the head carry."""
    computer = Computer(device(), access=("chatgpt",), saved=SAVED)
    del computer.devices[0]["providers"]["claude"]
    context, page = open_app(browser, phase4_server, computer, view, language=language)
    menu = page.locator(MENU)
    tab = {"de": "ChatGPT, über dein Abo", "en": "ChatGPT, through your plan"}[language]

    def fits(step):
        page.wait_for_timeout(400)
        cut = menu.evaluate("""menu => { const panel = menu.querySelector('.model-picker-panel'), box = panel.getBoundingClientRect();
          const out = [...panel.querySelectorAll('*')].filter(el => el.checkVisibility() && el.getBoundingClientRect().height
            && !el.closest('.sheet-end') && el.getBoundingClientRect().bottom > Math.min(box.bottom, innerHeight) + 1).map(el => el.className || el.tagName);
          return [out, panel.scrollHeight - panel.clientHeight]; }""")
        assert cut[0] == [] and cut[1] <= 1, (step, cut)
        # The foot's words start where the models' names start.
        lefts = menu.evaluate("""menu => [...menu.querySelectorAll('.model-picker-plan-models .model-picker-option-label, .model-picker-plan-rows .model-picker-option-label, .model-picker-plan-foot .model-picker-option-label')]
          .map(el => { const range = document.createRange(); range.selectNodeContents(el); return Math.round(range.getBoundingClientRect().left); })""")
        assert max(lefts) - min(lefts) <= 1, (step, lefts)
        lines = menu.evaluate("""menu => [...menu.querySelectorAll('.model-picker-value-option')].filter(row => row.querySelector('.model-picker-group-count')?.textContent)
          .map(row => { const base = el => { const mark = document.createElement('span'); mark.style.cssText = 'display:inline-block;width:0;height:0'; el.append(mark);
            const y = mark.getBoundingClientRect().bottom; mark.remove(); return y; };
            return base(row.querySelector('.model-picker-option-label')) - base(row.querySelector('.model-picker-group-count')); })""")
        assert all(abs(line) < 0.6 for line in lines), (step, lines)
        shot(page, f"menue-nur-chatgpt-{step}{'' if language == 'de' else '-en'}-{suffix(view)}")

    try:
        open_models(page)
        side(page, tab).click()
        expect(menu.get_by_role("tab")).to_have_count(2)
        fits("offen")
        menu.locator('[data-picker-level="models"]').click()
        expect(menu.get_by_role("option")).to_have_count(2)
        fits("modelle")
        menu.get_by_role("option").first.click()
        open_models(page)
        fits("gewaehlt")
        page.keyboard.press("Escape")
        page.evaluate("() => { document.getElementById('agentModelDropdown').dataset.elsewhere = 'plans'; }")
        open_models(page)
        fits("anderer-chat")
    finally:
        context.close()


def test_model_menu_by_keyboard(browser, phase4_server):
    context, page = open_app(browser, phase4_server, Computer(device()))
    focused = "() => document.activeElement.dataset.focusKey || document.activeElement.textContent.trim()"
    try:
        pick(page, OPUS)
        chip = page.locator(".agent-model-picker .model-picker-display")
        chip.focus()
        page.keyboard.press("Enter")
        expect(page.locator(MENU)).to_have_attribute("role", "dialog")
        # The plan that answers shows its settings; the other one the way to it.
        page.wait_for_function(f"() => ({focused})() === 'level:models'")
        for key, wanted in (("ArrowDown", "level:secondary"), ("ArrowDown", "level:checker"), ("ArrowLeft", "side:claude"), ("ArrowDown", "side:chatgpt"),
                            ("ArrowRight", "side-switch"), ("ArrowDown", "level:models"), ("ArrowLeft", "side:chatgpt"), ("ArrowDown", "side:consens"),
                            ("ArrowUp", "side:chatgpt"), ("ArrowUp", "side:claude"), ("Tab", "level:models"), ("End", "level:limits")):
            page.keyboard.press(key)
            assert page.evaluate(focused) == wanted, key
        page.keyboard.press("Enter")
        expect(page.locator(MENU)).to_have_count(0)
        expect(page.locator(LIMITS)).to_be_focused()
        page.keyboard.press("Escape")
        expect(page.locator(LIMITS)).to_have_count(0)
        expect(chip).to_be_focused()
    finally:
        context.close()


def test_without_a_plan_the_menu_is_the_known_one(browser, phase4_server):
    context, page = _plain(browser, phase4_server)
    menu = page.locator(MENU)
    try:
        open_models(page)
        expect(menu).to_have_attribute("role", "dialog")
        assert menu.evaluate("el => [...el.classList].sort().join()") == "is-open,model-picker-menu"
        assert menu.evaluate("el => [...el.children].map(row => row.className.split(' ').pop())") == [
            "model-picker-section-label", "model-picker-level-option", "model-picker-level-option",
            "model-picker-section-label", "model-picker-level-option"]
        expect(page.locator(".model-picker-side, .model-picker-display-mark")).to_have_count(0)
        assert "Abo" not in menu.inner_text()
        shot(page, "menue-ohne-abo-desktop-hell")
    finally:
        context.close()


def _plain(browser, server):
    """An account no provider is open for."""
    computer = Computer(access=(), saved=SAVED)
    context, page = open_app(browser, server, computer, ready="() => document.querySelector('#agentModelDropdown')?.dataset.catalog === 'ready'")
    assert not computer.calls
    return context, page


@pytest.mark.parametrize("view", [DESKTOP, PHONE], ids=suffix)
def test_the_way_back_to_a_side_is_its_last_model(browser, phase4_server, view):
    """Each side names what would answer there, and one tap turns to it."""
    context, page = open_app(browser, phase4_server, Computer(device()), view)
    menu, model = page.locator(MENU), page.locator(MENU).locator('[data-picker-level="models"]')
    chip = page.locator(".agent-model-picker .model-picker-display")
    try:
        own = page.evaluate("() => { App.agentChat.applyPick({ model_id: 'deepseek-v4.1-flash' }); return App.agentChat.modelLabel('deepseek-v4.1-flash'); }")
        open_models(page)
        side(page, "Claude, über dein Abo").click()
        model.click()
        menu.get_by_role("option", name="Sonnet 5.2").click()
        open_models(page)
        side(page, "Modelle von consens").click()
        expect(model).to_contain_text(own)
        shot(page, f"menue-zurueck-{suffix(view)}")
        menu.get_by_role("button", name="Zu consens wechseln").click()
        expect(menu).to_have_count(0)
        assert page.evaluate("App.agentChat.pick().model_id") == "deepseek-v4.1-flash"
        open_models(page)
        expect(menu.get_by_role("button", name="Zu consens wechseln")).to_have_count(0)
        side(page, "Claude, über dein Abo").click()
        expect(model).to_contain_text("Sonnet 5.2")
        menu.get_by_role("button", name="Zu Claude wechseln").click()
        expect(chip).to_contain_text("Sonnet 5.2")
    finally:
        context.close()


def test_model_menu_says_why_a_plan_cannot_answer(browser, phase4_server):
    away = device(claude=provider("claude", "limited", used=(1, 0.7)), chatgpt=provider("chatgpt", "signed_out", "signed_out"))
    context, page = open_app(browser, phase4_server, Computer(away))
    menu = page.locator(MENU)
    try:
        open_models(page)
        side(page, "Claude, über dein Abo").click()
        expect(menu.locator(".model-picker-status")).to_contain_text("Aufgebraucht bis")
        expect(menu.get_by_role("option").first).to_be_disabled()
        shot(page, "menue-limit-desktop-hell")
        side(page, "ChatGPT, über dein Abo").click()
        expect(menu).to_contain_text("ChatGPT ist auf MacBook Pro abgemeldet.")
        shot(page, "menue-abgemeldet-desktop-hell")
        menu.get_by_role("button", name="ChatGPT verbinden").click()
        expect(page.locator("#connectDialog")).to_be_visible()
        expect(page.locator("#connectDialog").get_by_role("button", name="Weiter mit ChatGPT")).to_be_visible()
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, PHONE, PHONE_DARK], ids=suffix)
def test_the_way_out_stands_below_the_empty_field(browser, phase4_server, view):
    """A program that is too old: the sentence in full with its button, before a word is typed."""
    stale = device()
    stale["update_required"] = True
    row = CHATS[0]["id"]
    context, page = open_app(browser, phase4_server, Computer(stale, chats=CHATS, apps=APPS, turns={row: [turn(1, "Frage", "Antwort", "claude")]}), view, handheld=view[0] < 700)
    try:
        page.evaluate("id => window.openBookmark(id)", f"pc_{MAC}_{row}")
        field, notice = page.locator("#questionInput"), page.locator("#agentComposerNotice")
        expect(notice).to_contain_text("Das consens-Programm auf MacBook Pro ist veraltet.")
        expect(field).to_have_attribute("placeholder", "Stell eine Nachfrage")
        shot(page, f"eingabefeld-programm-alt-{suffix(view)}")
        notice.get_by_role("button", name="So geht’s").click()
        expect(page.locator("#connectDialog").get_by_role("heading")).to_have_text("Aktualisiere consens auf deinem Mac")
    finally:
        context.close()


def test_the_options_of_a_plan_chat_name_its_own_reviewer(browser, phase4_server):
    """On a phone the reviewers stand in the (+) menu: those of the plan, not the lineup of consens' own models."""
    row = CHATS[0]["id"]
    context, page = open_app(browser, phase4_server, Computer(device(), chats=CHATS, turns={row: [turn(1, "Frage", "Antwort", "claude")]}), PHONE, handheld=True)
    try:
        page.evaluate("id => window.openBookmark(id)", f"pc_{MAC}_{row}")
        expect(page.locator("body")).to_have_class(re.compile("asks-own-plan"))
        page.locator("#attachTrigger").click()
        entry = page.locator("#agentComparisonMenuOption")
        expect(entry).to_have_text(re.compile(r"Prüfer\s*Aus"))
        entry.click()
        expect(page.locator(MENU)).to_contain_text("Am besten prüft eine andere KI als die, die antwortet.")
    finally:
        context.close()


def test_the_pick_stays_while_the_computer_is_away(browser, phase4_server):
    computer = Computer(device())
    context, page = open_app(browser, phase4_server, computer)
    try:
        pick(page, SOL)
        chip = page.locator(".agent-model-picker .model-picker-display")
        expect(chip).to_contain_text("GPT-5.6 Sol")
        computer.devices[0]["online"] = False
        page.evaluate("() => App.connect.load({ force: true })")
        field, notice = page.locator("#questionInput"), page.locator("#agentComposerNotice")
        expect(field).to_have_attribute("placeholder", "MacBook Pro ist nicht erreichbar.")
        expect(notice).to_be_hidden()
        expect(chip).to_have_class(re.compile("is-away"))
        expect(chip).to_have_accessible_name(re.compile("MacBook Pro ist nicht erreichbar"))
        shot(page, "eingabefeld-computer-aus-desktop-hell")
        field.fill("Noch da?")
        expect(notice).to_contain_text("MacBook Pro ist nicht erreichbar.")
        expect(notice.get_by_role("button", name="Anderes Modell wählen")).to_be_visible()
        expect(chip).to_contain_text("GPT-5.6 Sol")
        shot(page, "eingabefeld-computer-aus-text-desktop-hell")
        open_models(page)
        page.locator(MENU).locator('[data-picker-level="models"]').click()
        expect(page.locator(MENU).get_by_role("option")).to_have_count(2)
        expect(page.locator(MENU).get_by_role("option").first).to_be_disabled()
        shot(page, "menue-computer-aus-desktop-hell")
    finally:
        context.close()


def test_a_narrow_field_keeps_mark_and_model(browser, phase4_server):
    context, page = open_app(browser, phase4_server, Computer(device(), chats=CHATS, turns={
        CHATS[0]["id"]: [turn(7, "Fass zusammen", "Fertig.", plan="claude")]}))
    try:
        page.wait_for_function("() => (window.bookmarksData || []).length === 3")
        page.evaluate("id => window.openBookmark(id)", f"pc_{MAC}_{CHATS[0]['id']}")
        expect(page.locator(".model-picker-display-mark")).to_be_visible()
        for width in (1280, 700, 390, 320):
            page.set_viewport_size({"width": width, "height": 800})
            page.locator("#questionInput").click()
            page.wait_for_timeout(500)
            shot(page, f"eingabefeld-eng-{width}")
            assert page.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth"), width
            expect(page.locator("#composerReviewers")).to_be_hidden()
            assert page.evaluate("""() => { const box = sel => document.querySelector(sel).getBoundingClientRect();
              const name = document.querySelector('.agent-model-picker .model-picker-display-text');
              return box('.model-picker-display').right <= box('#sendButton').left + 1 && name.scrollWidth <= name.clientWidth + 1; }"""), width
    finally:
        context.close()


APPS = {"mac": "https://downloads.example/consens.dmg", "mac_intel": "https://downloads.example/consens-intel.dmg",
        "windows": "https://apps.microsoft.com/detail/9TEST"}
WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36"
SYSTEMS = pytest.mark.parametrize("system", ["mac", "windows"])


def open_setup(page, options="{}"):
    """With the mouse, as nearly everyone does: no focus ring on the pictures."""
    page.mouse.click(700 if page.viewport_size["width"] > 700 else 200, 300)
    page.evaluate(f"() => {{ App.connectSetup.open({options}); }}")
    dialog = page.locator("#connectDialog")
    expect(dialog).to_be_visible()
    return dialog


def choose_both(dialog):
    expect(dialog).to_have_attribute("data-step", "1")
    dialog.locator('input[value="both"]').check()
    dialog.get_by_role("button", name="Weitermachen", exact=True).click()
    expect(dialog).to_have_attribute("data-step", "2")


def place(page):
    """Where the window and its last large button stand."""
    page.wait_for_function("() => document.querySelectorAll('.connect-view').length === 1")
    page.wait_for_function("() => document.querySelector('.connect-sheet').getAnimations().length === 0")
    return page.evaluate("""() => {
      const round = el => { const box = el.getBoundingClientRect(); return [box.top, box.bottom].map(Math.round); };
      const main = Array.from(document.querySelectorAll('.connect-end > :is(.connect-btn, .connect-wait)')).filter(el => el.offsetHeight).pop();
      const view = document.querySelector('.connect-view');
      const actions = view.querySelectorAll('[data-main]:not([hidden])');
      return { window: round(document.querySelector('.connect-sheet')), main: main && round(main), actions: actions.length,
        over: view.scrollHeight - view.clientHeight, wide: view.scrollWidth - view.clientWidth };
    }""")


def serve_download(page):
    page.context.route("https://apps.microsoft.com/**", lambda route: route.fulfill(body="<title>Store</title>", content_type="text/html"))
    page.route("https://downloads.example/**", lambda route: route.fulfill(
        body=b"program", headers={"Content-Type": "application/octet-stream", "Content-Disposition": "attachment"}))


@SYSTEMS
@VIEWS
def test_set_up_from_nothing_to_the_first_model(browser, phase4_server, view, system):
    """The window stays in place and each step has at most one main action."""
    computer = Computer(apps=APPS)
    name, own, tag = ("MacBook Pro", "Mac", "") if system == "mac" else ("Studio-PC", "PC", "windows-")
    context, page = open_app(browser, phase4_server, computer, view, agent=WINDOWS if system == "windows" else "")
    serve_download(page)
    places = {}
    try:
        dialog = open_setup(page)
        expect(dialog.get_by_role("heading")).to_have_text("Verbinde Claude oder ChatGPT mit consens")
        places["plans"] = place(page)
        shot(page, f"einrichtung-abo-{tag}{suffix(view)}")
        choose_both(dialog)
        expect(dialog.locator(".connect-notch")).to_have_count(1 if system == "mac" else 0)
        download = dialog.get_by_role("link", name="Programm für den Mac laden" if system == "mac" else "Im Microsoft Store laden")
        expect(dialog.get_by_role("link", name="Mac mit Intel-Prozessor")).to_have_count(1 if system == "mac" else 0)
        places["invite"] = place(page)
        shot(page, f"einrichtung-1-{tag}{suffix(view)}")
        dialog.get_by_role("button", name=f"Was passiert auf dem {own}?").click()
        expect(dialog.get_by_role("heading", level=2)).to_have_text(f"Was auf deinem {own} passiert")
        expect(dialog).to_contain_text(f"Für Antworten muss dein {own} an und online sein.")
        expect(dialog.get_by_text("consens nutzt „node“", exact=False)).to_have_count(1 if system == "mac" else 0)
        places["what"] = place(page)
        shot(page, f"einrichtung-1b-{tag}{suffix(view)}")
        dialog.get_by_role("button", name="Zurück").click()
        with page.expect_download() if system == "mac" else page.expect_popup():
            download.click()
        expect(dialog.get_by_role("heading")).to_have_text(
            "Öffne consens in deinen Downloads" if system == "mac" else "Installiere consens aus dem Microsoft Store")
        expect(dialog.locator(".connect-wait")).to_have_text(f"Wartet auf deinen {own}")
        places["wait"] = place(page)
        shot(page, f"einrichtung-2-{tag}{suffix(view)}")
        assert not [path for _, path in computer.calls if path.endswith("/pairings")], "the program fetches the code, not this page"

        computer.devices.append(device(name=name, platform=system, claude=provider("claude", "signed_out", "signed_out"), chatgpt=provider("chatgpt", "absent")))
        # No desktop callback identified this computer in this tab.
        dialog.get_by_role("button", name=name, exact=True).click(timeout=9000)
        expect(dialog.get_by_role("heading")).to_have_text(f"Dein {own} ist verbunden", timeout=9000)
        expect(dialog).to_have_attribute("data-step", "3")
        expect(dialog.get_by_role("button", name="Claude: Anmelden")).to_be_visible()
        login = dialog.get_by_role("button", name="Weiter mit ChatGPT")
        expect(login).not_to_have_class(re.compile("is-light"))
        expect(dialog.get_by_role("button", name="Loslegen")).to_have_count(0)
        places["nothing ready"] = place(page)
        shot(page, f"einrichtung-3-offen-{tag}{suffix(view)}")

        computer.devices[0]["providers"]["claude"] = provider("claude")
        expect(dialog.get_by_role("button", name="Claude nutzen")).to_be_visible(timeout=9000)
        expect(dialog).to_contain_text(name)
        expect(login).not_to_have_class(re.compile("is-light"))
        places["one ready"] = place(page)
        shot(page, f"einrichtung-3-{tag}{suffix(view)}")
        login.click()
        expect(dialog).to_contain_text(f"Anmeldung am {own} offen")
        assert ("POST", f"/agent/connect/devices/{MAC}/providers/chatgpt/login") in computer.calls
        places["signing in"] = place(page)
        shot(page, f"einrichtung-3-anmeldung-{tag}{suffix(view)}")

        computer.devices[0]["providers"]["chatgpt"] = provider("chatgpt")
        expect(dialog.get_by_role("heading")).to_have_text("Alles bereit", timeout=9000)
        places["all ready"] = place(page)
        shot(page, f"einrichtung-4-{tag}{suffix(view)}")
        expect(dialog).to_have_attribute("data-step", "4")
        expect(dialog).to_contain_text("Du nutzt dein ChatGPT-Abo")
        expect(dialog).to_contain_text("GPT-5.6 Sol")
        expect(dialog).to_contain_text(name)
        dialog.get_by_role("button", name="Loslegen").click()
        expect(dialog).to_be_hidden()
        expect(page.locator("#questionInput")).to_be_focused()
        assert page.evaluate("App.agentChat.pick().model_id") == "plan:chatgpt:gpt-5.6-sol"
        assert len({tuple(item["window"]) for item in places.values()}) == 1, places
        assert all(item["actions"] <= 1 and item["wide"] <= 0 for item in places.values()), places
        assert not [key for key, item in places.items() if item["over"] > 0], places

        # No plan was requested this time. The choice is explicit.
        dialog = open_setup(page)
        dialog.get_by_role("button", name="ChatGPT nutzen").click()
        expect(dialog).to_be_hidden()
        expect(page.locator("#questionInput")).to_be_focused()
    finally:
        context.close()


def test_who_may_use_one_plan_sees_one(browser, phase4_server):
    computer = Computer(access=("chatgpt",), apps={key: APPS[key] for key in ("mac", "windows")})
    context, page = open_app(browser, phase4_server, computer)
    try:
        dialog = open_setup(page)
        expect(dialog.get_by_role("heading")).to_have_text("Verbinde ChatGPT mit consens")
        # Without an Intel program there is no word of it.
        expect(dialog.get_by_role("link", name="Mac mit Intel-Prozessor")).to_have_count(0)
        expect(dialog.locator(".connect-logo")).to_have_count(1)
        shot(page, "einrichtung-1-nur-chatgpt-desktop-hell")
        dialog.get_by_role("button", name="Für Windows laden").click()
        expect(dialog.get_by_role("link", name="Im Microsoft Store laden")).to_be_visible()
        expect(dialog.locator(".connect-notch")).to_have_count(0)
        computer.devices.append(device(chatgpt=provider("chatgpt", "signed_out", "signed_out")))
        computer.devices[0]["providers"].pop("claude")
        dialog.get_by_role("button", name="MacBook Pro").click(timeout=9000)
        expect(dialog.get_by_role("button", name="Weiter mit ChatGPT")).to_be_visible(timeout=9000)
        expect(dialog.locator(".connect-plan")).to_have_count(0)
        shot(page, "einrichtung-3-nur-chatgpt-desktop-hell")
    finally:
        context.close()


@SYSTEMS
def test_without_a_program_the_same_button_leads_to_the_line(browser, phase4_server, system):
    """Nothing is offered that does not exist."""
    computer = Computer()
    context, page = open_app(browser, phase4_server, computer, agent=WINDOWS if system == "windows" else "")
    try:
        dialog = open_setup(page)
        choose_both(dialog)
        expect(dialog.locator("a[download]")).to_have_count(0)
        dialog.get_by_role("button", name="Diesen Mac verbinden" if system == "mac" else "Diesen PC verbinden").click()
        expect(dialog.locator("code")).to_contain_text("install.sh | sh -s -- K7RQM-4WXTH" if system == "mac" else "install.ps1")
        expect(dialog.locator(".connect-state")).to_contain_text("Die Zeile gilt noch")
        assert place(page)["over"] <= 0
        code = dialog.locator("code")
        expect(code).to_be_in_viewport()
        expect(code).to_have_attribute("tabindex", "0")
        expect(dialog.get_by_role("button", name="Zeile kopieren")).to_be_in_viewport(ratio=1)
        shot(page, f"einrichtung-zeile-{system}-desktop-hell")
        computer.devices.append(device(platform=system))
        computer.pairing = "connected"
        expect(dialog.get_by_role("heading")).to_have_text("Alles bereit", timeout=9000)
    finally:
        context.close()


@VIEWS
def test_the_menu_leads_straight_to_the_set_up(browser, phase4_server, view):
    context, page = open_app(browser, phase4_server, Computer(apps=APPS), view)
    dialog = page.locator("#connectDialog")
    try:
        open_models(page)
        # No second column before the first plan: one row, and it is the last.
        expect(page.locator(MENU).get_by_role("tab")).to_have_count(0)
        row = page.locator(".model-picker-connect-row")
        expect(row).to_have_text("Claude oder ChatGPT verbinden")
        assert page.locator(MENU).evaluate("el => [...el.querySelectorAll('button')].filter(button => button.checkVisibility()).pop().matches('.model-picker-connect-row')")
        shot(page, f"menue-verbinden-{suffix(view)}")
        row.click()
        expect(dialog).to_have_attribute("data-view", "plans")
        # Opened with the pointer: the focus is inside and draws no ring.
        assert dialog.evaluate("el => el.contains(document.activeElement) && getComputedStyle(document.activeElement).outlineStyle === 'none'")
        page.keyboard.press("Tab")
        assert dialog.evaluate("el => getComputedStyle(document.activeElement).outlineStyle") != "none"
    finally:
        context.close()


@pytest.mark.parametrize("view", [PHONE, PHONE_DARK], ids=suffix)
def test_a_phone_leads_to_the_computer_and_goes_on_by_itself(browser, phase4_server, view):
    computer = Computer(apps=APPS)
    context, page = open_app(browser, phase4_server, computer, view, handheld=True,
                             before="navigator.share = async content => { window.__shared = content; };")
    try:
        dialog = open_setup(page)
        choose_both(dialog)
        shot(page, f"einrichtung-am-telefon-{suffix(view)}")
        first = place(page)
        dialog.get_by_role("button", name="Link an meinen Computer senden").click()
        assert page.evaluate("window.__shared.url").endswith("/app#connect")
        expect(dialog.locator("code")).to_have_count(0)
        computer.devices.append(device())
        expect(dialog.get_by_role("heading")).to_have_text("Alles bereit", timeout=9000)
        expect(dialog.get_by_role("button", name="ChatGPT nutzen")).to_be_visible()
        assert place(page)["window"] == first["window"]
        shot(page, f"einrichtung-am-telefon-verbunden-{suffix(view)}")
        assert not [path for method, path in computer.calls if path.endswith("/pairings")]
    finally:
        context.close()


@pytest.mark.parametrize("view", [PHONE, PHONE_DARK], ids=suffix)
def test_a_phone_mails_the_link_and_waits(browser, phase4_server, view):
    computer = Computer(access=("chatgpt",), apps=APPS, mail=True)
    account = {}
    context, page = open_app(browser, phase4_server, computer, view, handheld=True,
                             extra=lambda page: account.update(_route_account_settings(page)))
    try:
        dialog = open_setup(page)
        expect(dialog.get_by_role("heading")).to_have_text("Verbinde ChatGPT mit consens")
        shot(page, f"einstieg-handy-einladung-{suffix(view)}")
        dialog.get_by_role("button", name="Link per E-Mail schicken").click()
        expect(dialog.get_by_role("heading")).to_have_text("Öffne die E-Mail an deinem Computer")
        assert computer.calls.count(("POST", "/agent/connect/setup-mail")) == 1
        expect(dialog.locator(".connect-wait")).to_have_text("Wartet auf deinen Computer")
        shot(page, f"einstieg-handy-mail-{suffix(view)}")
        page.wait_for_function("() => App.userSettings.get('plan_wish')?.opened === false")
        computer.devices.append(device())
        computer.devices[0]["providers"].pop("claude")
        expect(dialog.get_by_role("button", name="Loslegen")).to_be_visible(timeout=9000)
        page.wait_for_function("() => !App.userSettings.get('plan_wish')")
        dialog.get_by_role("button", name="Loslegen").click()
        expect(dialog).to_be_hidden()
    finally:
        context.close()


def test_a_wish_opens_the_set_up_once_on_the_computer(browser, phase4_server):
    computer = Computer(access=("chatgpt",), apps=APPS, mail=True)
    account = {}
    today = datetime.now().strftime("%Y-%m-%d")

    def settings(page):
        account.update(_route_account_settings(page, {"plan_wish": {"day": today, "opened": False}}, revision=1))

    context, page = open_app(browser, phase4_server, computer, extra=settings)
    dialog = page.locator("#connectDialog")
    try:
        expect(dialog).to_be_visible()
        expect(dialog).to_have_attribute("data-view", "invite")
        page.wait_for_function("() => App.userSettings.get('plan_wish')?.opened === true")
        page.keyboard.press("Escape")
        expect(dialog).to_be_hidden()
        page.evaluate("() => App.connect.load({ force: true })")
        page.wait_for_timeout(500)
        expect(dialog).to_be_hidden()
    finally:
        context.close()


def test_a_guest_logs_in_first(browser, phase4_server):
    context, page = open_app(browser, phase4_server, Computer(access=("chatgpt",), apps=APPS), path="/app#connect",
                             before="window.__E2E_INITIAL_UID = null;", ready="() => Boolean(document.querySelector('dialog[open]'))")
    try:
        opened = page.locator("dialog[open]")
        expect(opened).to_have_count(1)
        expect(opened).to_contain_text("Melde dich an, um deinen Computer zu verbinden.")
        assert page.evaluate("location.hash") == "#connect", "the address stays, so it goes on after the login"
        shot(page, "einstieg-gast-desktop-hell")
    finally:
        context.close()


def test_the_link_of_the_mail_opens_the_set_up(browser, phase4_server):
    context, page = open_app(browser, phase4_server, Computer(access=("chatgpt",), apps=APPS), path="/app#connect")
    try:
        expect(page.locator("#connectDialog")).to_have_attribute("data-view", "invite")
        expect(page.locator("#connectDialog")).to_be_visible()
    finally:
        context.close()


def test_the_welcome_comes_right_after_the_sign_in(browser, phase4_server):
    computer = Computer(device(chatgpt=provider("chatgpt", "signed_out", "signed_out")), access=("chatgpt",), apps=APPS)
    computer.devices[0]["providers"].pop("claude")
    context, page = open_app(browser, phase4_server, computer)
    try:
        dialog = open_setup(page)
        expect(dialog.get_by_role("button", name="Weiter mit ChatGPT")).to_be_visible()
        shot(page, "einstieg-anmelden-desktop-hell")
        computer.devices[0]["providers"]["chatgpt"] = provider("chatgpt")
        expect(dialog.get_by_role("heading")).to_have_text("Alles bereit", timeout=9000)
        expect(dialog).to_contain_text("Du nutzt dein ChatGPT-Abo")
        shot(page, "einstieg-willkommen-desktop-hell")
        dialog.get_by_role("button", name="Loslegen").click()
        expect(dialog).to_be_hidden()
        assert page.evaluate("App.agentChat.pick().model_id") == "plan:chatgpt:gpt-5.6-sol"
    finally:
        context.close()


@pytest.mark.parametrize("view", [PHONE, PHONE_DARK], ids=suffix)
def test_the_start_of_a_phone_names_the_plan(browser, phase4_server, view):
    """The field shows no model there, so the line of consens' own checkers
    says instead what answers now."""
    computer = Computer(device(), access=("chatgpt",), saved=SAVED)
    computer.devices[0]["providers"].pop("claude")
    context, page = open_app(browser, phase4_server, computer, view)
    line = page.locator("#composerModelPicker")
    try:
        expect(line).to_be_visible()
        expect(line).not_to_contain_text("Abo")
        pick(page, SOL)
        expect(line).to_be_visible()
        expect(line).to_contain_text("ChatGPT-Abo")
        shot(page, f"einstieg-handy-start-{suffix(view)}")
        line.click()
        expect(page.locator(MENU).locator('[data-picker-level="models"]')).to_contain_text("GPT-5.6 Sol")
    finally:
        context.close()


# consens refuses the message because today's allowance is used up.
SPENT = r"""
(() => {
  const original = window.fetch;
  window.fetch = (url, options = {}) => {
    if (String(url) !== '/agent' || options.method !== 'POST') return original(url, options);
    const said = { type: 'error', error: 'x', code: 'agent_tokens_exhausted', recoverable: false,
      token_budget: { limit: 660000, used: 660000, remaining: 0, observed_at: 9 } };
    return Promise.resolve(new Response(`event: error\ndata: ${JSON.stringify(said)}\n\n`, { headers: { 'Content-Type': 'text/event-stream' } }));
  };
})();
"""


def _spent(browser, server, computer, view=DESKTOP, settings=None):
    """The card of a message the used-up allowance stopped, and the account."""
    account = {}

    def routes(page):
        account["state"] = _route_account_settings(page, settings, revision=1 if settings else 0)
        page.route("**/chats", lambda route: _json(route, {"chat": {"id": "a" * 32}}))

    context, page = open_app(browser, server, computer, view, before=SPENT, extra=routes)
    field = page.locator("#questionInput")
    field.click()
    field.fill("Welche Wärmepumpe passt zu einem Altbau?")
    page.locator("#sendButton").click()
    expect(page.locator("#agentPlanCard")).to_be_visible()
    return context, page, account["state"]


@VIEWS
def test_a_used_up_allowance_offers_the_own_plan(browser, phase4_server, view):
    context, page, _ = _spent(browser, phase4_server, Computer(access=("chatgpt",), apps=APPS, saved=SAVED), view)
    card = page.locator("#agentPlanCard")
    try:
        expect(card.locator(".plan-card-title")).to_have_text("Dein Tageskontingent ist aufgebraucht")
        expect(card).to_contain_text("ist es wieder voll.")
        expect(card.locator(".plan-card-offer")).to_contain_text("ChatGPT Free geht ohne Abo. OpenAI prüft den Zugang beim Anmelden.")
        expect(page.locator("body")).not_to_contain_text("Fehlgeschlagen")
        expect(page.locator("#questionInput")).to_have_value("Welche Wärmepumpe passt zu einem Altbau?")
        page.wait_for_function("() => App.userSettings.get('plan_offer')?.days === 1")
        assert page.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth")
        shot(page, f"einstieg-kontingent-{suffix(view)}")
        card.get_by_role("button", name="ChatGPT-Abo verbinden").click()
        expect(page.locator("#connectDialog")).to_be_visible()
    finally:
        context.close()


@VIEWS
def test_a_provider_that_did_not_answer_has_the_same_card(browser, phase4_server, view):
    """One look for both, and never both at once."""
    # The server's own sentence (agent_provider_limits.py).
    out = SPENT.replace("agent_tokens_exhausted", "provider_unavailable").replace(
        "error: 'x'", "error: 'This model is currently unavailable at its provider. Choose another model or try again later.'")
    context, page = open_app(browser, phase4_server, Computer(access=("claude", "chatgpt"), apps=APPS), view, before=out,
                             extra=lambda page: page.route("**/chats", lambda route: _json(route, {"chat": {"id": "a" * 32}})))
    card = page.locator("#agentPlanCard")
    try:
        # One it can offer another model for.
        page.evaluate("() => { const select = document.querySelector('#agentModelDropdown'); const other = [...select.options].filter(one => !one.disabled && !one.value.startsWith('plan:')).at(-1); select.value = other.value; select.dispatchEvent(new Event('change', { bubbles: true })); }")
        page.locator("#questionInput").fill("Welche Wärmepumpe passt zu einem Altbau?")
        page.locator("#sendButton").click()
        expect(card).to_be_visible()
        expect(card.locator(".plan-card-title")).to_have_text(re.compile("^.+ konnte nicht antworten, weil der Anbieter nicht erreichbar war$"))
        expect(card.get_by_role("button").first).to_have_text(re.compile("^(Mit .* senden|Erneut versuchen)$"))
        expect(page.locator("#agentAnswerError")).to_be_hidden()
        assert page.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth")
        shot(page, f"ausfall-karte-{suffix(view)}")
    finally:
        context.close()


@VIEWS
def test_a_used_up_allowance_offers_both_plans(browser, phase4_server, view):
    context, page, _ = _spent(browser, phase4_server, Computer(access=("claude", "chatgpt"), apps=APPS), view)
    card = page.locator("#agentPlanCard")
    try:
        expect(card.locator(".plan-card-offer")).to_contain_text("Für Claude brauchst du ein Abo mit Claude Code, etwa Pro. ChatGPT Free geht ohne Abo. OpenAI prüft den Zugang beim Anmelden.")
        assert page.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth")
        shot(page, f"einstieg-kontingent-beide-{suffix(view)}")
        card.get_by_role("button", name="Claude oder ChatGPT verbinden").click()
        expect(page.locator("#connectDialog")).to_be_visible()
    finally:
        context.close()


def test_the_offer_stands_on_three_days_at_most(browser, phase4_server):
    context, page, _ = _spent(browser, phase4_server, Computer(access=("chatgpt",), apps=APPS),
                              settings={"plan_offer": {"days": 3, "last": "2026-01-03"}})
    try:
        expect(page.locator("#agentPlanCard .plan-card-title")).to_have_text("Dein Tageskontingent ist aufgebraucht")
        expect(page.locator(".plan-card-offer")).to_have_count(0)
    finally:
        context.close()


@pytest.mark.parametrize("online", [True, False])
def test_a_used_up_allowance_names_the_connected_plan(browser, phase4_server, online):
    computer = Computer(device(online=online), access=("chatgpt",))
    computer.devices[0]["providers"].pop("claude")
    context, page, _ = _spent(browser, phase4_server, computer)
    offer = page.locator(".plan-card-offer")
    try:
        shot(page, f"einstieg-kontingent-{'verbunden' if online else 'computer-aus'}-desktop-hell")
        if not online:
            expect(offer).to_contain_text("Dein ChatGPT-Abo kann antworten, sobald MacBook Pro an ist.")
            expect(offer.get_by_role("button")).to_have_count(0)
            return
        offer.get_by_role("button", name="Mit ChatGPT-Abo fragen").click()
        # A new chat with the message in the field: nothing is sent by itself.
        expect(page.locator("#questionInput")).to_have_value("Welche Wärmepumpe passt zu einem Altbau?")
        assert page.evaluate("App.agentChat.pick().model_id") == "plan:chatgpt:gpt-5.6-sol"
        assert not page.evaluate("window.__asked")
    finally:
        context.close()


def test_without_plans_a_used_up_allowance_says_nothing_of_them(browser, phase4_server):
    context, page = open_app(browser, phase4_server, Computer(access=()), before=SPENT,
                             extra=lambda page: page.route("**/chats", lambda route: _json(route, {"chat": {"id": "a" * 32}})),
                             ready="() => document.querySelector('#agentModelDropdown')?.dataset.catalog === 'ready'")
    try:
        page.locator("#questionInput").fill("Welche Wärmepumpe passt zu einem Altbau?")
        page.locator("#sendButton").click()
        expect(page.locator("#agentAnswerError")).to_be_visible()
        expect(page.locator("#agentPlanCard")).to_be_hidden()
        expect(page.locator("#agentWorkspace, body").first).not_to_contain_text("Abo verbinden")
    finally:
        context.close()


def test_claude_code_is_missing_or_too_old(browser, phase4_server):
    computer = Computer(device(claude=provider("claude", "absent"), chatgpt=provider("chatgpt")), apps=APPS)
    context, page = open_app(browser, phase4_server, computer)
    try:
        dialog = open_setup(page, "{ plan: 'claude' }")
        expect(dialog).to_contain_text("Claude Code fehlt noch")
        shot(page, "einrichtung-3-claude-fehlt-desktop-hell")
        computer.devices[0]["providers"]["claude"] = provider("claude", "error", "update_required")
        expect(dialog).to_contain_text("Claude Code ist veraltet", timeout=9000)
        computer.devices[0]["online"] = False
        expect(dialog.get_by_role("heading")).to_have_text("MacBook Pro ist nicht erreichbar", timeout=9000)
        shot(page, "einrichtung-3-computer-aus-desktop-hell")
    finally:
        context.close()


@pytest.mark.parametrize("copied", [False, True], ids=["closed", "copied"])
def test_a_line_nobody_took_along_is_dropped(browser, phase4_server, copied):
    computer = Computer(apps=APPS)
    context, page = open_app(browser, phase4_server, computer, before="Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => {} } })")
    try:
        dialog = open_setup(page, "{ terminal: true }")
        copy = dialog.get_by_role("button", name="Zeile kopieren")
        expect(copy).to_be_enabled()
        if copied:
            copy.click()
        page.keyboard.press("Escape")
        expect(dialog).to_be_hidden()
        page.wait_for_timeout(300)
        assert [path for method, path in computer.calls if method == "DELETE"] == ([] if copied else ["/agent/connect/pairings/p1"])
        # The next window has a line that works.
        open_setup(page, "{ terminal: true }")
        expect(copy).to_be_enabled()
        assert len([1 for method, path in computer.calls if method == "POST" and path.endswith("/pairings")]) == (1 if copied else 2)
    finally:
        context.close()


def test_disconnect_in_another_tab_ends_the_old_pairing_even_with_a_list_on_its_way(browser, phase4_server):
    computer = Computer()
    context, page = open_app(browser, phase4_server, computer)
    try:
        # Keep the first device list after the success, as it was before the disconnect.
        page.evaluate("""() => {
          const fetchNow = window.fetch;
          let hold = false;
          window.fetch = async (url, init) => {
            const response = await fetchNow(url, init);
            if (url === '/agent/connect/pairings/p1' && init.method === 'GET' && !window.releaseList) hold = true;
            else if (url === '/agent/connect' && hold) {
              hold = false;
              await new Promise(resolve => { window.releaseList = resolve; });
            }
            return response;
          };
        }""")
        dialog = open_setup(page, "{ terminal: true }")
        expect(dialog.locator("code")).to_contain_text("K7RQM")
        computer.devices.append(device())
        computer.pairing = "connected"
        page.wait_for_function("() => !!window.releaseList")
        computer.pairing = "expired"
        other = context.new_page()
        for pattern, handler in computer.routes().items():
            other.route(pattern, handler)
        other.route("**/auth/session", lambda route: _json(route, {"status": "ok"}))
        _route_account_settings(other)
        other.goto(phase4_server + "/app", wait_until="domcontentloaded")
        other.wait_for_function("() => App.connect?.fresh()")
        other.locator("#editSystemPromptBtn").click()
        other.locator("#settingsTabConnections").click()
        other.locator(f'[data-focus="more-{MAC}"]').click()
        other.get_by_role("menuitem", name="Trennen").click()
        other.locator("dialog[open]").last.get_by_role("button", name="Trennen", exact=True).click()
        expect(other.locator("#ownPlansSettings .connect-device")).to_have_count(0)
        page.bring_to_front()
        page.keyboard.press("Escape")
        expect(dialog).to_be_hidden()
        computer.pairing = "waiting"
        open_setup(page, "{ terminal: true }")
        expect(dialog.get_by_role("button", name="Zeile kopieren")).to_be_enabled()
        page.evaluate("() => { window.releaseList(); return App.connect.load({ force: true }); }")
        assert page.evaluate("App.connect.devices()") == []
        expect(dialog).to_have_attribute("data-view", "line")
        computer.devices.append(device("b" * 16, "Studio-PC", platform="windows"))
        computer.pairing = "connected"
        expect(dialog).to_have_attribute("data-view", "connected", timeout=9000)
        assert page.evaluate("App.connect.devices().map(item => item.id)") == ["b" * 16]
    finally:
        context.close()


@pytest.mark.parametrize("case, attempts", [
    ("paired", 1), ("removed", 1), ("status_503", 2), ("list_503", 2),
    ("changed_device", 2), ("status_down", 3), ("list_down", 3),
])
def test_terminal_checks_its_own_pairing_when_the_tab_returns_after_expiry(browser, phase4_server, case, attempts):
    computer = Computer(device())
    context, page = open_app(browser, phase4_server, computer)
    target = "b" * 16
    checked = []

    def status(route):
        checked.append(route.request.url)
        if case == "status_down" or (case == "status_503" and len(checked) == 1):
            return _json(route, {"code": "unavailable"}, 503)
        paired = MAC if case == "changed_device" and len(checked) > 1 else target
        _json(route, {"status": "connected", "device_id": paired})

    def devices(route):
        # Visibility also refreshes the list independently, before the pairing check.
        if checked and (case == "list_down" or (case in ("list_503", "changed_device") and len(checked) == 1)):
            return _json(route, {"code": "unavailable"}, 503)
        _json(route, computer.state())

    try:
        page.clock.install()
        dialog = open_setup(page, "{ terminal: true, another: true }")
        expect(dialog.locator("code")).to_contain_text("K7RQM")
        page.evaluate("""() => {
          window.tabVisible = visible => {
            Object.defineProperty(document, 'visibilityState', { configurable: true, value: visible ? 'visible' : 'hidden' });
            document.dispatchEvent(new Event('visibilitychange'));
          };
          window.tabVisible(false);
        }""")
        page.route("**/agent/connect/pairings/p1", status)
        page.route("**/agent/connect", devices)
        if case != "removed":
            computer.devices.append(device(target, "PC", platform="windows", claude=provider("claude", "signed_out"),
                                           chatgpt=provider("chatgpt", "signed_out")))
        page.clock.fast_forward("11:00")
        assert not checked
        with page.expect_response(lambda response: response.url.endswith("/agent/connect/pairings/p1") and len(checked) == attempts):
            page.evaluate("window.tabVisible(true)")
        if case in ("status_down", "list_down"):
            expect(dialog.locator(".connect-state")).to_contain_text("Wir konnten die Verbindung nicht bestätigen.", timeout=9000)
            expect(dialog).to_have_attribute("data-view", "line")
        elif case in ("removed", "changed_device"):
            expect(dialog.locator(".connect-state")).to_contain_text("Diese Zeile gilt nicht mehr.")
            expect(dialog).to_have_attribute("data-view", "line")
        else:
            expect(dialog.get_by_role("heading")).to_have_text("Dein PC ist verbunden")
        page.evaluate("window.dispatchEvent(new Event('focus'))")
        page.clock.fast_forward("00:20")
        assert len(checked) == attempts
    finally:
        context.close()


def test_a_line_that_ran_out_is_replaced_with_one_press(browser, phase4_server):
    context, page = open_app(browser, phase4_server, Computer())
    try:
        page.clock.install()
        dialog = open_setup(page, "{ terminal: true }")
        expect(dialog.locator("code")).to_contain_text("K7RQM")
        page.clock.fast_forward("11:00")
        expect(dialog.locator(".connect-state")).to_contain_text("Diese Zeile gilt nicht mehr.")
        shot(page, "einrichtung-zeile-abgelaufen-desktop-hell")
        dialog.get_by_role("button", name="Neue Zeile holen").click()
        expect(dialog.get_by_role("button", name="Zeile kopieren")).to_be_visible()
    finally:
        context.close()


CALL = "a1" * 32


def opened():
    return f"&opened={int(time.time() * 1000)}"


def desktop_reply(route, asked, server):
    """The app itself: it takes the code and sends the browser back to consens."""
    got = parse_qs(urlsplit(route.request.url).query)
    asked.append([got["state"][0], got["code"][0]])
    assert route.request.method == "GET" and re.fullmatch("[0-9a-f]{64}", got["check"][0])
    route.fulfill(status=303, headers={"Location": f"{server}/app?connect=done&state={CALL}"})


@pytest.mark.parametrize("query, port", [
    (f"connect=desktop&port=52431&state={CALL}", 52431),
    (f"connect=desktop&port=80&state={CALL}", 0),
    (f"connect=desktop&port=52431%40evil.example&state={CALL}", 0),
    (f"connect=desktop&port=52431&port=52432&state={CALL}", 0),
    ("connect=desktop&port=52431&state=short", 0),
    (f"connect=desktop&port=52431&state={CALL}%26next%3Dhttps%3A%2F%2Fevil.example", 0),
    (f"connect=mac&port=52431&state={CALL}", 52431),
    (f"connect=desktop-update&port=52431&state={CALL}&connect=desktop", 0),
], ids=["genuine", "low-port", "host-in-port", "two-ports", "short-state", "more-in-state", "old-name", "two-calls"])
def test_the_program_gets_its_code_and_nobody_else(browser, phase4_server, query, port):
    computer = Computer(apps=APPS)
    asked = []

    def program(route):
        desktop_reply(route, asked, phase4_server)

    # The program itself: the one address outside of consens this may reach.
    started = "sessionStorage.setItem('seen', (sessionStorage.getItem('seen') || '') + location.search);"
    context, page = open_app(browser, phase4_server, computer, path=f"/app?{query}" + opened(), before=started,
                             extra=lambda page: page.route(re.compile(r"^http://127\.0\.0\.1:52431/"), program),
                             ready="() => App.connect?.status() === 'ready'")
    dialog = page.locator("#connectDialog")
    try:
        assert page.evaluate("location.search") == ""
        if not port:
            page.wait_for_timeout(800)
            expect(dialog).to_contain_text("Verbindungsanfrage")
            assert not asked and not [path for _, path in computer.calls if path.endswith("/pairings")]
            expect(dialog).to_have_attribute("data-view", "expired")
            return
        expect(dialog.locator("#connectTitle")).to_be_focused()
        page.keyboard.press("Enter")
        expect(dialog.get_by_role("heading")).to_have_text("Mit der consens-App fortfahren?")
        page.wait_for_timeout(300)
        assert not asked and not [path for _, path in computer.calls if path.endswith("/pairings")]
        shot(page, "einrichtung-nachfrage-desktop-hell")
        computer.devices.append(device())
        computer.pairing = "connected"
        dialog.get_by_role("button", name="Konto bestätigen").click()
        expect(dialog.get_by_role("heading")).to_have_text("Alles bereit", timeout=9000)
        assert asked == [[CALL, "K7RQM-4WXTH"]]
        assert page.evaluate("location.pathname + location.search") == "/app"
    finally:
        context.close()


@pytest.mark.parametrize("change", ["", "at: Date.now() - 16 * 60000", "uid: 'account-b'"], ids=["just-loaded", "long-ago", "other-account"])
def test_confirm_the_app_and_account_after_opening_the_download(browser, phase4_server, change):
    computer = Computer(apps=APPS)
    asked = []

    def program(route):
        asked.append(route.request.url)
        route.fulfill(status=200, content_type="text/html", body="<title>consens</title>")

    def call():
        page.goto(f"{phase4_server}/app?connect=desktop&port=52431&state={CALL}{opened()}", wait_until="commit")

    context, page = open_app(browser, phase4_server, computer, extra=lambda page: page.route(re.compile(r"^http://127\.0\.0\.1:52431/"), program))
    serve_download(page)
    try:
        dialog = open_setup(page)
        choose_both(dialog)
        with page.expect_download():
            dialog.get_by_role("link", name="Programm für den Mac laden").click()
        expect(dialog.get_by_role("heading")).to_have_text("Öffne consens in deinen Downloads")
        if change:
            page.evaluate(f"""() => {{ const key = 'consensio.connectStart.v1';
              localStorage.setItem(key, JSON.stringify({{ ...JSON.parse(localStorage.getItem(key)), {change} }})); }}""")
        call()
        expect(dialog.get_by_role("heading")).to_have_text("Mit der consens-App fortfahren?")
        dialog.get_by_role("button", name="Abbrechen").click()
        expect(dialog).to_be_hidden()
        page.reload()
        page.wait_for_function("() => App.connect?.fresh() === true")
        page.wait_for_timeout(300)
        expect(page.locator("#connectDialog[open]")).to_have_count(0)
        assert not asked
        assert len([path for _, path in computer.calls if path.endswith("/pairings")]) == len(asked)
    finally:
        context.close()


def test_a_guest_logs_in_first_and_the_program_goes_on(browser, phase4_server):
    """The sign-in reloads the page; the call is still known then."""
    computer = Computer(apps=APPS)
    asked = []

    def program(route):
        desktop_reply(route, asked, phase4_server)
        computer.reason = "cancelled"

    signed_in = "if (sessionStorage.getItem('in')) window.__E2E_INITIAL_UID = 'account-a';"
    context, page = open_app(browser, phase4_server, computer, path=f"/app?connect=desktop&port=52431&state={CALL}{opened()}", uid=None, before=signed_in,
                             extra=lambda page: page.route(re.compile(r"^http://127\.0\.0\.1:52431/"), program), ready="() => true")
    try:
        expect(page.get_by_text("Melde dich an, um deinen Computer zu verbinden.")).to_be_visible()
        assert page.evaluate("location.search") == "" and not asked and not computer.calls
        shot(page, "einrichtung-erst-anmelden-desktop-hell")
        page.evaluate("sessionStorage.setItem('in', '1')")
        page.reload(wait_until="commit")
        page.locator("#connectDialog").get_by_role("button", name="Konto bestätigen").click()
        expect(page.locator("#connectDialog")).to_contain_text("Verbindung nicht abgeschlossen")
        assert asked == [[CALL, "K7RQM-4WXTH"]]
    finally:
        context.close()


def test_desktop_return_reports_an_unavailable_status_instead_of_opening_another_computer(browser, phase4_server):
    checked = []

    def unavailable(route):
        checked.append(route.request.url)
        _json(route, {"code": "unavailable"}, 503)

    stored = "sessionStorage.setItem('consensio.desktopCall.v1', JSON.stringify({ pairing: 'p1', at: Date.now() }));"
    context, page = open_app(browser, phase4_server, Computer(device()), path="/app?connect=done", before=stored,
                             extra=lambda page: page.route("**/agent/connect/pairings/p1", unavailable))
    try:
        dialog = page.locator("#connectDialog[open]")
        expect(dialog).to_contain_text("Wir konnten die Verbindung nicht bestätigen.", timeout=9000)
        shot(page, "desktop-uncertain")
        dialog.get_by_role("button", name="Verbindungen öffnen").click()
        expect(page.locator("#ownPlansSettings")).to_be_visible()
        assert len(checked) == 3
    finally:
        context.close()


def test_the_program_comes_back_to_the_connected_computer(browser, phase4_server):
    """connect=done, also in a tab that knows nothing of the way there."""
    computer = Computer(device(claude=provider("claude", "signed_out", "signed_out"), chatgpt=provider("chatgpt", "signed_out", "signed_out")), apps=APPS)
    context, page = open_app(browser, phase4_server, computer, path="/app?connect=done")
    dialog = page.locator("#connectDialog")
    try:
        expect(dialog.get_by_role("heading")).to_have_text("Dein Mac ist verbunden")
        expect(dialog.get_by_role("button", name="Weiter mit ChatGPT")).to_be_visible()
        expect(dialog.get_by_role("button", name="Claude: Anmelden")).to_be_visible()
        assert page.evaluate("location.pathname + location.search") == "/app"
    finally:
        context.close()


@pytest.mark.parametrize("system, view", [("mac", DESKTOP), ("mac", DARK), ("windows", DESKTOP), ("mac", PHONE), ("mac", PHONE_DARK)],
                         ids=["mac-hell", "mac-dunkel", "windows", "handy-hell", "handy-dunkel"])
def test_a_newer_program_has_its_window(browser, phase4_server, system, view):
    stale = device(name="MacBook Pro" if system == "mac" else "Studio-PC", platform=system)
    stale["update_required"] = True
    computer = Computer(stale, apps=APPS)
    context, page = open_app(browser, phase4_server, computer, view, agent=WINDOWS if system == "windows" else "",
                             handheld=view[0] < 700, path="/app?connect=desktop-update")
    serve_download(page)
    dialog = page.locator("#connectDialog")
    tag = "windows-" if system == "windows" else ""
    try:
        expect(dialog.get_by_role("heading")).to_have_text(f"Aktualisiere consens auf deinem {'Mac' if system == 'mac' else 'PC'}")
        assert page.evaluate("location.pathname + location.search") == "/app"
        shot(page, f"neue-version-{tag}{suffix(view)}")
        if view[0] < 700:
            expect(dialog.get_by_role("link")).to_have_count(0)
            expect(dialog.get_by_role("button", name=re.compile("Link"))).to_be_visible()
            return
        way = dialog.get_by_role("link", name="Mac mit Intel-Prozessor" if system == "mac" else "Im Microsoft Store laden")
        with page.expect_download() if system == "mac" else page.expect_popup() as got:
            way.click()
        if system == "mac":
            assert got.value.url == APPS["mac_intel"]
            expect(dialog.get_by_role("link", name="Noch einmal laden")).to_have_attribute("href", APPS["mac_intel"])
            expect(dialog.get_by_role("link", name="Mac mit Apple-Chip")).to_have_attribute("href", APPS["mac"])
        shot(page, f"neue-version-2-{tag}{suffix(view)}")
        stale["update_required"] = False
        expect(dialog.get_by_role("heading")).to_have_text("Alles bereit", timeout=9000)
    finally:
        context.close()


@pytest.mark.parametrize("open_page", [True, False])
def test_help_is_linked_only_where_there_is_a_page(browser, phase4_server, open_page):
    row = CHATS[0]["id"]
    computer = Computer(device(), chats=CHATS, apps=APPS, turns={row: [turn(7, "Frage", "", failure={"code": "device_offline", "error": "x"})]})
    computer.help = open_page
    context, page = open_app(browser, phase4_server, computer)
    try:
        page.wait_for_function("() => (window.bookmarksData || []).length === 3")
        page.evaluate("id => window.openBookmark(id)", f"pc_{MAC}_{row}")
        expect(page.locator("#agentPlanCard .plan-card-title")).to_be_visible()
        links = page.locator("#agentPlanCard a", has_text="Mehr dazu")
        expect(links).to_have_count(1 if open_page else 0)
        if open_page:
            expect(links).to_have_attribute("href", "/help/connect#device_offline")
            shot(page, "karte-mit-hilfe-desktop-hell")
        dialog = open_setup(page, "{ another: true }")
        choose_both(dialog)
        dialog.get_by_role("button", name="Was passiert auf dem Mac?").click()
        expect(dialog.get_by_role("link", name="Mehr dazu")).to_have_count(1 if open_page else 0)
    finally:
        context.close()


@VIEWS
def test_an_answer_runs_on_the_computer_and_nowhere_else(browser, phase4_server, view):
    computer = Computer(device(), chats=CHATS)
    context, page = open_app(browser, phase4_server, computer, view)
    question = "Welche Kündigungsfrist gilt in diesem Mietvertrag?"
    try:
        pick(page, SOL)
        seen = leaks(page)
        ask(page, question)
        asked = page.evaluate("window.__asked[0]")
        assert asked["url"] == f"/connect/d/{MAC}/agent"
        assert asked["body"]["model_id"] == "plan:chatgpt:gpt-5.6-sol" and asked["body"]["question"] == question
        assert set(asked["body"]) <= {"sign_in", "question", "client_request_id", "model_id", "reasoning_effort", "file_ids", "recover_only",
                                      "stream", "timezone", "chat_id", "bookmark_id", "suggest_next"}
        chat = asked["body"]["chat_id"]
        frame(page, "accepted", chat_id=chat, turn_id="d" * 32)
        frame(page, "activity", version=1, step_id="completion:0", kind="tool", id="t1", name="search", status="running", query="Kündigungsfrist Mietvertrag")
        page.wait_for_timeout(300)
        shot(page, f"antwort-laeuft-{suffix(view)}")
        frame(page, "delta", text="Für dich gelten **drei Monate**, weil du seit weniger als fünf Jahren dort wohnst.")
        expect(page.locator("#agentAnswerBody")).to_contain_text("drei Monate")
        shot(page, f"antwort-text-{suffix(view)}")
        answer = "Für dich gelten **drei Monate**, weil du seit weniger als fünf Jahren dort wohnst. So steht es in § 4."
        done = turn(0xd, question, answer, id="d" * 32, client_request_id=asked["body"]["client_request_id"])
        computer.turns[chat] = [done]
        frame(page, "final", response=answer, turn=done, chat_id=chat, turn_id="d" * 32,
              bookmark_meta=next(row for row in computer.chats if row["id"] == chat))
        page.evaluate("() => window.__end()")
        expect(page.locator("#agentAnswerBody")).to_contain_text("So steht es in § 4.")
        page.wait_for_timeout(1500)
        shot(page, f"antwort-fertig-{suffix(view)}")
        # Nothing of the chat reaches a consens route: neither as a request
        # about it nor as words inside another one.
        for method, path, body in seen:
            own = path.startswith(("/connect/d/", "/agent/connect"))
            assert own or not re.search(r"pc_|" + chat, path), (method, path)
            assert own or not any(word in body for word in ("Kündigungsfrist", "Mietvertrag", chat)), (method, path, body[:200])
            assert not re.match(r"^/(chats|agent|bookmarks|drafts)$", path) or method == "GET", (method, path)
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, PHONE], ids=suffix)
def test_a_running_chat_counts_beside_its_plan_and_turns_a_ring_after_its_name(browser, phase4_server, view):
    """Title and spinner above, elapsed time and plan below, even without a project."""
    chat = chat_row(1, "Kündigungsfristen in meinem Mietvertrag von 2019", provider="claude", timestamp=_iso(minutes=-20))
    context, page = open_app(browser, phase4_server, Computer(device(), chats=[chat], turns={chat["id"]: [turn(7, "Frage", "Antwort", "claude")]}), view)
    try:
        page.evaluate("id => window.openBookmark(id)", f"pc_{MAC}_{chat['id']}")
        expect(page.locator("#agentAnswerBody")).to_contain_text("Antwort")
        ask(page, "Und in der Probezeit?")
        asked = page.evaluate("window.__asked[0]")["body"]
        frame(page, "accepted", chat_id=asked["chat_id"], turn_id="d" * 32)
        if view[0] < 700:
            page.locator("#toggleSidebarButton").click()
        row = page.locator(".sidebar .bookmark.run-entry")
        # On a phone the whole sidebar may still be sliding in. Measure inside the row.
        def layout():
            return row.evaluate("""el => {
              const box = el.getBoundingClientRect();
              return ['p', '.chat-state', '.chat-plan', '.chat-sign.spinner'].map(part => {
                const r = el.querySelector(part).getBoundingClientRect();
                return {x: r.x - box.x, right: r.right - box.x, y: r.y - box.y, bottom: r.bottom - box.y};
              });
            }""")
        expect(row.locator(".chat-state")).to_have_text(re.compile(r"^[1-9] Sek\.$"))
        first = layout()[0]
        page.evaluate("() => { const now = Date.now; Date.now = () => now() + 45000; }")
        expect(row.locator(".chat-state")).to_have_text(re.compile(r"^[45]\d Sek\.$"))
        assert layout()[0] == pytest.approx(first, abs=0.01)
        page.evaluate("() => { const now = Date.now; Date.now = () => now() + 80000; }")
        expect(row.locator(".chat-state")).to_have_text("2 Min.")
        expect(row.locator(".run-entry-status")).to_be_hidden()
        name, time, plan, ring = layout()
        assert name == pytest.approx(first, abs=0.01)
        assert all(box["right"] > box["x"] and box["bottom"] > box["y"] for box in (name, time, plan, ring))
        assert name["right"] <= ring["x"]
        assert time["right"] <= plan["x"]
        assert max(name["bottom"], ring["bottom"]) <= min(time["y"], plan["y"])
        if folder := os.environ.get("BALANCE_SCREENSHOTS"):
            row.screenshot(path=str(Path(folder) / f"verlauf-{suffix(view)}.png"))
    finally:
        context.close()


def test_what_the_answer_did_not_read_comes_back_once(browser, phase4_server):
    """The computer names such messages in the turn: into the field, never
    sent again by itself, and not a second time after a reload."""
    row = CHATS[0]["id"]
    computer = Computer(device(), chats=CHATS)
    context, page = open_app(browser, phase4_server, computer)
    field = page.locator("#questionInput")
    try:
        pick(page, SOL)
        ask(page, "Fass den Vertrag zusammen")
        asked = page.evaluate("window.__asked[0]")
        chat = asked["body"]["chat_id"]
        frame(page, "accepted", chat_id=chat, turn_id="d" * 32)
        frame(page, "activity", version=1, step_id="completion:0", kind="status", id="completion:0/status", status="working", text="Working")
        field.fill("Und die Nebenkosten?")
        page.locator("#sendButton").click()
        message = page.locator("#agentAnswerActivity .agent-user-message")
        expect(message).to_contain_text("Und die Nebenkosten?")
        expect(message.locator(".agent-user-message-state")).to_contain_text("vor dem nächsten Schritt")
        note = computer.notes[0]["note_id"]
        done = turn(0xd, "Fass den Vertrag zusammen", "Fertig.", id="d" * 32, client_request_id=asked["body"]["client_request_id"],
                    unread_notes=[{"id": note, "text": "Und die Nebenkosten?"}])
        frame(page, "final", response="Fertig.", turn=done, chat_id=chat, turn_id="d" * 32,
              bookmark_meta=next(item for item in computer.chats if item["id"] == chat))
        page.evaluate("() => window.__end()")
        expect(field).to_have_value("Und die Nebenkosten?")
        page.wait_for_timeout(500)
        assert page.evaluate("window.__asked.length") == 1
        field.fill("")
        # Another chat, whose message waited on another device.
        computer.turns[row] = [turn(7, "Frage", "Antwort", unread_notes=[{"id": "note2", "text": "Bitte kürzer"}, {"id": note, "text": "alt"}])]
        page.evaluate("id => window.openBookmark(id)", f"pc_{MAC}_{row}")
        expect(field).to_have_value("Bitte kürzer")
        field.fill("")
        page.reload()
        page.wait_for_function("() => (window.bookmarksData || []).length >= 3")
        page.evaluate("id => window.openBookmark(id)", f"pc_{MAC}_{row}")
        expect(page.locator("#agentAnswerBody")).to_contain_text("Antwort")
        page.wait_for_timeout(500)
        expect(field).to_have_value("")
    finally:
        context.close()


@pytest.mark.parametrize("platform, words", [("mac", "Auf deinem Mac ist kein Speicherplatz mehr frei"),
                                             ("windows", "Auf deinem PC ist kein Speicherplatz mehr frei")])
def test_a_full_disk_keeps_the_answer(browser, phase4_server, platform, words):
    computer = Computer(device(platform=platform), chats=CHATS)
    context, page = open_app(browser, phase4_server, computer)
    question, answer = "Welche Kündigungsfrist gilt?", "Für dich gelten drei Monate."
    card = page.locator("#agentPlanCard")
    try:
        pick(page, SOL)
        ask(page, question)
        body = page.evaluate("window.__asked[0]")["body"]
        chat = body["chat_id"]
        frame(page, "accepted", chat_id=chat, turn_id="d" * 32)
        frame(page, "delta", text="Für dich gelten")
        failure = {"code": "disk_full", "error": "from the computer"}
        ended = turn(0xd, question, answer, id="d" * 32, client_request_id=body["client_request_id"], failure=failure)
        computer.turns[chat] = [ended]
        frame(page, "error", **failure, recoverable=True, recovery_state="saved", saved_answer={
            "chat_id": chat, "turn_id": "d" * 32, "turn": ended, "response": answer, "temporary": False,
            "bookmark_meta": next(row for row in computer.chats if row["id"] == chat)})
        page.evaluate("() => window.__end()")
        expect(card.locator(".plan-card-title")).to_have_text(words)
        expect(page.locator("#agentAnswerBody")).to_have_text(answer)
        expect(card.locator(".connect-btn")).to_have_text(["Noch einmal versuchen"])
        page.wait_for_timeout(1500)
        shot(page, f"antwort-speicher-voll-{platform}-desktop-hell")
        assert "from the computer" not in page.locator("body").inner_text()
        assert page.evaluate("window.__asked.length") == 1, "nothing is sent again by itself"
        # The chat stays usable: the same question goes out again on request.
        card.get_by_role("button").click()
        page.wait_for_function("() => window.__asked.length === 2")
        assert page.evaluate("window.__asked[1].body.question") == question
    finally:
        context.close()


def test_the_first_message_asks_for_the_same_consent_as_every_other(browser, phase4_server):
    """The way to the computer has no gate at the server: the page asks, with
    the one dialog there is, and nothing leaves before the yes."""
    computer = Computer(device(), consent=False)
    context, page = open_app(browser, phase4_server, computer)
    agreed = []
    page.route("**/api/my/ai-consent", lambda route: (agreed.append(route.request.method), _json(route, {"ai_consent": True})))
    dialog = page.locator("#firstRunDialog")

    def only_the_consent():
        # An answer nobody reviews has no question of how much of a review to show.
        expect(dialog).to_be_visible()
        expect(dialog.locator(".first-run-next")).to_be_hidden()
        expect(dialog).to_contain_text("über deinen Computer an ChatGPT")

    try:
        pick(page, SOL)
        sent = lambda: page.evaluate("window.__asked") or ("POST", f"/connect/d/{MAC}/chats") in computer.calls  # noqa: E731
        page.locator("#questionInput").fill("Was steht heute an?")
        page.locator("#sendButton").click()
        only_the_consent()
        dialog.locator(".close-button").click()
        expect(dialog).to_be_hidden()
        expect(page.locator("#questionInput")).to_have_value("Was steht heute an?")
        assert not sent() and not agreed
        # A way past the Send button (a retry, a card's action) asks as well.
        page.wait_for_timeout(500)
        page.evaluate("() => { App.agentChat.send(); }")
        expect(dialog).to_be_visible()
        assert page.locator("dialog[open]").count() == 1 and not sent()
        only_the_consent()
        shot(page, "zustimmung-abo-desktop-hell")
        dialog.locator(".confirm-accept").click()
        page.wait_for_function("() => Boolean(window.__frame)")
        assert agreed == ["POST"]
    finally:
        context.close()


CARDS = {
    "limit_reached": ("Dein ChatGPT-Abo ist aufgebraucht", ["Nutzung verwalten", "Mit Claude weitermachen", "Mit einem consens-Modell fragen"]),
    "device_offline": ("Dein Computer ist nicht erreichbar", ["Noch einmal versuchen", "Anderes Modell wählen"]),
    "signed_out": ("ChatGPT ist abgemeldet", ["So geht’s", "Noch einmal versuchen", "Anderes Modell wählen"]),
    "account_changed": ("ChatGPT ist jetzt vielleicht mit einem anderen Konto angemeldet", ["Noch einmal versuchen", "Anderes Modell wählen"]),
    "not_eligible": ("Dieses ChatGPT-Abo lässt sich hier nicht nutzen", ["Anderes Modell wählen"]),
    "sandbox_unavailable": ("Die Antwort konnte nicht beginnen", ["Anderes Modell wählen"]),
    "update_required": ("Das consens-Programm ist veraltet", None),
    "disk_full": ("Auf deinem Mac ist kein Speicherplatz mehr frei", ["Noch einmal versuchen"]),
    "session_uncertain": ("Die Antwort von ChatGPT ist abgebrochen", ["Weitermachen", "Anderes Modell wählen"]),
    "interrupted": ("Die Antwort wurde unterbrochen", ["Weitermachen", "Anderes Modell wählen"]),
}


@pytest.mark.parametrize("view", [DESKTOP, PHONE_DARK], ids=suffix)
def test_retry_waiting_for_plans_cannot_send_a_different_saved_question(browser, phase4_server, view):
    questions = ["Wie ist das Wetter?", "Erstelle den Wochenplan."]
    computer = Computer(device(), chats=CHATS, turns={
        row["id"]: [turn(index + 7, text, "", failure={"code": "provider_error"})]
        for index, (row, text) in enumerate(zip(CHATS, questions))
    })
    for row, file_id in zip(CHATS, ["a" * 32, "b" * 32]):
        saved = computer.turns[row["id"]][0]
        saved["agent_settings"]["file_ids"] = [file_id]
        saved["attachments"] = [{"id": file_id, "name": f"{file_id[0]}.txt", "size": 20, "mime": "text/plain"}]
    context, page = open_app(browser, phase4_server, computer, view)
    retry = page.locator('#agentPlanCard [data-action="retry"]')
    try:
        page.wait_for_function("() => (window.bookmarksData || []).length === 3")
        page.evaluate("id => window.openBookmark(id)", f"pc_{MAC}_{CHATS[0]['id']}")
        expect(retry).to_be_visible()
        page.evaluate("""() => {
          const connect = App.connect;
          App.connect = { ...connect, fresh: () => false,
            load: opts => opts?.force ? new Promise(resolve => {
              window.releasePlans = () => {
                App.connect = { ...connect, fresh: () => true };
                resolve(true);
              };
            }) : connect.load(opts) };
        }""")
        retry.click()
        page.wait_for_function("() => !!window.releasePlans", timeout=3000)
        page.evaluate("id => window.openBookmark(id)", f"pc_{MAC}_{CHATS[1]['id']}")
        expect(page.locator("#threadAskText")).to_have_text(questions[1])
        expect(retry).to_be_visible()
        page.evaluate("() => releasePlans()")
        page.wait_for_timeout(600)
        assert not page.evaluate("window.__asked?.length")
        retry.click()
        page.wait_for_function("() => window.__asked?.length", timeout=5000)
        assert page.evaluate("window.__asked.map(item => [item.body.question, item.body.file_ids])") == [[questions[1], ["b" * 32]]]
    finally:
        context.close()


@pytest.mark.parametrize("code", CARDS)
def test_a_message_that_stopped_says_why(browser, phase4_server, code):
    title, actions = CARDS[code]
    failure = {"code": code, "error": "from the computer", **({"resets_at": _iso(hours=2)} if code == "limit_reached" else {})}
    row = CHATS[0]["id"]
    if code == "session_uncertain":
        failure["resumable"] = True
    views = [DESKTOP, DARK, PHONE, PHONE_DARK] if code in {"limit_reached", "account_changed", "session_uncertain"} else [DESKTOP]
    for view in views:
        computer = Computer(device(), chats=CHATS, turns={
            row: [turn(7, "Fass die Nebenkosten zusammen", "Die Nebenkosten liegen bei" if code == "interrupted" else "", failure=failure)]})
        context, page = open_app(browser, phase4_server, computer, view)
        try:
            page.wait_for_function("() => (window.bookmarksData || []).length === 3")
            page.evaluate("id => window.openBookmark(id)", f"pc_{MAC}_{row}")
            card = page.locator("#agentPlanCard")
            expect(card.locator(".plan-card-title")).to_have_text(title)
            # The dot keeps its distance from the words, the words keep none from each other.
            assert card.locator(".plan-card-title").evaluate("node => node.childNodes.length") == 1
            edges = card.locator(".plan-card-title > span, .plan-card-body, .plan-card-actions:not([hidden]) > :first-child").evaluate_all(
                "nodes => nodes.map(node => Math.round(node.getBoundingClientRect().left))")
            assert len(edges) >= 2 and len(set(edges)) == 1, "title, words and buttons share one edge"
            if actions:
                expect(card.locator(".connect-btn")).to_have_text(actions)
                # Two stand open, the others behind one word.
                expect(card.locator(".connect-btn:visible")).to_have_count(min(2, len(actions)))
                if len(actions) > 2:
                    shot(page, f"karte-{code}-zu-{suffix(view)}")
                    card.get_by_role("button", name="Mehr dazu").click()
                    expect(card.locator(".connect-btn:visible")).to_have_count(len(actions))
            if code == "session_uncertain":
                expect(card).to_contain_text("Prüfe, was sich geändert hat")
            assert "from the computer" not in card.inner_text()
            shot(page, f"karte-{code}-{suffix(view)}")
            page.wait_for_timeout(1500)
            assert not page.evaluate("window.__asked"), "nothing is sent again by itself"
        finally:
            context.close()


@VIEWS
def test_sidebar_has_the_plan_chats_among_the_others(browser, phase4_server, view):
    computer = Computer(device(), chats=CHATS, saved=SAVED)
    context, page = open_app(browser, phase4_server, computer, view)
    rows = page.locator(".sidebar .bookmark:visible > p")
    titles = ["Wärmepumpe im Altbau", "Mietvertrag prüfen", "Ausgaben für November auswerten", "Nachtzug oder Flug", "Bewerbung kürzen"]
    try:
        if view[0] < 700:
            page.locator("#toggleSidebarButton").click()
        expect(rows).to_have_text(titles)
        # Whose plan answers says the chat; the list is one list.
        expect(page.locator(".sidebar .bookmark > :is(svg, img)")).to_have_count(0)
        expect(page.locator(".bookmark.is-away")).to_have_count(0)
        shot(page, f"seitenleiste-an-{suffix(view)}")
        if view[0] > 700:
            row = page.locator(".sidebar .bookmark", has_text="Mietvertrag")
            row.hover()
            expect(row.locator(".bookmark-menu-button")).to_have_css("opacity", "1")
            shot(page, f"seitenleiste-zeiger-{suffix(view)}")
        page.wait_for_function("() => localStorage.getItem('consensio.planChats.v1')")
        kept = page.evaluate("() => JSON.parse(localStorage.getItem('consensio.planChats.v1'))")
        assert {key for chat in kept["chats"] for key in chat} == {"id", "title", "time", "plan"}

        computer.devices[0]["online"] = False
        page.reload()
        if view[0] < 700:
            page.locator("#toggleSidebarButton").click()
        expect(rows).to_have_text(titles)
        expect(page.locator(".bookmark.is-away")).to_have_count(3)
        shot(page, f"seitenleiste-aus-{suffix(view)}")
        page.locator(".sidebar .bookmark", has_text="Mietvertrag").click()
        expect(page.locator("body")).to_contain_text("Dieser Chat liegt auf MacBook Pro.")
        shot(page, f"seitenleiste-aus-klick-{suffix(view)}")
        assert not [path for _method, path in computer.calls if path.endswith("/conversation")]
    finally:
        context.close()


@VIEWS
def test_settings_show_the_computers_and_their_plans(browser, phase4_server, view):
    computer = Computer(device(), device("b" * 16, "Studio-PC", online=False, chatgpt=provider("chatgpt", "signed_out", "signed_out")))
    context, page = open_app(browser, phase4_server, computer, view)
    try:
        if view[0] < 700:
            page.locator("#toggleSidebarButton").click()
        page.locator("#editSystemPromptBtn").click()
        page.locator("#settingsTabConnections").click()
        group = page.locator("#ownPlansSettings")
        page.wait_for_timeout(500)
        shot(page, f"einstellungen-{suffix(view)}")
        if view[0] < 700:
            row = page.locator('[data-settings-open-page="ownPlansSettings"]')
            expect(row).to_contain_text("Verbunden")
            row.click()
        expect(group.locator(".connect-device")).to_have_count(2)
        group.scroll_into_view_if_needed()
        near, far = group.locator(".connect-device").all()
        expect(near.locator(".connect-plan-value")).to_have_text(["39 % übrig", "39 % übrig"])
        # What a computer said before it went away is not shown as if it held.
        assert "%" not in far.inner_text() and far.locator("button.connect-plan").count() == 0
        shot(page, f"einstellungen-abos-{suffix(view)}")
        if view[0] < 700:
            for target in group.locator(".connect-plan, .connect-add, .connect-link").all():
                assert target.bounding_box()["height"] >= 44
        row = near.get_by_role("button", name=re.compile("ChatGPT"))
        row.click()
        expect(row).to_have_attribute("aria-expanded", "true")
        details = near.locator(".connect-plan-details")
        expect(details).to_contain_text("Konto")
        expect(details.get_by_role("link", name="Nutzung verwalten")).to_have_attribute("href", re.compile("^https://chatgpt.com/"))
        expect(details.get_by_role("button", name=re.compile("Abmelden"))).to_be_visible()
        page.wait_for_timeout(300)
        shot(page, f"einstellungen-einzelheiten-{suffix(view)}")
        row.click()
        expect(details).to_have_count(0)
        computer.devices[0].update(version="1.16.4", available_version="1.16.10")
        group.locator(f'[data-focus="more-{MAC}"]').click()
        options = page.get_by_role("menu")
        expect(options.get_by_role("menuitem")).to_have_text(["Umbenennen", "Trennen"])
        expect(options).to_contain_text("Version 1.16.4")
        expect(options).to_have_accessible_description(re.compile(r"Version 1\.16\.4\s+Update auf 1\.16\.10 verfügbar"))
        expect(options).to_contain_text("sobald keine Antworten oder Projekte mehr laufen")
        assert options.evaluate("menu => menu.scrollWidth <= menu.clientWidth && menu.getBoundingClientRect().right <= innerWidth")
        page.wait_for_timeout(500)
        shot(page, f"einstellungen-menue-{suffix(view)}")
        options.get_by_role("menuitem", name="Umbenennen").click()
        field = group.locator(".connect-rename")
        field.fill("仕事用")
        for ime in ({"isComposing": True}, {"isComposing": False, "keyCode": 229}):
            for key in ("Enter", "Escape"):
                assert field.evaluate("""(input, init) => input.dispatchEvent(
                    new KeyboardEvent("keydown", {bubbles: true, cancelable: true, ...init}))""", {**ime, "key": key})
                expect(field).to_be_focused()
                expect(field).to_have_value("仕事用")
        field.fill("Schreibtisch")
        field.press("Enter")
        expect(group.locator(".connect-device-name").first).to_have_text("Schreibtisch")
        expect(page.get_by_role("menu")).to_have_count(0)
        group.locator(f'[data-focus="more-{MAC}"]').click()
        page.get_by_role("menuitem", name="Trennen").click()
        confirm = page.locator("dialog[open]").last
        expect(confirm).to_contain_text("Schreibtisch trennen?")
        shot(page, f"einstellungen-trennen-{suffix(view)}")
    finally:
        context.close()


@VIEWS
def test_another_chatgpt_account_is_one_way(browser, phase4_server, view):
    """Open the new sign-in without giving up the current account first."""
    computer = Computer({**device(), "installs": 3})
    context, page = open_app(browser, phase4_server, computer, view)
    try:
        if view[0] < 700:
            page.locator("#toggleSidebarButton").click()
        page.locator("#editSystemPromptBtn").click()
        page.locator("#settingsTabConnections").click()
        if view[0] < 700:
            page.locator('[data-settings-open-page="ownPlansSettings"]').click()
        page.locator("#ownPlansSettings").get_by_role("button", name=re.compile("ChatGPT")).click()
        page.locator("#ownPlansSettings").get_by_role("button", name="Anderes Konto verwenden").click()
        confirm = page.locator("dialog[open]").last
        expect(confirm).to_contain_text("Anderes ChatGPT-Konto verwenden?")
        page.wait_for_timeout(400)
        shot(page, f"anderes-konto-{suffix(view)}")
        assert not [path for _, path in computer.calls if path.endswith("/logout")]
        confirm.get_by_role("button", name="Bei OpenAI anmelden").click()
        dialog = page.locator("#connectDialog")
        expect(dialog).to_contain_text("Anmeldung am Mac offen")
        ways = [path.rsplit("/", 1)[1] for _, path in computer.calls if "/providers/chatgpt/" in path]
        assert ways == ["login"]
        page.wait_for_timeout(400)
        shot(page, f"anderes-konto-anmeldung-{suffix(view)}")
    finally:
        context.close()


def test_the_narrowest_phone_breaks_no_name_in_the_settings(browser, phase4_server):
    context, page = open_app(browser, phase4_server, Computer(device()), (320, 568, "light"))
    try:
        page.evaluate("() => document.getElementById('editSystemPromptBtn').click()")
        page.locator("#settingsTabConnections").click()
        name = page.locator("#systemPromptModal .settings-row-name", has_text="OpenRouter")
        expect(name).to_be_visible()
        assert name.evaluate("el => { const all = document.createRange(); all.selectNodeContents(el); return new Set([...all.getClientRects()].map(r => r.top)).size; }") == 1
        value = page.locator("#systemPromptModal .settings-row", has_text="OpenRouter").locator(".settings-row-value")
        assert value.evaluate("el => el.getBoundingClientRect().width") > 80
    finally:
        context.close()


def test_settings_name_the_one_way_on(browser, phase4_server):
    """Signed out: ChatGPT has a button, Claude a word and its own guide. The
    keyboard reaches the menu and gets its focus back."""
    computer = Computer(device(claude=provider("claude", "signed_out", "signed_out"), chatgpt=provider("chatgpt", "signed_out", "signed_out")))
    context, page = open_app(browser, phase4_server, computer)
    try:
        page.locator("#editSystemPromptBtn").click()
        page.locator("#settingsTabConnections").click()
        group = page.locator("#ownPlansSettings")
        rows = group.locator(".connect-plan")
        expect(rows).to_have_count(2)
        expect(rows.first).to_contain_text("Abo mit Claude Code")
        expect(rows.last).to_contain_text("ChatGPT Free geht ohne Abo")
        rows.first.get_by_role("button", name=re.compile("Anmelden")).click()
        dialog = page.locator("#connectDialog")
        expect(dialog.get_by_role("heading")).to_have_text("Bei Claude anmelden")
        expect(dialog.locator("code")).to_have_text("~/.local/bin/claude auth login")
        page.keyboard.press("Escape")
        expect(dialog).not_to_be_visible()
        page.wait_for_timeout(300)
        shot(page, "einstellungen-abgemeldet-desktop-hell")
        more = group.locator(f'[data-focus="more-{MAC}"]')
        more.focus()
        page.keyboard.press("Enter")
        page.keyboard.press("ArrowDown")
        expect(page.get_by_role("menuitem", name="Umbenennen")).to_be_focused()
        page.keyboard.press("Escape")
        expect(page.get_by_role("menu")).to_have_count(0)
        expect(more).to_be_focused()
        rows.last.get_by_role("button", name=re.compile("Anmelden")).click()
        expect(page.locator("#connectDialog")).to_be_visible()
    finally:
        context.close()


def limits(page):
    """Each card: whose, then every limit with what is left of it, then why a number is missing."""
    return page.evaluate("""() => [...document.querySelectorAll('#sidebarQuota .limits-source')].map(card =>
      [...card.querySelectorAll('.limits-who > b, .limit-name, .limit-value:not([hidden]), .limit-value[hidden] + .limit-word, .limits-reason:not([hidden])')]
        .map(part => part.textContent.trim()))""")


def about(page):
    """The plan, its computer and its time beside each name."""
    return page.locator(LIMITS).locator(".limits-about").evaluate_all("els => els.map(el => el.textContent)")


def open_limits(page):
    """From the row in the sidebar, on a phone from the model menu."""
    if page.viewport_size["width"] > 700:
        page.locator("#quotaTrigger").click()
    else:
        open_models(page)
        side(page, "ChatGPT, über dein Abo").click()
        page.locator(MENU).locator('[data-picker-level="limits"]').click()
    expect(page.locator(LIMITS)).to_be_visible()


@pytest.mark.parametrize("view", [DESKTOP, PHONE])
def test_limits_without_chatgpt_measurements_link_to_usage(browser, phase4_server, view):
    computer = Computer(device(chatgpt={**provider("chatgpt"), "plan": "", "usage": [], "usage_at": ""}))
    context, page = open_app(browser, phase4_server, computer, view)
    try:
        if view == PHONE:
            open_models(page)
            side(page, "ChatGPT, über dein Abo").click()
            expect(page.locator(MENU)).to_contain_text("Verbrauch unbekannt")
            expect(page.locator(MENU).locator(".model-picker-usage-link")).to_have_attribute("href", "https://chatgpt.com/settings/usage")
            page.keyboard.press("Escape")
            page.locator("#toggleSidebarButton").click(timeout=5000)
            page.locator("#editSystemPromptBtn").click()
            page.locator("#settingsAccountRow").click()
            page.locator('[data-settings-open-page="settingsQuota"]').click()
            host = "#settingsQuotaSources"
        else:
            open_limits(page)
            host = LIMITS
        group = page.locator(host).locator('[data-source^="chatgpt:"]')
        # Unknown is neither empty nor full: a dash, no measure, and when a number comes.
        expect(group.locator(".limits-reason")).to_have_text("Verbrauch unbekannt. ChatGPT nennt neue Werte mit der nächsten Antwort.", timeout=20000)
        expect(group.locator(".limit-value")).to_have_text(["–", "–"])
        expect(group.get_by_role("meter")).to_have_count(0)
        link = group.locator(".limits-manage")
        expect(link).to_have_text("Nutzung ansehen")
        expect(link).to_have_attribute("href", "https://chatgpt.com/settings/usage")
        expect(link).to_be_in_viewport(ratio=0.99)
    finally:
        context.close()


def test_expired_chatgpt_reading_in_setup_picker_and_limits(browser, phase4_server):
    plan = {**provider("chatgpt"), "usage": [{"window": "five_hour", "used": 0.54, "resets_at": _iso(minutes=-1)}]}
    context, page = open_app(browser, phase4_server, Computer(device(chatgpt=plan)), PHONE)
    try:
        dialog = open_setup(page, "{device: App.connect.devices()[0].id, plan: 'chatgpt'}")
        expect(dialog).to_have_attribute("data-step", "4")
        expect(dialog).to_contain_text("Verbrauch unbekannt")
        shot(page, "verbrauch-einrichtung")
        dialog.get_by_role("button", name="Loslegen").click()
        expect(dialog).to_be_hidden()
        open_models(page)
        side(page, "ChatGPT, über dein Abo").click()
        expect(page.locator(MENU)).to_contain_text("Verbrauch unbekannt")
        shot(page, "verbrauch-modellwahl")
        page.keyboard.press("Escape")
        page.locator("#toggleSidebarButton").click()
        page.locator("#editSystemPromptBtn").click()
        card = page.locator("#settingsLimitsCard")
        expect(card.locator('[data-source^="chatgpt:"] .limit-value')).to_have_text("–")
        expect(card).to_have_attribute("aria-label", re.compile("ChatGPT: Verbrauch unbekannt"))
        shot(page, "verbrauch-ring")
        card.click()
        group = page.locator('#settingsQuotaSources [data-source^="chatgpt:"]')
        expect(group).to_be_visible()
        expect(group).to_contain_text("Verbrauch unbekannt")
        expect(group).not_to_contain_text("Wieder voll")
        shot(page, "verbrauch-limits")
    finally:
        context.close()


def test_new_limit_without_a_time_survives_an_older_reset_in_picker_and_limits(browser, phase4_server):
    plan = {**provider("chatgpt", state="limited"), "detail": "limit_reached",
            "usage": [{"window": "five_hour", "used": 1, "resets_at": _iso(minutes=-5)}]}
    context, page = open_app(browser, phase4_server, Computer(device(chatgpt=plan)), DESKTOP)
    try:
        open_models(page)
        side(page, "ChatGPT, über dein Abo").click()
        expect(page.locator(MENU)).to_contain_text("Vorerst aufgebraucht")
        expect(page.locator(MENU)).not_to_contain_text("Verbrauch unbekannt")
        page.keyboard.press("Escape")
        open_limits(page)
        group = page.locator(LIMITS).locator('[data-source^="chatgpt:"]')
        expect(group).to_contain_text("Limit erreicht")
        expect(group).not_to_contain_text("Wieder voll")
    finally:
        context.close()


@VIEWS
def test_search_and_the_side_chat_know_what_lives_on_the_computer(browser, phase4_server, view):
    """A program that does not know the newer ways (`chats`, test_connect_chats_frontend.py):
    the search says so in one line, and nothing of consens' own chats is offered in its place."""
    row = CHATS[0]
    turns = [turn(1, "Was steht in Paragraf 3?", "Die Kaution beträgt drei Monatsmieten.", "claude"),
             turn(2, "Und in Paragraf 4?", "Die Miete ist am dritten Werktag fällig.", "claude")]
    computer = Computer(device(), chats=CHATS, turns={row["id"]: turns})
    context, page = open_app(browser, phase4_server, computer, view, handheld=view[0] < 700,
                             extra=lambda page: page.route("**/bookmarks/search", lambda route: _json(route, {"results": []})))
    try:
        if view[0] < 700:
            page.locator("#toggleSidebarButton").click()
        else:
            page.locator("#bookmarkSearchTrigger").click()
        field, empty = page.locator("#chatSearch"), page.locator("#bookmarksSearchEmpty")
        field.fill("kaution")
        expect(empty).to_have_text("Keine Chats zu „kaution“")
        expect(page.locator("#bookmarksSearchNote")).to_have_text("Chats auf MacBook Pro findest du nur über ihren Namen, bis das consens-Programm dort ein Update hat.")
        page.wait_for_timeout(300)
        shot(page, f"suche-{suffix(view)}")
        field.fill("mietvertrag")
        expect(empty).to_be_hidden()
        seen = leaks(page)
        page.locator(".sidebar .bookmark:visible").first.click()
        expect(page.locator("#agentAnswerBody")).to_contain_text("dritten Werktag")
        expect(page.locator("#threadHistory .thread-history-turn")).to_have_count(1)
        expect(page.locator("#sideChatButton")).to_be_hidden()
        page.evaluate("""() => { const range = document.createRange(), words = document.querySelector('#agentAnswerBody p');
          range.selectNodeContents(words); getSelection().removeAllRanges(); getSelection().addRange(range);
          words.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse' }));
          words.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); }""")
        page.wait_for_timeout(400)
        expect(page.locator(".agent-branch-pill, .agent-side-pill, [data-selection-action='side']:visible")).to_have_count(0)
        if view[0] > 700:
            expect(page.locator("#memorySelectionMenu [data-selection-action='ask']")).to_be_visible()
        assert not [path for _, path, _ in seen if row["id"] in path and not path.startswith("/connect/")]
        assert not [path for _, path, body in seen if "Kaution" in body or "Werktag" in body]
    finally:
        context.close()


@VIEWS
def test_limits_have_one_look(browser, phase4_server, view):
    computer = Computer(device(), chats=CHATS)
    context, page = open_app(browser, phase4_server, computer, view)
    try:
        open_limits(page)
        window = page.locator(LIMITS)
        assert limits(page) == [["consens", "Heute", "61 %"], ["ChatGPT", "5 Stunden", "62 %", "Woche", "39 %"],
                                ["Claude", "5 Stunden", "62 %", "Woche", "39 %"]]
        expect(window.locator(".limit-word")).to_have_text(["übrig"] * 5)
        expect(window.locator(".limits-about")).to_have_text(["Free", re.compile(r"^Plus · Stand \d\d:\d\d$"), "Max"])
        # The refill is two hours ahead: late in the evening that is tomorrow.
        subs = window.locator(".limit-sub")
        expect(subs).to_have_text([re.compile("^Wieder voll ")] * 5)
        assert re.match(r"Wieder voll (um|morgen,) \d\d:\d\d", subs.nth(1).text_content())
        assert "€" not in window.inner_text()
        page.wait_for_timeout(400)
        heights = window.locator(".limits-source:not([data-source=consens]) .limit").evaluate_all("els => els.map(el => Math.round(el.getBoundingClientRect().height))")
        assert len(set(heights)) == 1, heights
        link = window.get_by_role("link", name="ChatGPT: Nutzung verwalten")
        expect(link).to_have_attribute("href", re.compile("^https://chatgpt.com/"))
        assert ("POST", f"/connect/d/{MAC}/usage") in computer.calls
        shot(page, f"limits-{suffix(view)}")
        bars = window.locator(".limit-bar").evaluate_all("els => els.map(el => { const r = el.getBoundingClientRect(); return [r.left, r.right]; })")
        widths = [right - left for left, right in bars[1:]]
        assert max(widths) - min(widths) < 1.5, "one measure for all plans"
        assert page.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth")
    finally:
        context.close()


@VIEWS
def test_limits_warn_only_where_it_gets_tight(browser, phase4_server, view):
    """Colour for a quarter and less and for nothing left, a pace only where
    it ends clearly before the refill."""
    tight = provider("chatgpt", used=(0.1, 0.71))
    tight["usage"][0]["resets_at"], tight["usage"][1]["resets_at"] = _iso(hours=4, minutes=30), _iso(days=4)
    empty = provider("claude", "limited", used=(1, 0.8))
    computer = Computer(device(chatgpt=tight, claude=empty))
    context, page = open_app(browser, phase4_server, computer, view)
    try:
        open_limits(page)
        states = page.locator(LIMITS).locator(".limit").evaluate_all("els => els.map(el => el.dataset.state)")
        assert states == ["ok", "ok", "ok", "out", "low"]
        assert all(text.startswith("Wieder voll ") for text in page.locator(LIMITS).locator(".limit-sub").all_text_contents())
        said = page.locator(LIMITS).locator(".limit-pace").all_text_contents()
        assert said[:2] == ["", ""] and said[2].startswith("Leer ") and said[3] == "", said
        tones = page.locator(LIMITS).evaluate("""el => { const probe = document.createElement('i'); probe.style.color = 'var(--partial)'; el.append(probe);
          const amber = getComputedStyle(probe).color; probe.remove();
          return [...el.querySelectorAll('.limit')].map(line => [...line.querySelectorAll('.limit-value, .limit-sub, .limit-pace')].filter(part => getComputedStyle(part).color === amber).length); }""")
        assert tones == [0, 0, 1, 0, 1], "amber stands once at a limit that gets tight"
        shot(page, f"limits-knapp-{suffix(view)}")
    finally:
        context.close()


def _usage_refused(page):
    page.route("**/connect/d/*/usage", lambda route: _json(route, {"error": "x", "code": "not_found"}, 404))


@pytest.mark.parametrize("view", [DESKTOP, PHONE], ids=suffix)
def test_limits_say_from_when_they_are(browser, phase4_server, view):
    """Away: grey with its time; filled up since: no old number. A program
    that does not know the question changes nothing."""
    computer = Computer(device(online=False))
    computer.devices[0]["providers"]["claude"]["usage"][0]["resets_at"] = _iso(minutes=-30)
    context, page = open_app(browser, phase4_server, computer, view, extra=_usage_refused)
    try:
        if view[0] > 700:
            open_limits(page)
        else:
            page.evaluate("() => App.sidebarQuota.setOpen(true, { trigger: document.querySelector('.agent-model-picker .model-picker-display') })")
        expect(page.locator("#sidebarQuota .limits-source")).to_have_count(3)
        _own, chatgpt, claude = limits(page)
        assert all(re.search(r"Stand ", words) for words in about(page)[1:])
        assert chatgpt[-1] == claude[-1] == "MacBook Pro ist nicht erreichbar."
        assert claude[1:3] == ["5 Stunden", "Wieder voll"]
        assert page.locator(LIMITS).locator(".limit").evaluate_all("els => els.map(el => el.dataset.state)") == ["ok", "old", "old", "over", "old"]
        shot(page, f"limits-computer-aus-{suffix(view)}")
    finally:
        context.close()


def test_limits_share_a_measured_subscription_only_with_the_matching_computer(browser, phase4_server):
    plan = {**provider("chatgpt"), "subscription": "a" * 24, "account": ""}
    second = device("b" * 16, "Studio", chatgpt={**plan, "usage": [], "usage_at": ""})
    other = device("c" * 16, "Mini", chatgpt={**plan, "subscription": "b" * 24})
    computer = Computer(device(chatgpt=plan), second, other, access=("chatgpt",))
    context, page = open_app(browser, phase4_server, computer, DESKTOP)
    try:
        open_limits(page)
        assert [group[:3] for group in limits(page)[1:]] == [["ChatGPT", "5 Stunden", "62 %"]] * 2
        assert ["MacBook Pro" in about(page)[1], "Mini" in about(page)[2]] == [True, True]
    finally:
        context.close()


def test_limits_scroll_inside_a_low_window(browser, phase4_server):
    second = device("b" * 16, "Studio-PC", chatgpt={**provider("chatgpt"), "account": "w…k@f…a.com"})
    context, page = open_app(browser, phase4_server, Computer(device(), second), (1280, 600, "light"))
    try:
        open_limits(page)
        window = page.locator(LIMITS)
        box = window.bounding_box()
        assert box["y"] >= 0 and box["y"] + box["height"] <= 600
        assert ["MacBook Pro" in about(page)[1], "Studio-PC" in about(page)[2]] == [True, True]
        shot(page, "limits-1280x600-desktop-hell")
        last = page.locator(LIMITS).locator(".limits-source").last
        last.scroll_into_view_if_needed()
        expect(last).to_be_in_viewport(ratio=.99)
    finally:
        context.close()


def test_limits_lead_to_the_set_up(browser, phase4_server):
    context, page = open_app(browser, phase4_server, Computer(device(chatgpt=provider("chatgpt", "signed_out", "signed_out"))))
    try:
        open_limits(page)
        shot(page, "limits-verbinden-desktop-hell")
        page.locator(LIMITS).get_by_role("button", name="ChatGPT-Abo verbinden").click()
        # A window over the page, which stands there again after it.
        expect(page.locator("#connectDialog")).to_be_visible()
        page.keyboard.press("Escape")
        expect(page.locator("#connectDialog")).to_be_hidden()
        expect(page.locator(LIMITS)).to_be_visible()
    finally:
        context.close()


def test_limits_without_a_plan_are_the_ones_of_consens(browser, phase4_server):
    context, page = _plain(browser, phase4_server)
    try:
        open_limits(page)
        expect(page.locator(LIMITS).locator(".limits-source")).to_have_count(1)
        expect(page.locator(LIMITS).locator("#quotaSources .limits-join")).to_have_count(0)
        assert "Abo" not in page.locator(LIMITS).inner_text()
        shot(page, "limits-ohne-abo-desktop-hell")
    finally:
        context.close()


def test_the_row_names_what_ends_first(browser, phase4_server):
    context, page = open_app(browser, phase4_server, Computer(device(chatgpt=provider("chatgpt", used=(0.2, 0.9)))))
    row = page.locator("#quotaTrigger")
    try:
        # Two numbers have room: the tightest, whichever model answers next.
        expect(row).to_have_accessible_name("Limits, ChatGPT: 10 % übrig, Claude: 39 % übrig")
        pick(page, SOL)
        expect(row).to_have_accessible_name("Limits, ChatGPT: 10 % übrig, Claude: 39 % übrig")
        assert page.locator("#quotaLeft > span").evaluate_all("els => els.map(el => el.dataset.state)") == ["low", "ok"]
        shot(page, "limits-zeile-desktop-hell")
        # Without the sidebar the model menu leads to the same page.
        page.locator("#sidebarToggleInner").click()
        expect(row).not_to_be_in_viewport()
        open_models(page)
        page.locator(MENU).locator('[data-picker-level="limits"]').click()
        expect(page.locator(LIMITS)).to_be_visible()
        shot(page, "limits-aus-menue-desktop-hell")
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, DARK], ids=suffix)
def test_settings_on_a_computer_lead_to_the_page(browser, phase4_server, view):
    context, page = open_app(browser, phase4_server, Computer(device()), view)
    try:
        page.locator("#editSystemPromptBtn").click()
        page.locator("#settingsTabAccount").click()
        row = page.locator("#settingsQuotaOpen")
        expect(row).to_contain_text(re.compile(r"Limits.*39 %.*39 %", re.S))
        shot(page, f"limits-einstellungen-{suffix(view)}")
        row.click()
        expect(page.locator(LIMITS)).to_be_visible()
        expect(page.locator("#systemPromptModal")).to_be_hidden()
        page.keyboard.press("Escape")
        expect(page.locator(LIMITS)).to_have_count(0)
        expect(page.locator("#questionInput")).to_be_visible()
    finally:
        context.close()


def test_limits_have_a_page_in_the_settings_of_a_phone(browser, phase4_server):
    context, page = open_app(browser, phase4_server, Computer(device()), PHONE)
    try:
        page.locator("#toggleSidebarButton").click()
        page.locator("#editSystemPromptBtn").click()
        page.locator("#settingsAccountRow").click()
        row = page.locator('[data-settings-open-page="settingsQuota"]')
        expect(row).to_contain_text("Limits")
        row.click()
        host = page.locator("#settingsQuotaSources")
        expect(host.locator(".limits-who > b")).to_have_text(["consens", "ChatGPT", "Claude"])
        shot(page, "limits-einstellungen-handy-hell")
        expect(host.locator(".limits-about")).to_have_text(["Free", re.compile(r"^Plus · Stand \d\d:\d\d$"), "Max"])
        expect(host.locator(".limit-sub")).to_have_text([re.compile("^Wieder voll ")] * 5)
        expect(host.locator(".limit-left").first).to_have_text("61 %übrig")
        expect(host.get_by_role("link", name="ChatGPT: Nutzung verwalten")).to_have_attribute("href", re.compile("^https://chatgpt.com/"))
        assert "€" not in host.inner_text()
    finally:
        context.close()


def test_states_stay_readable_with_forced_colours(browser, phase4_server):
    """A contrast mode drops backgrounds: dots, bars and the chosen side keep
    a shape of their own."""
    context, page = open_app(browser, phase4_server, Computer(device(), chats=CHATS))
    page.emulate_media(forced_colors="active", reduced_motion="reduce")
    seen = """el => getComputedStyle(el).backgroundColor !== getComputedStyle(document.body).backgroundColor"""
    try:
        open_models(page)
        side(page, "Claude, über dein Abo").click()
        assert page.locator(".model-picker-status-dot").evaluate(seen)
        assert side(page, "Claude, über dein Abo").evaluate("el => getComputedStyle(el).outlineStyle") == "solid"
        shot(page, "menue-kontrast")
        page.locator(MENU).locator('[data-picker-level="limits"]').click()
        assert all(bar.evaluate(seen) for bar in page.locator(LIMITS).locator(".limit-bar > i, .limits-mark.is-consens").all())
        shot(page, "limits-kontrast")
        page.keyboard.press("Escape")
        assert page.locator("#questionInput").evaluate("el => getComputedStyle(el).borderTopColor === getComputedStyle(document.body).backgroundColor")
        open_setup(page)
        assert page.evaluate("""() => document.querySelector('#connectDialog').getAnimations({ subtree: true })
          .every(animation => animation.effect.getComputedTiming().iterations !== Infinity)"""), "nothing keeps moving"
        shot(page, "einrichtung-kontrast")
        page.evaluate("() => document.body.insertAdjacentHTML('beforeend', '<div class=\"memory-segmented\"><span class=\"memory-segmented-thumb\"></span></div>')")
        assert page.locator("body > .memory-segmented > span").evaluate("el => getComputedStyle(el).borderTopWidth") == "2px"
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, PHONE], ids=suffix)
def test_nothing_moves_once_the_computer_answers(browser, phase4_server, view):
    """The second visit: the model's button and the list stand from the start."""
    late = """if (sessionStorage.getItem('late')) { const now = window.fetch;
      window.fetch = async (url, options) => { if (url === '/agent/connect') await new Promise(done => setTimeout(done, 2500)); return now(url, options); }; }"""
    context, page = open_app(browser, phase4_server, Computer(device(), chats=CHATS, saved=SAVED), view, before=late)
    places = """() => [...document.querySelectorAll('#bookmarksContainer .bookmark, .agent-model-picker .model-picker-display, .chat-input-container')]
      .map(el => { const box = el.getBoundingClientRect(); return [el.dataset.id || el.className.split(' ')[0], ...[box.x, box.y, box.width, box.height].map(Math.round)]; })"""
    listed = "() => (window.bookmarksData || []).length >= 5 && document.querySelectorAll('#bookmarksContainer .bookmark').length >= 5"
    try:
        pick(page, SOL)
        page.wait_for_function(listed)
        page.wait_for_timeout(500)
        page.evaluate("sessionStorage.setItem('late', '1')")
        page.reload(wait_until="domcontentloaded")
        page.wait_for_function(listed)
        page.wait_for_function("() => document.querySelector('.agent-model-picker .model-picker-display')?.textContent.includes('Sol')")
        page.wait_for_timeout(300)
        before, known = page.evaluate(places), page.evaluate("App.connect.status()")
        named = page.locator(".agent-model-picker .model-picker-display").get_attribute("aria-label")
        page.wait_for_function("() => App.connect.status() === 'ready'")
        page.wait_for_timeout(500)
        assert known == "loading" and "KIs" not in named
        assert page.evaluate(places) == before
    finally:
        context.close()


@pytest.mark.parametrize("width", [320, 390, 768, 1280])
@pytest.mark.parametrize("language", ["de", "en"])
def test_a_title_never_breaks_inside_the_plans_name(browser, phase4_server, width, language):
    context, page = open_app(browser, phase4_server, Computer(apps=APPS), (width, 800, "light"), language=language)
    try:
        open_setup(page)
        heading = page.locator("#connectDialog .connect-title")
        expect(heading).to_contain_text("ChatGPT plans" if language == "en" else "ChatGPT")
        assert heading.evaluate("""title => {
            const nodes = document.createTreeWalker(title, NodeFilter.SHOW_TEXT);
            for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
                const name = node.textContent.match(/ChatGPT(?: plans)?/);
                if (!name) continue;
                const range = document.createRange();
                range.setStart(node, name.index);
                range.setEnd(node, name.index + name[0].length);
                return range.getClientRects().length === 1;
            }
            return false;
        }""")
        assert page.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth")
    finally:
        context.close()


def test_the_heading_after_the_plans_belongs_to_its_own_group(browser, phase4_server):
    context, page = open_app(browser, phase4_server, Computer(device()), PHONE, handheld=True)
    try:
        page.evaluate("() => document.getElementById('editSystemPromptBtn').click()")
        page.locator("#settingsTabConnections").click()
        section = page.locator("#connectionsSettingsSection")
        words = section.get_by_role("heading", name="Vergleich").bounding_box()
        plans = section.get_by_role("button", name="Claude und ChatGPT").bounding_box()
        own = section.get_by_role("button", name="OpenRouter").bounding_box()
        gap = (words["y"] - plans["y"] - plans["height"], own["y"] - words["y"] - words["height"])
        assert gap[0] >= 20 and gap[0] > gap[1], gap
    finally:
        context.close()


def _in_the_app(browser, server, computer, view=PHONE):
    context, page = open_app(browser, server, computer, view, handheld=True, before=host(native_chat=True))
    page.wait_for_function("() => document.documentElement.classList.contains('native-chat') && snapshots.at(-1)?.surface === 'start'")
    return context, page


@pytest.mark.parametrize("view", [PHONE, (320, 568, "dark")], ids=["390", "320"])
def test_in_the_app_a_notice_leaves_the_limits_their_row(browser, phase4_server, view):
    computer = Computer(device())
    context, page = _in_the_app(browser, phase4_server, computer, view)
    try:
        pick(page, OPUS)
        # The app has its line above the field while somebody checks.
        page.evaluate("() => App.userSettings.set('plan_checker', 'same')")
        page.wait_for_function("() => /Claude|Opus/.test(snapshots.at(-1).reviewers)")
        computer.devices[0]["online"] = False
        page.evaluate("() => App.connect.load({ force: true })")
        page.wait_for_function("() => App.connect.composer().away")
        assert page.evaluate("""() => { const {channel, revision} = snapshots.at(-1);
          return App.nativeChat.receive({channel, revision, action: 'edit', text: 'Noch da?'}); }""")
        notice = page.locator("#agentComposerNotice")
        expect(notice).to_be_visible()
        page.wait_for_function("() => App.nativeChat.aboveField() === 42")
        page.evaluate("() => Promise.all(document.querySelector('.input-section').getAnimations({subtree: true}).map(move => move.finished.catch(() => null)))")
        place, field = notice.bounding_box(), page.locator(".chat-input-container").bounding_box()
        assert place["y"] + place["height"] <= field["y"] - 42 + 1, (place, field)
        assert place["y"] >= 0
        shot(page, f"app-hinweis-{view[0]}")
    finally:
        context.close()


def test_in_the_app_both_plans_read_alike_and_name_the_computer_once(browser, phase4_server):
    claude = provider("claude", used=(0.38, 0.2))
    computer = Computer(device(claude=claude))
    context, page = _in_the_app(browser, phase4_server, computer)
    try:
        pick(page, OPUS)
        page.wait_for_function("() => snapshots.at(-1).menus && document.querySelector('#composerModelPicker.own-plan')")
        rows = native_menu(page, "model")[1]
        plans = [row for row in menu_items(rows) if row.get("detail") == "Läuft auf MacBook Pro"]
        assert [row["title"] for row in plans] == ["Nutzt dein Claude-Abo", "Nutzt dein ChatGPT-Abo"]
        assert all("MacBook" not in row.get("title", "") for plan in plans for row in menu_items(plan["children"]))
        limits = native_menu(page, "options")[1]
        assert "62 % übrig" in json.dumps(limits, ensure_ascii=False).replace("\u00a0", " ")

        computer.devices.append(device("b" * 16, "Studio-PC"))
        page.evaluate("() => App.connect.load({ force: true })")
        page.wait_for_function("() => App.connect.devices().length === 2")
        rows = list(menu_items(native_menu(page, "model")[1]))
        own = next(row for row in rows if row.get("title") == "Nutzt dein Claude-Abo")
        assert not own.get("detail")
        assert {"Läuft auf MacBook Pro", "Läuft auf Studio-PC"} <= {row.get("title") for row in menu_items(own["children"])}
    finally:
        context.close()


@pytest.mark.parametrize("size", [(320, 568, "dark"), (390, 844, "light")], ids=["320", "390"])
def test_an_opened_chat_leaves_the_screen_to_its_answer(browser, phase4_server, size):
    computer = Computer(device(), chats=CHATS, turns={chat["id"]: [turn(7, "Fass zusammen", "Fertig. " * 60, plan="claude")] for chat in CHATS[:2]})
    context, page = open_app(browser, phase4_server, computer, size, handheld=True)
    resting = "() => document.body.matches('.composer-collapsed:not(.composer-gliding, .composer-animating, .is-hero)')"
    try:
        page.wait_for_function("() => (window.bookmarksData || []).length === 3")
        page.locator("#toggleSidebarButton").tap()
        page.locator(".sidebar .bookmark", has_text="Mietvertrag").tap()
        expect(page.locator("#agentAnswerBody")).to_contain_text("Fertig.")
        page.wait_for_function(resting)
        page.wait_for_timeout(600)
        assert page.evaluate(resting)
        assert page.locator(".chat-input-container").bounding_box()["height"] <= 56
        shot(page, f"13-chat-geoeffnet-{size[0]}")
        # A draft written here stands in its chat again, in the open field.
        page.locator("#questionInput").fill("Und die Kaution?")
        page.locator("#questionInput").blur()
        page.evaluate("id => window.openBookmark(id)", f"pc_{MAC}_{CHATS[1]['id']}")
        page.wait_for_function(resting)
        page.evaluate("id => window.openBookmark(id)", f"pc_{MAC}_{CHATS[0]['id']}")
        expect(page.locator("#questionInput")).to_have_value("Und die Kaution?")
        page.wait_for_function("() => !document.body.classList.contains('composer-collapsed')")
    finally:
        context.close()


@VIEWS
def test_a_line_says_where_another_model_goes_on(browser, phase4_server, view):
    """With the message it answers, not with the choice; a failed answer before it counts as well."""
    chat, failed = CHATS[0]["id"], {"code": "provider_error", "message": "x"}
    turns = [turn(1, "Welche Frist gilt für die Kündigung?", "Drei Monate zum Monatsende.", "claude"),
             turn(2, "Und bei Eigenbedarf?", "", "claude", failure=failed)]
    context, page = open_app(browser, phase4_server, Computer(device(), chats=CHATS, turns={chat: turns}), view)
    try:
        page.evaluate("id => window.openBookmark(id)", f"pc_{MAC}_{chat}")
        expect(page.locator("#threadHistory")).to_contain_text("Drei Monate")
        line = page.locator(".thread-switch")
        pick(page, SOL)
        expect(line).to_have_count(0)
        ask(page, "Bitte weitermachen")
        expect(page.locator("#threadAsk > .thread-switch .thread-switch-models")).to_have_text("Claude Opus→GPT-5.6 Sol")
        expect(line.locator("img")).to_have_count(2)
        frame(page, "accepted", chat_id=chat, turn_id="d" * 32)
        frame(page, "delta", text="Bei Eigenbedarf gelten dieselben Fristen.")
        expect(page.locator("#agentAnswerBody")).to_contain_text("dieselben Fristen")
        expect(line).to_have_count(1)
        # On one line, inside the column.
        box, column = line.bounding_box(), page.locator("#threadAsk").bounding_box()
        assert box["height"] < 40 and box["x"] >= column["x"] - 1 and box["x"] + box["width"] <= column["x"] + column["width"] + 1
        # The answer that broke off is one line, and why is said where the other model goes on.
        old = page.locator("#threadHistory .thread-history-turn").last
        expect(old.locator(".plan-card, .agent-failure-line:visible")).to_have_count(0)
        expect(line).to_have_attribute("aria-expanded", "false")
        shot(page, f"model-switch-{suffix(view)}")
        line.press("Enter")
        expect(page.locator(".thread-switch-detail")).to_have_text("Claude konnte diese Antwort nicht fertigstellen.")
        shot(page, f"model-switch-offen-{suffix(view)}")
        page.evaluate("window.__end()")
    finally:
        context.close()


@VIEWS
def test_the_line_says_what_the_next_model_got(browser, phase4_server, view):
    """As its computer wrote it down. An ordinary change of the model has no failure, before a reload or after it."""
    chat = CHATS[0]["id"]
    turns = [turn(1, "Welche Frist gilt für die Kündigung?", "Drei Monate zum Monatsende.", "claude"),
             turn(2, "Und bei Eigenbedarf?", "Dieselben Fristen.", "chatgpt", agent_handoff={"turns": 1, "of": 1, "files": ["Mietvertrag.pdf"]}),
             turn(3, "Prüf das Foto noch einmal", "Das Foto fehlt mir.", "claude", agent_handoff={"turns": 1, "of": 1, "back": True, "missing": ["Zählerstand.jpg"]})]
    context, page = open_app(browser, phase4_server, Computer(device(), chats=CHATS, turns={chat: turns}), view)
    try:
        page.evaluate("id => window.openBookmark(id)", f"pc_{MAC}_{chat}")
        lines = page.locator(".thread-switch")
        expect(lines).to_have_count(2)
        expect(page.locator(".agent-failure-line, .plan-card:visible")).to_have_count(0)
        # What is missing stands there unasked, the rest behind the line.
        expect(page.locator(".thread-switch-missing")).to_have_text(re.compile("Zählerstand.jpg"))
        expect(page.locator(".thread-switch-detail:visible")).to_have_count(0)
        lines.first.click()
        expect(page.locator(".thread-switch-detail").first).to_contain_text("Mietvertrag.pdf")
        shot(page, f"model-switch-uebergabe-{suffix(view)}")
        lines.first.click()
        expect(page.locator(".thread-switch-detail:visible")).to_have_count(0)
    finally:
        context.close()


THREE = """kommunizier das an die andere Session

↳ [1] vor allem finde ich komisch, dass da ein Fehler steht
↳ [2] gutes Finding
↳ [3] gute Idee

Quoted from the previous answer:
“[1] Mein Urteil: Die Linie aus deiner anderen Session unbedingt behalten. Die Details würde ich erst auf Nachfrage zeigen.
[2] Aber was passiert, wenn ich dir zehn Minuten später darauf antworte und du längst vergessen hast, worauf sich mein Absatz bezieht?
[3] Die entsprechende Aufgabenzeile verwandelt sich direkt in die Frage.”"""
ANSWER = """Ich habe alle drei Punkte weitergegeben.

1. ↳ [1] **Modellwechsel:** Die Fehlermeldung kam aus den Testdaten. Sie wird zu einer Zeile.
2. ↳ [2] **Zitate:** Der Wortlaut steht künftig direkt am Absatz.
3. ↳ [3] **Projektfragen:** Die Zeile wird zur Frage.

↳ [9] Beim nächsten Release ist alles dabei."""


@VIEWS
def test_each_part_of_an_answer_leads_back_to_the_quote_it_answers(browser, phase4_server, view):
    chat, phone = CHATS[0]["id"], view[0] < 700
    turns = [turn(1, "Was hast du gefunden?", "Drei Dinge.", "claude"), turn(2, THREE, ANSWER, "claude"), turn(3, "Danke", "Gern.", "claude")]
    context, page = open_app(browser, phase4_server, Computer(device(), chats=CHATS, turns={chat: turns}), view)
    try:
        page.evaluate("id => window.openBookmark(id)", f"pc_{MAC}_{chat}")
        answer = page.locator(".thread-history-answer-body", has_text="Modellwechsel")
        refs = answer.locator(".quote-ref:visible")
        expect(refs).to_have_count(3)
        # Each stands at its own item, and none is made up for a number the message does not have.
        assert refs.evaluate_all("all => all.map(one => [one.dataset.words.slice(0, 11), one.closest('li').innerText.trim().split(':')[0]])") == [
            ["Mein Urteil", "Modellwechsel"], ["Aber was pa", "Zitate"], ["Die entspre", "Projektfragen"]]
        expect(answer).not_to_contain_text("↳")
        field = page.locator("#questionInput")
        field.fill("Mein Entwurf")
        second = refs.nth(1)
        second.scroll_into_view_if_needed()
        page.wait_for_timeout(400)
        where = lambda: [page.evaluate("() => window.scrollY"), answer.bounding_box(), page.evaluate("() => document.documentElement.scrollHeight")]
        before, pop = where(), page.locator(".quote-pop")
        shot(page, f"zitat-1-{suffix(view)}")
        # Held it shows, let go it is gone.
        box = second.bounding_box()
        page.mouse.move(box["x"] + 30, box["y"] + box["height"] / 2)
        page.mouse.down()
        expect(pop).to_contain_text("worauf sich mein Absatz bezieht?")
        page.wait_for_timeout(450)
        assert where() == before
        page.mouse.up()
        expect(pop).to_have_count(0)
        # A tap or a click keeps it.
        second.tap() if phone else second.click()
        expect(pop).to_contain_text("Du: gutes Finding")
        page.wait_for_timeout(300)
        frame_of, view_box = pop.bounding_box(), page.viewport_size
        assert frame_of["x"] >= 0 and frame_of["x"] + frame_of["width"] <= view_box["width"] and frame_of["y"] >= 0
        assert frame_of["x"] == pytest.approx(second.bounding_box()["x"], abs=60 if phone else 1.5)
        assert where() == before
        shot(page, f"zitat-2-{suffix(view)}")
        page.keyboard.press("Escape")
        expect(pop).to_have_count(0)
        # By the keyboard as well.
        refs.first.focus()
        page.keyboard.press("Enter")
        expect(pop).to_contain_text("Mein Urteil")
        page.keyboard.press("Escape")
        expect(pop).to_have_count(0)
        expect(refs.first).to_be_focused()
        expect(field).to_have_value("Mein Entwurf")
    finally:
        context.close()


def test_a_quote_shows_while_the_answer_is_still_written(browser, phase4_server):
    chat = CHATS[0]["id"]
    context, page = open_app(browser, phase4_server, Computer(device(), chats=CHATS, turns={chat: [turn(1, "Was hast du gefunden?", "Drei Dinge.", "claude")]}), PHONE_DARK)
    try:
        page.evaluate("id => window.openBookmark(id)", f"pc_{MAC}_{chat}")
        expect(page.locator("#agentAnswerBody")).to_contain_text("Drei Dinge")
        ask(page, THREE)
        frame(page, "accepted", chat_id=chat, turn_id="d" * 32)
        body, refs = page.locator("#agentAnswerBody"), page.locator("#agentAnswerBody .quote-ref:visible")
        frame(page, "delta", text="Erledigt.\n\n↳ [2")
        expect(body).to_contain_text("Erledigt.")
        page.wait_for_timeout(300)
        expect(body).not_to_contain_text("↳")
        frame(page, "delta", text="] Der Wortlaut steht am Absatz")
        expect(refs).to_have_count(1)
        refs.click()
        pop = page.locator(".quote-pop")
        expect(pop).to_contain_text("zehn Minuten")
        frame(page, "delta", text=", und er **bleibt** dort offen, während ich schreibe.\n\nWeiter.")
        expect(body).to_contain_text("Weiter.")
        expect(pop).to_contain_text("zehn Minuten")
        expect(refs).to_have_count(1)
        page.evaluate("window.__end()")
    finally:
        context.close()
