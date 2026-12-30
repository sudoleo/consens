"""The iPhone leaves history on selection, even while the local copy is pending."""
from playwright.sync_api import expect

from test_ios_navigation import phone, state, surface, tap
from test_phase4_frontend import _json, phase4_server  # noqa: F401


def test_history_opens_the_destination_before_the_local_read_and_can_be_superseded(browser, phase4_server):
    with phone(browser, phase4_server, native_chat=True) as page:
        chats = [{"id": name, "query": f"Trip to {name}", "title": name, "mode": "Agent", "has_consensus": True}
                 for name in ("Rome", "Bern", "Vienna")]
        page.route("**/bookmarks?*", lambda r: _json(r, {"bookmarks": chats, "next_cursor": None}))
        page.route("**/agent/chats/*/files*", lambda r: _json(r, {"files": [], "documents": []}))
        for index, chat in enumerate(chats):
            chat_id = str(index + 1) * 32
            turn = {"id": "a" * 32, "question": chat["query"], "consensus": f"Train to {chat['id']}. " * 80,
                    "status": "completed", "mode": "Agent", "execution_mode": "agent", "position": 1}
            detail = {**chat, "chat_id": chat_id, "turn_id": turn["id"], "responses": {"consensus": turn["consensus"]}}
            page.route(f"**/bookmarks/{chat['id']}", lambda r, *, item=detail: _json(r, {"bookmark": item}))
            page.route(f"**/bookmarks/{chat['id']}/conversation*",
                       lambda r, *, item=turn, key=chat_id: _json(r, {"chat_id": key, "turns": [item], "has_more": False}))
        page.evaluate("loadBookmarks()")
        assert page.evaluate("openBookmark('Rome')")
        answer = page.locator("#agentAnswerBody")
        expect(answer).to_contain_text("Train to Rome.")
        page.evaluate("""() => {
            window.reads = {};
            App.keptChats = {...App.keptChats, view: id => new Promise(resolve => reads[id] = resolve)};
        }""")

        def select(name):
            page.evaluate("toggleSidebarButton.click()")
            state(page, "history")
            page.locator(f'.bookmark[data-id="{name}"] p').tap()
            page.wait_for_function("id => typeof reads[id] === 'function'", arg=name)
            expect(page.locator(".sidebar.active")).to_have_count(0)
            surface(page, "thread")
            expect(page.locator(".thread-opening .answer-skeleton")).to_be_visible()
            expect(page.locator(".thread-opening-question")).to_have_count(0)
            expect(answer).to_be_hidden()
            assert page.evaluate("App.runRegistry.opening()") == name
            page.wait_for_function("id => snapshots.at(-1).title === id && !snapshots.at(-1).chat", arg=name, timeout=5000)

        # A long run can leave an inline floor up to the next observer delivery.
        # The loading view has to win in the very frame which closes history.
        page.evaluate("""() => {
            window.openingHeights = [];
            const close = App.chatScroll.closeMenu;
            App.chatScroll.closeMenu = () => {
                const column = document.querySelector('.container');
                const floor = column.style.minHeight;
                column.style.minHeight = '4300px';
                openingHeights.push(Math.round(column.getBoundingClientRect().height - innerHeight));
                column.style.minHeight = floor;
                close();
            };
        }""")
        select("Bern")
        assert abs(page.evaluate("openingHeights[0]")) <= 10
        select("Vienna")
        page.evaluate("reads.Bern(null)")
        assert page.evaluate("App.runRegistry.opening()") == "Vienna"
        expect(page.locator(".thread-opening")).to_be_visible()
        page.evaluate("reads.Vienna(null)")
        expect(answer).to_be_visible()
        expect(answer).to_contain_text("Train to Vienna.")
        expect(page.locator(".thread-opening")).to_have_count(0)
        # A memory hit also yields the first frame of the slide before it
        # renders a long transcript. It must not ask the local store again.
        page.evaluate("toggleSidebarButton.click()")
        state(page, "history")
        assert page.evaluate("""() => {
            document.querySelector('.bookmark[data-id="Rome"] p').click();
            return [appSidebar.classList.contains('active'), App.runRegistry.opening(), !!document.querySelector('.thread-opening')];
        }""") == [False, "Rome", True]
        expect(answer).to_contain_text("Train to Rome.")
        expect(page.locator(".thread-opening")).to_have_count(0)
        assert not page.evaluate("'Rome' in reads")


def test_rows_of_chats_and_projects_end_at_the_edges_of_the_screen(browser, phase4_server):
    """Wider ones push a project's "…" to the edge and its swipe tray beside the screen."""
    with phone(browser, phase4_server, native_chat=True) as page:
        now = page.evaluate("Date.now()")
        page.route("**/bookmarks?*", lambda route: _json(route, {
            "bookmarks": [{"id": f"chat{i}", "title": f"Chat {i}", "query": "Q", "mode": "Agent",
                           "timestamp": now - i * 3600000, "project_id": "p_aaaaaaaaaaaa" if i == 1 else None} for i in range(3)],
            "next_cursor": None, "projects": [{"id": "p_aaaaaaaaaaaa", "name": "Projekt"}]}))
        assert page.evaluate("() => window.loadBookmarks()")
        tap(page, "history")
        state(page, "history")
        expect(page.locator("#bookmarksContainer .project-row")).to_be_visible()
        page.wait_for_function("() => document.querySelector('#appSidebar').getBoundingClientRect().left === 0")
        rows = page.evaluate("""() => [...document.querySelectorAll('#bookmarksContainer :is(.bookmark[data-id], .project-row)')]
          .filter(row => row.offsetParent).map(row => row.getBoundingClientRect()).map(box => [box.left, box.right])""")
        # The test's browser gives its scrollbar a place of its own.
        assert len(rows) == 3 and all(row == rows[0] for row in rows), rows
        assert rows[0][0] == 0 and rows[0][1] <= page.viewport_size["width"], rows
