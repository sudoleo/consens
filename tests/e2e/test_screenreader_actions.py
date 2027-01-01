"""Chromium's accessible roles, names, live-region writes and keyboard focus.
The Connect streams are fixtures. Actual speech still needs a screen reader."""
import re

from playwright.sync_api import expect

from test_connect_access import PLAIN, in_folder, start
from test_connect_frontend import MAC, MENU, OPUS, _iso, device, frame, phase4_server, pick, turn  # noqa: F401
from test_connect_helper_access import Shop
from test_connect_helpers_frontend import ONE, TWO, THREE, Team, begin, helper, told
from test_connect_tasks_frontend import task
from test_inbox_frontend import FLIGHT, HOUSE, TRAIN, inbox, row

WINDOW = (980, 780, "light")
TITLE = "Übersicht bauen"


def test_helper_question_and_result_by_keyboard(browser, phase4_server):
    shop = Shop()
    shop.hold = {**PLAIN, "at": _iso()}
    context, page, _ = start(browser, phase4_server, WINDOW, shop)
    try:
        in_folder(page)
        field = page.get_by_role("textbox", name="Deine Frage")
        field.fill("Bau mir eine Übersicht.")
        field.press("Enter")
        page.wait_for_function("() => Boolean(window.__frame)")
        sent = page.evaluate("window.__asked.at(-1).body")
        frame(page, "accepted", chat_id=sent["chat_id"], turn_id="t1", status="accepted")
        expect(page.get_by_role("heading", level=2, name="Deine Nachricht")).to_be_attached()
        team = [helper(ONE, "Daten lesen", "claude"), helper(TWO, "Summen prüfen", "chatgpt"), helper(THREE, TITLE, "claude")]
        told(page, team)
        log = page.get_by_role("log", name="Zwischenstände")
        expect(log).to_have_attribute("aria-live", "polite")
        expect(log).to_have_attribute("aria-relevant", "additions")
        bar = page.locator("#helperBar")
        expect(bar.get_by_role("button", name="3 Helfer arbeiten")).to_be_visible()
        toggle = bar.get_by_role("button", name="Helfer", exact=True)
        expect(toggle).to_have_attribute("aria-expanded", "false")
        status = page.locator("#helperQuestionStatus")
        expect(status).to_have_role("status")
        expect(status).to_have_attribute("aria-live", "polite")
        status.evaluate("""node => {
          window.questionWrites = [];
          new MutationObserver(records => records.forEach(record => {
            for (const added of record.addedNodes) window.questionWrites.push(added.textContent);
          })).observe(node, {childList:true});
        }""")
        field.focus()
        team[2]["waiting"] = True
        told(page, team)
        expect(status).to_have_text(f"{TITLE} hat eine Frage")
        for i in range(5):
            team[0]["step"] = {"kind": "tool", "name": "vm_write_file", "path": f"teil{i}.txt", "status": "running"}
            told(page, team)
        expect(bar.locator(".helper-words").first).to_contain_text("teil4.txt")
        expect(field).to_be_focused()
        expect(bar.get_by_role("button", name="Ein Helfer wartet auf dich")).to_be_visible()
        toggle.press("Enter")
        question = bar.get_by_role("button", name=f"{TITLE} Wartet auf dich", exact=True)
        expect(question).to_be_focused()
        expect(bar.locator(".helper-rows")).to_have_attribute("aria-live", "off")
        expect(bar.locator(".helper-time[aria-hidden=true]")).to_have_count(4)
        assert page.evaluate("window.questionWrites") == [f"{TITLE} hat eine Frage"]
        page.keyboard.press("Enter")
        dialog = page.get_by_role("dialog", name=TITLE)
        body = dialog.get_by_role("region", name=TITLE)
        expect(body).to_be_focused()
        expect(dialog.get_by_role("heading", name=PLAIN["request"])).to_be_visible()
        answer = dialog.get_by_role("button", name="Nur auf Wunsch")
        expect(answer).to_be_enabled()
        answer.press("Enter")
        expect(dialog.get_by_role("heading", name=PLAIN["request"])).to_have_count(0)
        expect(body).to_be_focused()
        assert [(d["action"], d["choice"]) for d in shop.decisions] == [("choose", 2)]
        team[2]["waiting"] = False
        told(page, team)
        page.keyboard.press("Escape")
        expect(dialog).to_be_hidden()
        expect(status).to_be_empty()
        expect(bar.get_by_role("button", name=re.compile(TITLE))).to_be_focused()
        for text in ["Die ", "Übersicht ", "ist fertig."]:
            frame(page, "delta", text=text)
        result = page.locator("#agentAnswerBody")
        expect(result).to_have_text("Die Übersicht ist fertig.")
        assert not result.evaluate("el => !!el.closest('[aria-live], [role=log], [role=status]')")
        expect(page.locator("#answerStatus")).to_be_empty()
        saved = turn(0xd9, sent["question"], "Die Übersicht ist fertig.", "claude", client_request_id=sent["client_request_id"])
        frame(page, "final", status="success", response=saved["consensus"], turn=saved, chat_id=sent["chat_id"], turn_id=saved["id"])
        page.evaluate("window.__end()")
        expect(page.locator("#answerStatus")).to_have_text("Antwort bereit")
        expect(page.locator("#agentAnswer").get_by_role("heading", level=2, name="Antwort", exact=True)).to_be_attached()
        assert page.evaluate("window.questionWrites") == [f"{TITLE} hat eine Frage"]
    finally:
        context.close()


def test_open_helper_remote_decision_and_read_only_description(browser, phase4_server):
    computer = Team(device())
    computer.live[TWO] = []
    team = [helper(TWO, "Summen prüfen", "consens"), helper(THREE, TITLE, "claude")]
    context, page, rows = begin(browser, phase4_server, WINDOW, computer, team)
    try:
        rows.first.press("Enter")
        readonly = page.get_by_role("dialog", name="Summen prüfen")
        region = readonly.get_by_role("region", name="Summen prüfen")
        expect(region).to_have_accessible_description("Dieser Helfer kann während der Arbeit keine Nachrichten empfangen. Du kannst ihn stoppen.")
        expect(readonly.get_by_role("textbox")).to_have_count(0)
        expect(readonly.get_by_role("button", name="Helfer stoppen")).to_be_enabled()
        page.keyboard.press("Escape")
        expect(rows.first).to_be_focused()
        rows.last.press("Enter")
        dialog = page.get_by_role("dialog", name=TITLE)
        body = dialog.get_by_role("region", name=TITLE)
        expect(body).to_have_accessible_description("")
        computer.live[THREE].append(("hold", {"hold": {**PLAIN, "at": _iso()}}))
        team[1]["waiting"] = True
        told(page, team)
        expect(dialog.get_by_role("alert")).to_have_text(PLAIN["request"])
        expect(page.locator("#helperQuestionStatus")).to_be_empty()
        choice = dialog.get_by_role("button", name="Nein", exact=True)
        expect(choice).to_be_enabled()
        choice.focus()
        # The second device is represented by both server streams.
        computer.live[THREE].append(("hold", {"hold": None}))
        team[1]["waiting"] = False
        told(page, team)
        expect(choice).to_have_count(0)
        expect(body).to_be_focused()
        page.keyboard.press("Escape")
        expect(rows.last).to_be_focused()
        expect(rows.last).not_to_contain_text("Wartet auf dich")
    finally:
        context.close()


def test_preview_returns_to_redrawn_message(browser, phase4_server):
    context, page, _ = start(browser, phase4_server, WINDOW, Shop())
    try:
        # Compose two real renderers in a fixture. The same file in another
        # message is deliberately first, so a global file lookup fails.
        page.evaluate("""([device, helper]) => {
          window.redraw = (host, images) => {
            host.replaceChildren(...['first','second'].map(id => {
              const turn = document.createElement('article');
              turn.className = 'thread-history-turn';
              turn.dataset.turnId = id;
              if (images) {
                App.attachments.renderMessageAttachments(turn, [{id:'b'.repeat(32), name:'Plan.png', mime:'image/png'}]);
              } else {
                const list = App.connectHelpers.create();
                App.connectHelpers.update(list, App.connectHelpers.read([helper]), device);
                turn.append(list);
              }
              return turn;
            }));
          };
          App.agentWorkspace = {...App.agentWorkspace, openFile: async () => ({
            blob: await new Promise(resolve => document.createElement('canvas').toBlob(resolve)), mime:'image/png'
          })};
          threadHistory.hidden = false;
          redraw(threadHistory, false);
        }""", [MAC, helper(ONE, "Regeln anpassen", "claude", "done")])
        trigger = page.locator('#threadHistory [data-turn-id="second"] .helper-row')
        trigger.press("Enter")
        outer = page.get_by_role("dialog", name="Regeln anpassen")
        body = outer.locator(".helper-body")
        body.evaluate("node => redraw(node, true)")
        picture = outer.locator('[data-turn-id="second"] .attachment-chip-preview')
        picture.press("Enter")
        preview = page.get_by_role("dialog", name="Plan.png")
        expect(preview.get_by_role("img", name="Plan.png")).to_be_visible()
        page.evaluate("() => { redraw(threadHistory, false); redraw(document.querySelector('.helper-body'), true); }")
        page.keyboard.press("Escape")
        expect(preview).to_be_hidden()
        expect(picture).to_be_focused()
        page.keyboard.press("Tab")
        assert outer.evaluate("dialog => dialog.contains(document.activeElement)")
        # If the file itself disappeared, stay in the parent and never
        # jump to the same file in the other message.
        picture.press("Enter")
        expect(preview).to_be_visible()
        page.evaluate("""document.querySelector('.helper-body [data-turn-id="second"]').remove()""")
        page.keyboard.press("Escape")
        expect(outer.get_by_role("button", name="Dialog schließen")).to_be_focused()
        page.keyboard.press("Escape")
        expect(trigger).to_be_focused()
    finally:
        context.close()


def test_only_the_latest_choice_is_current_during_store_reads_and_row_replacement(browser, phase4_server):
    context, page, _ = inbox(browser, phase4_server)
    try:
        # Keep the first chat cached so revisiting it can overtake both store reads.
        assert page.evaluate("id => openBookmark(id)", HOUSE)
        page.evaluate("""() => {
            window.reads = {};
            App.keptChats = {...App.keptChats, view: id => new Promise(resolve => reads[id] = resolve)};
        }""")

        def current(chat):
            assert page.evaluate("""() => {
                const rows = document.querySelectorAll('#bookmarksContainer .bookmark.is-active');
                const buttons = document.querySelectorAll('#bookmarksContainer [aria-current]');
                return [rows.length, buttons.length, rows[0]?.dataset.id,
                        buttons[0]?.matches('.bookmark.is-active > p[role="button"][aria-current="true"]')];
            }""") == [1, 1, chat, True]

        page.evaluate("id => { window.firstChoice = openBookmark(id); }", TRAIN)
        current(TRAIN)
        page.evaluate("id => { window.secondChoice = openBookmark(id); }", FLIGHT)
        current(FLIGHT)
        # Replacing both the displayed and requested rows must not mark both.
        page.evaluate("""ids => {
            for (const id of ids) App.bookmarkUi.replacePendingBookmarkWithReady(bookmarksData.find(b => b.id === id));
        }""", [HOUSE, FLIGHT])
        current(FLIGHT)
        page.evaluate("async id => { reads[id](null); await firstChoice; }", TRAIN)
        current(FLIGHT)
        assert page.evaluate("id => openBookmark(id)", HOUSE)
        current(HOUSE)
        page.evaluate("async id => { reads[id](null); await secondChoice; }", FLIGHT)
        current(HOUSE)
        assert page.evaluate("App.runRegistry.getSelectedConversationIdentity().bookmarkId") == HOUSE

        # The registry can notify the selection listener before run-view swaps the title for a run.
        page.evaluate("""id => {
            const bookmark = bookmarksData.find(b => b.id === id);
            App.runView.ensureRunRow({bookmark, runId: 'live', status: 'running', auth: {uid: 'reader'}});
        }""", HOUSE)
        live = page.locator('#bookmarksContainer .run-entry[data-run-id="live"]')
        expect(live).to_have_attribute("aria-current", "true")
        expect(live).to_have_role("button")
        live.focus()
        page.evaluate("id => App.bookmarkUi.replacePendingBookmarkWithReady(bookmarksData.find(b => b.id === id), 'live')", HOUSE)
        current(HOUSE)
        expect(page.locator('#bookmarksContainer [aria-current]')).to_be_focused()
    finally:
        context.close()


def test_forced_colors_separate_selection_focus_and_question(browser, phase4_server):
    context, page, _ = inbox(browser, phase4_server, tasks=[task(1, "Mietvertrag prüfen", waiting=True)])
    try:
        page.emulate_media(forced_colors="active")
        assert page.evaluate("matchMedia('(forced-colors: active)').matches")
        pick(page, OPUS)
        page.locator(".agent-model-picker .model-picker-display").press("Enter")
        menu = page.locator(MENU)
        menu.locator('[data-picker-level="models"]').press("Enter")
        selected = menu.get_by_role("option", name="Opus 5.6", selected=True)
        expect(selected).to_be_focused()
        page.keyboard.press("ArrowDown")
        other = menu.get_by_role("option", name="Sonnet 5.2", selected=False)
        expect(other).to_be_focused()
        # A device refresh redraws the open menu even before the user commits a choice.
        previous = other.element_handle()
        page.evaluate("() => App.connect.load({force: true})")
        page.wait_for_function("option => !option.isConnected", arg=previous)
        selected.hover()
        expect(other).to_be_focused()
        expect(selected).to_have_class(re.compile("is-selected"))
        assert selected.evaluate("el => getComputedStyle(el, '::after').borderRightStyle") == "solid"
        expect(other).to_have_css("outline-style", "solid")
        page.keyboard.press("Escape")
        if menu.count():
            page.keyboard.press("Escape")
        flight = row(page, "Flüge").get_by_role("button", name="Flüge nach Lissabon", exact=True)
        flight.press("Enter")
        expect(page.locator("#agentAnswerBody")).to_contain_text("38 €")
        expect(flight).to_have_attribute("aria-current", "true")
        expect(flight).to_have_css("text-decoration-line", "underline")
        waiting = row(page, "Mietvertrag")
        question = waiting.get_by_role("button", name="Mietvertrag prüfen", exact=True)
        expect(question).to_have_accessible_description(re.compile("Braucht dich"))
        question.focus()
        question.hover()
        expect(question).to_be_focused()
        expect(waiting).to_have_css("outline-style", "dashed")
        expect(row(page, "Flüge")).to_have_css("outline-style", "solid")
        expect(waiting.locator(".chat-state")).to_be_visible()
        expect(waiting.locator(".chat-state")).to_have_text("Braucht dich")
    finally:
        context.close()
