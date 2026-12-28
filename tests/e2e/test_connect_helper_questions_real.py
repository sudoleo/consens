"""Both questions travel through Connect, from the fake plans to the built page."""
import json

from playwright.sync_api import expect
from test_connect_access_real import Person, sends, server  # noqa: F401
from test_connect_frontend import reading
from test_connect_helpers_frontend import opened
from test_connect_real import DESKTOP, Device


def test_a_reload_keeps_identical_questions_separate(browser, server, tmp_path):
    desk = Device(browser, server, DESKTOP, tmp_path, "questions")
    page, person = desk.page, None
    try:
        person = Person(server, tmp_path / "home", page.evaluate("() => App.connectSetup.newPairing()")["code"])
        page.wait_for_function("""async () => {
            await App.connect.load({ force: true });
            return App.connect.devices()[0]?.providers.claude?.state === 'ready';
        }""", polling=200)
        page.evaluate("id => App.agentChat.choosePlan(App.connect.entry('plan:claude:opus#' + id))", person.device)
        page.wait_for_function("id => App.connectAccess.of(id)?.key.state === 'allowed'", arg=person.device)
        sends(page, "delegate " + json.dumps([{"title": name, "task": "choose"} for name in ("Logo", "Banner")]))
        rows = opened(page, 2)
        for row in rows.all():
            expect(row).to_contain_text("Wartet auf dich", timeout=20000)

        page.reload()
        desk.ready()
        page.locator(".sidebar .bookmark").first.click()
        # The expanded bar survives a reload in this tab.
        expect(page.locator("#helperBar .helper-bar-line")).to_have_attribute("aria-expanded", "true")
        expect(rows).to_have_count(2)
        rows.filter(has_text="Banner").click()
        banner = reading(page, "Banner")
        expect(banner.locator(".agent-hold-title")).to_have_text("Which colour?")
        banner.get_by_role("button", name="Red", exact=True).click()
        expect(banner.locator(".helper-answer")).to_contain_text('"picked":[1]', timeout=20000)
        # If focus fell back to the page, Escape would stop both helpers.
        expect(banner.locator(".helper-body")).to_be_focused()
        page.keyboard.press("Escape")
        expect(banner).to_be_hidden()
        expect(rows.filter(has_text="Logo")).to_contain_text("Wartet auf dich")
        rows.filter(has_text="Logo").click()
        logo = reading(page, "Logo")
        expect(logo.locator(".agent-hold-title")).to_have_text("Which colour?")
        expect(logo.get_by_role("button", name="Blue", exact=True)).to_be_enabled()
        assert not desk.errors
    finally:
        if person:
            person.close()
        desk.context.close()
