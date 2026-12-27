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
        form.get_by_role("button", name="Mit Schlüssel" if lang == "de" else "Use a key").click()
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
            field = page.locator(".input-section").bounding_box()
            assert abs(bounds["x"] + bounds["width"]/2 - field["x"] - field["width"]/2) < 2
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
        assert page.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth")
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


@pytest.mark.parametrize("width,dark,lang,popup", [(1280, False, "de", True), (1280, True, "en", True),
                                                     (390, False, "de", True), (390, True, "de", False)])
def test_sign_in_at_the_service_and_come_back(browser, phase4_server, width, dark, lang, popup):
    """The service is a page of its own here; the page it returns to is the real one."""
    words = {"de": ("Anmelden", "Zulassen", "Neu anmelden"), "en": ("Sign in", "Allow", "Sign in again")}[lang]
    servers, started, finished, errors = [], [], [], []
    server = {"id": "d" * 32, "name": "Studio", "host": "studio.example", "default": False, "tools": [
        {"name": "list_tasks", "title": "List tasks", "right": "allow", "description": "Open tasks", "hash": "1" * 64}]}
    state = "s" * 43

    def connections(route):
        if route.request.method == "POST":
            return _json(route, {"needs": "sign_in"})
        _json(route, {"servers": servers, "selected": None})

    def start(route):
        started.append(route.request.post_data_json)
        doubts = {"at": "login.example", "to": "studio.example", "foreign": True, "unnamed": True}
        _json(route, {"attempt": str(len(started)), "url": f"https://login.example/authorize?state={state}",
                      "ask": doubts if "address" in started[-1] else None})

    def finish(route):
        finished.append((route.request.post_data_json, route.request.headers.get("origin")))
        servers[:] = [{**server, "attempt": str(len(started))}]
        _json(route, {"id": server["id"], "mode": started[-1]["mode"]})

    def login(route):
        back = f"{phase4_server}/agent/mcp/oauth/callback?code=c0de&state={state}&iss=https://login.example&other=x"
        route.fulfill(content_type="text/html", body=f"""<!doctype html><title>Studio</title>
            <script>document.title = window.opener ? 'has a handle' : 'alone'</script><a href="{back}">{words[1]}</a>""")

    def routes(page):
        page.route("**/user_status", lambda r: _json(r, {"tier": "pro", "is_pro": True, "agent_access": True,
                                                         "ai_consent": True, "mcp_enabled": True}))
        page.route("**/agent/models", lambda r: _json(r, CATALOG))
        page.context.route("**/agent/mcp", connections)
        page.context.route("**/agent/mcp/*", lambda r: _json(r, servers[0]))
        page.context.route("**/agent/mcp/oauth/start", start)
        page.context.route("**/agent/mcp/oauth/finish", finish)
        page.context.route("https://login.example/**", login)

    context, page = _real_firebase_page(browser, phase4_server, path="/app?lang=" + lang, before_goto=routes,
                                        init_script=None if popup else "window.open = () => null;")
    context.on("weberror", lambda e: errors.append(str(e.error)))
    mode = f"{width}-{'dark' if dark else 'light'}-{lang}"
    try:
        page.set_viewport_size({"width": width, "height": 844})
        page.emulate_media(color_scheme="dark" if dark else "light")

        def theme():
            page.evaluate("""dark => {
              document.documentElement.classList.toggle('dark-mode', dark);
              document.body.classList.toggle('dark-mode', dark);
            }""", dark)

        theme()
        page.wait_for_function("() => App.mcpAccount && App.agentChat?.canUse()")
        page.evaluate("() => document.getElementById('editSystemPromptBtn').click()")
        if width < 640:
            page.locator("#settingsTabAgent").click()
            page.locator("[data-settings-open-page=mcpSettings]").click()
        page.locator("#mcpAdd").click()
        form = page.locator(".mcp-form")
        form.scroll_into_view_if_needed()
        expect(form.locator(".mcp-service")).to_have_count(7)
        expect(form.locator("input[type=password]")).to_be_hidden()
        assert page.locator("#mcpSettings").evaluate("e => e.scrollWidth <= e.clientWidth + 1")
        # Every button keeps its words on one line.
        assert form.locator(".mcp-actions button").evaluate_all("b => b.every(e => e.offsetHeight < 45)")
        capture(page, "sign-in-services-" + mode)
        form.locator("input[type=url]").fill("https://studio.example/mcp")
        submit = form.locator("button[type=submit]")
        submit.click()
        expect(submit).to_have_text(words[0])
        capture(page, "sign-in-needed-" + mode)
        submit.click()
        asked = page.locator("#appConfirmDialog")
        expect(asked).to_be_visible()
        expect(asked.locator("#appConfirmBody")).to_contain_text("login.example")
        # The window that opened with the click does not lie over the question.
        page.wait_for_timeout(300)
        assert context.pages == [page]
        capture(page, "sign-in-ask-" + mode)
        if popup:
            with context.expect_page() as opened:
                asked.locator(".confirm-accept").click()
            there = opened.value
        else:
            asked.locator(".confirm-accept").click()
            page.wait_for_url("https://login.example/**")
            there = page
        expect(there).to_have_title("alone")
        assert started == [{"name": "", "address": "https://studio.example/mcp",
                            "mode": "window" if popup else "page"}]
        if popup:
            capture(page, "sign-in-waiting-" + mode)
            with there.expect_event("close"):
                there.get_by_text(words[1]).click()
        else:
            there.get_by_text(words[1]).click()
            page.wait_for_url(phase4_server + "/app")
            theme()
        # Exactly the four fields, from this origin.
        assert finished == [({"state": state, "code": "c0de", "iss": "https://login.example"}, phase4_server)]
        row = page.locator("#mcpList .mcp-server")
        expect(row).to_be_visible()
        expect(row).to_contain_text("Studio")
        if popup:
            expect(row).to_have_attribute("open", "")
        expect(form).to_have_count(0)
        capture(page, "sign-in-done-" + mode)

        # Later the service lets it run out.
        servers[:] = [{**server, "sign_in": "expired"}]
        page.evaluate("() => App.modalDialog.close(document.getElementById('systemPromptModal'))")
        page.evaluate("() => document.getElementById('editSystemPromptBtn').click()")
        if width < 640:
            page.locator("#settingsTabAgent").click()
            page.locator("[data-settings-open-page=mcpSettings]").click()
        # The list loads when it enters view.
        page.locator("#mcpSettings").scroll_into_view_if_needed()
        again = page.locator("#mcpList summary button")
        expect(again).to_have_text(words[2])
        again.scroll_into_view_if_needed()
        capture(page, "sign-in-expired-" + mode)
        again.click()
        if popup:
            page.wait_for_function("() => document.getElementById('mcpStatus').textContent")
        else:
            page.wait_for_url("https://login.example/**")
        assert started[-1] == {"id": server["id"], "mode": "window" if popup else "page"}
        assert not errors
    finally:
        context.close()


@pytest.mark.parametrize("dark,lang", [(False, "de"), (True, "en")])
def test_the_page_after_a_failed_sign_in_says_so_and_leads_back(browser, phase4_server, dark, lang):
    context = browser.new_context(viewport={"width": 390, "height": 844}, locale=lang,
                                  color_scheme="dark" if dark else "light")
    page = context.new_page()
    violations = []
    page.on("console", lambda m: violations.append(m.text) if "Content Security Policy" in m.text else None)
    try:
        page.goto(phase4_server + "/agent/mcp/oauth/callback?error=access_denied&state=<img src=x>")
        expect(page.locator("#back")).to_be_visible()
        expect(page.locator("#status")).to_contain_text("nicht geklappt" if lang == "de" else "didn’t work")
        assert page.url.endswith("/oauth/callback")
        assert page.locator("img").count() == 0 and not violations
        capture(page, f"sign-in-failed-390-{'dark' if dark else 'light'}-{lang}")
    finally:
        context.close()
