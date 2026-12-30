"""A long chat in the iPhone app: all of it can be read, in both directions,
without a jump, and the page keeps only the answers around the reader.

The rows are found by their words, so these hold for any way of sparing the
turns that are far away. No limit here is a duration; how fast it is measures
measure_iphone_history.py. HISTORY_ENGINE=webkit runs them in WebKit instead of
the suite's Chromium.
"""
import os
import re

import pytest
from playwright.sync_api import expect

from measure_iphone_history import Chat, IPhoneBrowser, history_phone, webkit_runner
from test_ios_navigation import state
from test_phase4_frontend import phase4_server  # noqa: F401


TURNS = 72
# So many answers may be in the page once the reader rests, skipped ones
# included. The shells of the turns and their questions may all stay.
MOUNTED = TURNS // 2


@pytest.fixture(scope="module")
def iphone(request):
    engine = os.environ.get("HISTORY_ENGINE", "chromium")
    assert engine in ("chromium", "webkit")
    if engine == "webkit":
        with webkit_runner() as run:
            yield run
    else:
        browser = IPhoneBrowser(request.getfixturevalue("browser"))
        yield lambda work: work(browser)


def still(report, where):
    assert not report["jumps"], (where, report["jumps"])


def test_the_whole_chat_reads_up_and_down_without_a_jump(iphone, phase4_server):
    def journey(browser):
        # 20 + 50 + 2 turns: two more pages come while reading.
        chat = Chat("R", TURNS)
        with history_phone(browser, phase4_server, chat) as reader:
            assert reader.call("canTellSkipped"), "This browser doesn't report skipped content"
            reader.open(chat)
            costs = {"open": reader.call("cost")}
            peaks = {}

            def read(name, row):
                reader.call("readTo", row)
                reader.call("rest")
                reader.call("thinned", MOUNTED)
                report = reader.call("take")
                still(report, name)
                costs[name] = reader.call("cost")
                peaks[name] = (report["peakTurns"], report["peakElements"])
                return set(report["seen"])

            middle = "R036q"
            up = read("up to the middle", middle) | read("top", "R001q")
            down = read("down to the middle", middle) | read("end", chat.newest)
            # What stands below the newest question is the live answer.
            upper = chat.rows[:chat.rows.index(chat.newest) + 1]
            assert [row for row in upper if row not in up] == []
            assert [row for row in upper if row not in down] == []
            read("up again", middle)

            print("Cost", costs, "peak (turns, elements)", peaks)
            # A third of the turns is several times what any window needs.
            assert all(cost["liveTurns"] <= 24 for cost in costs.values()), costs
            assert costs["open"]["turns"] <= 24, costs
            # A second pass leaves nothing behind; how many answers around the
            # reader are still there differs a little.
            first = max(cost["elements"] for name, cost in costs.items() if name != "up again")
            assert costs["up again"]["elements"] <= 1.5 * first, costs

    iphone(journey)


def test_a_chat_comes_back_where_it_was_read(iphone, phase4_server):
    def journey(browser):
        long, other, short = Chat("R", TURNS), Chat("B", 30), Chat("V", 3)
        with history_phone(browser, phase4_server, long, other, short) as reader:
            page = reader.page

            def choose(chat):
                page.evaluate("toggleSidebarButton.click()")
                state(page, "history")
                page.locator(f'.bookmark[data-id="{chat.id}"] p').tap()
                expect(page.locator(".sidebar.active")).to_have_count(0)
                # Also fails on a row of the chat before.
                reader.arrive(chat)

            reader.open(long)
            reader.call("readTo", "R041q")
            reader.call("rest")
            still(reader.call("take"), "first reading")
            for chat, row in ((other, "B012q"), (short, None)):
                before = reader.call("top", "R041q")
                choose(chat)
                if row:
                    reader.call("readTo", row)
                    reader.call("rest")
                    still(reader.call("take"), chat.title)
                choose(long)
                after = reader.call("top", "R041q")
                assert after is not None and abs(after - before) <= 2, (chat.title, before, after)
            # The place is no dead end: both directions go on from it.
            reader.call("readTo", "R030q")
            reader.call("readTo", "R050q")
            reader.call("rest")
            still(reader.call("take"), "after coming back")

    iphone(journey)


def test_a_fling_ends_on_text_that_stands_still(iphone, phase4_server):
    def journey(browser):
        chat = Chat("R", TURNS)
        with history_phone(browser, phase4_server, chat) as reader:
            reader.open(chat)
            # More than two windows in every frame, up, back and up again.
            for px, frames in ((-2200, 12), (1900, 7), (-2200, 12)):
                reader.call("fling", px, frames)
                reader.call("rest")
                # The next fling goes into answers that have left the page.
                reader.call("thinned", MOUNTED)
                still(reader.call("take"), (px, frames))

    iphone(journey)


def test_earlier_messages_arrive_above_the_line_being_read(iphone, phase4_server):
    def journey(browser):
        chat = Chat("R", TURNS)
        chat.hold = True
        with history_phone(browser, phase4_server, chat) as reader:
            reader.open(chat)
            # The oldest turn of the first page, with nothing above it yet.
            reader.call("readTo", "R053q", {"place": 420})
            for _ in range(100):
                if chat.held:
                    break
                reader.page.wait_for_timeout(50)
            assert chat.held, "The page before was never asked for"
            reader.call("rest")
            before = reader.call("top", "R053q")
            chat.release()
            reader.call("appears", chat.rows[chat.rows.index("R053q") - 1])
            reader.call("rest")
            still(reader.call("take"), "earlier messages")
            after = reader.call("top", "R053q")
            assert abs(after - before) <= 2, (before, after)

    iphone(journey)


@pytest.mark.parametrize("cached", [False, True])
def test_notification_keeps_the_first_visible_message_in_place(iphone, phase4_server, cached):
    def journey(browser):
        old, chat = Chat("B", 24), Chat("R", 42)
        with history_phone(browser, phase4_server, old, chat) as reader:
            page = reader.page
            reader.open(old)
            # With a slow connection the previous message is already readable
            # when the latest arrives. Without a copy the long question needs
            # its final fold before the first frame of the answer.
            held = []
            copy = None
            if cached:
                page.route(f"**/bookmarks/{chat.id}/conversation*", lambda route: held.append(route), times=1)
                copy = {"bookmark": chat.detail, "turns": chat.turns[-20:-1], "conversationLoadFailed": False}
            page.evaluate("""([id, cached]) => {
                if (cached) App.keptChats = {...App.keptChats, view: async () => cached};
                const first = cached ? "R041q" : "R042q";
                window.positions = [];
                function sample() {
                    const ask = threadAskText.textContent.startsWith(first) ? threadAskText :
                        [...threadHistory.querySelectorAll(".thread-history-question-text")]
                            .find(node => node.textContent.startsWith(first));
                    if (ask?.getClientRects().length) {
                        const answer = cached ? null : agentAnswerBody;
                        positions.push([ask.getBoundingClientRect().top, answer?.getBoundingClientRect().top ?? 0]);
                    } else if (positions.length) positions.push([-1, -1]);
                    window.sampling = requestAnimationFrame(sample);
                }
                sample();
                dispatchEvent(new CustomEvent("consens-native:enter", {cancelable: true, detail: {view:"chat", chat:id}}));
            }""", [chat.id, copy])
            if cached:
                expect(page.locator("#threadAskText")).to_contain_text("R041q")
                page.evaluate("() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
                chat.answer(held.pop())
            expect(page.locator("#threadAskText")).to_contain_text(chat.newest)
            expect(page.locator("#threadAsk")).to_have_class(re.compile(r"\bis-long\b"))
            page.wait_for_timeout(700)
            positions = page.evaluate("() => { cancelAnimationFrame(sampling); return positions; }")
            assert len(positions) > 2
            assert 0 < positions[0][0] < 160, positions
            for values in zip(*positions):
                assert max(values) - min(values) <= 2, positions

    iphone(journey)


def test_running_search_shines_between_clock_ticks(iphone, phase4_server):
    def journey(browser):
        chat = Chat("S", 2)
        with history_phone(browser, phase4_server, chat) as reader:
            reader.open(chat)
            page = reader.page
            page.emulate_media(reduced_motion="no-preference")
            host = page.locator("#agentAnswerActivity")

            def search(*queries):
                host.evaluate("""(host, queries) => App.agentActivity.render(host, {
                  events: [{kind:'tool', id:'search', name:'web_search', status:'running', queries}],
                  running:true, status:'running', elapsedMs:7300
                })""", list(queries))

            search("train times")
            line = host.locator(".agent-progress .agent-current-status")
            expect(line).to_be_in_viewport()
            expect(line).to_contain_text("Searching the web")
            # Sample only the words, away from the seconds and after the
            # entrance. A ticking clock alone cannot change these pixels.
            page.wait_for_timeout(450)
            bounds = line.bounding_box()
            frames = set()
            for _ in range(10):
                frames.add(page.screenshot(clip=bounds))
                page.wait_for_timeout(40)
            assert len(frames) >= 5
            details = host.locator("details.agent-activity")
            details.evaluate("el => el.open = true")
            title = details.locator('.agent-activity-tool[data-status="running"] > strong')
            expect(title).to_be_visible()
            shine = """el => el.getAnimations({subtree:true}).find(a => a.animationName === 'label-shine')"""
            animation = title.evaluate_handle(shine)
            search("train times", "ticket price")
            expect(details).to_contain_text("ticket price")
            assert title.evaluate(f"(el, before) => !!before && ({shine})(el) === before", animation)
            details.evaluate("el => el.open = false")
            page.emulate_media(reduced_motion="reduce")
            assert line.evaluate("el => getComputedStyle(el, '::after').animationName") == "none"

    iphone(journey)
