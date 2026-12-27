"""A picture the AI names in its answer, the whole way (docs/connect.md, „Bilder
in der Antwort"): the built page, the app with its Firestore emulator and the
program with its fake plan (tests/connect/fake_driver.mjs). No provider is reached.
"""
import re

import pytest
from playwright.sync_api import expect
from test_connect_checks_real import Computer, ask, empty_account, open_page, snap
from test_connect_frontend import DESKTOP, PHONE_DARK
from test_connect_real import serving
from tests.e2e_worker import port

PORT = port(8051)


@pytest.fixture(scope="module")
def world(tmp_path_factory):
    folder = tmp_path_factory.mktemp("pictures")
    empty_account()
    with serving(folder, port=PORT, app="chat_seam_server", CONNECT_CHATGPT="all") as (base, log):
        computer = Computer(base, "")
        try:
            yield base, computer
        finally:
            shown = (computer.home / "log.txt").read_text(encoding="utf-8")
            computer.close()
            print(shown[-3000:], log.read_text(encoding="utf-8")[-3000:])
            empty_account()


@pytest.mark.parametrize("view", [DESKTOP, PHONE_DARK], ids=["desktop", "phone"])
def test_a_picture_the_ai_names_stands_in_its_answer(browser, world, view):
    base, computer = world
    page = open_page(browser, base, view)
    # The computer can be ready before the page has filled the model menu.
    page.locator('#agentModelDropdown option:enabled[value^="plan:claude:"]').first.evaluate("""option => {
      const select = option.closest('select');
      select.value = option.value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }""")
    page.wait_for_function("() => App.agentChat.pick()?.model_id?.startsWith('plan:claude:')")
    ask(page, "Leg eine file an.")
    answer = page.locator("#agentAnswerBody")
    expect(answer).to_contain_text("Hello", timeout=20000)
    expect(page.locator("#agentAnswer .agent-file-row")).to_contain_text("ergebnis.csv")
    folder = max(computer.home.glob("h/**/ergebnis.csv"), key=lambda file: file.stat().st_mtime).parent
    other = page.context.new_page()
    other.set_viewport_size({"width": 1000, "height": 600})
    other.set_content("<body style='margin:0;background:#23423a;color:#fff;font:64px system-ui;padding:80px'>Der Entwurf")
    other.screenshot(path=str(folder / "entwurf eins.png"))
    other.set_content("<body style='margin:0;background:#f2d6a2;color:#222;font:64px system-ui;padding:80px'>Der zweite")
    other.screenshot(path=str(folder / "zwei.png"))
    other.close()
    # Two image-only updates on one step. The first tile keeps its place and focus.
    ask(page, "preview each entwurf eins.png|zwei.png")
    tiles = page.locator("#agentAnswer .agent-progress-pictures .agent-vm-picture")
    for number in (1, 2):
        expect(tiles).to_have_count(number, timeout=20000)
        tile = tiles.nth(number - 1)
        tile.scroll_into_view_if_needed()
        expect(tile).not_to_have_class(re.compile("is-loading|is-failed"))
        assert tile.locator("img").evaluate("img => img.naturalWidth > 0")
        if number == 1:
            tiles.first.evaluate("node => window.__firstTile = node")
        else:
            assert tiles.first.evaluate("node => node === window.__firstTile")
        page.locator("#questionInput").fill(f"Weiter {number}")
        page.locator("#sendButton").click()
    expect(answer).to_contain_text("Hello", timeout=20000)
    expect(page.locator("#sendButton")).not_to_have_class(re.compile("is-stop"))
    ask(page, "Zeig mir beide Entwürfe.")
    places = page.locator("#agentAnswerBody .md-picture-line .agent-vm-picture")
    expect(places).to_have_count(2, timeout=20000)
    # Each loads once it comes near the screen.
    for at in range(2):
        places.nth(at).scroll_into_view_if_needed()
        expect(places.nth(at)).not_to_have_class(re.compile("is-loading|is-failed"))
    assert [places.nth(at).locator("figcaption").inner_text() for at in range(2)] == ["Dunkel, ruhig", "Hell, warm"]
    # Its files stand in the answer once: not under it again, nor as rows.
    expect(page.locator("#sendButton")).not_to_have_class(re.compile("is-stop"))
    expect(page.locator("#agentAnswer .agent-answer-pictures .agent-vm-picture")).to_have_count(0)
    expect(page.locator("#agentAnswer .agent-file-row")).to_have_count(0)
    snap(page, f"bild-echt-{view[0]}")
    page.reload()
    page.wait_for_function("() => window.App?.connect?.devices?.()[0]?.providers.claude?.state === 'ready' && window.bookmarksData?.length")
    page.evaluate("() => window.openBookmark(window.bookmarksData[0].id)")
    expect(places).to_have_count(2, timeout=20000)
    # The browser opts in to one copy. A visitor needs neither this chat nor its computer.
    for index in range(2):
        places.nth(index).scroll_into_view_if_needed()
        expect(places.nth(index)).not_to_have_class(re.compile("is-loading|is-failed"))
    page.locator("#agentAnswer .agent-share-pill").click()
    dialog = page.locator("#shareModal[open]")
    options = dialog.locator(".share-picture-option input")
    expect(options).to_have_count(2)
    expect(dialog.locator(".share-picture-option input:checked")).to_have_count(0)
    options.first.check()
    assert dialog.evaluate("node => node.scrollWidth <= node.clientWidth")
    snap(page, f"bild-auswahl-{view[0]}")
    with page.expect_response(re.compile(r"/api/share$")) as publishing:
        dialog.locator("#shareConfirmBtn").click()
    response = publishing.value
    assert response.ok, response.text()[:300]
    assert len(response.request.post_data_json["pictures"]) == 1
    expect(dialog.locator("#shareUrlInput")).to_have_value(re.compile("/s/"))
    visitor = browser.new_page(viewport={"width": view[0], "height": view[1]}, color_scheme=view[2])
    try:
        visitor.goto(base + response.json()["path"], wait_until="domcontentloaded")
        image = visitor.locator(".share-photos-grid img")
        expect(image).to_have_count(1)
        image.scroll_into_view_if_needed()
        image.evaluate("img => img.decode()")
        assert image.evaluate("""img => {
          const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0);
          return ctx.getImageData(0, 0, 1, 1).data[0] < 60;
        }""")
        assert visitor.evaluate("document.documentElement.scrollWidth <= innerWidth")
        assert "entwurf eins.png" not in visitor.content()
        snap(visitor, f"bild-geteilt-{view[0]}")
        image.click()
        expect(visitor.locator("#sharedPhoto img")).to_be_visible()
        visitor.keyboard.press("Escape")
        expect(visitor.locator("#sharedPhoto")).to_be_hidden()
    finally:
        visitor.close()
    assert page.failures == []
    page.context.close()
