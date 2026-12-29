"""Time on hover belongs to the message, even after the steps have folded."""
from playwright.sync_api import expect
from test_agent_told_run_frontend import _run, _start, _snapshot, phase4_server  # noqa: F401
from test_projects_frontend import into, overview, scene


def test_hover_in_a_live_chat_and_its_saved_steps(browser, phase4_server):
    context, page = _start(browser, phase4_server, 1440, False)
    try:
        note = "Ich prüfe gerade die letzten Änderungen."
        answer = "Die Prüfung ist abgeschlossen."
        activity = page.locator("#agentAnswerActivity")
        time = page.locator(".global-tooltip.is-answer-time.visible")

        def check(body, words, at):
            expect(body).to_have_text(words)
            expect(body).to_have_attribute("data-answer-time", at)
            assert page.evaluate("matchMedia('(hover: hover) and (pointer: fine)').matches")
            page.wait_for_function("""() => document.getElementById('agentAnswerActivity')
                .getAnimations({subtree:true}).every(a => a instanceof CSSAnimation || a.playState !== 'running')""")
            body.hover()
            expect(time).to_have_text(page.evaluate("at => App.format.time(at)", at))
            assert time.bounding_box()["x"] >= body.bounding_box()["x"] + body.bounding_box()["width"]
            expect(body).to_have_text(words)
            page.mouse.move(1, 1)
            expect(time).to_have_count(0)

        _run(page, "say", 0, note, "2026-09-20T10:00:24Z")
        _run(page, "step", 0, "vm_exec", "succeeded", {"command": "ls"})
        check(activity.locator(".agent-progress > .agent-progress-update"), note, "2026-09-20T10:00:24Z")
        _run(page, "end", answer)
        page.wait_for_function("() => App.runRegistry.visible()?.status === 'succeeded'")
        check(page.locator("#agentAnswerBody"), answer, "2026-09-20T10:01:13Z")
        activity.locator("details.agent-activity > summary").click()
        check(activity.locator(".agent-activity-update.is-said"), note, "2026-09-20T10:00:24Z")
        page.locator("#agentAnswerBody").hover()
        expect(time).to_be_visible()
        page.wait_for_timeout(250)
        _snapshot(page, "desktop-time")
    finally:
        context.close()


def test_chat_letters_leave_only_a_line_gap_before_the_next_step(browser, phase4_server):
    context, page = _start(browser, phase4_server, 1440, False, reduced=True)
    try:
        _run(page, "step", 0, "vm_exec", "succeeded", {"command": "ls"})
        _run(page, "letter", 1)
        _run(page, "reason", 2, "Checking agent coordination")
        _run(page, "step", 2, "vm_exec", "running", {"command": "git status"})
        letter = page.locator("#agentAnswerActivity .agent-progress > .agent-user-message.is-letter")
        expect(letter).to_be_visible()
        expect(letter).to_contain_text("Fehleranalyse")
        thought = page.locator("#agentAnswerActivity .agent-progress > .agent-progress-thought")
        expect(thought).to_contain_text("Checking agent coordination")
        line = letter.bounding_box()
        gap = thought.bounding_box()["y"] - (line["y"] + line["height"])
        assert 0 <= gap <= 12
        _snapshot(page, "letter-gap")
    finally:
        context.close()


def test_queued_message_reaches_its_chat_after_leaving(browser, phase4_server):
    context, page = _start(browser, phase4_server, 1440, False)
    try:
        page.set_default_timeout(6000)
        field = page.locator("#questionInput")
        field.fill("Bitte noch die zweite Datei prüfen.")
        assert page.evaluate("App.agentChat.steer({afterAnswer: true})")
        page.evaluate("""() => {
            const original = window.fetch;
            window.__followups = [];
            window.fetch = async (url, options) => {
                if (url !== '/agent') return original(url, options);
                __followups.push(JSON.parse(options.body));
                return Response.json({turn: {id: 'c'.repeat(32)}});
            };
        }""")
        page.locator("#newRunButton").click()
        field.fill("Entwurf in einem neuen Chat")
        _run(page, "end", "Die erste Datei ist geprüft.")
        page.wait_for_function("() => __followups.length === 1")
        page.wait_for_function("() => !App.connectOutbox.waiting('a'.repeat(32)).length")
        request, = page.evaluate("__followups")
        assert request["chat_id"] == "a" * 32
        assert request["question"] == "Bitte noch die zweite Datei prüfen."
        assert request["client_request_id"].startswith("queue-1-")
        expect(field).to_have_value("Entwurf in einem neuen Chat")
    finally:
        context.close()


def test_pasting_paragraphs_at_the_end_of_a_draft(browser, phase4_server):
    context, page = _start(browser, phase4_server, 1440, False)
    try:
        field = page.locator("#questionInput")
        field.fill("Start ")
        field.evaluate(r"""input => {
            const data = new DataTransfer();
            data.setData('text/plain', 'eins\r\n\r\nzwei\r\n\r\n\r\n');
            input.dispatchEvent(new ClipboardEvent('paste', {clipboardData: data, bubbles: true, cancelable: true}));
        }""")
        expect(field).to_have_value("Start eins\n\nzwei")
        page.evaluate("document.execCommand('undo')")
        expect(field).to_have_value("Start ")
    finally:
        context.close()


def test_project_notice_clears_the_docked_field(browser, phase4_server):
    context, page = scene(browser, phase4_server, "schmal-hell")
    try:
        overview(page)
        into(page, "roesterei-shop")
        page.wait_for_selector("body.is-project-laid .chat-input-container")
        page.evaluate("""() => { App.toast({message: 'Removed from history. Chats and tasks stay in Projects.',
            action: {label: 'Undo', onAction() {}}}); }""")
        notice = page.locator("#appToasts .toast.is-shown")
        expect(notice).to_be_visible()
        page.wait_for_timeout(550)
        box = notice.bounding_box()
        field = page.locator(".chat-input-container").bounding_box()
        assert box["y"] + box["height"] < field["y"]
        assert abs(box["x"] + box["width"] / 2 - field["x"] - field["width"] / 2) <= 1
        _snapshot(page, "project-notice")
    finally:
        context.close()
