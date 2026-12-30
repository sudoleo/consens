"""The phone drawer reaches drafts without opening or reading another chat."""
from playwright.sync_api import expect

from test_connect_frontend import PHONE, phase4_server  # noqa: F401
from test_connect_tasks_frontend import sidebar
from test_inbox_frontend import inbox, row


def test_resume_new_and_saved_drafts_on_phone(browser, phase4_server):
    context, page, computer = inbox(browser, phase4_server, PHONE)
    try:
        # A cached chat puts its draft into the field one frame before the
        # drawer closes. Until then the page behind it is inert.
        drawer = page.locator(".sidebar")
        page.locator("#newRunButton").tap()
        expect(drawer).to_have_attribute("aria-hidden", "true")
        field = page.locator("#questionInput")
        field.fill("Private first question")
        sidebar(page)
        # What is in the field moves nothing in the list.
        expect(page.locator("#chatDrafts")).to_have_count(0)
        row(page, "Wärmepumpe").locator("p").click()
        expect(page.locator("#agentAnswerBody")).to_contain_text("38 €")
        field.fill("Private follow-up")
        sidebar(page)
        drafts = page.locator("#chatDrafts")
        expect(drafts.locator("summary")).to_have_text("Entwürfe 1")
        drafts.locator("summary").tap()
        expect(drafts).not_to_contain_text("Private")
        title = row(page, "Wärmepumpe").locator("p")
        expect(title).to_have_text("Wärmepumpe im Altbau")
        assert "Entwurf" not in title.evaluate("el => getComputedStyle(el, '::before').content")
        expect(row(page, "Flüge")).to_have_attribute("data-inbox", "you")
        drafts.get_by_role("button", name="Neuer Chat").tap()
        expect(drawer).to_have_attribute("aria-hidden", "true")
        expect(field).to_have_value("Private first question")
        field.fill("")
        expect(field).to_have_value("")
        sidebar(page)
        expect(drafts.locator("summary")).to_have_text("Entwürfe 1")
        assert "Entwurf" in title.evaluate("el => getComputedStyle(el, '::before').content")
        drafts.locator("summary").tap()
        drafts.get_by_role("button", name="Wärmepumpe im Altbau").tap()
        expect(drawer).to_have_attribute("aria-hidden", "true")
        expect(field).to_have_value("Private follow-up")
        field.fill("")
        expect(field).to_have_value("")
        expect(drafts).to_have_count(0)
        assert not computer.seen
    finally:
        context.close()
