"""The native edit menu and a left drag share one collection of passages."""

import json

import pytest
from playwright.sync_api import expect

from app.services.agent_memory import user_words
from test_agent_audit_frontend import PLAIN_ANSWER, finished_events, unreviewed
from test_ios_navigation import command, keyboard, load_review, phone, surface
from test_phase4_frontend import phase4_server  # noqa: F401
from test_touch_layers import lift, swipe


def passage(page):
    saved = finished_events()[-1][1]
    saved["turn"].update(consensus=PLAIN_ANSWER, agent_review=unreviewed("off"))
    load_review(page, saved)
    surface(page, "thread")
    paragraph = page.locator("#agentAnswerBody p").filter(has_text=PLAIN_ANSWER).first
    expect(paragraph).to_be_visible()
    # Touching an answer brings the menu; the finger rests longer than this takes.
    assert page.evaluate("App.later.load('selection')")
    return paragraph


def select(paragraph, key="one"):
    return paragraph.evaluate("""(p, key) => {
        const range = document.createRange();
        range.selectNodeContents(p);
        const selection = getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        if (key !== null) return App.selectionMenu.open(key);
    }""", key)


@pytest.mark.parametrize("reduced", [False, True])
def test_swipe_previews_then_quotes_on_release_without_sending_or_replacing(browser, phase4_server, reduced):
    with phone(browser, phase4_server, native_chat=True) as page:
        page.emulate_media(reduced_motion="reduce" if reduced else "no-preference")
        paragraph = passage(page)
        assert command(page, "edit", text="What else?")
        page.wait_for_function("() => snapshots.at(-1).submit === 'send'")
        page.evaluate("() => { window.ticks = []; App.haptic = kind => ticks.push(kind); }")
        focus = page.evaluate("snapshots.at(-1).focus")
        rect = paragraph.bounding_box()
        y = rect["y"] + 12
        cdp = page.context.new_cdp_session(page)
        quote = page.locator("#composerQuote")
        swipe(cdp, page, (285, y), (190, y + 3))
        expect(page.locator(".quote-swipe.is-armed")).to_be_visible()
        expect(quote).to_be_hidden()
        assert (paragraph.bounding_box()["x"] == rect["x"]) == reduced
        assert page.evaluate("ticks") == ["selection"]
        # Backing off before release cancels, even after the click.
        cdp.send("Input.dispatchTouchEvent", {"type": "touchMove", "touchPoints": [{"x": 273, "y": y, "id": 1}]})
        lift(cdp)
        expect(page.locator(".quote-swipe")).to_have_count(0)
        expect(quote).to_be_hidden()
        assert page.evaluate("snapshots.at(-1).focus") == focus
        swipe(cdp, page, (285, y), (175, y))
        lift(cdp)
        expect(quote).to_be_visible()
        expect(page.locator("#composerQuoteText")).to_have_text(PLAIN_ANSWER)
        page.wait_for_function("() => snapshots.at(-1).trayHeight >= 44")
        # A swipe collects passages without interrupting reading.
        assert page.evaluate("snapshots.at(-1).focus") == focus
        expect(page.locator("#questionInput")).to_have_value("What else?")
        assert page.evaluate("ticks") == ["selection", "selection"]
        swipe(cdp, page, (285, y), (170, y))
        lift(cdp)
        # Swiping the same paragraph again edits it, it never duplicates.
        expect(page.locator(".passage-sheet textarea")).to_have_count(1)
        expect(page.locator(".passage-sheet textarea")).to_be_focused()
        page.locator(".passage-cancel").tap()
        surface(page, "thread")
        page.locator("#composerQuoteRemove").tap()
        expect(quote).to_be_hidden()
        expect(page.locator("#questionInput")).to_have_value("What else?")
        page.wait_for_function("() => !snapshots.at(-1).trayHeight")


def test_a_swipe_lost_to_the_system_or_a_new_conversation_has_no_effect(browser, phase4_server):
    with phone(browser, phase4_server, native_chat=True) as page:
        paragraph = passage(page)
        y = paragraph.bounding_box()["y"] + 12
        cdp = page.context.new_cdp_session(page)
        swipe(cdp, page, (280, y), (156, y))
        expect(page.locator(".quote-swipe")).to_be_visible()
        cdp.send("Input.dispatchTouchEvent", {"type": "touchCancel", "touchPoints": []})
        expect(page.locator(".quote-swipe")).to_have_count(0)
        expect(page.locator("#composerQuote")).to_be_hidden()
        swipe(cdp, page, (280, y), (156, y))
        expect(page.locator(".quote-swipe")).to_be_visible()
        assert command(page, "new")
        lift(cdp)
        surface(page, "start")
        expect(page.locator("#composerQuote")).to_be_hidden()


def test_ios_selection_handles_do_not_summon_a_second_menu(browser, phase4_server):
    with phone(browser, phase4_server, native_chat=True) as page:
        paragraph = passage(page)
        paragraph.dispatch_event("pointerdown", {"pointerType": "touch", "isPrimary": True})
        menu = page.locator("#memorySelectionMenu")
        # A shell without the installed responder still needs the web actions.
        select(paragraph, None)
        expect(menu).to_be_visible()
        page.evaluate("getSelection().removeAllRanges()")
        expect(menu).to_be_hidden()

        page.evaluate("document.documentElement.classList.add('native-selection-menu')")
        select(paragraph, None)
        # UIKit can leave just the handles up well beyond the web settle timer.
        page.wait_for_timeout(450)
        expect(menu).to_be_hidden()
        assert page.evaluate("App.selectionMenu.open('one')")["ask"] == "Ask about this"
        paragraph.evaluate("p => getSelection().extend(p.firstChild, 2)")
        page.wait_for_timeout(450)
        expect(menu).to_be_hidden()
        page.evaluate("App.selectionMenu.choose('one', 'ask')")
        expect(page.locator("#composerQuote")).to_be_hidden()


@pytest.mark.parametrize("width, height", [(320, 568), (390, 844)])
def test_ios_selection_returns_titles_only_and_keeps_memory_confirmation_reachable(browser, phase4_server, width, height):
    with phone(browser, phase4_server, native_chat=True, width=width, height=height, lang="de") as page:
        paragraph = passage(page)
        paragraph.dispatch_event("pointerdown", {"pointerType": "touch", "isPrimary": True})
        # An app that does not ask for the list takes the entries it knows out of these, each a plain title.
        assert select(paragraph) == {"ask": "Dazu fragen", "side": "Nebenbei fragen", "add": "Merken", "correct": "Gedächtnis korrigieren"}
        # The touch fallback must stay gone after its ordinary settle timer.
        page.wait_for_timeout(450)
        expect(page.locator("#memorySelectionMenu")).to_be_hidden()
        page.evaluate("App.selectionMenu.choose('one', 'correct')")
        surface(page, "covered")
        keyboard(page, 290)
        expect(page.locator("#memoryEditCorrection")).to_be_focused()
        expect(page.locator("#memoryEditSelection")).to_have_text(PLAIN_ANSWER)
        expect(page.locator("#memoryEditCorrection")).to_have_value("")
        page.wait_for_function("() => document.body.classList.contains('keyboard-open')")
        page.locator(".memory-edit-dialog").evaluate("el => Promise.all(el.getAnimations().map(a => a.finished))")
        for selector in (".memory-edit-close", ".memory-edit-submit"):
            button = page.locator(selector)
            expect(button).to_be_in_viewport(ratio=1)
            frame = button.bounding_box()
            assert frame["height"] >= 44 and frame["y"] + frame["height"] <= height - 290 + 1
        page.locator(".memory-edit-close").tap()
        keyboard(page, 0)
        surface(page, "thread")
        expect(page.locator("#memoryEditBackdrop")).to_be_hidden()
        select(paragraph, "two")
        page.evaluate("App.selectionMenu.choose('one', 'ask')")
        expect(page.locator("#composerQuote")).to_be_hidden()
        page.evaluate("App.selectionMenu.choose('two', 'ask')")
        expect(page.locator("#composerQuoteText")).to_have_text(PLAIN_ANSWER)


def test_collect_in_any_order_edit_cancel_remove_and_send_one_message(browser, phase4_server):
    with phone(browser, phase4_server, native_chat=True, width=375, height=667) as page:
        saved = finished_events()[-1][1]
        saved["turn"].update(consensus="First source.\n\n1. Second source.\n2. Third source.",
                             agent_review=unreviewed("off"))
        load_review(page, saved)
        surface(page, "thread")
        draft = "Keep this question."
        assert command(page, "edit", text=draft)
        page.wait_for_function("() => snapshots.at(-1).submit === 'send'")
        answer = page.locator("#agentAnswerBody")
        second = answer.locator("li").first
        expect(second).to_be_visible()
        y = second.bounding_box()["y"] + 10
        cdp = page.context.new_cdp_session(page)
        swipe(cdp, page, (219, y), (100, y))
        lift(cdp)
        expect(page.locator("#composerQuoteText")).to_have_text("Second source.")
        for i, element in enumerate([answer.locator("p").first, answer.locator("li").last]):
            assert select(element, str(i))["ask"] == "Ask about this"
            page.evaluate("key => App.selectionMenu.choose(key, 'ask')", str(i))
        expect(page.locator(".passage-pin:visible")).to_have_count(3)
        expect(page.locator(".passage-count")).to_have_text("+2")
        expect(page.locator("#composerQuoteRemove")).to_be_hidden()
        expect(page.locator("#questionInput")).to_have_value(draft)
        top = page.evaluate("scrollY")
        page.locator(".passage-count").tap()
        surface(page, "covered")
        notes = page.locator(".passage-sheet textarea")
        expect(page.locator(".passage-words")).to_have_text(["Second source.", "First source.", "Third source."])
        expect(page.locator("#passageTitle")).to_be_focused()
        notes.first.fill("Which month?")
        notes.last.fill("Are there discounts?")
        keyboard(page, 260)
        page.wait_for_function("() => document.body.classList.contains('keyboard-open')")
        expect(notes.last).to_be_in_viewport(ratio=1)
        # iOS may pan the underlying page on a tap next to the keyboard.
        page.evaluate("scrollBy({top: 55, behavior:'instant'})")
        page.locator(".passage-done").tap()
        keyboard(page, 0)
        surface(page, "thread")
        assert page.evaluate("scrollY") == top
        expect(page.locator(".passage-pin.has-comment")).to_have_text(["1", "3"])
        expect(page.locator(".passage-note")).to_have_text("Are there discounts?")
        page.locator(".passage-pin").first.tap()
        expect(notes.first).to_be_focused()
        notes.first.fill("Unsaved")
        page.locator(".passage-remove").last.tap()
        page.locator(".passage-cancel").tap()
        surface(page, "thread")
        expect(page.locator(".passage-count")).to_have_text("+2")
        page.locator(".passage-edit").tap()
        expect(notes.last).to_be_focused()
        expect(notes.first).to_have_value("Which month?")
        page.locator(".passage-remove").nth(1).tap()
        page.locator(".passage-done").tap()
        surface(page, "thread")
        expect(page.locator(".passage-count")).to_have_text("+1")
        expect(page.locator(".passage-pin:visible")).to_have_text(["1", "2"])
        sent = []

        def answer(route):
            sent.append(route.request.post_data_json["question"])
            events = finished_events()
            events[-1][1]["turn"]["question"] = sent[-1]
            route.fulfill(content_type="text/event-stream",
                          body="".join(f"event: {key}\ndata: {json.dumps(data)}\n\n" for key, data in events))

        page.route("**/agent", answer)
        page.wait_for_function("() => snapshots.at(-1).submit === 'send'")
        assert command(page, "send", text=draft)
        expect(page.locator("#agentAnswerBody")).to_contain_text("The arena floor")
        page.wait_for_function("() => App.runRegistry.visible()?.status === 'succeeded'")
        [message] = sent
        assert "First source." not in message and "Unsaved" not in message
        own = user_words(message)
        assert all(text in own for text in (draft, "Which month?", "Are there discounts?"))
        assert "source." not in own
        expect(page.locator(".passage-pin, .passage-sheet textarea")).to_have_count(0)
        expect(page.locator("#threadAskText .thread-ask-quote")).to_have_text(["Second source.", "Third source."])
        expect(page.locator("#threadAskText .thread-ask-paragraph")).to_have_text(
            [draft, "Which month?", "Are there discounts?"])


def test_what_is_typed_after_ask_about_this_belongs_to_that_passage(browser, phase4_server):
    """No second tap: the field is the comment on the passage just chosen, and the next one takes it over."""
    with phone(browser, phase4_server, native_chat=True) as page:
        saved = finished_events()[-1][1]
        saved["turn"].update(consensus="First source.\n\nSecond source.", agent_review=unreviewed("off"))
        load_review(page, saved)
        surface(page, "thread")
        paragraphs = page.locator("#agentAnswerBody p")
        expect(paragraphs.last).to_be_visible()
        assert page.evaluate("App.later.load('selection')")
        field, note = page.locator("#questionInput"), page.locator(".passage-note")

        def ask(paragraph, key):
            focus = page.evaluate("snapshots.at(-1).focus")
            assert select(paragraph, key)["ask"] == "Ask about this"
            page.evaluate("key => App.selectionMenu.choose(key, 'ask')", key)
            page.wait_for_function("before => snapshots.at(-1).focus > before", arg=focus)

        ask(paragraphs.first, "one")
        page.wait_for_function("() => snapshots.at(-1).placeholder === 'Ask about passage 1'")
        expect(note).to_be_hidden()
        assert command(page, "edit", text="Which month?")
        ask(paragraphs.last, "two")
        # The words moved to their passage, and the app's own field is told so.
        expect(field).to_have_value("")
        page.wait_for_function("() => snapshots.at(-1).text === '' && snapshots.at(-1).placeholder === 'Ask about passage 2'")
        expect(page.locator(".passage-pin.has-comment")).to_have_text(["1"])
        expect(page.locator("#composerQuoteText")).to_have_text("Second source.")
        assert command(page, "edit", text="Any discounts?\nWhere?")
        assert page.evaluate("App.quote.compose(questionInput.value)") == (
            "↳ [1] Which month?\n↳ [2] Any discounts?\n› Where?\n\nQuoted from the previous answer:\n"
            "“[1] First source.\n[2] Second source.”")
        # Another chat and back: the words still belong to the second passage.
        page.evaluate("() => { const draft = App.quote.snapshot(); App.quote.clear(); App.quote.set(draft); }")
        assert page.evaluate("App.quote.askedNumber()") == 2
        # The card opens with what was typed, not with an empty line beside it.
        page.locator(".passage-edit").tap()
        notes = page.locator(".passage-sheet textarea")
        expect(notes.last).to_have_value("Any discounts?\nWhere?")
        expect(field).to_have_value("")
        page.locator(".passage-done").tap()
        surface(page, "thread")
        expect(note).to_contain_text("Any discounts?")
        page.wait_for_function("() => snapshots.at(-1).placeholder === 'Ask a follow-up'")
        # From here on the field is the question about all of them again.
        assert command(page, "edit", text="And in general?")
        assert page.evaluate("App.quote.compose(questionInput.value)").startswith("And in general?\n\n↳ [1] Which month?")


def test_an_account_switch_forgets_an_open_passage_editor(browser, phase4_server):
    with phone(browser, phase4_server, native_chat=True) as page:
        paragraph = passage(page)
        select(paragraph)
        page.evaluate("App.selectionMenu.choose('one', 'ask')")
        page.locator(".passage-edit").tap()
        page.locator(".passage-sheet textarea").fill("Personal details")
        page.evaluate("() => { App.authState.setIdentity('another'); App.authState.publish('another'); }")
        expect(page.locator(".passage-sheet")).to_be_hidden()
        expect(page.locator(".passage-row, .passage-pin")).to_have_count(0)
        expect(page.locator("#composerQuoteText")).to_be_empty()
        expect(page.locator("#composerQuote")).to_be_hidden()


def test_folding_a_collection_gives_the_authors_questions_priority(browser, phase4_server):
    with phone(browser, phase4_server, native_chat=True) as page:
        passage(page)
        page.evaluate("""() => {
            App.quote.set(["Why?", "How much?", "When?"].map((comment, i) => ({
                text: String(i + 1) + ". " + "A long excerpt from the answer. ".repeat(5), comment
            })));
            App.setThreadQuestion(App.quote.compose("In order."));
            App.quote.clear();
        }""")
        more = page.locator("#threadAsk .thread-ask-more")
        quotes = page.locator("#threadAskText .thread-ask-quote")
        expect(more).to_have_text("Show all 3 passages")
        expect(more).to_be_visible()
        expect(quotes.first).to_have_css("-webkit-line-clamp", "1")
        assert page.locator("#threadAskText").evaluate("""el => {
            const last = el.querySelector(".thread-ask-paragraph:last-child");
            return last.getBoundingClientRect().bottom <= el.getBoundingClientRect().bottom + 1;
        }""")
        folded = quotes.first.bounding_box()["height"]
        more.tap()
        expect(more).to_have_attribute("aria-expanded", "true")
        assert quotes.first.bounding_box()["height"] > 2 * folded
        more.tap()
        expect(quotes.first).to_have_css("-webkit-line-clamp", "1")
        expect(more).to_be_visible()
        page.evaluate("""() => {
            App.quote.set(Array.from({length: 12}, (_, i) => ({
                text: "Source " + (i + 1), comment: i === 0 ? "First?" : i === 11 ? "Last?" : ""
            })));
            App.setThreadQuestion(App.quote.compose(""));
            App.quote.clear();
        }""")
        expect(more).to_have_text("Show all 12 passages")
        expect(page.locator("#threadAskText .thread-ask-quote:visible")).to_have_text(["Source 1", "Source 12"])
        expect(page.locator("#threadAskText .thread-ask-paragraph:visible")).to_have_text(["First?", "Last?"])
        more.tap()
        expect(page.locator("#threadAskText .thread-ask-quote:visible")).to_have_count(12)
