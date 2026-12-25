"""How much time of an answer is ours and not the provider's: the built page, the
app with its Firestore emulator and the program with its own line to the server.
tests/connect/scripted.mjs writes down when the plan was asked and when it said
what, the page when each piece of it stands there. All of it is one computer, so
the way over the net comes on top.
"""
import json
import os
from pathlib import Path
from statistics import median
import time

import pytest
from playwright.sync_api import expect
from test_connect_checks_real import CLAUDE, GPT, PORT, Computer, empty_account, open_page
from test_connect_frontend import DESKTOP
from test_connect_memory_real import choose_plan
from test_connect_real import serving, until

SHORT = "Wie viele Liter fasst der Speicher?"
AGAIN = "Und wie viele sind es im Winter?"
LONG = "Beschreib mir die ganze Anlage."
WORK = "Zähl nach, was im Ordner liegt."
STOP = "Rechne alles noch einmal durch."
SENTENCE = "Der Speicher fasst dreihundert Liter und hält das Wasser über Nacht warm. "
SCRIPT = {"models": {"chatgpt": GPT, "claude": CLAUDE}, "says": [
    {"ask": SHORT, "beat": 40, "answer": SENTENCE * 6}, {"ask": AGAIN, "beat": 40, "answer": SENTENCE * 6},
    {"ask": LONG, "beat": 20, "answer": "\n\n".join(f"## Teil {n}\n\n{SENTENCE * 5}\n\n- {SENTENCE}\n- {SENTENCE}" for n in range(1, 31))},
    {"ask": WORK, "beat": 40, "steps": [{"command": f"ls ordner-{n}", "output": "a\nb"} for n in range(12)], "answer": SENTENCE * 6},
    {"ask": STOP, "beat": 40, "answer": "Alles von vorn. " + SENTENCE * 200}]}
# Far above what it takes (docs/connect.md), for a busy computer: only something that waits gets there.
MOST = {"asked": 1000, "first": 600, "typical": 500, "over": 600}

# What stands there, looked at once per frame as a person sees it.
WATCH = """() => {
  const seen = window.__seen = { pressed: 0, question: 0, steps: 0, sizes: [], over: 0, gaps: [] };
  const running = () => App.agentChat.answering();
  let last = performance.now(), ran = false;
  document.addEventListener('pointerdown', (event) => { if (event.target.closest?.('#sendButton')) seen.pressed = Date.now(); }, true);
  const look = (now) => {
    if (window.__seen !== seen) return;
    if (seen.pressed && now - last > 50) seen.gaps.push(Math.round(now - last));
    last = now;
    if (seen.pressed) {
      const at = Date.now(), body = document.querySelector('#agentAnswerBody');
      if (!seen.question && document.querySelector('#chatMessages, #agentAnswer')?.closest('body').textContent.includes(window.__asked)) seen.question = at;
      if (running()) ran = true;
      if (running() && !seen.steps && document.querySelector('#agentAnswer .agent-current-status')?.textContent.trim()) seen.steps = at;
      const size = ran ? body?.textContent.replace(/\\s/g, '').length || 0 : 0;
      if (size && size !== seen.sizes.at(-1)?.[1]) seen.sizes.push([at, size]);
      if (ran && !running() && !seen.over) seen.over = at;
    }
    requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
}"""


@pytest.fixture()
def served(tmp_path):
    empty_account()
    folder = tmp_path / "script"
    folder.mkdir()
    (folder / "script.json").write_text(json.dumps(SCRIPT), encoding="utf-8")
    with serving(tmp_path, port=PORT, CONNECT_CHATGPT="all", CONSENS_TEST_SCRIPT=str(folder)) as (base, log):
        computer = Computer(base, folder)
        try:
            yield base, computer
        finally:
            shown = (computer.home / "log.txt").read_text(encoding="utf-8")
            computer.close()
            print(shown[-3000:], log.read_text(encoding="utf-8")[-3000:])
    empty_account()


def paced(page, computer, question):
    """Milliseconds of ours around one answer."""
    times = computer.folder / "times"
    times.write_text("", encoding="utf-8")
    page.locator("#questionInput").fill(question)
    page.evaluate("question => { window.__asked = question; }", question)
    page.evaluate(WATCH)
    page.locator("#sendButton").click()
    try:
        page.wait_for_function("() => window.__seen.over", timeout=60000)
    except Exception:
        raise AssertionError(page.evaluate("() => window.__seen")) from None
    seen = page.evaluate("() => window.__seen")
    said = [json.loads(line) for line in times.read_text(encoding="utf-8").splitlines()]
    answer = next(item["answer"] for item in SCRIPT["says"] if item["ask"] == question)
    asked, over = (next(item["at"] for item in said if item["event"] == event) for event in ("asked", "over"))
    late = []
    for item in said:
        if item["event"] != "text":
            continue
        # Signs of Markdown never stand on the page.
        size = len("".join(answer[:item["out"]].replace("## ", "").replace("- ", "").split()))
        there = next((at for at, shown in seen["sizes"] if shown >= size), None)
        if there:
            late.append(there - item["at"])
    first = next(item["at"] for item in said if item["event"] == "text")
    return {"question": seen["question"] - seen["pressed"], "words": seen["steps"] - seen["pressed"], "asked": asked - seen["pressed"], "first": seen["sizes"][0][0] - first,
            "typical": median(late), "slowest": max(late), "over": seen["over"] - over, "stuck": max(seen["gaps"], default=0)}


def test_what_an_answer_takes_beside_the_provider(browser, served):
    base, computer = served
    page = open_page(browser, base, DESKTOP)
    choose_plan(page, "claude:claude-opus-5.6")
    took = {}
    for name, question in (("first", SHORT), ("again", AGAIN), ("long", LONG), ("work", WORK), ("late", SHORT)):
        took[name] = paced(page, computer, question)
        expect(page.locator("#agentAnswerBody")).to_contain_text("über Nacht warm.")
    page.locator("#questionInput").fill(STOP)
    page.locator("#sendButton").click()
    expect(page.locator("#agentAnswerBody")).to_contain_text("Alles von vorn.")
    # A press right after the send counts as its repeat, not as a stop (query-send.js).
    page.wait_for_function("() => Date.now() - App.runRegistry.visible().startedAt > 450")
    took["stopped"] = page.evaluate("""() => new Promise(resolve => {
      const pressed = performance.now();
      document.querySelector('#sendButton').click();
      const look = () => (App.agentChat.answering() ? requestAnimationFrame(look) : resolve(Math.round(performance.now() - pressed)));
      look();
    })""")
    until(lambda: len(computer.turns()) == 6 and computer.turns()[5]["status"] == "failed")
    took["opened"] = page.evaluate("""() => performance.getEntriesByName('first-contentful-paint')[0]?.startTime | 0""")
    began = time.time()
    page.reload(wait_until="commit")
    expect(page.locator("#agentAnswerBody")).to_contain_text("über Nacht warm.")
    took["there again"] = round((time.time() - began) * 1000)
    page.wait_for_function("() => App.connect.devices()[0]?.online")
    took["computer there"] = round((time.time() - began) * 1000)
    print(json.dumps(took, indent=1))
    if os.environ.get("CONSENS_PACE"):
        Path(os.environ["CONSENS_PACE"]).write_text(json.dumps(took, indent=1), encoding="utf-8")
    slow = {f"{name} {what}": took[name][what] for name in ("first", "again", "long", "work", "late") for what, most in MOST.items() if took[name][what] > most}
    assert not slow and took["stopped"] < 1500, took
    assert page.failures == []
    page.context.close()
