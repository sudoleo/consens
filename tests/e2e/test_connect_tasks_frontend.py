"""Many tasks at once in the built page (docs/connect.md): the groups of the
sidebar and the page Tasks, fed by the computer's stream."""
import json
import re

import pytest
from playwright.sync_api import expect
from test_connect_frontend import (  # noqa: F401 - pytest finds the server here
    CHATS, DARK, DESKTOP, MAC, OPUS, PHONE, PHONE_DARK, SAVED, Computer, _iso, ask, chat_row, device, open_app, phase4_server, pick, shot, suffix, turn)

# The computer's stream stays open, so it is played inside the page.
TASKS = r"""
(() => {
  const before = window.fetch;
  window.__streams = 0;
  window.fetch = (url, options = {}) => {
    if (!/^\/connect\/d\/[^/]+\/tasks$/.test(String(url))) return before(url, options);
    window.__streams += 1;
    const encoder = new TextEncoder();
    const stream = new ReadableStream({ start(controller) {
      window.__tasks = data => controller.enqueue(encoder.encode(`event: tasks\ndata: ${JSON.stringify({ tasks: [], gone: [], ...data })}\n\n`));
      window.__tasksEnd = () => controller.close();
      window.__tasks({ all: true, now: new Date().toISOString(), tasks: window.__firstTasks || [] });
      options.signal?.addEventListener('abort', () => { try { controller.error(new DOMException('Stopped', 'AbortError')); } catch (_) { /* over */ } });
    } });
    return Promise.resolve(new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }));
  };
})();
"""


def task(number, title, state="running", provider="claude", **more):
    return {"id": f"{number:032x}", "title": title, "updated_at": _iso(), "state": state, "provider": provider, "label": "Claude Opus 5.6",
            **({"request": f"req-{number}", "since": _iso(minutes=-6), "step": None} if state in ("running", "queued") else {"ended_at": _iso(minutes=-2)}), **more}


# Made when a test begins: with the module they would be minutes old by the time it runs.
def saved_rows():
    return [chat_row(1, "Mietvertrag prüfen", provider="claude", timestamp=_iso(minutes=-20)),
            chat_row(2, "App für meine Ausgaben", provider="claude", timestamp=_iso(days=-3)),
            chat_row(3, "Vier Tage Lissabon", provider="chatgpt", timestamp=_iso(minutes=-30)),
            chat_row(4, "Steuerunterlagen sortieren", provider="chatgpt", timestamp=_iso(minutes=-40)),
            chat_row(5, "Bewerbung kürzen", provider="claude", timestamp=_iso(minutes=-2), gist="Eine Seite statt zwei, drei Stellen zum Nachlesen."),
            chat_row(6, "Balkonkraftwerk", provider="claude", timestamp=_iso(days=-5))]


def at_work():
    return [task(1, "Mietvertrag prüfen", "failed", code="limit_reached", resets_at=_iso(hours=1)),
            task(2, "App für meine Ausgaben", step={"kind": "tool", "name": "vm_write_file", "status": "running", "path": "src/auswertung.js"}),
            task(3, "Vier Tage Lissabon", provider="chatgpt", since=_iso(minutes=-2),
                 step={"kind": "tool", "name": "web_search", "status": "running", "queries": ["Unterkünfte Alfama"]}),
            task(4, "Steuerunterlagen sortieren", "queued", "chatgpt", since=_iso(minutes=-1)),
            task(5, "Bewerbung kürzen", "done", gist="Eine Seite statt zwei, drei Stellen zum Nachlesen.")]


def tasks_app(browser, server, view=DESKTOP, tasks=None, computer=None, **more):
    first = f"window.__firstTasks = {json.dumps(at_work() if tasks is None else tasks)};"
    return open_app(browser, server, computer or Computer(device(), chats=saved_rows(), saved=SAVED), view, before=first + TASKS, **more)


def groups(page):
    """The headings of the list with the titles below them, as they stand."""
    return page.evaluate("""() => {
      const found = {};
      let name = '';
      for (const node of document.querySelectorAll('#bookmarksContainer > *')) {
        if (node.hidden) continue;
        if (node.matches('.chat-list-heading')) found[name = node.firstChild.data] = [];
        else if (node.matches('.bookmark')) found[name].push(node.querySelector('p').textContent);
      }
      return found;
    }""")


def sidebar(page):
    if page.viewport_size["width"] < 700:
        page.locator("#toggleSidebarButton").click()
        page.wait_for_timeout(400)


def row(page, title):
    return page.locator("#bookmarksContainer .bookmark", has_text=title)


@pytest.mark.parametrize("view", [DESKTOP, DARK, PHONE, PHONE_DARK], ids=suffix)
def test_what_runs_and_what_waits_says_so_in_its_place(browser, phase4_server, view):
    context, page = tasks_app(browser, phase4_server, view)
    try:
        sidebar(page)
        expect(row(page, "Vier Tage Lissabon").locator(".chat-state")).to_have_text("2 Min.")
        found = groups(page)
        # No group for what runs or waits; a message sent elsewhere brings a chat of last week to today.
        assert list(found) == ["Heute", "Letzte 7 Tage"], found
        assert found["Heute"][0] == "Steuerunterlagen sortieren", "the newest message"
        assert {"Mietvertrag prüfen", "App für meine Ausgaben", "Vier Tage Lissabon", "Bewerbung kürzen"} < set(found["Heute"])
        expect(row(page, "Steuerunterlagen").locator(".chat-state")).to_have_text("Wartet")
        expect(row(page, "Mietvertrag prüfen").locator(".chat-state")).to_have_text("Limit erreicht")
        weights = [row(page, title).locator("p").evaluate("el => getComputedStyle(el).fontWeight") for title in ("Mietvertrag prüfen", "Bewerbung kürzen", "Vier Tage Lissabon")]
        assert weights[0] == weights[1] != weights[2], "what is not read yet has the stronger name"
        # The check has the ring's place, so that nothing moves when a chat is done.
        # Measured in the layout: the ring turns, so what is painted of it is wider.
        done, ring = (row(page, title).locator(".chat-sign").evaluate("el => [el.offsetLeft, el.offsetWidth, el.offsetHeight]") for title in ("Bewerbung kürzen", "Vier Tage Lissabon"))
        assert done == ring
        expect(row(page, "Bewerbung kürzen").locator(".chat-sign > svg")).to_be_visible()
        expect(row(page, "Bewerbung kürzen").get_by_role("img", name="Fertig, noch nicht geöffnet")).to_be_visible()
        entry = page.locator("#sidebarTasks")
        expect(entry).to_have_accessible_name("Aufgaben, 2 arbeiten · 1 wartet")
        assert entry.evaluate("el => el.scrollWidth <= el.clientWidth")
        expect(entry.locator(".sidebar-tasks-sign.spinner")).to_be_visible()
        if view[0] >= 1100:
            # The next row of the same list as New chat.
            new_chat = page.locator("#newRunButton")
            above, below = new_chat.bounding_box(), entry.bounding_box()
            assert below["x"] == above["x"] and 0 <= below["y"] - above["y"] - above["height"] <= 4
            for style in ("color", "fontSize", "fontWeight", "lineHeight", "minHeight"):
                same = [part.evaluate("(el, style) => getComputedStyle(el)[style]", style) for part in (new_chat, entry)]
                assert same[0] == same[1], (style, same)
            words = [part.evaluate("el => el.getBoundingClientRect().x") for part in (new_chat.locator("span"), entry.locator("span").first)]
            assert words[0] == words[1], words
        expect(row(page, "Vier Tage Lissabon").get_by_role("img", name="Arbeitet")).to_have_class(re.compile("spinner"))
        time, mark = (row(page, "Vier Tage Lissabon").locator(part).bounding_box() for part in (".chat-state", ".chat-sign"))
        assert time["x"] + time["width"] <= mark["x"], "the time keeps clear of the sign beside it"
        heights = {box["height"] for box in (part.bounding_box() for part in page.locator("#bookmarksContainer .bookmark:visible").all())}
        assert len(heights) == 1, ("a state changes no height", heights)
        shot(page, f"aufgaben-leiste-{suffix(view)}")
        page.locator("#sidebarTasks").click()
        page.wait_for_url("**/app/tasks")
        listed = page.locator("#tasksPage")
        expect(listed.get_by_role("heading")).to_have_text(["Aufgaben", "Braucht dich", "Arbeitet", "Wartet", "Fertig"])
        expect(listed.locator('[data-state="running"] .tasks-words').last).to_have_text(re.compile("auswertung.js"))
        expect(listed.locator('[data-state="failed"] .tasks-words')).to_contain_text("aufgebraucht")
        expect(listed.locator("#tasksPageLeft")).to_have_text(re.compile(r"Claude\s39.%\sübrig · ChatGPT\s39.%\sübrig"))
        assert page.evaluate("() => document.documentElement.scrollWidth <= document.documentElement.clientWidth"), "nothing stands out at the side"
        toggle = page.locator("#toggleSidebarButton")
        assert toggle.get_attribute("data-news") == "you"
        assert toggle.evaluate("el => getComputedStyle(el, '::after').content") == "none"
        shot(page, f"aufgaben-{suffix(view)}")
        listed.get_by_role("button", name=re.compile("Bewerbung kürzen")).first.click()
        page.wait_for_url(re.compile(r"/app(#chat=.+)?$"))
        expect(listed).to_be_hidden()
    finally:
        context.close()


def test_a_task_moves_on_as_the_computer_says_so_and_opening_it_is_told(browser, phase4_server):
    limit = {"code": "limit_reached", "error": "x", "resets_at": _iso(hours=1)}
    computer = Computer(device(), chats=saved_rows(), turns={
        f"{1:032x}": [turn(0xa1, "Prüfe den Mietvertrag", "", "claude", failure=limit)],
        f"{2:032x}": [turn(0xa2, "Bau mir eine App", "Die App ist fertig.", "claude")]})
    context, page = tasks_app(browser, phase4_server, computer=computer)
    try:
        expect(row(page, "Vier Tage Lissabon").locator(".chat-state")).to_be_visible()
        before = groups(page)
        page.evaluate("t => window.__tasks({ tasks: [t] })", task(2, "App für meine Ausgaben", "done", gist="Die App ist fertig.", turn=f"{0xa2:032x}"))
        expect(row(page, "App für meine Ausgaben")).to_have_attribute("data-task", "done")
        expect(row(page, "App für meine Ausgaben").locator(".chat-sign:not(.spinner) > svg")).to_be_visible()
        assert groups(page) == before, "the end of an answer moves nothing"
        # One that another device began has no row here yet.
        page.evaluate("t => window.__tasks({ tasks: [t] })", task(9, "Am Handy begonnen"))
        expect(row(page, "Am Handy begonnen").locator(".chat-state")).to_be_visible()
        row(page, "App für meine Ausgaben").click()
        expect(row(page, "App für meine Ausgaben").locator(".chat-sign")).to_be_hidden()
        assert ("POST", f"/connect/d/{MAC}/chats/{2:032x}/seen") in computer.calls
        # What failed waits until its card was looked at, and only that one.
        page.evaluate("t => window.__tasks({ tasks: [t] })", task(1, "Mietvertrag prüfen", "failed", code="limit_reached", turn=f"{0xb1:032x}"))
        row(page, "Mietvertrag prüfen").click()
        expect(page.get_by_text(re.compile("Claude-Abo ist aufgebraucht")).first).to_be_visible()
        expect(row(page, "Mietvertrag prüfen").locator(".chat-state")).to_have_text("Limit erreicht")  # an answer this page does not show yet
        page.evaluate("t => window.__tasks({ tasks: [t] })", task(1, "Mietvertrag prüfen", "failed", code="limit_reached", turn=f"{0xa1:032x}"))
        expect(row(page, "Mietvertrag prüfen").locator(".chat-state")).to_have_text("")
        # A line that breaks is taken up again and begins with everything.
        page.evaluate("() => { window.__firstTasks = []; window.__tasksEnd(); }")
        page.wait_for_function("() => window.__streams === 2")
        expect(page.locator("#bookmarksContainer .chat-sign.spinner")).to_have_count(0)
    finally:
        context.close()


# Where every row stands, frame by frame, while `window.__until` says so.
WATCH = """() => {
  const seen = window.__seen = [];
  const list = document.getElementById('bookmarksContainer');
  const tick = () => {
    seen.push(Object.fromEntries([...list.querySelectorAll('.bookmark, .chat-list-heading')].filter(row => row.offsetParent)
      .map(row => [row.textContent.trim().slice(0, 14) + row.className.includes('heading'), Math.round(row.getBoundingClientRect().top * 10) / 10])));
    window.__watching = requestAnimationFrame(tick);
  };
  tick();
}"""


@pytest.mark.parametrize("view", [DESKTOP, PHONE], ids=suffix)
def test_a_chat_rises_once_when_its_message_is_sent_and_nothing_moves_when_the_answer_ends(browser, phase4_server, view):
    context, page = tasks_app(browser, phase4_server, view, tasks=[])
    title = "Steuerunterlagen sortieren"

    def moved():
        page.wait_for_timeout(700)
        frames = page.evaluate("() => { cancelAnimationFrame(window.__watching); return window.__seen; }")
        return {name: [frame[name] for frame in frames if name in frame] for name in frames[-1]}
    try:
        sidebar(page)
        page.mouse.move(view[0] - 5, 300)
        # The chats of the computer come after those of the account.
        expect(row(page, title)).to_be_visible()
        assert groups(page)["Heute"][-1] == title
        page.wait_for_timeout(500)
        page.evaluate(WATCH)
        page.evaluate("t => window.__tasks({ tasks: [t] })", task(4, title, provider="chatgpt", since=_iso()))
        tops = next(tops for name, tops in moved().items() if name.startswith(title[:14]))
        assert groups(page)["Heute"][0] == title
        assert tops[0] > tops[-1] and all(after <= before + .5 for before, after in zip(tops, tops[1:], strict=False)), ("one way", tops)
        assert len(set(tops)) > 5, ("it glides", tops)
        before = groups(page)
        page.evaluate(WATCH)
        page.evaluate("t => window.__tasks({ tasks: [t] })", task(4, title, "done", "chatgpt", gist="Alles sortiert."))
        expect(row(page, title).get_by_role("img", name="Fertig, noch nicht geöffnet")).to_be_visible()
        assert {name: tops for name, tops in moved().items() if len(set(tops)) > 1} == {}
        assert groups(page) == before
    finally:
        context.close()


def test_the_entry_shows_whether_something_works_or_only_waits(browser, phase4_server):
    context, page = tasks_app(browser, phase4_server, tasks=[task(1, "Mietvertrag prüfen")])
    sign, entry = page.locator("#sidebarTasks .sidebar-tasks-sign"), page.locator("#sidebarTasks")
    try:
        expect(sign).to_have_class(re.compile("spinner"))
        page.evaluate("t => window.__tasks({ tasks: [t] })", task(1, "Mietvertrag prüfen", waiting=True))
        expect(sign).to_have_class(re.compile("is-waiting"))
        expect(sign).not_to_have_class(re.compile("spinner"))
        expect(entry).to_have_accessible_name("Aufgaben, 1 braucht dich")
        dot, ink = sign.evaluate("el => [getComputedStyle(el).backgroundColor, getComputedStyle(el.parentElement).color]")
        assert dot == ink, "what waits for the person is ink, not a colour of the answers"
        expect(entry).to_have_text("Aufgaben")
        shot(page, "aufgaben-leiste-wartet")
        page.evaluate("tasks => window.__tasks({ tasks })", [task(2, "Entwurf"), task(3, "Korrektur", "queued")])
        expect(entry).to_have_accessible_name("Aufgaben, 1 braucht dich · 1 arbeitet · 1 wartet")
        expect(sign).to_have_class(re.compile("is-waiting"))
        page.evaluate("gone => window.__tasks({gone})", [f"{number:032x}" for number in (2, 3)])
        page.evaluate("t => window.__tasks({ tasks: [t] })", task(1, "Mietvertrag prüfen", "done", gist="Alles gut."))
        expect(entry).to_have_accessible_name("Aufgaben")
        expect(sign).to_be_hidden()
    finally:
        context.close()


def test_a_question_sent_here_stands_on_top_with_the_click(browser, phase4_server):
    context, page = tasks_app(browser, phase4_server, tasks=[])
    try:
        pick(page, OPUS)
        for number in range(3):
            page.evaluate("() => { delete window.__frame; }")
            ask(page, f"Aufgabe Nummer {number}")
            expect(row(page, f"Aufgabe Nummer {number}")).to_have_attribute("data-task", "running")
            page.locator("#newRunButton").click()
        assert groups(page)["Heute"][:3] == [f"Aufgabe Nummer {number}" for number in (2, 1, 0)], "more than two run at once"
        page.locator("#sidebarTasks").click()
        rows = page.locator('#tasksPage [data-state="running"]')
        expect(rows).to_have_count(3)
        rows.first.hover()
        rows.first.locator(".tasks-stop").click()
        expect(rows).to_have_count(2)
        page.go_back()
        expect(page.locator("#tasksPage")).to_be_hidden()
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, DARK, PHONE, PHONE_DARK], ids=suffix)
def test_cut_off_tasks_go_on_from_the_page(browser, phase4_server, view):
    """A lost session warns even before Continue all. A full plan stays out."""
    cut = {"code": "interrupted", "resumable": True}
    tasks = [task(1, "Mietvertrag prüfen", "failed", **cut), task(2, "App für meine Ausgaben", "failed", code="session_uncertain", resumable=True),
             task(3, "Vier Tage Lissabon", "failed", "chatgpt", code="limit_reached", resumable=True, resets_at=_iso(hours=1)), task(4, "Steuerunterlagen sortieren", "failed", "chatgpt", **cut)]
    computer = Computer(device(), chats=saved_rows(), saved=SAVED)
    context, page = tasks_app(browser, phase4_server, view, tasks, computer, path="/app/tasks")
    try:
        waiting = page.locator('#tasksPage [data-state="failed"]')
        expect(waiting).to_have_count(4)
        expect(waiting.locator(".tasks-go:visible")).to_have_count(3)
        warning = waiting.filter(has_text="App für meine Ausgaben").locator(".tasks-words")
        expect(warning).to_contain_text("Prüfe, was sich geändert hat")
        assert warning.evaluate("node => node.scrollHeight <= node.clientHeight && node.scrollWidth <= node.clientWidth")
        assert not any(path.endswith("/resume") for method, path in computer.calls)
        shot(page, f"aufgaben-weiter-{suffix(view)}")
        page.get_by_role("button", name="Mit „Mietvertrag prüfen“ weitermachen").click()
        expect(page.locator('#tasksPage [data-state="queued"]')).to_have_count(1)
        page.locator(".tasks-go-all").click()
        expect(page.locator('#tasksPage [data-state="queued"]')).to_have_count(3)
        expect(page.locator(".tasks-go-all")).to_be_hidden()
        page.wait_for_function("() => document.querySelectorAll('#tasksPage .tasks-go:not([hidden]):not(.tasks-go-all)').length === 0")
        asked = [path for method, path in computer.calls if path.endswith("/resume")]
        assert sorted(asked) == [f"/connect/d/{MAC}/agent/chats/{number:032x}/resume" for number in (1, 2, 4)]
    finally:
        context.close()


def test_the_page_opens_by_its_address(browser, phase4_server):
    context, page = tasks_app(browser, phase4_server, path="/app/tasks")
    try:
        expect(page.locator("#tasksPage .tasks-row")).to_have_count(5)
        expect(page.locator("#questionInput")).to_be_hidden()
        page.locator("#newRunButton").click()
        expect(page.locator("#questionInput")).to_be_visible()
        assert page.evaluate("() => location.pathname") == "/app"
    finally:
        context.close()


@pytest.mark.parametrize("missing, words", [(None, "Was Claude und ChatGPT auf deinem Computer erledigen"), ("chatgpt", "Was Claude auf deinem Computer erledigt"), ("claude", "Was ChatGPT auf deinem Computer erledigt")])
def test_an_empty_page_names_only_the_plans_that_are_connected(browser, phase4_server, missing, words):
    computer = device()
    computer["providers"].pop(missing, None)
    context, page = tasks_app(browser, phase4_server, tasks=[], computer=Computer(computer, saved=SAVED), path="/app/tasks")
    try:
        expect(page.locator("#tasksPageEmpty")).to_contain_text(words)
    finally:
        context.close()


def test_an_account_without_a_computer_sees_none_of_it(browser, phase4_server):
    context, page = open_app(browser, phase4_server, Computer(chats=CHATS, saved=SAVED))
    try:
        expect(page.locator("#sidebarTasks")).to_be_hidden()
        found = groups(page)
        assert found
        expect(page.locator("#bookmarksContainer").locator(".chat-sign:visible, .chat-plan:visible")).to_have_count(0)
    finally:
        context.close()


# Ten tasks at work that never stop saying so, and what a click costs meanwhile.
SPEED = r"""
async () => {
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
  // Up to the frame that shows it: its layout is done when the next one begins.
  const until = async done => { const from = performance.now(); do await frame(); while (!done()); return performance.now() - from; };
  // The middle one: a single pause of a busy machine says nothing about the page.
  const usual = times => times.sort((a, b) => a - b)[Math.floor(times.length / 2)];
  const id = number => number.toString(16).padStart(32, '0');
  let said = 0;
  const talk = setInterval(() => {
    said += 1;
    window.__tasks({ steps: [{ id: id(said % 10 + 1), step: { kind: 'progress', text: `Schritt ${said}` } }] });
  }, 40);
  const page = document.getElementById('tasksPage');
  const words = number => page.querySelector(`[data-task-id$="${id(number)}"] .tasks-words`)?.textContent;
  const state = number => page.querySelector(`[data-task-id$="${id(number)}"]`)?.dataset.state;
  const times = { open: [], back: [], change: [], chat: [] };
  for (let round = 0; round < 12; round += 1) {
    let shown = until(() => !page.hidden && page.querySelectorAll('.tasks-row').length >= 10);
    document.getElementById('sidebarTasks').click();
    times.open.push(await shown);
    const failed = { ...window.__firstTasks[9], state: 'failed', code: 'limit_reached' };
    shown = until(() => state(10) === 'failed');
    window.__tasks({ tasks: [failed] });
    times.change.push(await shown);
    window.__tasks({ tasks: [window.__firstTasks[9]] });
    await until(() => state(10) === 'running');
    const chat = round % 2 ? 1 : 2;
    const title = window.__firstTasks[chat - 1].title;
    shown = until(() => page.hidden && document.querySelector('#bookmarksContainer .bookmark.is-active')?.textContent.includes(title));
    [...document.querySelectorAll('#bookmarksContainer .bookmark')].find(row => row.textContent.includes(title)).click();
    times.chat.push(await shown);
    await new Promise(resolve => setTimeout(resolve, 120));
  }
  clearInterval(talk);
  return Object.fromEntries(Object.entries(times).filter(([, all]) => all.length).map(([name, all]) => [name, Math.round(usual(all))]));
}
"""


def test_ten_tasks_at_work_leave_the_page_quick(browser, phase4_server):
    tasks = [task(number, f"Große Aufgabe {number:02d}") for number in range(1, 11)]
    chats = [chat_row(number, f"Große Aufgabe {number:02d}" if number < 11 else f"Alter Chat {number}", provider="claude", timestamp=_iso(days=-number // 9)) for number in range(1, 201)]
    context, page = tasks_app(browser, phase4_server, tasks=tasks, computer=Computer(device(), chats=chats, saved=SAVED))
    try:
        expect(page.locator("#bookmarksContainer .chat-sign.spinner")).to_have_count(10)
        took = page.evaluate(SPEED)
        print("usually in ms:", took)
        assert took["open"] <= 50 and took["change"] <= 250 and took["chat"] <= 100, took
    finally:
        context.close()
