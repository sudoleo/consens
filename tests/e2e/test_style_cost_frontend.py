"""What opening something costs in styles, counted by Chrome itself: no time,
which a busy machine would change. A rule that reaches every element of the
page (an unscoped ::highlight(), docs/frontend-build.md) multiplies the count."""
import json

from test_commands_frontend import app  # noqa: F401
from test_phase4_frontend import phase4_server  # noqa: F401


def _styled(page, act):
    """The most elements Chrome styled in one pass while `act` ran."""
    page.context.browser.start_tracing(page=page, categories=["devtools.timeline", "disabled-by-default-devtools.timeline"])
    act()
    page.wait_for_timeout(400)
    events = json.loads(page.context.browser.stop_tracing())["traceEvents"]
    return max(event["args"].get("elementCount", 0) for event in events if event["name"] == "UpdateLayoutTree")


def test_a_menu_or_dialog_styles_each_element_about_once(app):  # noqa: F811
    page, errors, _ = app()
    page.evaluate("() => window.openBookmark('b_rome')")
    page.wait_for_function("() => document.getElementById('agentAnswerBody')?.textContent.length > 100")
    # The rules of the light stand before the first question.
    page.evaluate("() => App.streamReveal.prepare()")
    page.wait_for_timeout(600)
    elements = page.evaluate("() => document.getElementsByTagName('*').length")
    for act in (lambda: page.keyboard.press("ControlOrMeta+k"), lambda: page.keyboard.press("Escape"),
                lambda: page.evaluate("() => document.getElementById('editSystemPromptBtn').click()"),
                lambda: page.keyboard.press("Escape")):
        assert _styled(page, act) < 2 * elements
        page.wait_for_timeout(400)
    assert not errors
