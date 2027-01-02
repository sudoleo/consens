"""The real entry and login with local identity, mail, computer and admin fixtures."""
import time

import pytest
from playwright.sync_api import expect

from test_auth_dialog import LINK_CODE, LINK_PERSISTENCE, RECORDING_AUTH_STUB, _apple_offered
from test_connect_frontend import Computer, DARK, DESKTOP, PHONE_DARK, open_app, shot
from test_connect_real import serving
from test_phase4_frontend import FIREBASE_APP_STUB, FIREBASE_AUTH_STUB, _json, phase4_server  # noqa: F401


def login_page(browser, server, *, path="/app#connect", view=DESKTOP, sdk=RECORDING_AUTH_STUB, before="", extra=None):
    def routes(page):
        page.route("https://www.gstatic.com/firebasejs/9.22.0/firebase-auth.js",
                   lambda route: route.fulfill(content_type="application/javascript", body=sdk))
        if extra:
            extra(page)

    computer = Computer(access=("chatgpt",))
    context, page = open_app(browser, server, computer, view=view, uid=None, path=path, extra=routes,
                             handheld=view[0] < 700,
                             before=LINK_PERSISTENCE + _apple_offered(web=True) + before,
                             ready="() => !!window.App.openAuthModal")
    return context, page, computer


@pytest.mark.parametrize("provider", ["google", "apple"])
@pytest.mark.parametrize("redirect", [False, True])
def test_previously_synced_browser_continues_setup(browser, phase4_server, provider, redirect):
    # A same-origin redirect goes back to the URL Firebase was given.
    sdk = RECORDING_AUTH_STUB.replace('error.code = "auth/popup-closed-by-user";',
        'error.code = "auth/popup-blocked";' if redirect else
        'sessionStorage.setItem("e2e.uid","new"); return {user: makeUser("new")};')
    sdk = sdk.replace('window.__authCalls.push(["redirect", provider.providerId || "google.com"]);',
                      'sessionStorage.setItem("e2e.uid","new"); location.reload();')
    sdk = sdk.replace('return window.__redirectResult || null;', 'return {user:makeUser("new")};')
    before = """
        localStorage.setItem('consensio.settingsReset', '2026-10-12');
        localStorage.setItem('consensio.settingsSync.v1', JSON.stringify({owner:"previous", pending:[], base:5}));
    """
    if redirect:
        before += """let cfg; Object.defineProperty(window, 'FIREBASE_CONFIG',
            {get:()=>cfg, set:value=>{cfg={...value,authDomain:location.host}}});"""
    path = "/app#connect" if provider == "google" else "/app?connect=desktop"
    if provider == "apple" and redirect:
        path += "&port=52431&state=" + "a" * 64 + f"&opened={int(time.time() * 1000)}"
    context, page, computer = login_page(browser, phase4_server, before=before, sdk=sdk, path=path)
    try:
        page.click(f"#{provider}LoginButton")
        expect(page.locator("#connectDialog")).to_be_visible()
        expect(page.locator(".connect-account")).to_contain_text("new@example.invalid")
        assert page.evaluate("location.hash") == "" and "state=" not in page.url
        if "port=" in path:
            expect(page.locator("#connectDialog").get_by_role("button", name="Konto bestätigen")).to_be_visible()
        assert ("POST", "/agent/connect/pairings") not in computer.calls
    finally:
        context.close()


@pytest.mark.parametrize("provider,view", [("google", DESKTOP), ("apple", PHONE_DARK)])
def test_blocked_popup_falls_back_to_email_without_sending(browser, phase4_server, provider, view):
    sdk = RECORDING_AUTH_STUB.replace("auth/popup-closed-by-user", "auth/popup-blocked")
    before = """let cfg; Object.defineProperty(window,'FIREBASE_CONFIG',
        {get:()=>cfg,set:value=>{cfg={...value,authDomain:'accounts.example.invalid'}}});"""
    context, page, _ = login_page(browser, phase4_server, view=view, sdk=sdk, before=before)
    try:
        sent = []
        page.route("**/register", lambda r: (sent.append(r.request.post_data_json), _json(r, {"status": "check_inbox"})))
        page.click(f"#{provider}LoginButton")
        expect(page.locator("#authLead")).to_contain_text("blockiert")
        expect(page.locator("#sendLinkButton")).to_be_visible()
        assert sent == []
        shot(page, f"popup-{provider}")
        page.fill("#loginEmail", "person@example.invalid")
        page.click("#sendLinkButton")
        expect(page.locator("#registrationLoginButton")).to_be_visible()
        assert sent == [{"email": "person@example.invalid", "connect": "setup"}]
        shot(page, f"mail-{provider}")
        page.click("#registrationLoginButton")
        expect(page.locator("#loginPassword")).to_be_visible()
    finally:
        context.close()


@pytest.mark.parametrize("first,view", [(True, DESKTOP), (False, DARK), (True, PHONE_DARK)])
def test_setup_mail_confirmed_in_another_browser_then_switch_account(browser, phase4_server, first, view):
    spent = []
    def routes(page):
        page.route("**/auth/email-link/account", lambda route: _json(route, {"email": "reader@example.invalid"}))
        page.route("**/auth/email-link", lambda route: (spent.append(route.request.post_data_json),
                   _json(route, {"token": "custom-token-reader", "first": first})))

    sdk = RECORDING_AUTH_STUB.replace('uid + "@example.invalid"', 'uid + "@privaterelay.appleid.com"')
    sdk = sdk.replace("await window.__switchE2EUser(null);", "sessionStorage.removeItem('e2e.uid'); await window.__switchE2EUser(null);")
    context, page, computer = login_page(browser, phase4_server, view=view, sdk=sdk, extra=routes,
                                         path=f"/app#signin={LINK_CODE}&connect={int(time.time())}")
    try:
        expect(page.locator("#linkConfirmButton")).to_be_enabled()
        assert not spent and LINK_CODE not in page.url
        page.click("#linkConfirmButton")
        dialog = page.locator("#connectDialog")
        expect(dialog).to_be_visible()
        assert spent == [{"code": LINK_CODE}]
        expect(dialog.locator(".connect-account")).to_contain_text("reader@privaterelay.appleid.com")
        assert ("POST", "/agent/connect/pairings") not in computer.calls
        assert dialog.locator(".connect-frame").evaluate("el => el.clientHeight") >= (558 if view[0] == 390 else 540)
        shot(page, f"setup-{view[0]}-{view[2]}" if view[0] > 700 else "setup-phone-dark")
        dialog.locator(".connect-account button").click()
        expect(page.locator("#appConfirmDialog")).to_contain_text("reader@privaterelay.appleid.com")
        with page.expect_event("domcontentloaded"):
            page.click("#appConfirmDialog .confirm-accept")
        expect(page.locator("#loginModal")).to_be_visible()
        expect(page).to_have_url(phase4_server + "/app#connect")
        assert ("POST", "/agent/connect/pairings") not in computer.calls
    finally:
        context.close()


@pytest.mark.parametrize("signed_in", [False, True])
def test_setup_mail_in_a_tab_that_recognises_the_address(browser, phase4_server, signed_in):
    spent = []
    def routes(page):
        page.route("**/auth/email-link/account", lambda route: _json(route, {"email": "new@example.invalid"}))
        page.route("**/auth/email-link", lambda route: (spent.append(route.request.post_data_json),
                   _json(route, {"token": "custom-token-new", "first": False})))

    before = "localStorage.setItem('consensio.authEmail', 'new@example.invalid');"
    if signed_in:
        before += "window.__E2E_INITIAL_UID = 'already';"
    context, page, computer = login_page(browser, phase4_server, before=before, extra=routes,
        path=f"/app?lang=en#signin={LINK_CODE}&connect={int(time.time())}")
    try:
        if signed_in:
            expect(page.get_by_text("You’re already logged in.", exact=True)).to_be_visible()
            page.wait_for_function("() => App.connect?.status() === 'ready'")
            expect(page.locator("#connectDialog")).to_be_hidden()
            assert not page.evaluate("App.connectTarget()")
            assert not spent and ("POST", "/agent/connect/pairings") not in computer.calls
            return
        row = page.locator("#connectDialog .connect-account")
        expect(row).to_contain_text("new@example.invalid")
        expect(row.locator("button")).to_have_text("Switch account")
        assert spent == ([] if signed_in else [{"code": LINK_CODE}])
        assert ("POST", "/agent/connect/pairings") not in computer.calls
    finally:
        context.close()


def test_help_and_admin_fit_desktop_and_phone(browser, tmp_path):
    with serving(tmp_path, CONNECT_CHATGPT="all") as (base, _):
        for width, height, theme in (DESKTOP, DARK, PHONE_DARK):
            context = browser.new_context(viewport={"width": width, "height": height}, locale="de-DE", color_scheme=theme)
            context.add_init_script('window.__E2E_INITIAL_UID = "admin";')
            for name, script in [("app", FIREBASE_APP_STUB), ("auth", FIREBASE_AUTH_STUB)]:
                context.route(f"https://www.gstatic.com/firebasejs/11.0.1/firebase-{name}.js",
                              lambda r, _request, body=script: r.fulfill(content_type="application/javascript", body=body))
            context.route("https://cloud.umami.is/**", lambda route: route.fulfill(body=""))
            context.route("**/api/admin/**", lambda r: _json(r, {}))
            counts = {"windows": {"steps": {"opened": 12, "plan_chosen": 10, "line": 8, "computer_connected": 6,
                       "access_decided": 6, "provider_ready": 5, "setup_done": 5, "first_answer": 4}, "exits": {"line": {"pairing": 1}}},
                      "mac": {"steps": {"opened": 8, "plan_chosen": 6, "line": 5, "computer_connected": 4,
                              "access_decided": 4, "provider_ready": 4, "setup_done": 4, "first_answer": 3}}}
            context.route("**/api/admin/connect-funnel", lambda r: _json(r, counts))
            page = context.new_page()
            try:
                page.goto(base + "/de/help/connect#browser")
                expect(page.locator("#browser")).to_be_visible()
                page.locator("#setup-title").evaluate("el => el.scrollIntoView({block:'start'})")
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
                shot(page, f"hilfe-{width}-{theme}")
                page.goto(base + "/admin")
                expect(page.locator('[data-milestone="opened"] td').first).to_have_text("12")
                expect(page.locator('[data-milestone="opened"] td').last).to_have_text("—")
                page.locator("#setupExits summary").click()
                page.locator("#setupCounts").evaluate("el => el.scrollIntoView({block:'center'})")
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
                shot(page, f"admin-{width}-{theme}")
            finally:
                context.close()


def test_setup_measurement_is_explained_before_public_access(browser, tmp_path):
    with serving(tmp_path, CONNECT_ACCESS="testers", CONNECT_CHATGPT="all") as (base, _):
        context = browser.new_context(locale="en-US", viewport={"width": 320, "height": 568})
        context.route("https://cloud.umami.is/**", lambda route: route.fulfill(body=""))
        page = context.new_page()
        try:
            for path, phrase in (("/privacy", "the furthest step you reached"),
                                 ("/de/privacy", "den am weitesten erreichten Schritt")):
                page.goto(base + path)
                paragraph = page.locator("p").filter(has_text=phrase)
                expect(paragraph).to_be_visible()
                expect(paragraph).to_contain_text("Umami")
                assert paragraph.evaluate("p => p.scrollWidth <= p.clientWidth + 1")
        finally:
            context.close()
