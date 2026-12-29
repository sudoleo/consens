"""Reading a long chat on the iPhone: synthetic chats, the reader, and a probe.

test_iphone_history_window.py uses the first two. The probe is opt-in and runs
alone. It asserts nothing about time; it writes numbers to compare. Errors of
the page still fail it, except ResizeObserver loops, which it counts:

    HISTORY_LABEL=before pwsh ./dev.ps1 check browser -TestPath tests/e2e/measure_iphone_history.py
    HISTORY_LABEL=after  pwsh ./dev.ps1 check browser -TestPath tests/e2e/measure_iphone_history.py
    venv/bin/python tests/e2e/measure_iphone_history.py \\
        test-results/iphone-history/before.json test-results/iphone-history/after.json

HISTORY_RUNS (3) fresh pages, HISTORY_TURNS (120) turns in the long chat. The
probe needs Playwright's WebKit (playwright install webkit).
"""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import hashlib
import json
import math
import os
from pathlib import Path
import re
import statistics
import sys
from urllib.parse import parse_qs, urlsplit

READER = Path(__file__).with_name("iphone_history_reader.js")
OUTPUT = Path(__file__).resolve().parents[2] / "test-results/iphone-history"
WORDS = ("the early train leaves enough time to change at the next station and a later one "
         "arrives before the museum closes so both work for a quiet day by the river").split()


def _words(seed, count):
    return " ".join(WORDS[(seed * 7 + i) % len(WORDS)] for i in range(count)) + "."


class Chat:
    """Answers of very different heights. Every block starts with its row name."""

    def __init__(self, letter, count):
        self.id = f"history-{letter.lower()}"
        self.title = f"Journey {letter}"
        self.letter = letter
        self.chat_id = f"{ord(letter):032x}"
        self.rows, self.turns = [], []
        # Requests for earlier pages wait here while `hold` is on.
        self.hold, self.held = False, []
        for number in range(1, count + 1):
            self._turn(number, last=number == count)

    def _turn(self, number, last):
        name = f"{self.letter}{number:03d}"
        question = f"{name}q Which connection do we take on day {number}?"
        if number % 7 == 0:
            question += " " + _words(number, 120)
        self.rows.append(f"{name}q")
        blocks = 0

        def row():
            nonlocal blocks
            blocks += 1
            self.rows.append(f"{name}x{blocks:02d}")
            return self.rows[-1]

        def paragraphs(count):
            return "\n\n".join(f"{row()} {_words(number + i, 6 + (number * 5 + i * 11) % 32)}" for i in range(count))

        kind = 5 if last else number % 6
        if kind == 0:
            answer = f"{row()} Yes."
        elif kind == 1:
            answer = paragraphs(4)
        elif kind == 2:
            answer = paragraphs(1) + "\n\n" + "\n".join(f"- {row()} {_words(i, 4 + i * 3)}" for i in range(7))
        elif kind == 3:
            before = paragraphs(1)
            table = "\n".join(f"| {row()} | {9 + i}:15 | {20 + i} |" for i in range(5))
            answer = f"{before}\n\n| Train | Leaves | Price |\n| --- | --- | ---: |\n{table}\n\n{paragraphs(1)}"
        elif kind == 4:
            before = paragraphs(1)
            code = "\n".join(f"{row()} = {i} + transfer" for i in range(6))
            answer = f"{before}\n\n```python\n{code}\n```\n\n{paragraphs(1)}"
        else:
            answer = f"### {row()} Timetable\n\n{paragraphs(6)}\n\n> {row()} {_words(number, 14)}\n\n{paragraphs(6)}"
        self.turns.append({"id": f"{ord(self.letter):08x}{number:024x}", "question": question, "consensus": answer,
                           "status": "completed", "mode": "Agent", "execution_mode": "agent", "position": number})

    @property
    def newest(self):
        return f"{self.letter}{len(self.turns):03d}q"

    @property
    def meta(self):
        return {"id": self.id, "query": self.turns[0]["question"], "title": self.title, "mode": "Agent", "has_consensus": True}

    @property
    def detail(self):
        turn = self.turns[-1]
        return {**self.meta, "chat_id": self.chat_id, "turn_id": turn["id"], "responses": {"consensus": turn["consensus"]}}

    def page(self, url):
        """GET /bookmarks/{id}/conversation?order=newest, as bookmarks.py answers."""
        query = parse_qs(urlsplit(url).query)
        assert query.get("order") == ["newest"], url
        end = int(query.get("cursor", [len(self.turns)])[0])
        start = max(0, end - int(query["limit"][0]))
        return {"status": "success", "order": "newest", "chat_id": self.chat_id, "turns": self.turns[start:end],
                "has_more": start > 0, "next_cursor": str(start) if start else None, "running": None}

    def answer(self, route):
        if self.hold and "cursor=" in route.request.url:
            self.held.append(route)
        else:
            _fulfill(route, self.page(route.request.url))

    def release(self):
        self.hold = False
        while self.held:
            route = self.held.pop()
            _fulfill(route, self.page(route.request.url))


def _fulfill(route, payload):
    route.fulfill(status=200, content_type="application/json", body=json.dumps(payload))


# The browser put a size change off to the next frame. It reports that as an
# error of the page; only this exact one is counted instead of raised.
COUNT_LOOPS = """
window.resizeLoops = 0;
addEventListener("error", event => {
  if (event.message !== "ResizeObserver loop completed with undelivered notifications.") return;
  window.resizeLoops += 1;
  event.preventDefault();
}, true);
"""


class IPhoneBrowser:
    """WebKit's own window.webkit must not stand in the way of the test's host,
    and an iPhone draws at three pixels per point."""

    def __init__(self, browser):
        self.browser = browser
        self.count_loops = False
        self.refused = []

    def _refuse(self, route):
        """Parts of the account no test here answers for (budget, prompts, ...)
        get the server's own answer to a made-up token, without asking it."""
        request = route.request
        if not request.headers.get("authorization", "").startswith("Bearer token-"):
            return route.fallback()
        self.refused.append(f"{request.method} {urlsplit(request.url).path}")
        route.fulfill(status=401, content_type="application/json", body='{"detail": "Authentication failed"}')

    def new_context(self, **options):
        context = self.browser.new_context(**{**options, "device_scale_factor": 3})
        context.add_init_script("""try {
            Object.defineProperty(window, "webkit", {configurable: true, writable: true, value: undefined});
        } catch (_) { /* the host's own assignment decides */ }""")
        if self.count_loops:
            context.add_init_script(COUNT_LOOPS)
        # Registered first, so every route of a test comes before it.
        context.route(re.compile(r"^http://127\.0\.0\.1:\d+/(?!static/)"), self._refuse)
        return context


@contextmanager
def webkit_runner():
    """run(work, *args) calls work(browser, *args) with iPhone WebKit.

    The suite's own Chromium may be open in this thread, and Playwright's sync
    API allows one driver per thread. WebKit gets a thread of its own.
    """
    from playwright.sync_api import sync_playwright

    with ThreadPoolExecutor(max_workers=1) as thread:
        driver = thread.submit(lambda: sync_playwright().start()).result()
        try:
            browser = thread.submit(lambda: driver.webkit.launch()).result()
            try:
                yield lambda work, *args: thread.submit(work, IPhoneBrowser(browser), *args).result()
            finally:
                thread.submit(browser.close).result()
        finally:
            thread.submit(driver.stop).result()


class Reader:
    def __init__(self, page):
        self.page = page

    def call(self, method, *args):
        return self.page.evaluate("([method, args]) => window.historyReader[method](...args)", [method, list(args)])

    def open(self, chat):
        assert self.page.evaluate("id => openBookmark(id)", chat.id)
        self.arrive(chat)

    def arrive(self, chat):
        """The chat stands and rests; what came before is not counted."""
        self.call("use", chat.rows)
        self.call("settled")
        self.call("rest")
        self.call("take")


@contextmanager
def history_phone(browser, server, *chats, count_loops=False):
    from test_ios_navigation import phone

    browser.count_loops, browser.refused = count_loops, []
    with phone(browser, server, native_chat=True) as page:
        page.route("**/bookmarks?*", lambda r: _fulfill(r, {"bookmarks": [chat.meta for chat in chats], "next_cursor": None}))
        page.route("**/agent/chats/*/files*", lambda r: _fulfill(r, {"files": [], "documents": []}))
        for chat in chats:
            page.route(f"**/bookmarks/{chat.id}", lambda r, *, item=chat: _fulfill(r, {"bookmark": item.detail}))
            page.route(f"**/bookmarks/{chat.id}/conversation*", lambda r, *, item=chat: item.answer(r))
        page.evaluate("loadBookmarks()")
        page.evaluate("async () => { await document.fonts.ready; }")
        # Chromium would hold the text by itself; the iPhone may not.
        page.add_style_tag(content="html { overflow-anchor: none; }")
        page.evaluate(READER.read_text(encoding="utf-8"))
        yield Reader(page)
        # The chats themselves always come from here.
        assert not [path for path in browser.refused if path.startswith("GET /bookmarks")], browser.refused


# --- The probe -------------------------------------------------------------

def _p95(values):
    return sorted(values)[math.ceil(.95 * len(values)) - 1]


def _timing(data):
    gaps, work = data["gaps"], data["work"]
    cadence = statistics.median(gaps)
    return {
        "frame_median_ms": cadence, "frame_p95_ms": _p95(gaps), "frame_max_ms": max(gaps),
        "missed_frames": sum(gap > 1.5 * cadence for gap in gaps),
        "work_median_ms": statistics.median(work), "work_p95_ms": _p95(work), "work_max_ms": max(work),
        "blank_frames": data["blank"], "nodes_added": data["added"], "nodes_removed": data["removed"],
        "travelled_px": abs(data["travelled"]),
    }


def _run(browser, server, count):
    long, other = Chat("R", count), Chat("B", 30)
    with history_phone(browser, server, long, other, count_loops=True) as reader:
        result = {}

        def note(name, values):
            result.update({f"{name}.{key}": value for key, value in values.items()})

        def loops(name):
            count = reader.page.evaluate("() => { const count = resizeLoops; resizeLoops = 0; return count; }")
            note(name, {"resize_loops": count})

        loops("start")
        note("open", {"first_ms": reader.call("timeOpen", long.id, long.rows)})
        reader.arrive(long)
        note("open", reader.call("cost"))
        loops("open")
        for name, px in (("up", -60), ("down", 60), ("up_again", -60)):
            note(name, _timing(reader.call("glide", {"px": px, "frames": 180})))
            reader.call("settled")
            # Long enough for work that waits until the reader pauses.
            reader.call("rest", 3000)
            note(name, reader.call("cost"))
            loops(name)
        reader.call("take")
        reader.call("readTo", f"{long.letter}001q")
        reader.call("rest", 3000)
        walk = reader.call("take")
        note("whole", {"max_drift_px": walk["maxDrift"], "jumps": len(walk["jumps"]), "waited_frames": walk["waited"],
                       "peak_turns": walk["peakTurns"], "peak_elements": walk["peakElements"],
                       **reader.call("cost")})
        loops("whole")
        note("fast_down", _timing(reader.call("glide", {"px": 240, "frames": 90})))
        reader.call("settled")
        loops("fast_down")
        note("switch", {"first_ms": reader.call("timeOpen", other.id, other.rows)})
        reader.arrive(other)
        note("switch", {"back_ms": reader.call("timeOpen", long.id, long.rows)})
        reader.arrive(long)
        loops("switch")
        # Which build this was: the names of the app's files carry their hash.
        files = reader.page.evaluate("""() => performance.getEntriesByType('resource')
            .map(entry => new URL(entry.name)).filter(url => /^\\/static\\/.*\\.(js|css)$/.test(url.pathname))
            .map(url => url.pathname + url.search).sort()""")
        return result, files, walk["jumps"]


def test_measure_iphone_history(phase4_server):  # noqa: F811
    runs = int(os.environ.get("HISTORY_RUNS", "3"))
    count = int(os.environ.get("HISTORY_TURNS", "120"))
    label = os.environ.get("HISTORY_LABEL", "current")
    with webkit_runner() as run:
        # The first page also fills the server's and the engine's caches.
        run(_run, phase4_server, 30)
        measured = [run(_run, phase4_server, count) for _ in range(runs)]
        version = run(lambda browser: browser.browser.version)
    results = [result for result, _, _ in measured]
    files = sorted({name for _, names, _ in measured for name in names})
    data = {
        "label": label, "webkit": version, "turns": count, "runs": results,
        # Which row moved, by how much and at which scroll position.
        "jumps": [jumps for _, _, jumps in measured],
        "build": hashlib.sha256("\n".join(files).encode()).hexdigest()[:12],
        "median": {key: round(statistics.median(result[key] for result in results), 2) for key in results[0]},
    }
    OUTPUT.mkdir(parents=True, exist_ok=True)
    path = OUTPUT / f"{label}.json"
    path.write_text(json.dumps(data, indent=2), encoding="utf-8")
    print(f"\n{path} (build {data['build']})")


def compare(before, after):
    old, new = (json.loads(Path(path).read_text(encoding="utf-8")) for path in (before, after))
    for key in ("turns", "webkit"):
        if old[key] != new[key]:
            raise SystemExit(f"Not comparable, {key}: {old[key]} and {new[key]}")
    if old["build"] == new["build"]:
        print("Careful: both files measured the same build of the app.")
    print(f"{'':32}{old['label']:>12}{new['label']:>12}{'change':>12}   spread {old['label']} | {new['label']}")
    for key, was in old["median"].items():
        now = new["median"][key]
        change = f"{100 * (now - was) / was:+.0f} %" if was else "" if now == was else "new"
        spread = " | ".join("{:.1f}-{:.1f}".format(min(run[key] for run in data["runs"]), max(run[key] for run in data["runs"]))
                            for data in (old, new))
        print(f"{key:32}{was:>12.1f}{now:>12.1f}{change:>12}   {spread}")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit("usage: measure_iphone_history.py <before.json> <after.json>")
    compare(*sys.argv[1:])
else:
    from test_phase4_frontend import phase4_server  # noqa: E402,F401
