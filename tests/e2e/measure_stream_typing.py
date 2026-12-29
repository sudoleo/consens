"""Opt-in measurement. Run this file alone via dev.ps1 check browser -TestPath."""
import json
import math
import time
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect
from test_agent_chat_frontend import _choose_mode, _pro_account
from test_chat_search_frontend import CHAT, ROWS
from test_phase4_frontend import _json, _real_firebase_page, phase4_server  # noqa: F401


DRAFT = "please compare these options. " * 200
KEYS = ("the next part of this draft is a question about the different options. " * 3)[:150]
SECTIONS = ["appSidebar", "bookmarksContainer", "commandPalette", "chatsPage", "threadHistory"]
OUTPUT = Path("test-results/stream-typing")


def _routes(page):
    # Firebase SDK and analytics are already local stubs in _real_firebase_page.
    page.route("**/*", lambda r: r.fallback() if r.request.url.startswith((
        "http://127.0.0.1:", "https://www.gstatic.com/firebasejs/9.22.0/firebase-app.js",
        "https://www.gstatic.com/firebasejs/9.22.0/firebase-auth.js", "https://cloud.umami.is/",
    )) else r.abort())
    # Failed lookups of connected services would otherwise retry during typing.
    page.route("**/agent/**", lambda r: _json(r, {}))
    page.route("**/agent/google/connections", lambda r: _json(r, {"connections": []}))
    page.route("**/agent/chats/*/actions", lambda r: _json(r, {"actions": [], "evidence": []}))
    page.route("**/agent/chats/*/files", lambda r: _json(r, {"files": []}))
    page.route("**/agent/budget", lambda r: _json(r, {"token_budget": {"limit": 250000, "remaining": 249000}}))
    page.route("**/prompts", lambda r: _json(r, {"prompts": []}))
    page.route("**/api/my/starter-questions", lambda r: _json(r, {"questions": []}))
    page.route("**/api/my/changes?*", lambda r: r.fulfill(
        content_type="text/event-stream", body="event: heartbeat\ndata: {}\n\n"))
    page.route("**/bookmarks/b_agent_*", lambda r: _json(r, {"bookmark": {
        "id": urlsplit(r.request.url).path.split("/")[-1], "execution_mode": "agent", "chat_id": CHAT,
        "query": "Compare these options", "responses": {"consensus": "Here is my comparison.\n\n"},
    }}))
    page.route("**/bookmarks/b_agent_*/conversation*", lambda r: _json(r, {
        "chat_id": CHAT, "has_more": False, "turns": [{
            "id": "b" * 32, "execution_mode": "agent", "status": "completed",
            "question": "Compare these options", "consensus": "Here is my comparison.\n\n",
        }],
    }))
    _pro_account()(page)
    page.route("**/bookmarks?*", lambda r: _json(r, {"bookmarks": ROWS, "next_cursor": None}))
    page.route("**/chats", lambda r: _json(r, {"chat": {"id": CHAT}}))
    page.route("**/agent", lambda r: r.abort())


RESPONSE = r"""({chat, stream}) => {
  const original = window.fetch, turn = 'b'.repeat(32);
  window.fetch = async (url, options) => {
    if (url !== '/agent') return original(url, options);
    const request = JSON.parse(options.body);
    return new Response(new ReadableStream({start(controller) {
      const emit = (kind, data) => controller.enqueue(new TextEncoder().encode(
        'event: ' + kind + '\ndata: ' + JSON.stringify(data) + '\n\n'));
      const response = 'Here is my comparison.\n\n';
      emit('accepted', {chat_id: chat, turn_id: turn});
      emit('delta', {text: response});
      if (stream) {
        const words = ['These ', 'two ', '**options** ', 'have ', 'different ', 'costs.\n\n'];
        window.sent = 0;
        window.feed = () => setInterval(() => emit('delta', {text: words[sent++ % words.length]}), 50);
      } else {
        emit('final', {chat_id: chat, turn_id: turn, response,
          turn: {id: turn, execution_mode: 'agent', status: 'completed', consensus: response},
          bookmark_meta: {id: request.bookmark_id, title: 'Options', query: request.question,
            mode: 'Agent', has_consensus: true}});
        controller.close();
      }
    }}), {headers: {'Content-Type': 'text/event-stream'}});
  };
}"""


def _prepare(page, stream):
    page.evaluate("async () => { await __switchE2EUser('account-a'); await window.loadBookmarks(); }")
    expect(page.locator("#bookmarksContainer .bookmark")).to_have_count(len(ROWS))
    _choose_mode(page, "agent")
    field = page.locator("#questionInput")
    field.focus()
    page.keyboard.press("ControlOrMeta+k")
    expect(page.locator("#commandPalette")).to_be_visible()
    page.keyboard.press("Escape")
    expect(page.locator("#commandPalette")).to_be_hidden()
    if not page.locator("#appSidebar").evaluate("s => s.classList.contains('collapsed')"):
        page.keyboard.press("ControlOrMeta+Shift+S")
    page.evaluate(RESPONSE, {"chat": CHAT, "stream": stream})
    field.fill("Compare these options")
    page.locator("#sendButton").click()
    expect(page.locator("#agentAnswerBody")).to_contain_text("Here is my comparison.")
    page.wait_for_function("s => App.runRegistry.visible()?.status === s", arg="running" if stream else "succeeded")
    page.locator("#attachFileInput").set_input_files([
        {"name": f"plan{i}.txt", "mimeType": "text/plain", "buffer": b"synthetic plan"} for i in range(2)
    ])
    expect(page.locator("#attachmentBar .attachment-chip")).to_have_count(2)
    field.fill(DRAFT)
    field.evaluate("e => e.setSelectionRange(e.value.length, e.value.length)")
    page.wait_for_timeout(1200)
    assert field.input_value() == DRAFT
    assert page.evaluate("() => App.streamReveal.active()")
    _check_state(page, stream)


START = """sections => {
  const field = document.getElementById('questionInput');
  const data = {inputs: 0, mutations: {}, longTasks: [], growth: []};
  const roots = sections.map(id => document.getElementById(id));
  const observers = roots.map(root => {
    const counts = data.mutations[root.id] = {};
    const observer = new MutationObserver(records => {
      for (const r of records) {
        const key = r.attributeName || r.type;
        counts[key] = (counts[key] || 0) + 1;
      }
    });
    observer.observe(root, {attributes:true, characterData:true, childList:true, subtree:true});
    return observer;
  });
  const tasks = new PerformanceObserver(list => {
    for (const entry of list.getEntries()) data.longTasks.push(entry.duration);
  });
  tasks.observe({type:'longtask'});
  field.addEventListener('input', () => data.inputs++);
  const length = () => document.getElementById('agentAnswerBody').textContent.length;
  data.growth.push(length());
  const sample = setInterval(() => data.growth.push(length()), 1000);
  const started = performance.now(), feed = window.feed?.();
  window.finish = () => {
    data.ms = performance.now() - started;
    clearInterval(feed);
    clearInterval(sample);
    data.growth.push(length());
    data.chunks = window.sent || 0;
    data.connected = roots.every(root => root.isConnected);
    tasks.disconnect();
    observers.forEach(o => o.disconnect());
    return data;
  };
}"""


def _paint_roots(session):
    # A Paint reports its root, not every descendant affected by a larger repaint.
    root = session.send("DOM.getDocument", {"depth": -1})["root"]
    ids = {key: set() for key in SECTIONS + ["questionInput", "agentAnswerBody"]}

    def visit(node, parents):
        attrs = node.get("attributes", [])
        key = dict(zip(attrs[::2], attrs[1::2])).get("id")
        if key in ids:
            parents = parents + [key]
        for parent in parents:
            ids[parent].add(node["backendNodeId"])
        for child in node.get("children", []):
            visit(child, parents)

    visit(root, [])
    assert all(ids.values())
    return ids


def _p95(samples):
    return round(sorted(samples)[math.ceil(len(samples) * 0.95) - 1], 3)


def _check_state(page, stream):
    assert page.evaluate("App.runRegistry.visible()?.status") == ("running" if stream else "succeeded")
    assert page.evaluate("""() => document.getElementById('appSidebar').getBoundingClientRect().right <= 0.5 &&
        !document.getElementById('commandPalette').open && document.getElementById('chatsPage').hidden &&
        document.getElementById('threadHistory').hidden""")
    assert page.evaluate("() => window.pendingAttachments.map(f => f.name).sort()") == [
        "plan0.txt", "plan1.txt"]
    expect(page.locator("#attachmentBar .attachment-chip")).to_have_count(2)
    expect(page.locator("#questionInput")).to_be_focused()
    expect(page.locator("#agentAnswerBody")).to_be_visible()


def _run(page, stream, index):
    _prepare(page, stream)
    session = page.context.new_cdp_session(page)
    nodes = _paint_roots(session)
    events, done = [], []
    session.on("Tracing.dataCollected", lambda msg: events.extend(
        e for e in msg["value"] if e["name"] in ("EventTiming", "Paint")))
    session.on("Tracing.tracingComplete", lambda msg: done.append(msg))
    session.send("Tracing.start", {"categories": "devtools.timeline,blink.user_timing"})
    failures = []
    page.on("response", lambda r: failures.append(urlsplit(r.url).path) if r.status >= 400 else None)
    page.evaluate(START, SECTIONS + ["agentAnswerBody"])
    start = time.monotonic()
    for i, key in enumerate(KEYS):
        # Vary the phase against both the 50 ms stream and the display refresh.
        offset = ((i * 37) % 79) / 1000
        time.sleep(max(0, start + i / 5 + offset - time.monotonic()))
        page.keyboard.press(key)
    # If the last keys arrive late, the 30 s mark may already have passed.
    # Chromium completes their EventTiming records only after a paint.
    page.evaluate("() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))")
    time.sleep(max(0, start + 30 - time.monotonic()))
    data = page.evaluate("finish()")
    session.send("Tracing.end")
    deadline = time.monotonic() + 15
    while not done and time.monotonic() < deadline:
        page.wait_for_timeout(50)
    assert done and not done[0].get("dataLossOccurred")
    (OUTPUT / f"{index}-trace.json").write_text(json.dumps(events))
    paints = [e["args"]["data"].get("nodeId") for e in events if e["name"] == "Paint"]
    # The PerformanceObserver API drops short events. Trace durations cover all keys.
    keys = [e["args"]["data"] for e in events if e["name"] == "EventTiming"
            and e["args"].get("data", {}).get("type") == "keydown"]
    assert len(keys) == len({k["interactionId"] for k in keys}) == len(KEYS)
    assert all(k["nodeId"] in nodes["questionInput"] and k["duration"] > 0 for k in keys)
    data.update(stream=stream, browser=page.context.browser.version, totalPaints=len(paints),
                paints={name: sum(p in ids for p in paints) for name, ids in nodes.items()},
                status=page.evaluate("App.runRegistry.visible()?.status"),
                httpErrors=failures, inputDelayP95=_p95([k["processingStart"] - k["timeStamp"] for k in keys]),
                durationP95=_p95([k["duration"] for k in keys]))
    (OUTPUT / f"{index}.json").write_text(json.dumps(data, indent=2))
    print(index, data, flush=True)
    assert page.locator("#questionInput").input_value() == DRAFT + KEYS
    _check_state(page, stream)
    assert data["connected"] and data["inputs"] == len(KEYS)
    assert (data["growth"][-1] > data["growth"][0]) == stream
    if stream:
        assert data["mutations"]["agentAnswerBody"]
        assert len(data["growth"]) >= 30
        assert all(b > a for a, b in zip(data["growth"], data["growth"][1:-1]))
    assert data["paints"]["questionInput"] > 0
    assert not failures


def test_stream_typing(browser, phase4_server):
    OUTPUT.mkdir(parents=True, exist_ok=True)
    for index, stream in enumerate((False, True, True, False)):
        context, page = _real_firebase_page(browser, phase4_server, before_goto=_routes)
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        try:
            _run(page, stream, index)
            assert not errors
        finally:
            context.close()
