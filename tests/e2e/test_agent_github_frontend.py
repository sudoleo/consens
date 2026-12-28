"""A saved cloud chat in the built page, with only simulated HTTP responses."""
from playwright.sync_api import expect
from test_agent_chat_frontend import CATALOG
from test_agent_limit_notice_frontend import CHAT, _routes
from test_phase4_frontend import phase4_server, _real_firebase_page, _json  # noqa: F401


def test_reopening_checks_the_branch_and_creates_only_after_confirmation(browser, phase4_server):
    context, page = _real_firebase_page(browser, phase4_server, has_touch=True)
    try:
        page.set_viewport_size({"width": 390, "height": 844})
        card = {"status": "branch_pending", "repo": "maxl/app", "base": "main", "branch": "consens/greeting",
                "hash": "a" * 64, "title": "Fix greeting", "approval_until": "2999-01-01T00:00:00+00:00"}
        turn = {"id": "b" * 32, "question": "Fix greeting", "status": "completed", "execution_mode": "agent",
                "consensus": "Review the changes.", "agent_pull_request": card,
                "agent_settings": {"model_id": CATALOG["default_model_id"], "label": "DeepSeek V4.1 Flash"}}
        bookmark = {"id": "proposal", "chat_id": CHAT, "mode": "Agent", "execution_mode": "agent",
                    "query": turn["question"], "responses": {"consensus": turn["consensus"]}}
        _routes(page, [turn], bookmark, [])
        calls = []
        branch = "https://github.com/maxl/app/tree/consens/greeting"
        pull = "https://github.com/maxl/app/pull/12"

        def reply(route):
            calls.append((route.request.url.split("/")[-1], route.request.post_data_json))
            responses = [{"status": "branch_ready", "result": {"url": branch}}, {"status": "pull_pending"},
                         {"status": "succeeded", "result": {"number": 12, "url": pull}}]
            _json(route, {"pull_request": {**card, **responses[len(calls) - 1]}})

        page.route(f"**/agent/chats/{CHAT}/turns/{turn['id']}/pull-request*", reply)
        page.route(f"**/agent/chats/{CHAT}/turns/{turn['id']}/pull-request/*", reply)
        page.evaluate("async () => { await window.__switchE2EUser('account-a'); await window.openBookmark('proposal'); }")
        link = page.locator(".agent-pr-open")
        expect(link).to_have_attribute("href", branch)
        expected = {"expected_hash": card["hash"]}
        assert calls == [("check", expected)]
        page.locator(".agent-pr-create").click()
        expect(link).to_have_attribute("href", pull)
        expect(page.locator(".agent-pr-create")).to_be_hidden()
        assert calls == [("check", expected), ("continue", expected), ("check", expected)]
    finally:
        context.close()
