"""A chat in a worktree of a real Git project, from the choice in the menu to
the merge: the built page, the app with its Firestore emulator, the program and
Git itself (docs/connect.md "Ein Chat in eigener Kopie"). Only the plan is a
stand-in (tests/connect/fake_driver.mjs), and the person at the computer is
played by tests/connect/person.mjs.
"""
import json
import os
import subprocess
from pathlib import Path

import pytest
from playwright.sync_api import expect
from reading_order import read_as_seen
from test_connect_access import ask_before_commands
from test_connect_access_real import Person, sends, server  # noqa: F401 - pytest finds the server here
from test_connect_frontend import settled
from test_connect_real import DESKTOP, Device

GIT = {"GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1", "GIT_AUTHOR_NAME": "Test", "GIT_AUTHOR_EMAIL": "t@example.invalid", "GIT_COMMITTER_NAME": "Test", "GIT_COMMITTER_EMAIL": "t@example.invalid"}


def git(folder, *args):
    return subprocess.run(["git", *args], cwd=folder, check=True, capture_output=True, text=True).stdout.strip()


@pytest.fixture()
def shop(tmp_path, monkeypatch):
    for name, value in GIT.items():
        monkeypatch.setenv(name, value)
    folder, far = tmp_path / "shop", tmp_path / "far.git"
    git(tmp_path, "init", "-q", "--bare", "-b", "main", str(far))
    git(tmp_path, "init", "-q", "-b", "main", str(folder))
    # Connect runs Git with a restricted environment. The test repository
    # supplies the identity for the commit made by the application itself.
    git(folder, "config", "user.name", "Test")
    git(folder, "config", "user.email", "t@example.invalid")
    (folder / "preis.txt").write_text("alt\n", encoding="utf-8")
    (folder / "consens.json").write_text(json.dumps({"scripts": [{"id": "setup", "name": "Setup", "command": "echo bereit > .setup-lief", "runOnWorktreeCreate": True}]}), encoding="utf-8")
    (folder / ".gitignore").write_text(".setup-lief\n", encoding="utf-8")
    git(folder, "add", ".")
    git(folder, "commit", "-qm", "Anfang")
    git(folder, "remote", "add", "origin", str(far))
    git(folder, "push", "-q", "-u", "origin", "main")
    git(folder, "branch", "entwurf")
    return folder


def worktrees(folder):
    return [Path(line.removeprefix("worktree ")) for line in git(folder, "worktree", "list", "--porcelain").splitlines() if line.startswith("worktree ")][1:]


def looks(desk, name, at):
    """The same state by day, at night and on a phone."""
    page = desk.page
    for width, height, scheme in ((1440, 900, "light"), (1440, 900, "dark"), (390, 844, "light")):
        page.set_viewport_size({"width": width, "height": height})
        page.emulate_media(color_scheme=scheme)
        page.wait_for_timeout(350)
        # A size that changes while the colours fade would end the fade with an error.
        page.evaluate("scheme => App.theme.choose(scheme)", scheme)
        page.wait_for_timeout(600)
        at().scroll_into_view_if_needed()
        assert page.evaluate("() => document.documentElement.scrollWidth <= document.documentElement.clientWidth"), "nothing stands out at the side"
        desk.shot(f"{name}-{width}-{scheme}")
    page.emulate_media(color_scheme="light")
    page.evaluate("() => App.theme.choose('')")
    page.wait_for_timeout(600)
    page.set_viewport_size({"width": 1440, "height": 900})
    page.wait_for_timeout(350)


def test_from_the_choice_of_a_branch_to_the_merge(browser, server, shop, tmp_path):  # noqa: F811
    pictures = Path(os.environ.get("AGENT_SCREENSHOTS") or tmp_path)
    pictures.mkdir(parents=True, exist_ok=True)
    desk, person = Device(browser, server, DESKTOP, pictures, "worktree"), None
    page = desk.page
    try:
        person = Person(server, tmp_path / "home", page.evaluate("() => App.connectSetup.newPairing()")["code"])
        person.does("grant", level="all", confirmed=True, device=person.device, consent=2)
        person.does("folder", path=str(shop))
        for _ in range(100):
            page.evaluate("() => App.connect.load({ force: true })")
            if page.evaluate("() => App.connect.devices()[0]?.access >= 1 && App.connect.devices()[0].providers.claude?.state === 'ready'"):
                break
            page.wait_for_timeout(200)
        page.evaluate("id => App.agentChat.choosePlan(App.connect.entry('plan:claude:opus#' + id))", person.device)
        page.wait_for_function("id => App.connectAccess.of(id)?.folders?.length === 1 && App.connectAccess.of(id).key.state === 'allowed'", arg=person.device)
        page.evaluate("id => App.connectAccess.choose('folder', App.connectAccess.of(id).folders[0], id)", person.device)

        chip, menu = page.locator("#composerAccess"), page.locator("#connectPlaceMenu")
        chip.click()
        settled(menu)
        expect(menu.locator('[data-key="work:auto"]')).to_have_attribute("aria-current", "true")
        menu.locator('[data-key="work:apart"]').click()
        base = menu.locator(".place-branch")
        expect(base).to_have_value("main", timeout=10_000)
        assert "entwurf" in base.locator("option").all_inner_texts()
        looks(desk, "menue", lambda: base)
        page.keyboard.press("Escape")
        expect(chip).to_contain_text("Worktree")
        ask_before_commands(page)

        # The project's own command is shown before it runs for the first time.
        sends(page, 'save {"preis.txt": "neu\\n", "liste.txt": "a\\n"}')
        card = page.locator("#agentHold .agent-hold-card")
        expect(card.locator(".agent-hold-evidence-text")).to_have_text("echo bereit > .setup-lief", timeout=20_000)
        expect(card.locator(".agent-hold-where")).to_contain_text(shop.name)
        read_as_seen(card)
        looks(desk, "setup", lambda: card)
        expect(card.get_by_role("button", name="In diesem Projekt immer ausführen", exact=True)).to_be_visible()
        expect(card.get_by_role("button", name="Ohne diesen Befehl fortfahren", exact=True)).to_be_visible()
        card.get_by_role("button", name="Einmal ausführen", exact=True).click()
        answer = page.locator("#agentAnswerBody")
        expect(answer).to_contain_text("from the fake plan.", timeout=20_000)

        # Everything is in the worktree, nothing in the project.
        [tree] = worktrees(shop)
        branch = git(tree, "branch", "--show-current")
        assert branch and (tree / "preis.txt").read_text() == "neu\n"
        assert (tree / ".setup-lief").exists()
        assert git(shop, "status", "--porcelain") == "" and (shop / "preis.txt").read_text() == "alt\n"
        def quiet_chat():
            expect(page.locator(".several-missing")).to_have_count(1, timeout=20_000)
            expect(page.locator(".several-missing button, .changed-files")).to_have_count(0)
            expect(page.get_by_role("button", name="Ins Projekt übernehmen")).to_have_count(0)

        quiet_chat()
        looks(desk, "antwort", lambda: page.locator("#agentAnswerBody"))
        opener = page.locator("#connectPanelButton")
        opener.click()
        panel = page.locator("#connectPanel")
        review = panel.get_by_role("button", name="Änderungen ansehen", exact=True)
        review.click(timeout=20_000)
        apply = panel.get_by_role("button", name="Ins Projekt übernehmen")
        expect(apply).to_be_visible()
        expect(panel.locator(".copy-git")).not_to_have_attribute("open", "")
        def opened_panel():
            # A narrower window hides the side panel until the person asks for it.
            if opener.get_attribute("aria-expanded") == "false":
                opener.click()
            expect(apply).to_be_visible()
            return apply

        looks(desk, "projekt", opened_panel)

        # A local edit is protected even though a routine transfer takes one click.
        (shop / "preis.txt").write_text("von mir\n", encoding="utf-8")
        apply.click()
        dialog = page.locator("#appConfirmDialog")
        expect(dialog).to_contain_text("preis.txt. Nichts wurde überschrieben.", timeout=20_000)
        dialog.locator(".confirm-cancel").click()
        assert (shop / "preis.txt").read_text() == "von mir\n"
        git(shop, "checkout", "--", "preis.txt")
        apply.click()
        expect(apply).to_have_count(0, timeout=20_000)
        assert (shop / "preis.txt").read_text() == "neu\n" and (shop / "liste.txt").read_text() == "a\n"
        assert git(shop, "status", "--porcelain") == ""
        assert git(shop, "rev-parse", "origin/main") != git(shop, "rev-parse", "main")
        if panel.is_visible():
            panel.locator(".connect-panel-level:not([inert]) [data-close]").click()
            expect(panel).to_be_hidden()

        # The next message goes on in the same worktree, and the command does not run again.
        sends(page, 'save {"preis.txt": "neuer\\n"}')
        expect(page.locator("#agentAnswerBody")).to_contain_text("Hello from the fake plan.", timeout=20_000)
        opener.click()
        expect(review).to_be_visible(timeout=20_000)
        expect(page.locator(".several-missing button, .changed-files")).to_have_count(0)
        assert worktrees(shop) == [tree]
        expect(card).to_have_count(0)
        assert not desk.errors
    finally:
        if person:
            person.close()
        desk.context.close()
