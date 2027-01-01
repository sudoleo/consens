"""Take every picture of /help/connect from the real app, in one run.

    venv/bin/python scripts/render_connect_guide.py

A server of its own (port 8081, `--port`) serves the built app, a headless
browser plays the user's computer through the routes the browser tests already
use (tests/e2e/test_connect_frontend.py), and the program's own window comes
from desktop/ui. Each picture is written in English and German, light and dark,
as AVIF with a transparent surrounding, and sizes.json beside them tells the
page how much room each one takes. A changed interface needs this run and
nothing else.

What names a plan is taken three times: `load-mac-…` with ChatGPT alone,
`load-mac-both-…` and `load-mac-claude-…`; the page takes the one for the plans
that are open. No picture shows Anthropic's logo, only the name.

`--app` and `--desktop` point at another checkout, `--only` limits the run to
names that start so, `--png DIR` keeps the untouched pictures as well. An app
whose static/dist is behind its sources needs FRONTEND_DEV=1.

The Windows window is drawn: the program's page is the real one, the title bar
around it and, away from Windows, the typeface are not. The terminals are drawn
as well: what stands in them are the words of the installers
(connect/install.*) and of the program (connect/text.mjs).
"""
from __future__ import annotations

import argparse
import hashlib
import html
import io
import json
import os
import re
import subprocess
import sys
import time
import urllib.request
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from itertools import product
from pathlib import Path

from PIL import Image, ImageDraw
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "static" / "help" / "connect"
# Fixed, so that a run without a changed interface changes no picture.
NOW = datetime(2026, 3, 10, 11, 47, tzinfo=timezone.utc)
ZONE = "Europe/Berlin"
SCALE = 2
WINDOWS = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) "
           "Chrome/143.0.0.0 Safari/537.36")
IPHONE = ("Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 "
          "(KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1")
CHAT = "1" * 32
# Beside the line: the page makes a new one in every browser.
NUMBER = "2419 3953"
TALK = {
    "de": ("Was packe ich für drei Tage Lissabon im März ein?",
           "Tagsüber sind es meist 17 bis 19 Grad, abends wird es kühl und am Wasser windig.\n\n"
           "- **Anziehen:** zwei dünne Lagen\n"
           "- **Schuhe:** flache mit griffiger Sohle"),
    "en": ("What should I pack for three days in Lisbon in March?",
           "Days are mostly 17 to 19 °C, evenings turn cool and it gets windy by the water.\n\n"
           "- **Clothes:** two thin layers\n"
           "- **Shoes:** flat ones with grip"),
}
# The mistake in the checked answer and what another AI says about it.
MISTAKE = {
    "de": ("Eine Regenjacke brauchst du nicht.", "Im März regnet es in Lissabon immer wieder. Eine leichte Regenjacke gehört ins Gepäck."),
    "en": ("You won’t need a rain jacket.", "It often rains in Lisbon in March. A light rain jacket belongs in the bag."),
}
REVIEWER = {"provider": "gemini", "provider_label": "Gemini", "status": "completed",
            "model": {"model": "google/gemini-3.8-flash", "label": "Gemini 3.8 Flash"}}
PLANS = {"chatgpt": ("chatgpt",), "both": ("claude", "chatgpt"), "claude": ("claude",)}
FIRST = {"chatgpt": "gpt-5.6-sol", "claude": "opus"}
# Everything but the wanted piece disappears, its own shadow too: the page
# draws one shadow for all pictures.
ALONE = """
html, body {{ background: transparent !important; }}
body::before, body::after {{ display: none !important; }}
body * {{ visibility: hidden !important; }}
:is({0}), :is({0}) * {{ visibility: visible !important; }}
{0} {{ box-shadow: none !important; }}
::backdrop {{ background: transparent !important; backdrop-filter: none !important; }}
"""

# Anthropic's logo needs its permission (docs/connect.md "Anbieter"): the
# name stands alone, and a place that is nothing but logos shows consens or goes.
UNBRANDED = """() => {
  const logos = root => [...root.querySelectorAll('img')].filter(image => /claude|anthropic/i.test(image.src));
  for (const screen of document.querySelectorAll('.connect-screen')) {
    if (logos(screen).length) screen.closest('.connect-stage').replaceWith(App.connectScene.stage({
      platform: screen.closest('.connect-stage').querySelector('.connect-notch') ? 'mac' : 'windows' }));
  }
  for (const rail of document.querySelectorAll('.model-picker-rail')) if (logos(rail).length) {
    rail.style.display = 'none';
    rail.parentElement.style.display = 'block';
  }
  // One heading without a logo beside others with one would look broken.
  const heads = document.querySelectorAll('.limits-head');
  if ([...heads].some(head => logos(head).length)) heads.forEach(head => { head.firstElementChild.style.display = 'none'; });
  for (const logo of logos(document)) (logo.closest('.connect-logo, .connect-mark, .model-picker-family-mark, .model-picker-display-mark') || logo).style.display = 'none';
}"""


def save(png: bytes, name: str, keep: Path | None) -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    picture = Image.open(io.BytesIO(png)).convert("RGBA")
    if keep:
        keep.mkdir(parents=True, exist_ok=True)
        picture.save(keep / f"{name}.png")
    picture.save(OUT / f"{name}.avif", quality=68, speed=2)
    listed = OUT / "sizes.json"
    sizes = json.loads(listed.read_text("utf-8")) if listed.exists() else {}
    sizes[name] = [round(picture.width / SCALE), round(picture.height / SCALE)]
    lines = ",\n".join(f"  {json.dumps(key)}: {json.dumps(sizes[key])}" for key in sorted(sizes))
    listed.write_text(f"{{\n{lines}\n}}\n", "utf-8", newline="\n")
    print(f"{name}  {picture.width}x{picture.height}  {(OUT / f'{name}.avif').stat().st_size / 1024:.1f} KB")


def rounded(png: bytes, radius: int) -> bytes:
    """A whole screen, with the corners of the device it is on."""
    picture = Image.open(io.BytesIO(png)).convert("RGBA")
    mask = Image.new("L", (picture.width * 4, picture.height * 4))
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, mask.width - 1, mask.height - 1), radius * SCALE * 4, fill=255)
    picture.putalpha(mask.resize(picture.size, Image.Resampling.LANCZOS))
    out = io.BytesIO()
    picture.save(out, "PNG")
    return out.getvalue()


@contextmanager
def serve(app: Path, port: int):
    env = dict(os.environ, E2E_TEST_MODE="1", FIRESTORE_EMULATOR_HOST="127.0.0.1:8085", MOCK_LLM="1", MOCK_AUTH="1",
               DISABLE_RATE_LIMIT="1", PYTHONDONTWRITEBYTECODE="1",
               **dict.fromkeys(("GOOGLE_CLOUD_PROJECT", "GCLOUD_PROJECT", "FIREBASE_PROJECT_ID"), "demo-consensio-e2e"))
    env.pop("GOOGLE_APPLICATION_CREDENTIALS", None)
    url = f"http://127.0.0.1:{port}"
    server = subprocess.Popen([sys.executable, "-m", "uvicorn", "main:app", "--port", str(port), "--log-level", "warning"],
                              cwd=app, env=env)
    try:
        for _ in range(120):
            if server.poll() is not None:
                raise SystemExit(f"The server on port {port} ended with {server.returncode}.")
            try:
                urllib.request.urlopen(url + "/app", timeout=2).close()
                break
            except OSError:
                time.sleep(0.5)
        else:
            raise SystemExit("The server did not start.")
        yield url
    finally:
        server.terminate()
        server.wait(15)


class Shots:
    def __init__(self, browser, url, helpers, root, desktop, keep, only):
        self.plans = PLANS["chatgpt"]
        self.root = root
        self.browser, self.url, self.t, self.desktop, self.keep, self.only = browser, url, helpers, desktop, keep, only

    def wants(self, name):
        return not self.only or name.startswith(tuple(self.only.split(",")))

    def computer(self, system="mac", state="ready", chat="", checked=False):
        t = self.t
        name = "MacBook Pro" if system == "mac" else "Studio-PC"
        detail = "signed_out" if state == "signed_out" else ""
        there = t.device(name=name, platform=system)
        there["providers"] = {plan: t.provider(plan, state, detail) for plan in self.plans}
        plan = self.plans[-1]
        question, answer = TALK.get(chat, ("", ""))
        if checked:
            answer = answer.replace("\n\n", f" {MISTAKE[chat][0]}\n\n")
        rows = [t.chat_row(1, question, id=CHAT, provider=plan)] if chat else []
        turns = {CHAT: [t.turn(9, question, answer, plan, created_at=t._iso(seconds=-60), completed_at=t._iso(seconds=-48))]} if chat else {}
        if checked:
            turns[CHAT][0]["agent_review"] = self.review(answer, *MISTAKE[chat])
        apps = dict.fromkeys(("mac", "mac_intel", "windows"), "https://downloads.example/consens")
        return t.Computer(there, chats=rows, turns=turns, access=self.plans, apps=apps)

    def review(self, answer, quote, note):
        """As consens' reviewers leave it with the chat (docs/connect.md "Gegenprüfung")."""
        from app.services import agent_audit

        digest = hashlib.sha256(answer.encode()).hexdigest()
        claims, unplaced, _ = agent_audit.place_marks(
            answer, [(REVIEWER["provider_label"], [{"quote": quote, "kind": "wrong", "note": note}], False)])
        return {"version": 1, "mode": "audit", "status": "succeeded", "source": "consens", "request_id": "check", "answer_hash": digest,
                "answer_version": 1, "versions": [{"id": 1, "text": answer, "hash": digest}], "comparisons": [], "created_at": self.t._iso(),
                "audit": {"reviewers": [REVIEWER], "claims": claims, "unplaced": unplaced, "process": []}}

    @contextmanager
    def app(self, computer, language, theme, size=(1280, 860), agent=""):
        shots = self

        class Browser:
            """The shared page helper opens its context here: time and zone are fixed first."""

            def new_context(self, **options):
                context = shots.browser.new_context(**{**options, "timezone_id": ZONE, "locale": f"{language}-DE",
                                                       "reduced_motion": "reduce"})
                context.clock.set_fixed_time(NOW)
                return context

        context, page = self.t.open_app(Browser(), self.url, computer, (*size, theme), language=language, agent=agent)
        try:
            yield page
        finally:
            context.close()

    def take(self, page, name, selector):
        page.evaluate(UNBRANDED)
        page.add_style_tag(content=ALONE.format(selector))
        page.mouse.move(2, 2)
        page.wait_for_timeout(500)
        save(page.locator(selector).first.screenshot(omit_background=True), name, self.keep)

    def choice(self, name, language, theme):
        if len(self.plans) == 1:
            return
        computer = self.computer()
        computer.devices.clear()
        with self.app(computer, language, theme) as page:
            dialog = self.t.open_setup(page)
            dialog.locator("input[value=both]").check()
            self.take(page, name, "#connectDialog .connect-sheet")

    def ready(self, name, system, language, theme):
        computer = self.computer(system)
        plan = "chatgpt" if "chatgpt" in self.plans else "claude"
        scope = "both" if len(self.plans) > 1 else plan
        with self.app(computer, language, theme, agent=WINDOWS if system == "windows" else "") as page:
            dialog = self.t.open_setup(page, json.dumps({"plan": plan, "scope": scope}))
            dialog.locator("[data-main]").first.wait_for()
            self.take(page, name, "#connectDialog .connect-sheet")

    def setup(self, name, system, language, theme, connected):
        computer = self.computer(system, "signed_out")
        if not connected:
            computer.devices.clear()
            computer.apps = {system: computer.apps[system]}
        with self.app(computer, language, theme, agent=WINDOWS if system == "windows" else "") as page:
            dialog = self.t.open_setup(page)
            if not connected and len(self.plans) > 1:
                dialog.locator("input[value=both]").check()
                dialog.locator("[data-main]").click()
            page.wait_for_function("() => document.querySelectorAll('.connect-view').length === 1")
            self.take(page, name, "#connectDialog .connect-sheet")

    def line(self, name, system, language, theme):
        """The set-up where there is no app to download: the line for the terminal."""
        computer = self.computer(system)
        computer.devices.clear()
        computer.apps = {}
        with self.app(computer, language, theme, agent=WINDOWS if system == "windows" else "") as page:
            self.t.open_setup(page, "{terminal:true}")
            page.locator("#connectDialog code").get_by_text("K7RQM").wait_for()
            page.wait_for_function("() => document.querySelectorAll('.connect-view').length === 1"
                                   " && /\\d{4} \\d{4}/.test(document.querySelector('.connect-number strong')?.textContent)")
            page.locator(".connect-number strong").evaluate("(place, number) => { place.textContent = number; }", NUMBER)
            self.take(page, name, "#connectDialog .connect-sheet")

    def limits(self, name, language, theme):
        """The window behind the ring in the sidebar."""
        with self.app(self.computer(), language, theme) as page:
            self.t.open_limits(page)
            # Glass needs the app behind it.
            page.add_style_tag(content=f"{self.t.LIMITS} {{ background: light-dark(#fff, #1c1c1c) !important; backdrop-filter: none !important; }}")
            page.wait_for_timeout(500)
            self.take(page, name, self.t.LIMITS)

    def menu(self, name, language, theme):
        with self.app(self.computer(), language, theme, (1280, 1200)) as page:
            # As wide as in a narrow browser window, so the picture stays readable.
            page.add_style_tag(content=".chat-input-container { max-width: 440px !important; margin-inline: auto !important; }"
                                       "#composerStarters, canvas { visibility: hidden !important; }")
            plan = self.plans[-1]
            self.t.pick(page, f"plan:{plan}:{FIRST[plan]}#{self.t.MAC}")
            self.t.open_models(page)
            page.mouse.move(2, 2)
            page.wait_for_timeout(700)
            page.evaluate(UNBRANDED)
            page.wait_for_timeout(200)
            field = page.locator(".chat-input-container").bounding_box()
            around = {"x": field["x"] - 22, "y": field["y"] - 96, "width": field["width"] + 44, "height": 560}
            save(rounded(page.screenshot(clip=around), 30), name, self.keep)

    @contextmanager
    def answered(self, language, theme, size, agent="", checked=False):
        with self.app(self.computer(chat=language, checked=checked), language, theme, size, agent) as page:
            page.wait_for_function("() => (window.bookmarksData || []).length > 0")
            page.evaluate("id => window.openBookmark(id)", f"pc_{self.t.MAC}_{CHAT}")
            page.locator("#agentAnswerBody").get_by_text("17").first.wait_for()
            page.wait_for_timeout(1200)
            page.evaluate(UNBRANDED)
            yield page

    def phone(self, name, language, theme):
        with self.answered(language, theme, (390, 640), IPHONE) as page:
            # The sentence below the button is gone after the first check.
            page.add_style_tag(content=".plan-check-hint { display: none !important; }")
            page.wait_for_timeout(300)
            save(rounded(page.screenshot(), 30), name, self.keep)

    def check(self, name, language, theme, size, agent=""):
        """An answer after the check, with the other AI's note open."""
        with self.answered(language, theme, size, agent, checked=True) as page:
            page.locator("#agentAnswerBody .cx-claim").first.click()
            page.get_by_text(MISTAKE[language][1]).wait_for()
            page.mouse.move(2, 2)
            page.wait_for_timeout(700)
            if agent:
                return save(rounded(page.screenshot(), 30), name, self.keep)
            # The chat alone, without the sidebar beside it.
            field = page.locator(".chat-input-container").bounding_box()
            around = {"x": field["x"] - 24, "y": 0, "width": field["width"] + 48, "height": size[1]}
            save(rounded(page.screenshot(clip=around), 26), name, self.keep)

    def window(self, name, system, language, theme):
        save(self.window_picture(system, language, theme), name, self.keep)

    def window_picture(self, system, language, theme):
        words = dict((key, (de, en)) for key, de, en in re.findall(
            r'^\s*(\w+): "((?:[^"\\]|\\.)*)", "((?:[^"\\]|\\.)*)";', (self.desktop / "src/words.rs").read_text("utf-8"), re.M))
        own = "Mac" if system == "mac" else "PC"

        def say(key):
            return json.loads(f'"{words[key][0 if language == "de" else 1]}"').replace("{}", own)

        view = {"title": say("connect_title"), "text": say("compare"), "name": "name@example.com", "code": "9470 9092",
                "choices": [{"title": say(f"level_{level}"), "text": say("pair_all_text" if level == "all" else f"level_{level}_text"), "command": level} for level in ("own", "folder", "all")],
                "full_access": [say("pair_full"), say("access_all")],
                "facts": [{"icon": "browser", "text": ("Mac, Safari" if system == "mac" else "Windows, Edge") + "\n" + say("also_allowed")}],
                "button": {"text": say("match_account"), "command": ""}, "cancel": {"text": say("cancel"), "command": "x"}}
        context = self.browser.new_context(viewport={"width": 420, "height": 940}, device_scale_factor=SCALE, color_scheme=theme)
        try:
            page = context.new_page()
            platform = "MacIntel" if system == "mac" else "Win32"
            page.add_init_script(f"Object.defineProperty(navigator, 'platform', {{ get: () => '{platform}' }});"
                                 f"window.ipc = {{ postMessage() {{}} }}; window.first = {json.dumps(view)};")
            page.goto((self.desktop / "ui/page.html").as_uri())
            page.add_style_tag(content=FRAME)
            page.evaluate("mac => document.body.insertAdjacentHTML('afterbegin', mac)", LIGHTS if system == "mac" else BAR)
            page.wait_for_timeout(200)
            page.locator(".go:disabled").wait_for()
            assert not page.locator(".choice[aria-checked=true]").count()
            return page.locator("body").screenshot(omit_background=True)
        finally:
            context.close()

    def terminal(self, name, system, language, theme):
        german, mac = language == "de", system == "mac"
        script = (self.root / f"connect/install.{'sh' if mac else 'ps1'}").read_text("utf-8")
        said = re.findall(r"""^ +say (['"])(.+?)\1 (['"])(.+?)\3$""", script, re.M | re.I)[:1]
        words = (self.root / "connect/text.mjs").read_text("utf-8")
        asked = [re.search(rf'"pair\.{key}": \[\s*("(?:[^"\\]|\\.)*"),\s*("(?:[^"\\]|\\.)*")', words) for key in ("next", "done")]
        if len(said) != 1 or not all(asked):
            raise SystemExit("The installer or the program words its questions differently now.")
        typed = self.t.setup_lines("K7RQM-4WXTH")[system]
        prompt = "name@MacBook-Pro ~ % " if mac else r"PS C:\Users\name> "
        shown = [prompt + typed, *(line[1 if german else 3] for line in said),
                 *(json.loads(question[1 if german else 2]) for question in asked)]
        text = html.escape("\n".join(shown))
        context = self.browser.new_context(viewport={"width": 420, "height": 700}, device_scale_factor=SCALE, color_scheme=theme)
        try:
            page = context.new_page()
            page.set_content(f"<!DOCTYPE html><html class='{system}'><style>{TERMINAL}</style><main>{TABS[system]}<pre>{text}<i></i></pre></main></html>")
            page.wait_for_timeout(200)
            save(page.locator("main").screenshot(omit_background=True), name, self.keep)
        finally:
            context.close()


FRAME = """
body { position: relative; width: 420px; border-radius: 8px; }
.mac body { border-radius: 26px; }
.lights { position: absolute; z-index: 1; top: 20px; left: 20px; display: flex; gap: 9px; }
.lights i { width: 14px; height: 14px; border-radius: 50%; background: light-dark(#dcdcde, #47474a); }
.lights i:first-child { background: #ff5f57; }
.bar { background: var(--win); display: flex; align-items: center; height: 32px; padding-left: 12px; font-size: 12px; }
.bar svg { width: 10px; height: 10px; margin-left: auto; margin-right: 18px; }
"""
LIGHTS = '<div class="lights"><i></i><i></i><i></i></div>'
BAR = ('<div class="bar">consens<svg viewBox="0 0 10 10" fill="none" stroke="currentColor">'
       '<path d="M.5.5l9 9m0-9l-9 9"/></svg></div>')

# Terminal follows the look of the Mac, PowerShell is dark in either.
TERMINAL = """
body { margin: 0; }
main { position: relative; box-sizing: border-box; width: 420px; min-height: 280px; overflow: hidden; border-radius: 8px; background: #0c0c0c; color: #e6e6e6; }
.mac main { border-radius: 26px; background: light-dark(#fff, #1e1e1e); color: light-dark(#1c1c1e, #ececec); }
header { display: flex; align-items: center; height: 36px; background: #2b2b2b; font: 12px "Segoe UI", system-ui; }
header b { display: flex; align-items: center; align-self: end; height: 29px; margin-left: 8px; padding: 0 14px; border-radius: 7px 7px 0 0; background: #0c0c0c; font-weight: 400; }
header svg { width: 10px; height: 10px; margin-left: auto; margin-right: 18px; }
.mac header { justify-content: center; height: 54px; background: none; font: 600 13px system-ui; }
pre { margin: 0; padding: 16px 18px; font: 14px/1.5 "Cascadia Mono", ui-monospace, Menlo, monospace; white-space: pre-wrap; overflow-wrap: anywhere; }
.mac pre { padding: 6px 22px; }
pre i { display: inline-block; width: 8px; height: 17px; margin-left: 2px; background: currentColor; opacity: .55; vertical-align: -3px; }
.lights { position: absolute; top: 20px; left: 20px; display: flex; gap: 9px; }
.lights i { width: 14px; height: 14px; border-radius: 50%; background: light-dark(#dcdcde, #47474a); }
.lights i:first-child { background: #ff5f57; }
:root { color-scheme: light dark; }
"""
TABS = {"mac": f"{LIGHTS}<header>Terminal</header>",
        "windows": "<header><b>Windows PowerShell</b>" + BAR.split("consens", 1)[1].replace("</div>", "</header>")}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--app", type=Path, default=ROOT)
    parser.add_argument("--desktop", type=Path, default=ROOT / "desktop")
    parser.add_argument("--port", type=int, default=8081)
    parser.add_argument("--only", default="")
    parser.add_argument("--png", type=Path)
    given = parser.parse_args()
    app = given.app.resolve()
    os.chdir(app)
    sys.path[:0] = [str(app / "tests" / "e2e"), str(app)]
    import test_connect_frontend as helpers

    helpers._iso = lambda **delta: (NOW + timedelta(**delta)).isoformat()
    with serve(app, given.port) as url, sync_playwright() as play:
        browser = play.chromium.launch()
        shots = Shots(browser, url, helpers, app, given.desktop.resolve(), given.png, given.only)
        for language, theme, open_plans in product(("en", "de"), ("light", "dark"), PLANS):
            shots.plans = PLANS[open_plans]

            def each(name, make, *args, also=("both", "claude"), **options):
                """`also`: the open plans the picture looks different for."""
                if open_plans != "chatgpt":
                    if open_plans not in also:
                        return
                    name = f"{name}-{open_plans}"
                if shots.wants(name):
                    make(f"{name}-{language}-{theme}", *args, **options)

            each("choose", shots.choice, language, theme, also=("both",))
            for system in ("mac", "windows"):
                each(f"finish-{system}", shots.ready, system, language, theme)
                each(f"load-{system}", shots.setup, system, language, theme, connected=False)
                each(f"confirm-{system}", shots.window, system, language, theme, also=())
                each(f"line-{system}", shots.line, system, language, theme, also=())
                each(f"terminal-{system}", shots.terminal, system, language, theme, also=())
                each(f"signin-{system}", shots.setup, system, language, theme, connected=True)
            each("models", shots.menu, language, theme)
            each("usage", shots.limits, language, theme)
            each("phone", shots.phone, language, theme, also=("claude",))
            each("check-wide", shots.check, language, theme, (1100, 620), also=("claude",))
            each("check-phone", shots.check, language, theme, (390, 660), IPHONE, also=("claude",))
        browser.close()


if __name__ == "__main__":
    main()
