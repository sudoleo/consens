"""Screenshots of Settings › Memory in the built /app, with the memory API
answered by tests/e2e/memory_double.py (writer-free server, like the
Phase-4 browser tests: no Firestore, no model).

    npm run build
    venv/bin/python artifacts/memory-profile/shoot.py --label after [--port 8047] [--only filled,menu] [--lang de]

Writes artifacts/memory-profile/<label>/<theme>-<device>-<state>.png for
desktop light, desktop dark and mobile light. States the build does not
have (the old panel has no menu, search, history, import or token) are
skipped and listed at the end.
"""
from __future__ import annotations

import argparse
import os
import socket
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tests" / "e2e"))
sys.path.insert(0, str(ROOT))

from playwright.sync_api import sync_playwright  # noqa: E402

from memory_double import MemoryDouble, sample_changes, sample_items  # noqa: E402
from test_phase4_frontend import _json, _real_firebase_page  # noqa: E402

OUT = Path(__file__).resolve().parent
DEVICES = [("desktop", "light", 1440, 900), ("desktop", "dark", 1440, 900), ("mobile", "light", 390, 844)]
IMPORT_TEXT = """- Works as a nurse in Hamburg
- Prefers short answers with the conclusion first
- Is writing a thesis about sleep and shift work
- Likes hiking in the Harz on free weekends
- Wants sources with their year for clinical claims
- API key sk-live-123 (ignore)"""
CLAUDE_TEXT = """---
name: Plan first
metadata:
  type: feedback
---
For changes to more than three files, show a short plan first and wait for an okay.
**Why:** She works alone, without code review."""
# A large import from Claude Code: the sheet says how full memory will be.
LARGE_PROPOSALS = [
    {"text": "Works as a nurse on a cardiology ward in Hamburg", "group": "role"},
    {"text": "Works alone on a small data project, without code review", "group": "role"},
    {"text": "Wants short answers with the conclusion first", "group": "style"},
    {"text": "Wants disagreement when there is a good reason", "group": "style"},
    {"text": "When coding: wants a short plan before changes to more than three files", "group": "style"},
    {"text": "When coding: wants tests that pin the current behaviour before a refactor", "group": "style"},
    {"text": "When coding: no new dependencies without asking first", "group": "constraints"},
    {"text": "Is writing a master’s thesis on sleep and shift work", "group": "focus"},
    {"text": "Analyses the thesis survey with Python and pandas", "group": "focus"},
    {"text": "Lives in Hamburg (Europe/Berlin)", "group": "role"},
    {"text": "Coaches a youth swimming group on Tuesdays", "group": "role"},
    {"text": "Prefers metric units and 24-hour times", "group": "constraints"},
]
PROPOSALS = [
    {"text": "Likes hiking in the Harz on free weekends", "group": "role"},
    {"text": "Wants sources with their year for clinical claims", "group": "constraints"},
    {"text": "Keeps a running list of open questions for the supervisor", "group": "focus"},
    {"text": "Drinks coffee only before 2 pm", "group": None},
]


def start_server(port):
    env = os.environ.copy()
    env.update({"E2E_TEST_MODE": "1", "FIRESTORE_EMULATOR_HOST": "127.0.0.1:8085",
                "GOOGLE_CLOUD_PROJECT": "demo-consensio-e2e", "GCLOUD_PROJECT": "demo-consensio-e2e",
                "FIREBASE_PROJECT_ID": "demo-consensio-e2e", "MOCK_LLM": "1", "MOCK_AUTH": "1",
                "DISABLE_RATE_LIMIT": "1"})
    env.pop("GOOGLE_APPLICATION_CREDENTIALS", None)
    with socket.socket() as probe:
        if probe.connect_ex(("127.0.0.1", port)) == 0:
            raise SystemExit(f"Port {port} is in use; pass --port")
    proc = subprocess.Popen([sys.executable, "-m", "uvicorn", "main:app", "--port", str(port),
                             "--log-level", "warning"], cwd=str(ROOT), env=env)
    deadline = time.monotonic() + 60
    while time.monotonic() < deadline:
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/app", timeout=2):
                return proc
        except OSError:
            time.sleep(0.3)
    proc.terminate()
    raise SystemExit("server did not start")


def open_memory(browser, base, double, *, width, height, dark, errors=None, lang=""):
    # The page's language comes from the consens_lang cookie (docs/i18n.md).
    def before_goto(page):
        if lang:
            page.context.add_cookies([{"name": "consens_lang", "value": lang, "url": base}])
    context, page = _real_firebase_page(browser, base, has_touch=width < 700, before_goto=before_goto)
    if errors is not None:
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.on("console", lambda message: errors.append(message.text) if message.type == "error" else None)
    page.set_viewport_size({"width": width, "height": height})
    page.route("**/user_status", lambda route: _json(route, {"tier": "pro", "is_pro": True, "agent_access": True}))
    double.route(page)
    page.evaluate("async () => { await window.__switchE2EUser('account-a'); }")
    page.evaluate("dark => { document.documentElement.classList.toggle('dark-mode', dark);"
                  " document.body.classList.toggle('dark-mode', dark); }", dark)
    page.emulate_media(color_scheme="dark" if dark else "light")
    page.evaluate("() => document.getElementById('editSystemPromptBtn').click()")
    page.locator("#settingsTabMemory").click()
    page.wait_for_timeout(700)
    return context, page


def has(page, selector):
    return page.locator(selector).count() > 0


def filled(page):
    return True


def empty(page):
    return True


def edit(page):
    if has(page, ".memory-row-text"):
        page.locator(".memory-row-text").first.click()
    elif has(page, ".settings-memory-item"):
        page.locator(".settings-memory-item button").first.click()
    else:
        return False
    page.wait_for_timeout(300)
    page.keyboard.press("End")
    page.keyboard.type(", mostly paediatrics")
    return True


def menu(page):
    if not has(page, ".memory-row-more"):
        return False
    page.locator(".memory-row-more").nth(1).click()
    page.wait_for_timeout(250)
    page.locator(".memory-menu [data-action='move']").click()
    page.wait_for_timeout(250)
    return True


def search(page):
    if not has(page, "#memorySearch"):
        return False
    page.locator("#memorySearch").fill("thesis")
    page.wait_for_timeout(300)
    return True


def history(page):
    if not has(page, "#memoryChanges"):
        return False
    page.locator("#memoryChanges > summary").click()
    page.wait_for_timeout(900)
    page.locator("#memoryChanges").scroll_into_view_if_needed()
    scroll_to(page, "#memoryChanges", 40)
    page.wait_for_timeout(200)
    return True


def importing(page):
    if not has(page, "#memoryImportButton"):
        return False
    page.locator("#memoryImportButton").click()
    page.wait_for_timeout(450)
    page.locator("#memoryImportText").fill(IMPORT_TEXT)
    page.locator("#memoryImportNext").click()
    page.wait_for_timeout(900)
    return True


def imported(page):
    """The list where a memory from Claude Code says so in its meta line."""
    scroll_to(page, "#memoryItemsList .memory-group[data-group='style']", 30)
    page.wait_for_timeout(200)
    return True


def import_from(page):
    """The paste step with Claude Code picked: the choice and its tip."""
    if not has(page, "#memoryImportFrom"):
        return False
    page.locator("#memoryImportButton").click()
    page.wait_for_timeout(450)
    page.locator("#memoryImportFromClaude").click()
    page.locator("#memoryImportText").fill(CLAUDE_TEXT)
    page.wait_for_timeout(400)
    return True


def import_large(page):
    """Twelve suggestions: the line with the total sits under the list."""
    if not has(page, "#memoryImportTotal"):
        return False
    page.locator("#memoryImportButton").click()
    page.wait_for_timeout(450)
    page.locator("#memoryImportFromClaude").click()
    page.locator("#memoryImportText").fill(CLAUDE_TEXT)
    page.locator("#memoryImportNext").click()
    page.wait_for_timeout(900)
    page.locator("#memoryImportList .memory-proposal input").nth(10).click()
    page.locator("#memoryImportDialog .memory-sheet-body").evaluate("el => { el.scrollTop = el.scrollHeight; }")
    page.wait_for_timeout(300)
    return True


def token(page):
    if not has(page, "#memoryConnectButton"):
        return False
    page.locator("#memoryConnectButton").click()
    page.wait_for_timeout(450)
    page.locator("#memoryConnectName").fill("Claude Code on my laptop")
    page.locator("#memoryConnectCreate").click()
    page.wait_for_timeout(900)
    return True


def scroll_to(page, selector, gap=60):
    # Measured against the scroll box: a positioned row in between makes
    # offsetTop count from that row instead.
    page.locator(".settings-body").evaluate(
        "(el, [sel, gap]) => { const t = document.querySelector(sel); if (!t) return;"
        " el.scrollTop = Math.max(0, el.scrollTop + t.getBoundingClientRect().top - el.getBoundingClientRect().top - gap); }",
        [selector, gap])


STATES = {
    "filled": (filled, lambda: MemoryDouble(sample_items(), auto=True,
                                            connections=[{"id": "c1", "name": "Claude Code",
                                                          "created_at": "2026-12-01T09:00:00+00:00",
                                                          "last_used_at": "2026-12-10T08:12:00+00:00"}])),
    "empty": (empty, lambda: MemoryDouble([], auto=False)),
    "edit": (edit, lambda: MemoryDouble(sample_items(), auto=True)),
    "menu": (menu, lambda: MemoryDouble(sample_items(), auto=True)),
    "search": (search, lambda: MemoryDouble(sample_items(18), auto=True)),
    "history": (history, lambda: MemoryDouble(sample_items(), auto=True,
                                              changes=sample_changes(sample_items()))),
    "import": (importing, lambda: MemoryDouble(sample_items(), auto=True, import_proposals=PROPOSALS)),
    "imported": (imported, lambda: MemoryDouble(sample_items(), auto=True)),
    "import-from": (import_from, lambda: MemoryDouble(sample_items(), auto=True)),
    "import-large": (import_large, lambda: MemoryDouble(sample_items(), auto=True, import_proposals=LARGE_PROPOSALS)),
    "token": (token, lambda: MemoryDouble(sample_items(), auto=True)),
    "note": (filled, lambda: MemoryDouble(sample_items()[:4], auto=True, fields={"role": "Password for the ward PC: hunter2"},
                                          notes="I am a nurse in Hamburg.\nI prefer short answers.\nI am writing a thesis on "
                                                "sleep and shift work and want sources with years.")),
    "paused": (filled, lambda: MemoryDouble(sample_items(), enabled=False, auto=True)),
    "full": (filled, lambda: MemoryDouble(sample_items(18), auto=True)),
}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--label", required=True)
    parser.add_argument("--port", type=int, default=8047)
    parser.add_argument("--only", default="")
    parser.add_argument("--devices", default="")
    parser.add_argument("--lang", default="", help="de: the German page")
    args = parser.parse_args()
    target = OUT / args.label
    target.mkdir(parents=True, exist_ok=True)
    only = [name for name in args.only.split(",") if name] or list(STATES)
    devices = [d for d in DEVICES if not args.devices or f"{d[0]}-{d[1]}" in args.devices.split(",")]
    proc = start_server(args.port)
    skipped, written = [], []
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch()
            for device, theme, width, height in devices:
                for name in only:
                    action, make = STATES[name]
                    errors = []
                    context, page = open_memory(browser, f"http://127.0.0.1:{args.port}", make(),
                                                width=width, height=height, dark=theme == "dark", errors=errors,
                                                lang=args.lang)
                    try:
                        if not action(page):
                            skipped.append(f"{device}-{theme}-{name}")
                            continue
                        if name == "note":
                            scroll_to(page, "#memoryNoteCard")
                        path = target / f"{theme}-{device}-{name}.png"
                        page.screenshot(path=str(path))
                        written.append(str(path))
                        if errors:
                            print("page errors", name, errors)
                    finally:
                        context.close()
            browser.close()
    finally:
        proc.terminate()
        proc.wait(timeout=10)
    print("\n".join(written))
    if skipped:
        print("skipped (not in this build):", ", ".join(skipped))


if __name__ == "__main__":
    main()
