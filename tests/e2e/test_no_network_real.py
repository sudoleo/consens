"""A message sent without network waits over the field and goes out once, in a chat
at consens as in one on the user's own computer: the world of test_chat_seam_real.py,
whose browser loses its connection here.
"""
import re

import pytest
from playwright.sync_api import expect
from test_chat_seam_real import READY, SLOW, TURNS, attach, pick, settled, shown_id, world  # noqa: F401 - pytest finds the server here
from test_connect_checks_real import DESKTOP, ask, open_page, snap
from test_connect_frontend import DARK, PHONE, PHONE_DARK, suffix
from test_desktop_chat_frontend import remember_account

ROW = "#agentQueue .is-outbox"
WAITS = "Wartet auf die Verbindung"
STORED = "() => App.deviceStore.area('outbox', { most: 10, days: 7, chars: 30000000, strict: true }).all()"
# Not the page itself, so that it can be loaded anew.
API = re.compile(r"/(agent|chats|connect/d/[^/]+)(/|\?|$)")
VIEWS = pytest.mark.parametrize("view", [DESKTOP, PHONE], ids=suffix)
SIDES = pytest.mark.parametrize("own", [False, True], ids=["consens", "computer"])


@pytest.fixture()
def view():
    return DESKTOP


@pytest.fixture()
def page(browser, world, view):  # noqa: F811
    page = open_page(browser, world[0], view)
    page.set_default_timeout(15000)
    page.wait_for_function(READY, timeout=30000)
    yield page
    page.context.close()


def asked(page):
    return page.evaluate("""() => [...document.querySelectorAll('#threadHistory .thread-history-question, #threadAsk')]
      .map(node => (node.querySelector('[data-question]')?.dataset.question || node.querySelector('.thread-ask-bubble')?.innerText || '').trim()).filter(Boolean)""")


def over(page):
    """Answered, whether this page followed the answer or found it saved already."""
    page.wait_for_function("() => { const run = App.runRegistry.visible(); return !(run && App.runRegistry.isExecuting(run.runId)); }", timeout=30000)
    expect(page.locator("#agentAnswerBody")).to_contain_text("Hello")


def tag(own, view):
    return f"{'computer' if own else 'consens'}-{suffix(view)}"


@SIDES
@VIEWS
def test_it_waits_for_the_network_and_goes_out_by_itself(page, own, view):
    pick(page, own)
    page.context.set_offline(True)
    ask(page, "How long do eggs take?")
    row = page.locator(ROW)
    expect(row).to_contain_text(WAITS, timeout=2000)
    expect(page.locator("#questionInput")).to_have_value("")
    assert not shown_id(page), "its chat begins when it goes out"
    snap(page, f"netz-1-neu-{tag(own, view)}")
    page.context.set_offline(False)
    expect(page.locator("#agentAnswerBody")).to_contain_text("Hello", timeout=20000)
    settled(page)
    expect(row).to_have_count(0)
    assert shown_id(page).startswith("pc_") is own
    assert asked(page) == ["How long do eggs take?"]

    page.context.set_offline(True)
    ask(page, "And soft ones?")
    expect(row).to_contain_text(WAITS, timeout=2000)
    snap(page, f"netz-2-im-chat-{tag(own, view)}")
    row.get_by_role("button", name="Wartende Nachricht ändern").click()
    expect(page.locator("#questionInput")).to_have_value("And soft ones?")
    expect(row).to_have_count(0)
    page.locator("#questionInput").fill("And hard ones?")
    page.locator("#sendButton").click()
    expect(row).to_contain_text("And hard ones?")
    page.context.set_offline(False)
    expect(page.locator("#threadAsk")).to_contain_text("And hard ones?", timeout=20000)
    over(page)
    page.wait_for_timeout(1500)
    assert asked(page) == ["How long do eggs take?", "And hard ones?"]
    snap(page, f"netz-3-angekommen-{tag(own, view)}")


def test_a_portal_and_then_an_empty_receipt_do_not_take_the_question(page):
    pick(page, False)
    page.context.set_offline(True)
    ask(page, "How long do eggs take?")
    expect(page.locator(ROW)).to_contain_text(WAITS)
    [[key, item]] = page.evaluate(STORED)
    requests = []

    def interrupted(route):
        requests.append(route.request.post_data_json)
        if len(requests) > 2:
            route.continue_()
            return
        # The next attempt waits until we have checked the stored message.
        page.evaluate("() => Object.defineProperty(navigator, 'onLine', {value: false, configurable: true}) && true")
        if len(requests) == 1:
            route.fulfill(content_type="text/html", body="<title>Sign in</title>")
        else:
            route.fulfill(json={})

    page.route("**/agent", interrupted)
    page.context.set_offline(False)
    for probe in (False, True):
        page.wait_for_function("() => !navigator.onLine")
        page.wait_for_function("id => !App.connectOutbox.waiting(id).some(row => row.sending)", arg=key)
        [[_, kept]] = page.evaluate(STORED)
        assert kept["tried"] and kept["id"] == item["id"]
        assert bool(requests[-1].get("recover_only")) is probe
        page.evaluate("() => { delete navigator.onLine; window.dispatchEvent(new Event('online')); }")
    expect(page.locator("#agentAnswerBody")).to_contain_text("Hello", timeout=20000)
    settled(page)
    assert asked(page) == ["How long do eggs take?"]
    assert page.evaluate(STORED) == []
    assert [bool(body.get("recover_only")) for body in requests] == [False, True, True, False]
    assert {body["client_request_id"] for body in requests} == {item["id"]}


@pytest.mark.parametrize("view", [DARK], ids=suffix)
def test_the_waiting_row_reads_well_in_the_dark(page, view):
    pick(page, False)
    page.context.set_offline(True)
    ask(page, "How long do eggs take?")
    expect(page.locator(ROW)).to_contain_text(WAITS, timeout=2000)
    snap(page, f"netz-1-neu-{tag(False, view)}")


@SIDES
def test_it_outlives_a_reload_and_goes_out_from_one_of_two_tabs(page, own):
    pick(page, own)
    ask(page, "One")
    settled(page)
    chat = shown_id(page)
    context, sent = page.context, []

    def note(request):
        if request.method == "POST" and re.search(r"/(agent|send|turns?|messages?)$", request.url):
            sent.append(request.post_data_json or {})

    context.on("request", note)
    # The browser believes it is online: the network leads nowhere.
    context.route(API, lambda route: route.abort())
    ask(page, "Two")
    expect(page.locator(ROW)).to_contain_text(WAITS, timeout=8000)
    [[key, _]] = page.evaluate(STORED)
    page.reload(wait_until="domcontentloaded")
    other = context.new_page()
    other.goto(page.url, wait_until="domcontentloaded")
    for tab in (page, other):
        tab.wait_for_function("id => Boolean(window.App?.connectOutbox?.waiting(id).length)", arg=key, timeout=20000)
    context.unroute(API)
    for tab in (page, other):
        tab.evaluate("() => window.dispatchEvent(new Event('online'))")
    # Of the store, not of what a tab last drew. Soon after the network is back, not with the next look by the clock.
    for _ in range(50):
        if not page.evaluate(STORED):
            break
        page.wait_for_timeout(200)
    assert page.evaluate(STORED) == []
    for tab in (page, other):
        tab.evaluate("id => window.openBookmark(id)", chat)
        expect(tab.locator("#threadAsk")).to_contain_text("Two", timeout=20000)
        over(tab)
        assert asked(tab) == ["One", "Two"]
        expect(tab.locator(ROW)).to_have_count(0)
    names = {body["client_request_id"] for body in sent if body.get("client_request_id")}
    assert len(names) == 1, "the same message under the same name"
    other.close()


@SIDES
def test_edit_offline_in_the_other_tab_and_keep_both_drafts(page, own):
    remember_account(page)
    pick(page, own)
    ask(page, "Meet at the lake")
    settled(page)
    chat = shown_id(page)
    other = page.context.new_page()
    other.goto(page.url, wait_until="domcontentloaded")
    expect(other.locator("#agentAnswerBody")).to_contain_text("Hello", timeout=20000)
    field, second = page.locator("#questionInput"), other.locator("#questionInput")
    second.fill("Way home")
    field.fill("Meet at the kiosk")
    page.reload(wait_until="domcontentloaded")
    page.wait_for_function(READY)
    expect(field).to_have_value("Meet at the kiosk")
    expect(second).to_have_value("Way home")
    page.context.set_offline(True)
    try:
        page.locator("#sendButton").click()
        expect(other.locator(ROW)).to_contain_text(WAITS)
        other.locator(ROW).get_by_role("button", name="Wartende Nachricht ändern").click()
        expect(page.locator(ROW)).to_have_count(0)
        expect(second).to_have_value(re.compile("Meet at the kiosk"))
        assert "Way home" in second.input_value()
        ask(other, "Meet at the boathouse")
        expect(other.locator(ROW)).to_contain_text(WAITS)
        field.fill("At two")
    finally:
        page.context.set_offline(False)
    expect(other.locator("#threadAsk")).to_contain_text("Meet at the boathouse", timeout=20000)
    over(other)
    expect(page.locator(ROW)).to_have_count(0)
    page.reload(wait_until="domcontentloaded")
    expect(page.locator("#threadAsk")).to_contain_text("Meet at the boathouse", timeout=20000)
    over(page)
    expect(field).to_have_value("At two")
    assert shown_id(page) == chat
    assert asked(page) == ["Meet at the lake", "Meet at the boathouse"]
    assert page.evaluate(STORED) == []
    other.close()


@pytest.mark.parametrize("view", [PHONE_DARK, (320, 568, "light")], ids=lambda v: str(v[0]))
def test_paused_follow_up_and_draft_survive_reload_separately(page, view):
    remember_account(page)
    pick(page, True)
    ask(page, "Radausflug")
    settled(page)
    chat = shown_id(page)
    ask(page, "slow deaf")
    expect(page.locator("#agentAnswerBody")).to_contain_text(SLOW, timeout=15000)
    note = "Ergänze einen Pausenort"
    more = view[0] == 320
    extra = "Zeig die Strecke auf einer Karte"
    for text in [note, extra] if more else [note]:
        with page.expect_response(re.compile("/notes")):
            ask(page, text)
        expect(page.locator("#agentQueue")).to_contain_text(text)
    # A second click within 450 ms of Send intentionally does not stop the run.
    page.wait_for_timeout(550)
    page.locator("#sendButton").click()
    settled(page)
    paused = page.locator('#agentQueue [data-state="paused"]')
    expect(paused.first).to_contain_text(note)
    field = page.locator("#questionInput")
    field.fill("Start um neun")
    page.reload(wait_until="domcontentloaded")
    expect(paused.first).to_contain_text(note, timeout=15000)
    expect(field).to_have_value("Start um neun")
    if more:
        expect(paused).to_have_count(2)
        all_messages = page.locator("#agentQueue .agent-queue-all")
        expect(all_messages).to_be_visible()
        for title in [note, extra]:
            if title == extra:
                paused.last.locator(".agent-queue-now").first.tap()
            expect(paused.first).to_contain_text(title)
            last = paused.last.bounding_box()
            assert last["y"] + last["height"] <= all_messages.bounding_box()["y"] + 1
        snap(page, "pause-nach-umsortieren")
        paused.first.locator(".agent-queue-remove").tap()
        expect(paused).to_have_count(1)
        expect(paused).to_contain_text(note)
        expect(all_messages).to_have_count(0)
    resume = paused.locator(".agent-queue-now")
    remove = paused.locator(".agent-queue-remove")
    expect(resume).to_be_visible()
    expect(remove).to_be_visible()
    send, cross = resume.bounding_box(), remove.bounding_box()
    assert abs(send["y"] + send["height"] / 2 - cross["y"] - cross["height"] / 2) < 2
    assert send["x"] + send["width"] <= cross["x"] + 1 and cross["x"] + cross["width"] <= view[0]
    snap(page, f"pause-nach-neuladen-{view[0]}")
    resume.tap()
    expect(page.locator("#threadAsk")).to_contain_text(note, timeout=20000)
    over(page)
    page.reload(wait_until="domcontentloaded")
    expect(page.locator("#threadAsk")).to_contain_text(note, timeout=20000)
    over(page)
    expect(field).to_have_value("Start um neun")
    expect(paused).to_have_count(0)
    assert page.evaluate(TURNS, chat).count([note, "completed"]) == 1


@SIDES
def test_reloading_during_delivery_releases_the_old_tabs_claim(page, own):
    pick(page, own)
    ask(page, "One")
    settled(page)
    chat = shown_id(page)
    page.context.set_offline(True)
    ask(page, "Two")
    expect(page.locator(ROW)).to_contain_text(WAITS)
    [[_, item]] = page.evaluate(STORED)
    # Reload exactly after IndexedDB commits the claim, before a response
    # (or even the POST) can reach the tab. No unload handler can finish it.
    page.evaluate("""() => {
        const fetch = window.fetch;
        window.fetch = (url, init) => {
            if (String(url).endsWith('/agent') && init?.method === 'POST') {
                window.__held = true;
                return new Promise(() => {});
            }
            return fetch(url, init);
        };
    }""")
    page.context.set_offline(False)
    page.wait_for_function("() => window.__held")
    [[_, held]] = page.evaluate(STORED)
    assert held["tried"] and held["lease"] > page.evaluate("Date.now()")
    sent = []
    page.on("request", lambda r: sent.append(r.post_data_json) if r.method == "POST" and r.url.endswith("/agent") else None)
    with page.expect_request(lambda r: r.method == "POST" and r.url.endswith("/agent") and not r.post_data_json.get("recover_only"), timeout=15000):
        page.reload(wait_until="domcontentloaded")
    page.wait_for_function(f"async () => !(await ({STORED})()).length", timeout=10000)
    page.evaluate("id => window.openBookmark(id)", chat)
    expect(page.locator("#threadAsk")).to_contain_text("Two", timeout=20000)
    over(page)
    assert asked(page) == ["One", "Two"]
    assert sent[0].get("recover_only")
    assert len([body for body in sent if not body.get("recover_only")]) == 1
    assert {body["client_request_id"] for body in sent} == {item["id"]}


@SIDES
def test_lost_receipt_after_one_upload_is_recovered_in_two_tabs(page, own):
    pick(page, own)
    ask(page, "One")
    settled(page)
    chat = shown_id(page)
    context, uploads, sent = page.context, [], []

    def note(request):
        if request.method == "POST" and request.url.endswith("/agent"):
            sent.append(request.post_data_json)
        if (request.method == "PUT" and "/files/" in request.url) or (request.method == "POST" and request.url.endswith("/files")):
            uploads.append(request.url)

    def lose_receipt(route):
        # Only the response is lost. The service has saved the complete answer.
        response = route.fetch()
        assert response.ok and "event: final" in response.text()
        page.evaluate("() => { Object.defineProperty(navigator, 'onLine', {value: false, configurable: true}); window.__lostReceipt = true; }")
        route.abort()

    context.on("request", note)
    page.route("**/agent", lose_receipt, times=1)
    page.locator("#questionInput").fill("Read this")
    attach(page, "plan.txt")
    context.set_offline(True)
    page.evaluate("""() => {
      document.querySelector('#questionInput').dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', bubbles:true, cancelable:true}));
      document.querySelector('#sendButton').click();
    }""")
    expect(page.locator(ROW)).to_have_count(1)
    expect(page.locator("#questionInput")).to_have_value("")
    [[key, _]] = page.evaluate(STORED)
    context.set_offline(False)
    page.wait_for_function("id => window.__lostReceipt && App.connectOutbox.waiting(id).some(row => !row.sending && !row.editable)", arg=key, timeout=30000)
    [[_, item]] = page.evaluate(STORED)
    assert len(uploads) == len(item["fileIds"]) == 1
    assert item["tried"] and not item["lease"]
    assert sent[0]["question"] == "Read this"

    # Both pages must load the same uncertain delivery before either may ask for it.
    context.add_init_script("Object.defineProperty(navigator, 'onLine', {value: false, configurable: true})")
    page.reload(wait_until="domcontentloaded")
    other = context.new_page()
    other.goto(page.url, wait_until="domcontentloaded")
    for tab in (page, other):
        tab.wait_for_function("id => window.App?.connectOutbox?.waiting(id).length === 1", arg=key)
    # The open chat can also follow the run independently of the outbox.
    before = len(sent)
    for tab in (page, other):
        tab.evaluate("() => { delete navigator.onLine; window.dispatchEvent(new Event('online')); }")
    for tab in (page, other):
        tab.wait_for_function("id => !App.connectOutbox.waiting(id).length", arg=key, timeout=20000)
        tab.evaluate("id => window.openBookmark(id)", chat)
        expect(tab.locator("#threadAskAttachments")).to_contain_text("plan.txt", timeout=20000)
        over(tab)
        assert asked(tab) == ["One", "Read this"]
    assert page.evaluate(STORED) == []
    assert len(uploads) == 1
    assert len(sent) > before and all(body.get("recover_only") for body in sent[1:]), sent
    for body in sent:
        assert body["client_request_id"] == item["id"]
        assert body["file_ids"] == item["fileIds"]
    other.close()


@SIDES
def test_a_first_message_with_a_file_is_taken_back_or_arrives_whole(page, own):
    pick(page, own)
    page.locator("#questionInput").fill("Look at this")
    attach(page, "plan.txt")
    page.context.set_offline(True)
    page.locator("#sendButton").click()
    row = page.locator(ROW)
    expect(row).to_contain_text("Wartet auf die Verbindung, mit 1 Datei")
    row.get_by_role("button", name="Wartende Nachricht ändern").click()
    expect(page.locator("#questionInput")).to_have_value("Look at this")
    assert page.evaluate("() => window.pendingAttachments.map(file => file.name)") == ["plan.txt"]
    page.wait_for_timeout(700)
    page.locator("#sendButton").click()
    expect(row).to_have_count(1)
    page.context.set_offline(False)
    settled(page)
    expect(page.locator("#threadAskAttachments")).to_contain_text("plan.txt")
    page.wait_for_timeout(700)
    page.locator("#newRunButton").click()
    page.context.set_offline(True)
    ask(page, "Never mind")
    row.get_by_role("button", name="Wartende Nachricht entfernen").click()
    expect(row).to_have_count(0)
    page.context.set_offline(False)
    page.wait_for_timeout(1500)
    assert not shown_id(page)


def note_consens(context, sent):
    """What consens itself is told, by every tab."""
    context.on("request", lambda request: sent.append(request.post_data or "")
               if request.method == "POST" and re.search(r"//[^/]+/(agent|chats)(/|$)", request.url) else None)


def waits_for_two(page, words):
    row = page.locator(ROW)
    expect(row).to_have_count(2)
    assert sorted(row.locator(".agent-queue-text").all_inner_texts()) == sorted(words)


def test_two_tabs_begin_two_chats_and_each_goes_its_own_way(page):
    context, sent = page.context, []
    pick(page, True)
    other = context.new_page()
    other.goto(page.url, wait_until="domcontentloaded")
    other.wait_for_function(READY, timeout=30000)
    pick(other, False)
    note_consens(context, sent)
    context.set_offline(True)
    ask(page, "Only for my computer")
    expect(other.locator(ROW)).to_have_count(1)
    ask(other, "Something for consens")
    for tab in (page, other):
        waits_for_two(tab, ["Only for my computer", "Something for consens"])
    context.set_offline(False)
    for tab in (page, other):
        expect(tab.locator(ROW)).to_have_count(0, timeout=20000)
    for _ in range(50):
        if page.evaluate(STORED) == [] and any("Something for consens" in body for body in sent):
            break
        page.wait_for_timeout(200)
    page.wait_for_timeout(1000)
    assert any("Something for consens" in body for body in sent)
    assert not any("Only for my computer" in body for body in sent), "words for the computer go to the computer"
    assert page.evaluate(STORED) == []
    other.close()


@pytest.mark.parametrize("view", [DESKTOP, DARK, PHONE], ids=suffix)
def test_a_new_chat_begun_beside_one_that_waits_is_a_chat_of_its_own(page, view):
    pick(page, False)
    page.context.set_offline(True)
    ask(page, "How long do eggs take?")
    ask(page, "And soft ones?")
    row = page.locator(ROW)
    expect(row).to_have_count(1)
    expect(row).to_contain_text("And soft ones?")
    page.locator("#newRunButton").evaluate("button => button.click()")
    ask(page, "Where is Lisbon?")
    waits_for_two(page, ["How long do eggs take? And soft ones?", "Where is Lisbon?"])
    snap(page, f"netz-4-zwei-neue-{suffix(view)}")
    page.context.set_offline(False)
    expect(row).to_have_count(0, timeout=20000)
    page.wait_for_function("() => new Set(App.runRegistry.list().map(run => run.metadata.chatId).filter(Boolean)).size === 2", timeout=20000)


def test_a_message_with_another_model_does_not_join_the_one_that_waits(page):
    pick(page, True)
    page.context.set_offline(True)
    ask(page, "Only for my computer")
    pick(page, False)
    ask(page, "Something for consens")
    expect(page.locator("body")).to_contain_text("Hier wartet schon eine Nachricht mit anderen Einstellungen. Diese bleibt im Feld.")
    expect(page.locator("#questionInput")).to_have_value("Something for consens")
    expect(page.locator(ROW)).to_have_count(1)
    snap(page, "netz-5-andere-wahl")
