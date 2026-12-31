"""Files returned by a subscription stay on the computer's own routes."""
import json
import os
from pathlib import Path

import pytest
from playwright.sync_api import expect

from test_connect_frontend import MAC, DESKTOP, OPUS, PHONE, PHONE_DARK, SOL, Computer, ask, device, frame, open_app, pick, shot, suffix, turn
from test_phase4_frontend import phase4_server, _json  # noqa: F401


@pytest.mark.parametrize("view", [DESKTOP, PHONE_DARK])
def test_work_continues_after_the_first_words_while_the_computer_draws(browser, phase4_server, view):
    computer = Computer(device())
    context, page = open_app(browser, phase4_server, computer, view)
    try:
        page.emulate_media(reduced_motion="no-preference")
        pick(page, SOL)
        ask(page, "Zeichne einen Pelikan auf einem Fahrrad als SVG.")
        body = page.evaluate("window.__asked[0].body")
        chat = body["chat_id"]
        row = page.locator("#agentAnswer .agent-answer-pending")
        expect(row).to_be_hidden()
        frame(page, "accepted", chat_id=chat, turn_id="d" * 32)
        frame(page, "delta", text="Ich zeichne den Pelikan als Vektorillustration.")
        expect(page.locator("#agentAnswerBody")).to_contain_text("Vektorillustration")
        expect(row).to_be_visible()
        expect(row).to_have_text("Schreibt weiter…")
        expect(row).to_have_css("opacity", "1")
        expect(row).to_be_in_viewport()
        expect(row).to_have_attribute("aria-hidden", "true")
        assert row.evaluate("""el => {
          const text = document.getElementById('agentAnswerBody').getBoundingClientRect();
          const box = el.getBoundingClientRect();
          return box.top >= text.bottom && Math.abs(box.left - text.left) < 2 && box.right <= innerWidth
            && el.getAnimations({subtree:true}).some(one => one.animationName === 'label-shine');
        }""")
        shot(page, f"zeichnung-{suffix(view)}")
        # Words that arrive are the sign of work; the line leaves without moving them.
        top = page.locator("#agentAnswerBody").bounding_box()["y"]
        frame(page, "delta", text=" Das Fahrrad wird mintgrün.")
        expect(page.locator("#agentAnswerBody")).to_contain_text("mintgrün")
        expect(row).to_be_hidden()
        expect(row).to_be_visible()
        assert page.locator("#agentAnswerBody").bounding_box()["y"] == top
        page.emulate_media(reduced_motion="reduce")
        expect(row).to_be_visible()
        assert row.evaluate("el => el.getAnimations({subtree:true}).length") == 0
        page.emulate_media(reduced_motion="no-preference", forced_colors="none")
        # A step follows: the sentence becomes a note, and whoever reads it sees nothing of that.
        place = """selector => { const el = document.querySelector(selector), box = el.getBoundingClientRect(), look = getComputedStyle(el);
          return [box.left, box.top, box.height, look.fontSize, look.lineHeight, look.color, look.opacity]; }"""
        read = page.evaluate(place, "#agentAnswerBody > p")
        frame(page, "activity", version=1, step_id="completion:0", kind="status", id="completion:0/retract",
              status="working", clear_response=True)
        frame(page, "activity", version=1, step_id="completion:0", kind="progress", id="completion:0/note",
              text="Ich zeichne den Pelikan als Vektorillustration. Das Fahrrad wird mintgrün.")
        page.wait_for_selector("#agentAnswerActivity .agent-progress-update")
        assert page.evaluate(place, "#agentAnswerActivity .agent-progress-update") == read
        # The file is named while it is being written, with what stands of it so far.
        said = page.locator("#agentAnswerActivity .agent-current-status")
        for lines in (0, 40):
            frame(page, "activity", version=1, step_id="completion:0", kind="status", id="completion:0/drafting-1",
                  status="working", tool="vm_write_file", path="pelikan.svg", clear_response=False, **({"lines": lines} if lines else {}))
            expect(said).to_have_text("Schreibt „pelikan.svg“" + ("\u00a0· 40 Zeilen" if lines else "…"))
        expect(page.locator("#agentAnswerActivity .agent-progress-update")).to_contain_text("mintgrün")
        tool = dict(version=1, step_id="completion:0:draw", kind="tool", id="completion:0:draw/tool",
                    name="vm_write_file", path="pelikan.svg")
        frame(page, "activity", **tool, status="running")
        expect(row).to_be_hidden()
        expect(page.locator("#agentAnswerActivity .agent-current-status")).to_contain_text("pelikan.svg")
        frame(page, "activity", **tool, status="succeeded")
        frame(page, "delta", text="Hier ist")
        expect(row).to_be_visible()
        answer = turn(1, body["question"], "Hier ist die Zeichnung.", id="d" * 32, client_request_id=body["client_request_id"])
        computer.turns[chat] = [answer]
        frame(page, "final", response=answer["consensus"], turn=answer, chat_id=chat, turn_id=answer["id"],
              bookmark_meta=computer.chats[0])
        page.evaluate("window.__end()")
        expect(page.locator("#agentAnswerBody")).to_contain_text("Hier ist die Zeichnung.")
        expect(row).to_be_hidden()
    finally:
        context.close()


def status_position(line, label):
    reading = line.evaluate("""el => {
      const field = document.querySelector('.input-section'), answer = document.querySelector('#agentAnswer');
      const start = field.getBoundingClientRect().top + parseFloat(getComputedStyle(field, '::before').top);
      return {
        gap: start - el.getBoundingClientRect().bottom,
        reserve: document.querySelector('.chat-scroll-reserve')?.getBoundingClientRect().height,
        padding: parseFloat(getComputedStyle(answer).paddingBottom),
        answerBottom: answer.getBoundingClientRect().bottom,
        fieldTop: field.getBoundingClientRect().top,
        visibleBottom: el.getBoundingClientRect().bottom,
        height: document.documentElement.scrollHeight,
        top: document.querySelector('#agentAnswerBody').getBoundingClientRect().top
      };
    }""")
    if folder := os.environ.get("AGENT_SCREENSHOTS"):
        Path(folder, f"{label}.json").write_text(json.dumps(reading), encoding="utf-8")
    return reading


@pytest.mark.parametrize("view", [DESKTOP, (853, 490, "dark"), PHONE_DARK, (320, 568, "light")], ids=lambda v: str(v[0]))
def test_pausing_below_a_long_answer_stays_clear_of_the_composer_fade(browser, phase4_server, view):
    context, page = open_app(browser, phase4_server, Computer(device()), view)
    try:
        page.emulate_media(reduced_motion="no-preference")
        pick(page, SOL)
        ask(page, "Welche Häuser stehen im Projektordner?")
        chat = page.evaluate("window.__asked[0].body.chat_id")
        frame(page, "accepted", chat_id=chat, turn_id="d" * 32)
        paragraph = "Ich prüfe die Beschreibungen und vergleiche die Adressen mit den Unterlagen im Projektordner."
        frame(page, "delta", text="\n\n".join(f"{i}. {paragraph}" for i in range(1, 21)) + "\n\nGefunden.")
        expect(page.locator("#agentAnswerBody")).to_contain_text(paragraph)
        page.evaluate("window.scrollTo(0, document.documentElement.scrollHeight)")
        row = page.locator("#agentAnswer .agent-answer-pending")
        expect(row).to_be_visible()
        expect(row).to_have_css("opacity", "1")
        page.wait_for_function("() => !document.body.classList.contains('chat-scroll-following')")
        page.evaluate("window.scrollTo(0, document.documentElement.scrollHeight)")
        label = f"pause-{view[0]}"
        line = row.locator(".agent-current-status")
        before = status_position(line, label)
        shot(page, f"pause-{view[0]}")
        assert before["gap"] >= 2, before
        # The next word fits on the same line. Hiding and showing the
        # status underneath must not scroll the answer or change its height.
        frame(page, "delta", text=" Ja.")
        expect(row).to_be_hidden()
        expect(page.locator("#agentAnswerBody")).to_contain_text("Ja.")
        during = status_position(line, f"{label}-during")
        expect(row).to_be_visible()
        after = status_position(line, f"{label}-after")
        assert after["gap"] >= 2, after
        for reading in (during, after):
            assert reading["height"] == before["height"]
            assert reading["top"] == pytest.approx(before["top"], abs=1)
    finally:
        context.close()


@pytest.mark.parametrize("behind", [False, True], ids=("step", "background"))
@pytest.mark.parametrize("view", [(1440, 850, "dark"), (853, 490, "dark"), PHONE_DARK], ids=lambda v: str(v[0]))
def test_folder_search_after_a_file_and_an_interim_answer_clears_the_fade(browser, phase4_server, view, behind):
    context, page = open_app(browser, phase4_server, Computer(device()), view, language="en")
    try:
        page.emulate_media(reduced_motion="no-preference")
        pick(page, OPUS)
        ask(page, "Welche Häuser stehen im Projektordner?")
        chat = page.evaluate("window.__asked[0].body.chat_id")
        frame(page, "accepted", chat_id=chat, turn_id="d" * 32)

        def event(step, kind, **data):
            frame(page, "activity", version=1, step_id=step, kind=kind, id=f"{step}/{'note' if kind == 'progress' else kind}", **data)

        page.wait_for_function("""() => !document.body.matches('.is-hero, .composer-gliding, .composer-animating')
            && (!App.composer.isNarrow() || App.composer.isCollapsed())""")
        event("intro", "progress", text="Ich prüfe die Beschreibungen und vergleiche die Adressen mit den Unterlagen.\n\n" * 12)
        event("read", "tool", name="vm_read_file", status="succeeded", path="Orte.txt")
        summary = "In der Liste finde ich dazu keinen Eintrag. Ich schaue noch in den übrigen Dateien nach."
        if not behind:
            event("summary", "progress", text=summary)
        purpose = "Search the project folder for mentions of villas"
        event("search", "tool", name="vm_exec", status="running", purpose=purpose, command="find . -name '*.txt'", behind=behind)
        if behind:
            # A command may continue while the agent is already answering.
            # Its title then appears under the text during a pause.
            frame(page, "delta", text=summary)
            expect(page.locator("#agentAnswerBody")).to_contain_text(summary)
            status = page.locator("#agentAnswer .agent-answer-pending .agent-current-status")
        else:
            status = page.locator("#agentAnswerActivity .agent-progress .agent-current-status")
            expect(page.locator("#agentAnswerActivity .agent-progress-update").last).to_contain_text(summary)
        expect(status).to_be_visible()
        expect(status).to_contain_text(purpose)
        page.wait_for_function("() => Math.abs(document.documentElement.scrollHeight - scrollY - innerHeight) <= 1", timeout=5000)
        label = f"{'hintergrund' if behind else 'suche'}-{view[0]}"
        shot(page, label)
        reading = status_position(status, label)
        assert reading["gap"] >= 2, reading
        if view == PHONE_DARK:
            for width, height in ((view[1], view[0]), view[:2]):
                page.set_viewport_size({"width": width, "height": height})
                page.wait_for_function("""() => Math.abs(document.documentElement.scrollHeight - scrollY - innerHeight) <= 1
                    && document.body.classList.contains('chat-scroll-attached')""", timeout=5000)
                rotated = f"{label}-rotated-{width}"
                shot(page, rotated)
                position = status_position(status, rotated)
                assert position["gap"] > 0, position
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, PHONE])
def test_chatgpt_files_in_the_answer_and_saved_chat(browser, phase4_server, view):
    computer = Computer(device())
    context, page = open_app(browser, phase4_server, computer, view)
    try:
        pick(page, SOL)
        ask(page, "Draw a circle and give me its data.")
        body = page.evaluate("window.__asked[0].body")
        chat = body["chat_id"]
        answer = turn(1, body["question"], "Here are both files.", client_request_id=body["client_request_id"])
        computer.turns[chat] = [answer]
        base = f"**/connect/d/{MAC}/files/{chat}"
        drawing = b'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 40"><circle cx="40" cy="20" r="15"/></svg>'
        csv = b"radius\n15\n"
        files = [{"id": char * 32, "name": name, "kind": "vm_file", "mime": mime, "status": "ready",
                  "turn_id": answer["id"], "size": len(data)}
                 for char, name, mime, data in [("a", "circle.svg", "image/svg+xml", drawing), ("b", "data.csv", "text/csv", csv)]]
        page.route(base, lambda route: _json(route, {"files": files}))
        if view == PHONE:
            # Even a chat with a cached empty list must retry a failed refresh.
            page.route(base, lambda route: route.abort(), times=1)
        page.route(base + "/" + files[0]["id"], lambda route: route.fulfill(body=drawing, content_type="application/octet-stream"))
        page.route(base + "/" + files[1]["id"], lambda route: route.fulfill(body=csv, content_type="text/csv"))
        frame(page, "accepted", chat_id=chat, turn_id=answer["id"])
        frame(page, "final", response=answer["consensus"], turn=answer, chat_id=chat, turn_id=answer["id"],
              bookmark_meta=computer.chats[0])
        page.evaluate("window.__end()")
        picture = page.locator("#agentAnswer .agent-vm-picture")
        expect(picture).to_be_visible()
        expect(picture.locator("img")).to_have_attribute("alt", "circle.svg")
        page.wait_for_function("() => document.querySelector('.agent-vm-picture img')?.naturalWidth > 0", timeout=5000)
        picture.locator(".agent-vm-picture-open").click()
        expect(page.locator("#attachmentViewerBody .attachment-viewer-image")).to_be_visible()
        page.keyboard.press("Escape")
        row = page.locator("#agentAnswer .agent-file-row")
        expect(row).to_contain_text("data.csv")
        with page.expect_download(timeout=5000) as download:
            row.locator(".agent-files-icon-btn").click()
        assert download.value.path().read_bytes() == csv
        page.reload()
        page.wait_for_function("() => App.connect?.fresh() === true")
        page.evaluate("id => window.openBookmark(id)", f"pc_{MAC}_{chat}")
        expect(picture).to_be_visible()
        page.wait_for_function("() => document.querySelector('.agent-vm-picture img')?.naturalWidth > 0", timeout=5000)
        expect(row).to_contain_text("data.csv")
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, PHONE])
def test_many_files_take_one_line_until_opened(browser, phase4_server, view):
    computer = Computer(device())
    context, page = open_app(browser, phase4_server, computer, view)
    try:
        pick(page, SOL)
        ask(page, "Gib mir die Tabellen einzeln.")
        body = page.evaluate("window.__asked[0].body")
        chat = body["chat_id"]
        answer = turn(1, body["question"], "Hier sind die Tabellen.", client_request_id=body["client_request_id"])
        computer.turns[chat] = [answer]
        base = f"**/connect/d/{MAC}/files/{chat}"
        files = [{"id": f"{i:032x}", "name": f"Tabelle-{i}.csv", "kind": "vm_file", "mime": "text/csv",
                  "status": "ready", "turn_id": answer["id"], "size": 4} for i in range(1, 21)]
        page.route(base, lambda route: _json(route, {"files": files}))
        page.route(base + "/*", lambda route: route.fulfill(body="1,2\n", content_type="text/csv"))
        frame(page, "accepted", chat_id=chat, turn_id=answer["id"])
        frame(page, "final", response=answer["consensus"], turn=answer, chat_id=chat, turn_id=answer["id"],
              bookmark_meta=computer.chats[0])
        page.evaluate("window.__end()")
        summary = page.locator("#agentAnswer .agent-files-list > summary")
        rows = page.locator("#agentAnswer .agent-file-row")
        expect(summary).to_have_text("Dateien (20)")
        expect(summary).to_be_in_viewport()
        expect(rows).to_have_count(0)
        shot(page, f"dateien-zu-{suffix(view)}")
        summary.press("Enter")
        expect(rows).to_have_count(20)
        expect(rows.last).to_contain_text("Tabelle-20.csv")
        with page.expect_download(timeout=5000) as download:
            rows.last.locator(".agent-files-icon-btn").click()
        assert download.value.suggested_filename == "Tabelle-20.csv"
        summary.click()
        expect(rows.first).to_be_hidden()
        summary.click()
        expect(rows).to_have_count(20)
        expect(rows.first).to_be_visible()
    finally:
        context.close()


@pytest.mark.parametrize("interrupted", [False, True])
def test_show_it_here_reuses_the_existing_picture_from_this_chat(browser, phase4_server, interrupted):
    chat = "a" * 32
    first = turn(1, "Zeichne den Pelikan.", "Hier ist die Datei.")
    second = turn(2, "Zeig sie mir hier.", "![Pelikan auf dem Fahrrad](Pelikan-auf-Radtour.svg)")
    computer = Computer(device(), turns={chat: [first, second]})
    context, page = open_app(browser, phase4_server, computer)
    try:
        base = f"**/connect/d/{MAC}/files/{chat}"
        drawing = b'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 40"><circle cx="40" cy="20" r="15"/></svg>'
        name = "Pelikan-auf-Radtour.svg"
        file = {"id": "c" * 32, "name": name, "kind": "vm_file", "mime": "image/svg+xml", "status": "ready",
                "turn_id": first["id"], "size": len(drawing), "origin": {"source": "vm", "path": name}}
        requests = []
        page.on("request", lambda request: requests.append(request.url))
        page.route(base, lambda route: _json(route, {"files": [file]}))
        def serve_picture(route):
            if interrupted and not restored:
                return route.abort()
            return route.fulfill(body=drawing, content_type="application/octet-stream")

        restored = False
        page.route(base + "/" + file["id"], serve_picture)
        page.evaluate("id => window.openBookmark(id)", f"pc_{MAC}_{chat}")
        expect(page.locator("#threadHistory .agent-vm-picture")).to_have_count(1)
        picture = page.locator("#agentAnswer .agent-vm-picture")
        expect(picture).to_have_count(1)
        picture.scroll_into_view_if_needed()
        if interrupted:
            expect(picture.locator(".agent-vm-picture-failed")).to_be_visible()
            computer.devices[0]["online"] = False
            page.evaluate("() => App.connect.load({ force: true })")
            expect(page.locator("#questionInput")).to_have_attribute("placeholder", "MacBook Pro ist nicht erreichbar.")
            computer.devices[0]["online"] = restored = True
        page.wait_for_function("() => document.querySelector('#agentAnswer .agent-vm-picture img')?.naturalWidth > 0", timeout=7000)
        expect(page.locator("#agentAnswer .blocked-remote-image")).to_be_hidden()
        assert not any(name in url for url in requests)
        # What follows a picture belongs to it: no more room than between any two parts of an answer.
        gap = page.evaluate("""() => {
          const bottom = [...document.querySelectorAll('#agentAnswer .agent-vm-picture-caption')].at(-1).getBoundingClientRect().bottom;
          const next = document.querySelector('#agentAnswer .plan-check-press') || document.querySelector('#agentAnswer .agent-copy-pill');
          return next.getBoundingClientRect().top - bottom;
        }""")
        shot(page, f"bild-abstand-{interrupted}")
        assert 0 <= gap <= 12, gap
        picture.locator(".agent-vm-picture-open").click()
        expect(page.locator("#attachmentViewerBody .attachment-viewer-image")).to_be_visible()
    finally:
        context.close()


def test_html_from_computer_runs_in_the_written_page_sandbox(browser, phase4_server):
    chat = "a" * 32
    answer = turn(1, "Make a page", "Here it is.")
    computer = Computer(device(), turns={chat: [answer]})
    context, page = open_app(browser, phase4_server, computer)
    try:
        base = f"**/connect/d/{MAC}/files/{chat}"
        source = b'\xef\xbb\xbf<button onclick="this.textContent=42">Run</button>'
        file = {"id": "c" * 32, "name": "example.html", "kind": "vm_file", "mime": "text/html", "status": "ready",
                "turn_id": answer["id"], "size": len(source)}
        page.route(base, lambda route: _json(route, {"files": [file]}))
        page.route(base + "/" + file["id"], lambda route: route.fulfill(body=source, content_type="application/octet-stream"))
        page.evaluate("id => window.openBookmark(id)", f"pc_{MAC}_{chat}")
        page.locator(".agent-page").scroll_into_view_if_needed(timeout=5000)
        expect(page.locator(".agent-page-frame")).to_have_attribute("sandbox", "allow-scripts allow-pointer-lock")
        expect(page.locator(".agent-page-frame")).to_have_attribute("src", "/agent/pages/written")
        button = page.frame_locator(".agent-page-frame").frame_locator("iframe").locator("button")
        button.click(timeout=5000)
        expect(button).to_have_text("42")
        expect(page.locator(".agent-page-stage")).to_have_class("agent-page-stage is-fitted")
        page.locator(".agent-page-open").click()
        expect(page.frame_locator(".attachment-viewer-frame").frame_locator("iframe").locator("button")).to_have_text("Run")
        with page.expect_download(timeout=5000) as download:
            page.locator("#attachmentViewerBody .attachment-viewer-action").click()
        assert download.value.path().read_bytes() == source
    finally:
        context.close()


def test_slow_list_after_follow_up_belongs_to_the_original_answer(browser, phase4_server):
    computer = Computer(device())
    context, page = open_app(browser, phase4_server, computer)
    try:
        pick(page, SOL)
        ask(page, "Make a CSV.")
        body = page.evaluate("window.__asked[0].body")
        chat = body["chat_id"]
        answer = turn(1, body["question"], "Done.", client_request_id=body["client_request_id"],
                      agent_activity=[{"id": "share", "kind": "tool", "status": "succeeded", "name": "vm_share_file"}])
        computer.turns[chat] = [answer]
        base = f"**/connect/d/{MAC}/files/{chat}"
        file = {"id": "a" * 32, "name": "late.csv", "kind": "vm_file", "mime": "text/csv", "status": "ready",
                "turn_id": answer["id"], "size": 5}
        held = []
        page.route(base, lambda route: held.append(route))
        frame(page, "accepted", chat_id=chat, turn_id=answer["id"])
        frame(page, "final", response=answer["consensus"], turn=answer, chat_id=chat, turn_id=answer["id"],
              bookmark_meta=computer.chats[0])
        page.evaluate("() => { __end(); window.__frame = null; }")
        page.wait_for_function("() => App.runRegistry.visible()?.status === 'succeeded'")
        ask(page, "Now explain it.")
        expect(page.locator("#threadHistory")).to_contain_text("Done.")
        assert len(held) == 1
        _json(held[0], {"files": [file]})
        expect(page.locator("#threadHistory .agent-file-row")).to_contain_text("late.csv")
        expect(page.locator("#agentAnswer .agent-file-row")).to_have_count(0)
    finally:
        context.close()


def test_the_clicked_file_stays_under_the_pointer_as_the_chat_narrows(browser, phase4_server):
    computer = Computer(device())
    context, page = open_app(browser, phase4_server, computer, DESKTOP)
    try:
        pick(page, OPUS)
        ask(page, "Schreib mir einen langen Reiseplan.")
        body = page.evaluate("window.__asked[0].body")
        chat = body["chat_id"]
        words = "\n\n".join("Die Route führt von München über Innsbruck nach Verona. " * 14 for _ in range(12))
        answer = turn(1, body["question"], words, client_request_id=body["client_request_id"])
        computer.turns[chat] = [answer]
        text = "# Reiseplan\n\n## Tag 1\n\nVerona".encode()
        file = {"id": "a" * 32, "name": "reiseplan.md", "kind": "vm_file", "mime": "text/markdown", "status": "ready",
                "turn_id": answer["id"], "size": len(text)}
        base = f"**/connect/d/{MAC}/files/{chat}"
        page.route(base, lambda route: _json(route, {"files": [file]}))
        page.route(base + "/" + file["id"], lambda route: route.fulfill(body=text, content_type="text/markdown"))
        frame(page, "accepted", chat_id=chat, turn_id=answer["id"])
        frame(page, "final", response=answer["consensus"], turn=answer, chat_id=chat, turn_id=answer["id"],
              bookmark_meta=computer.chats[0])
        page.evaluate("window.__end()")
        row = page.locator("#agentAnswer .agent-file-open")
        expect(row).to_be_visible()
        page.wait_for_timeout(1700)  # the answer is followed a moment longer (chat-scroll.js ATTACH_TAIL_MS)
        page.evaluate("window.scrollTo(0, document.documentElement.scrollHeight)")
        page.wait_for_timeout(250)
        page.wait_for_function("() => App.later.ready('reading-line')")
        before, height = row.bounding_box()["y"], page.evaluate("document.documentElement.scrollHeight")
        row.click()
        expect(row).to_have_attribute("aria-current", "true")
        heading = page.locator(".file-viewer-markdown h2")
        expect(heading).to_have_css("text-align", "left")
        page.wait_for_timeout(600)
        assert page.evaluate("document.documentElement.scrollHeight") > height + 300
        assert abs(row.bounding_box()["y"] - before) <= 2
        page.locator(".file-viewer-close").click()
        page.wait_for_timeout(600)
        assert abs(row.bounding_box()["y"] - before) <= 30
        expect(row).not_to_have_attribute("aria-current", "true")
    finally:
        context.close()
