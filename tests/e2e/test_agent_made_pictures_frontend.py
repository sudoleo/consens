"""Pictures the agent makes (create_image) in the built page: their place is
there from the call on, nothing around it moves, and from the finished picture
the next message begins. No model is called and nothing is paid."""
import io
import re

import pytest
from PIL import Image, ImageDraw
from playwright.sync_api import expect
from test_agent_chat_frontend import CATALOG, _choose_mode
from test_connect_frontend import (  # noqa: F401 - pytest finds the server here
    DARK, DESKTOP, OPUS, PHONE, PHONE_DARK, Computer, _iso, _json, device, frame, open_app, phase4_server, pick, shot, suffix, turn)
from test_phase4_frontend import _real_firebase_page

CHAT, TURN, FILE = "a" * 32, "b" * 32, "c" * 32
WIDE, SMALL = (1440, 900, "light"), (320, 568, "light")
STEP = {"version": 1, "step_id": "s1", "id": "s1/tool", "kind": "tool", "name": "create_image", "picture": "i1", "width": 1376, "height": 768}
SPOKEN = "Das Boot liegt ruhig im Abendlicht, im Hintergrund stehen Berge."
VIEWS = pytest.mark.parametrize("view", [WIDE, DARK, PHONE, PHONE_DARK, SMALL], ids=lambda view: f"{view[0]}-{view[2]}")


def boat():
    """Something to look at in the screenshots."""
    image = Image.new("RGB", (1376, 768))
    draw = ImageDraw.Draw(image)
    for y in range(768):
        share = y / 768
        draw.line([(0, y), (1376, y)], fill=(int(240 - 150 * share), int(170 - 70 * share), int(120 + 50 * share)))
    draw.polygon([(0, 430), (330, 220), (610, 430), (890, 260), (1376, 430)], fill=(74, 82, 110))
    draw.rectangle([0, 430, 1376, 768], fill=(58, 92, 120))
    draw.polygon([(520, 540), (860, 540), (800, 610), (580, 610)], fill=(120, 60, 40))
    draw.polygon([(690, 300), (690, 525), (830, 525)], fill=(245, 240, 228))
    buffer = io.BytesIO()
    image.save(buffer, "JPEG", quality=90)
    return buffer.getvalue()


def made(**more):
    return {"id": FILE, "name": "Ein Boot im Abendlicht.jpg", "title": "", "mime": "image/jpeg", "size": 240_000, "status": "ready", "kind": "made_image",
            "turn_id": TURN, "created_at": _iso(), "expires_at": "2099-10-29T10:00:00Z",
            "origin": {"source": "made", "ref": "i1", "caption": "Ein Boot im Abendlicht"}, **more}


STREAM = """data => {
  const fetch = window.fetch;
  window.fetch = (url, options) => {
    if (String(url) !== '/agent') return fetch(url, options);
    const request = JSON.parse(options.body);
    return Promise.resolve(new Response(new ReadableStream({start(controller) {
      const push = window.__push = (type, event) => controller.enqueue(new TextEncoder().encode(`event: ${type}\\ndata: ${JSON.stringify(event)}\\n\\n`));
      window.__finish = (text, activity) => {
        push('final', {chat_id: data.chat, turn_id: data.turn, response: text,
          turn: {id: data.turn, execution_mode: 'agent', status: 'completed', consensus: text, agent_activity: activity, agent_settings: {policy: {delegation: true}}},
          bookmark_meta: {id: request.bookmark_id, title: 'Ein Boot', query: 'Ein Boot', mode: 'Agent', has_consensus: true}});
        controller.close();
      };
      push('accepted', {chat_id: data.chat, turn_id: data.turn});
    }}), {headers: {'Content-Type': 'text/event-stream'}}));
  };
}"""


@pytest.fixture
def chat(browser, phase4_server):  # noqa: F811
    """A chat with a consens model whose answer the test plays."""
    contexts = []

    def opened(view):
        context, page = _real_firebase_page(browser, phase4_server)
        contexts.append(context)
        files, errors = [], []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.set_viewport_size({"width": view[0], "height": view[1]})
        page.route("**/user_status", lambda r: _json(r, {"tier": "free", "is_pro": False, "agent_access": True}))
        page.route("**/agent/models", lambda r: _json(r, CATALOG))
        page.route("**/chats", lambda r: _json(r, {"chat": {"id": CHAT, "execution_mode": "agent"}}))
        page.route(f"**/agent/chats/{CHAT}/turns/{TURN}/agents", lambda r: _json(r, {"agents": [], "status": "running"}))
        page.route(f"**/agent/chats/{CHAT}/files", lambda r: _json(r, {"files": files}))
        page.route(f"**/agent/chats/{CHAT}/files/*", lambda r: r.fulfill(status=200, content_type="image/jpeg", body=boat()))
        page.evaluate("async () => { await window.__switchE2EUser('account-a'); }")
        _choose_mode(page, "agent")
        dark = view[2] == "dark"
        page.evaluate("dark => { for (const node of [document.documentElement, document.body]) node.classList.toggle('dark-mode', dark); }", dark)
        page.evaluate(STREAM, {"chat": CHAT, "turn": TURN})
        page.locator("#questionInput").fill("Mal mir ein Boot im Abendlicht")
        page.locator("#sendButton").click()
        page.wait_for_function("() => typeof window.__push === 'function'")
        page.files, page.errors = files, errors
        return page

    yield opened
    for context in contexts:
        context.close()


def push(page, kind, /, **data):
    page.evaluate("([kind, data]) => window.__push(kind, data)", [kind, data])


PLACES = """() => { const at = node => { const r = node.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(Math.round); };
  return { field: at(document.querySelector('.agent-made-pictures .agent-vm-picture-open')), text: at(document.querySelector('#agentAnswerBody')).slice(0, 2) }; }"""


@VIEWS
def test_the_place_is_there_before_the_picture_and_nothing_moves(chat, view):
    page = chat(view)
    push(page, "activity", **{**STEP, "status": "running", "width": None, "height": None})
    push(page, "activity", **STEP, status="running")
    figure = page.locator(".agent-made-pictures .agent-vm-picture")
    expect(figure).to_have_attribute("aria-busy", "true")
    # The mobile composer still folds after the scroll to the question.
    page.wait_for_function("""() => !document.body.classList.contains('chat-scroll-following')
        && document.fonts.status === 'loaded' && document.documentElement.scrollHeight - innerHeight - scrollY < 1""")
    page.wait_for_timeout(400)
    begun = page.evaluate(PLACES)["field"]
    push(page, "delta", text=SPOKEN)
    expect(page.locator("#agentAnswerBody")).to_contain_text("im Hintergrund stehen Berge")
    page.wait_for_timeout(500)
    before = page.evaluate(PLACES)
    assert before["field"] == begun, "the first words move nothing"
    assert abs(before["field"][2] / before["field"][3] - 1376 / 768) < 0.02, "the place has the picture's shape"
    assert before["field"][2] >= min(view[0] - 60, 480), "large enough to look at"
    shot(page, f"bild-entsteht-{view[0]}-{view[2]}")
    page.files.append(made())
    push(page, "activity", **STEP, status="succeeded")
    push(page, "resources", files=[made()])
    page.wait_for_function("() => { const img = document.querySelector('.agent-made-pictures img'); return img && img.complete && img.naturalWidth === 1376; }")
    page.wait_for_timeout(400)
    assert page.evaluate(PLACES) == before, "the picture takes its place and moves nothing"
    page.evaluate("([text, activity]) => window.__finish(text, activity)", [SPOKEN, [{**STEP, "status": "succeeded"}]])
    page.wait_for_function("() => !window.isRunActive()")
    page.wait_for_timeout(500)
    after = page.evaluate(PLACES)
    assert (after["field"][2:], after["text"][1] - after["field"][1]) == (before["field"][2:], before["text"][1] - before["field"][1])
    expect(page.locator(".agent-made-pictures .agent-vm-picture")).to_have_count(1)
    expect(page.locator(".agent-made-pictures figcaption")).to_contain_text("Made with AI")
    assert page.evaluate("() => document.documentElement.scrollWidth <= document.documentElement.clientWidth"), "nothing stands out at the side"
    shot(page, f"bild-fertig-{view[0]}-{view[2]}")
    assert page.errors == []


@pytest.mark.parametrize("view", [WIDE, PHONE], ids=suffix)
def test_a_picture_opens_large_and_goes_into_the_next_message(chat, view):
    page = chat(view)
    page.files.append(made())
    push(page, "activity", **STEP, status="succeeded")
    push(page, "delta", text=SPOKEN)
    page.evaluate("([text, activity]) => window.__finish(text, activity)", [SPOKEN, [{**STEP, "status": "succeeded"}]])
    picture = page.locator(".agent-made-pictures img")
    expect(picture).to_be_visible()
    page.wait_for_timeout(500)
    picture.click()
    expect(page.locator("#attachmentViewerBody .attachment-viewer-image")).to_be_visible()
    shot(page, f"bild-gross-{suffix(view)}")
    page.keyboard.press("Escape")
    expect(page.locator("#attachmentViewerBody .attachment-viewer-image")).to_be_hidden()
    page.locator(".agent-made-pictures").get_by_role("button", name="Change").click()
    page.wait_for_function("() => App.attachments.getFiles?.().length === 1 || document.querySelectorAll('#attachmentPreview img, .attachment-preview img, .attachment-chip').length > 0")
    expect(page.locator("#questionInput")).to_be_focused()
    shot(page, f"bild-aendern-{suffix(view)}")
    assert page.errors == []


@pytest.mark.parametrize("view", [WIDE, PHONE, SMALL], ids=suffix)
def test_a_picture_that_was_refused_leaves_a_calm_word_and_no_hole(chat, view):
    page = chat(view)
    push(page, "activity", **STEP, status="running")
    expect(page.locator(".agent-made-pictures .agent-vm-picture")).to_have_count(1)
    push(page, "activity", **STEP, status="failed", outcome="failed", code="refused")
    expect(page.locator(".agent-made-pictures .agent-vm-picture")).to_have_count(0)
    text = "Der Bildanbieter hat dieses Bild abgelehnt."
    push(page, "delta", text=text)
    page.evaluate("([text, activity]) => window.__finish(text, activity)", [text, [{**STEP, "status": "failed", "outcome": "failed", "code": "refused"}]])
    expect(page.locator("#agentAnswerBody")).to_contain_text(text)
    page.wait_for_timeout(500)
    shot(page, f"bild-abgelehnt-{suffix(view)}")
    assert page.errors == []


TOPS = """() => [document.querySelector('#threadAsk'), document.querySelector('#agentAnswerBody')].map(node => node && node.getClientRects().length ? Math.round(node.getBoundingClientRect().top) : null)"""


@VIEWS
def test_a_picture_that_is_not_made_after_all_moves_nothing_below_the_question(chat, view):
    page = chat(view)
    push(page, "delta", text=SPOKEN)
    page.evaluate("([text, activity]) => window.__finish(text, activity)", [SPOKEN, []])
    page.wait_for_function("() => !window.isRunActive()")
    page.locator("#questionInput").fill("Und jetzt eines bei Nacht")
    page.locator("#sendButton").click()
    page.wait_for_function("() => document.querySelector('#threadAsk')?.textContent.includes('bei Nacht') || document.querySelector('#threadPendingAsk')?.textContent.includes('bei Nacht')")
    push(page, "activity", **{**STEP, "width": 768, "height": 1376}, status="running")
    expect(page.locator(".agent-made-pictures .agent-vm-picture")).to_have_count(1)
    push(page, "delta", text="Ich male es.")
    page.wait_for_timeout(1200)
    before = page.evaluate(TOPS)
    trace = page.evaluate_handle("""() => { const seen = []; const node = document.querySelector('#threadAsk'); let on = true;
        const look = () => { seen.push(Math.round(node.getBoundingClientRect().top)); if (on) requestAnimationFrame(look); }; look(); return { end() { on = false; return [...new Set(seen)]; } }; }""")
    push(page, "activity", **STEP, status="failed", outcome="failed", code="refused")
    expect(page.locator(".agent-made-pictures .agent-vm-picture")).to_have_count(0)
    page.wait_for_timeout(500)
    tops = trace.evaluate("trace => trace.end()")
    assert max(tops) - min(tops) <= 1, (before, tops)
    push(page, "delta", text=" Der Bildanbieter hat dieses Bild abgelehnt.")
    page.evaluate("([text, activity]) => window.__finish(text, activity)", ["Ich male es. Der Bildanbieter hat dieses Bild abgelehnt.", [{**STEP, "status": "failed", "outcome": "failed", "code": "refused"}]])
    page.wait_for_timeout(700)
    assert abs(page.evaluate(TOPS)[0] - before[0]) <= 1
    shot(page, f"bild-abgelehnt-danach-{view[0]}-{view[2]}")
    assert page.errors == []


def test_a_ready_picture_before_text_keeps_its_status_close_and_releases_the_space_on_stop(chat):
    page = chat(SMALL)
    push(page, "activity", **STEP, status="running")
    page.files.append(made())
    push(page, "activity", **STEP, status="succeeded")
    push(page, "resources", files=[made()])
    expect(page.locator(".agent-made-pictures img")).to_be_visible()
    status = page.locator("#agentAnswer .agent-answer-pending.is-under-picture")
    expect(status).to_be_visible()
    expect(page.locator("#agentAnswerBody")).to_be_hidden()
    assert status.evaluate("""row => {
        const picture = document.querySelector('.agent-made-pictures').getBoundingClientRect();
        const gap = row.getBoundingClientRect().top - picture.bottom;
        return gap >= 0 && gap < 2 * parseFloat(getComputedStyle(row).lineHeight);
    }""")
    page.locator("#sendButton.is-cancel-action").click()
    page.wait_for_function("() => App.runRegistry.visible()?.status === 'canceled'")
    expect(status).to_be_hidden()
    # Scrolling back lets go of the space previously held under the reader.
    page.evaluate("window.scrollTo(0, 0)")
    page.wait_for_function("""() => document.querySelector('.chat-scroll-reserve').getBoundingClientRect().height <= 64""")
    assert page.errors == []


@pytest.mark.parametrize("view", [WIDE, PHONE, SMALL], ids=suffix)
def test_stopped_no_place_waits_for_a_picture(chat, view):
    page = chat(view)
    push(page, "activity", **STEP, status="running")
    expect(page.locator(".agent-made-pictures .agent-vm-picture")).to_have_count(1)
    # A press right after the send counts as its repeat, not as a stop (query-send.js).
    page.wait_for_function("() => Date.now() - App.runRegistry.visible().startedAt > 450")
    page.locator("#sendButton.is-cancel-action").click()
    page.wait_for_function("() => App.runRegistry.visible()?.status === 'canceled'")
    expect(page.locator(".agent-made-pictures .agent-vm-picture")).to_have_count(0)
    shot(page, f"bild-gestoppt-{suffix(view)}")
    assert page.errors == []


class Painting(Computer):
    """A computer that can have pictures made at consens."""

    def __init__(self, *devices, **more):
        super().__init__(*devices, **more)
        self.files = []

    def reach(self, route):
        rest = route.request.url.split("?")[0].split("/connect/d/")[1].split("/")[1:]
        if rest[0] == "files" and route.request.method == "GET":
            if len(rest) == 2:
                return _json(route, {"files": self.files})
            return route.fulfill(status=200, content_type="image/jpeg", body=boat())
        return super().reach(route)


@pytest.mark.parametrize("view", [DESKTOP, DARK, PHONE, SMALL], ids=lambda view: f"{view[0]}-{view[2]}")
def test_in_a_chat_with_the_own_plan_the_message_allows_it(browser, phase4_server, view):  # noqa: F811
    computer = Painting({**device(), "consens_helpers": True, "consens_images": True})
    context, page = open_app(browser, phase4_server, computer, view)
    name = f"{view[0]}-{view[2]}"
    try:
        field, menu = page.locator("#questionInput"), page.locator("#mentionMenu")
        pick(page, OPUS)
        field.click()
        page.keyboard.type("Mach ein @")
        group = menu.get_by_role("group", name="Modelle von consens")
        expect(group).to_contain_text("geht an consens und nutzt dein Tageskontingent.")
        expect(group.get_by_role("option").first).to_have_text("Bildgeht an einen Bildanbieter")
        assert menu.evaluate("node => node.scrollWidth <= node.clientWidth")
        assert group.locator(".mention-name").first.evaluate("node => node.scrollWidth <= node.clientWidth"), "the word to write is there whole"
        page.keyboard.type("bi")
        shot(page, f"abo-bild-nennen-{name}")
        page.keyboard.press("Enter")
        expect(field).to_have_value("Mach ein @Bild ")
        page.keyboard.type("von einem Boot im Abendlicht")
        page.locator("#sendButton").click()
        page.wait_for_function("() => Boolean(window.__frame)")
        assert page.evaluate("() => window.__asked.at(-1).body.consens_images") is True
        frame(page, "accepted", status="accepted", chat_id=computer.chats[0]["id"], turn_id=TURN)
        frame(page, "activity", **STEP, status="running")
        frame(page, "delta", text=SPOKEN)
        figure = page.locator(".agent-made-pictures .agent-vm-picture")
        expect(figure).to_have_attribute("aria-busy", "true")
        expect(page.locator("#agentAnswerBody")).to_contain_text("im Hintergrund")
        page.wait_for_timeout(500)
        before = page.evaluate(PLACES)
        computer.files.append(made())
        frame(page, "activity", **STEP, status="succeeded")
        page.wait_for_function("() => document.querySelector('.agent-made-pictures img')?.naturalWidth === 1376")
        page.wait_for_timeout(400)
        assert page.evaluate(PLACES) == before
        ended = turn(1, "Mach ein @Bild von einem Boot im Abendlicht", SPOKEN, "claude", id=TURN, made_images=1, agent_activity=[{**STEP, "status": "succeeded"}])
        frame(page, "final", chat_id=computer.chats[0]["id"], turn_id=TURN, turn=ended, response=SPOKEN, execution_mode="agent", bookmark_meta=computer.chats[0])
        page.evaluate("() => window.__end()")
        expect(page.locator(".agent-made-pictures figcaption")).to_contain_text("Mit KI erstellt")
        page.wait_for_timeout(500)
        shot(page, f"abo-bild-fertig-{name}")
        page.locator(".agent-made-pictures").get_by_role("button", name="Ändern").click()
        expect(field).to_have_value("@Bild [Bild 1] ")
        shot(page, f"abo-bild-aendern-{name}")
    finally:
        context.close()


def test_a_saved_answer_has_its_picture_on_every_device_and_says_when_it_is_gone(browser, phase4_server):  # noqa: F811
    saved = turn(1, "Mach ein @Bild von einem Boot", SPOKEN, "claude", id=TURN, made_images=1, agent_activity=[{**STEP, "status": "succeeded"}])
    row = {"id": CHAT, "title": "Ein Boot", "query": "Ein Boot", "title_source": "", "mode": "Agent", "pinned": False, "pinned_at": None,
           "timestamp": _iso(minutes=-3), "archived": False, "provider": "claude"}
    for files, count in (([made()], 1), ([], 0)):
        computer = Painting({**device(), "consens_images": True}, chats=[row], turns={CHAT: [saved]})
        computer.files = files
        context, page = open_app(browser, phase4_server, computer, PHONE if count else DESKTOP)
        try:
            page.locator("#bookmarksContainer").get_by_text("Ein Boot").first.evaluate("node => node.click()")
            expect(page.get_by_text("im Hintergrund stehen Berge").first).to_be_visible()
            expect(page.locator(".agent-made-pictures .agent-vm-picture img")).to_have_count(count)
        finally:
            context.close()

