"""The built composer and Settings with an isolated MCP account and simulated Agent stream."""
import pytest
from playwright.sync_api import expect

from test_agent_chat_frontend import CATALOG, _choose_mode, _snapshot
from test_phase4_frontend import phase4_server, _json, _real_firebase_page  # noqa: F401


def capture(page, name):
    page.mouse.move(4, 4)
    page.evaluate("""() => Promise.allSettled(document.getAnimations().filter(a =>
      a.playState === 'running' && a.effect.getComputedTiming().endTime < 1200).map(a => a.finished))""")
    _snapshot(page, name)


@pytest.mark.parametrize("width,dark,lang", [(1280, False, "en"), (1280, True, "de"), (390, True, "de"),
                                               (390, False, "en")])
def test_connect_select_approve_and_finish(browser, phase4_server, width, dark, lang):
    servers, starts, errors = [], [], []
    server = {"id": "d" * 32, "name": "Studio", "host": "studio.example", "default": False, "tools": [
        {"name": "list_tasks", "title": "List tasks", "right": "allow", "description": "Open tasks", "hash": "1" * 64},
        {"name": "create_task", "title": "Create task", "right": "ask", "description": "Create a task", "hash": "2" * 64}]}

    def connections(route):
        if route.request.method == "POST":
            assert route.request.post_data_json == {"name": "Studio", "address": "https://studio.example/mcp",
                                                     "key": "test-key", "header": ""}
            servers.append(server)
            return _json(route, server)
        _json(route, {"servers": servers, "selected": None})

    def start(route):
        starts.append(route.request.post_data_json)
        _json(route, {"chat": {"id": "a" * 32, "execution_mode": "agent"}})

    def routes(page):
        page.route("**/user_status", lambda r: _json(r, {"tier": "pro", "is_pro": True, "agent_access": True,
                                                         "ai_consent": True, "mcp_enabled": True}))
        page.route("**/agent/models", lambda r: _json(r, CATALOG))
        page.route("**/agent/mcp", connections)
        page.route("**/agent/mcp/*", lambda r: _json(r, server))
        page.route("**/chats", start)
        page.route("**/bookmarks/*", lambda r: _json(r, {"bookmark": {}}))

    context, page = _real_firebase_page(browser, phase4_server, path="/app?lang=" + lang, before_goto=routes)
    page.on("pageerror", lambda e: errors.append(str(e)))
    mode = f"{width}-{'dark' if dark else 'light'}-{lang}"
    try:
        page.set_viewport_size({"width": width, "height": 890})
        page.evaluate("""dark => {
          document.documentElement.classList.toggle('dark-mode', dark);
          document.body.classList.toggle('dark-mode', dark);
        }""", dark)
        page.wait_for_function("() => App.mcpAccount && App.agentChat?.canUse()")
        _choose_mode(page, "agent")
        page.evaluate("() => document.getElementById('editSystemPromptBtn').click()")
        if width < 640:
            page.locator("#settingsTabAgent").click()
            page.locator("[data-settings-open-page=mcpSettings]").click()
        page.locator("#mcpAdd").click()
        form = page.locator(".mcp-form")
        form.locator("input[type=text]").first.fill("Studio")
        form.locator("input[type=url]").fill("https://studio.example/mcp")
        form.locator("input[type=password]").fill("test-key")
        form.scroll_into_view_if_needed()
        capture(page, "tools-add-" + mode)
        form.locator("button[type=submit]").click()
        rights = page.locator("#mcpList select")
        expect(rights.first).to_have_value("allow")
        expect(rights.last).to_have_value("ask")
        expect(page.locator("#mcpList input")).not_to_be_checked()
        expect(page.locator(".mcp-form")).to_have_count(0)
        page.locator("#mcpList").scroll_into_view_if_needed()
        assert page.locator("#mcpSettings").evaluate("e => e.scrollWidth <= e.clientWidth + 1")
        capture(page, "tools-settings-" + mode)
        page.evaluate("() => App.modalDialog.close(document.getElementById('systemPromptModal'))")
        page.locator("#attachTrigger").click()
        page.locator("#attachMcpOption").click()
        sheet = page.locator("#mcpDialog")
        sheet.locator(".text-link").click()
        expect(page.locator("#mcpAdd")).to_be_in_viewport()
        page.evaluate("() => App.modalDialog.close(document.getElementById('systemPromptModal'))")
        page.locator("#attachTrigger").click()
        page.locator("#attachMcpOption").click()
        expect(sheet.locator("input")).not_to_be_checked()
        sheet.locator(".mcp-row").click()
        expect(sheet.locator("input")).to_be_checked()
        capture(page, "tools-chat-" + mode)
        if width > 640:
            bounds = sheet.locator(".modal-content").bounding_box()
            assert abs(bounds["x"] + bounds["width"]/2 - width/2) < 12
        sheet.locator(".btn").click()
        expect(sheet).to_have_count(0)
        page.evaluate(r"""() => {
          const fetch = window.fetch;
          window.fetch = async (url, opts) => {
            if (String(url).endsWith('/hold')) {
              window.decision = JSON.parse(opts.body);
              return new Response('{"status":"ok"}', {headers:{'Content-Type':'application/json'}});
            }
            if (url !== '/agent') return fetch(url, opts);
            const body = JSON.parse(opts.body);
            const chat_id = body.chat_id, turn_id = 'e'.repeat(32);
            const encoder = new TextEncoder();
            return new Response(new ReadableStream({ start(c) {
              const send = (kind, data) => c.enqueue(encoder.encode('event: ' + kind + '\ndata: ' + JSON.stringify(data) + '\n\n'));
              send('accepted', {chat_id,turn_id});
              send('hold', {hold:{id:'ab1234567890',ask:'confirm',kind:'ask',request:'Studio · create_task',
                mcp:{host:'studio.example',hash:'5'.repeat(64),arguments:'{\n  "title": "Review the draft",\n  "due": "Friday"\n}'},
                timeout_seconds:1800,at:new Date().toISOString()}});
              window.finishCall = () => {
                const activity = {version:1,step_id:'completion:0',id:'call1',kind:'tool',status:'succeeded',
                  name:'call_mcp_tool',mcp_title:'Create task',mcp_server:'Studio'};
                const text = 'Added “Review the draft” for Friday.';
                send('activity', activity);
                send('delta', {text});
                send('final', {chat_id,turn_id,response:text,turn:{id:turn_id,status:'completed',position:1,
                  mode:'Agent',execution_mode:'agent',question:body.question,consensus:text,agent_activity:[activity],
                  agent_settings:{model_id:body.model_id}},bookmark_meta:{id:body.bookmark_id,title:body.question,
                  query:body.question,mode:'Agent',has_consensus:true}});
                c.close();
              };
            }}), {headers:{'Content-Type':'text/event-stream'}});
          };
        }""")
        page.locator("#questionInput").fill("Add a task to review the draft by Friday.")
        page.locator("#sendButton").click()
        card = page.locator("#agentHold .agent-ask-card")
        expect(card).to_be_visible()
        assert starts[0]["mcp_servers"] == [server["id"]]
        expect(card).to_contain_text("Studio · create_task")
        expect(card).to_contain_text("Review the draft")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        capture(page, "tools-approval-" + mode)
        card.locator(".agent-hold-continue").click()
        page.wait_for_function("() => window.decision?.action === 'continue'")
        assert page.evaluate("window.decision.mcp_hash") == "5" * 64
        page.evaluate("() => window.finishCall()")
        expect(page.locator("#agentAnswerBody")).to_contain_text("Review the draft")
        expect(card).to_have_count(0)
        assert not errors
    finally:
        context.close()
