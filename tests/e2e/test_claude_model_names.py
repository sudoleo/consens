"""One Claude choice across a Connect update, with both versions of the provider list."""

from playwright.sync_api import expect
from test_connect_frontend import MENU, Computer, device, open_app, open_models, open_setup, provider, shot
from test_phase4_frontend import phase4_server  # noqa: F401


def test_claude_version_reaches_setup_picker_and_saved_choice(browser, phase4_server):
    plan = provider("claude")
    versions = {"Opus": "5.6", "Fable": "5.2", "Sonnet": "5.6", "Haiku": "5.5"}
    plan["models"] = [{**plan["models"][0], "id": name.lower(), "label": f"Claude {name}", "default": name == "Opus"} for name in versions]
    context, page = open_app(browser, phase4_server, Computer(device(claude=plan)))
    menu = page.locator(MENU)
    chip = page.locator(".agent-model-picker .model-picker-display")

    def options():
        open_models(page)
        menu.locator('[data-picker-level="models"]').click()
        return menu.get_by_role("option")

    try:
        dialog = open_setup(page, "{device: App.connect.devices()[0].id, plan: 'claude'}")
        expect(dialog.get_by_role("heading")).to_have_text("Alles bereit")
        expect(dialog.locator(".connect-plan-words")).to_contain_text("Opus")
        dialog.get_by_role("button", name="Loslegen").click()
        expect(chip).to_contain_text("Opus")
        expect(options()).to_have_count(4)
        shot(page, "claude-kurznamen")
        menu.get_by_role("option", name="Opus").click()
        before = page.evaluate("App.agentChat.pick()")
        assert before["model_id"] == "plan:claude:opus"

        for model, version in zip(plan["models"], versions.values()):
            model["label"] += " " + version
        page.evaluate("window.dispatchEvent(new CustomEvent('consensio:computer-changed', {detail: {known: true}}))")
        expect(chip).to_contain_text("Opus 5.6")
        assert page.evaluate("App.agentChat.pick()") == before
        expect(options()).to_have_count(4)
        for name, version in versions.items():
            expect(menu.get_by_role("option", name=f"{name} {version}")).to_be_visible()
        shot(page, "claude-versionen")
        menu.get_by_role("option", name="Opus 5.6").click()
        dialog = open_setup(page, "{device: App.connect.devices()[0].id, plan: 'claude'}")
        expect(dialog.locator(".connect-plan-words")).to_contain_text("Opus 5.6")
        shot(page, "claude-alles-bereit")
    finally:
        context.close()
