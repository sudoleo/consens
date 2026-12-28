"""Settings › Memory against the real server (Firestore emulator, MOCK_AUTH,
MOCK_LLM): the groups, moving and editing a memory, Recently changed with
Undo, an import of pasted text read by the mock model (one memory per line,
mock_llm.mock_import_memories; from a coding agent it leaves out the agent's
own rules and marks coding habits), and Connected apps with a token that /mcp
knows until the connection is removed and that is gone from the page once
the sheet closes.

No route doubles: every request reaches the app. The e2e account is shared
by the suite, so each test starts from an empty memory.
"""
import json
import re

import pytest
from playwright.sync_api import expect


def _api(page, method, path, body=None):
    return page.evaluate(
        """async ([method, path, body]) => {
          const token = await window.auth.currentUser.getIdToken();
          const response = await fetch(path, {
            method,
            headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
            body: body === null ? undefined : JSON.stringify(body),
          });
          return { status: response.status, body: await response.json().catch(() => null) };
        }""",
        [method, path, body],
    )


def _fresh(page, items=()):
    """An empty memory, switched on, with `items` ((text, group) pairs) saved by the account."""
    assert _api(page, "DELETE", "/api/my/memory/items")["status"] == 200
    memory = _api(page, "GET", "/api/my/memory")["body"]
    profile = {field: "" for field in ("role", "focus", "style", "constraints", "notes")}
    saved = _api(page, "PUT", "/api/my/memory",
                 {"enabled": True, "auto_memory": False, **profile, "expected_revision": memory["revision"]})
    assert saved["status"] == 200, saved
    for connection in _api(page, "GET", "/api/my/memory/connections")["body"]["connections"]:
        _api(page, "DELETE", f"/api/my/memory/connections/{connection['id']}")
    if items:
        revision = _api(page, "GET", "/api/my/memory")["body"]["items_revision"]
        changes = [{"op": "add", "text": text, **({"group": group} if group else {})} for text, group in items]
        added = _api(page, "POST", "/api/my/memory/items", {"changes": changes, "expected_revision": revision})
        assert added["status"] == 200, added


def _open_memory(page):
    page.evaluate("() => document.getElementById('editSystemPromptBtn').click()")
    expect(page.locator("#systemPromptModal")).to_be_visible()
    page.locator("#settingsTabMemory").click()
    expect(page.locator("#memorySettingsSection")).to_have_attribute("data-state", re.compile(r"^(empty|filled)$"))


def _mcp(page, server, token, method, params=None):
    """A request to /mcp as an app sends it: no Origin, the token as Bearer."""
    message = {"jsonrpc": "2.0", "id": 1, "method": method, **({"params": params} if params else {})}
    return page.request.post(f"{server}/mcp", headers={
        "Authorization": f"Bearer {token}", "Content-Type": "application/json",
        "Accept": "application/json, text/event-stream", "MCP-Protocol-Version": "2025-06-18",
    }, data=json.dumps(message))


def _group(page, name):
    return page.locator(f"#memoryItemsList .memory-group[data-group='{name}']")


def _row(page, text):
    return page.locator("#memoryItemsList .memory-row:not(.is-leaving)", has_text=text)


def _toast(page):
    return page.locator("#appToasts .toast").last


@pytest.mark.parametrize("width", [320, 390, 1440])
def test_deleted_memory_needs_explicit_add_to_recover_a_draft(app_page, width):
    page = app_page
    page.set_viewport_size({"width": width, "height": 844})
    group = "role" if width == 320 else "style"
    if width == 320:
        page.goto(page.url.split("?")[0] + "?lang=de")
        page.wait_for_function("() => window.App?.authState.known && window.App.authState.uid === window.auth?.currentUser?.uid")
    _fresh(page, [("Short answers", group)])
    _open_memory(page)
    _row(page, "Short answers").locator(".memory-row-text").click()
    field = _group(page, group).locator("textarea:visible")
    field.fill("Short answers with examples")

    # A different client removes the last item while this editor still has its old revision.
    assert _api(page, "DELETE", "/api/my/memory/items")["status"] == 200
    field.press("Enter")
    draft = page.locator("#memoryItemInput")
    expect(draft).to_be_visible()
    expect(draft).to_have_value("Short answers with examples")
    expect(page.locator("#memoryItemAddForm .memory-edit-note")).to_contain_text(
        "gelöscht" if width == 320 else "deleted"
    )
    assert _api(page, "GET", "/api/my/memory")["body"]["items"] == []

    add = page.locator("#settingsPageAction" if width < 640 else "#memoryItemAddBtn")
    expect(add).to_have_text("Hinzufügen" if width == 320 else "Add")
    if width == 320:
        title = page.locator("#settingsPageTitle")
        expect(title).to_have_text("Wer du bist")
        assert title.evaluate("el => el.scrollWidth <= el.clientWidth")
        assert title.bounding_box()["x"] + title.bounding_box()["width"] <= add.bounding_box()["x"]
    add.click()
    expect(_row(page, "Short answers with examples")).to_be_visible()
    items = _api(page, "GET", "/api/my/memory")["body"]["items"]
    assert [(item["group"], item["text"]) for item in items] == [(group, "Short answers with examples")]


def test_groups_move_edit_and_undo_in_recently_changed(app_page, get_console_errors):
    page = app_page
    _fresh(page, [("Nurse on a cardiology ward", "role"), ("Short answers, conclusion first", "style"),
                  ("Has a cat called Miso", None)])
    _open_memory(page)

    expect(_group(page, "role")).to_contain_text("Nurse on a cardiology ward")
    expect(_group(page, "style")).to_contain_text("Short answers, conclusion first")
    expect(_group(page, "unsorted")).to_contain_text("Has a cat called Miso")
    # An empty group stays in view with its own way to add.
    expect(_group(page, "constraints").locator(".memory-add")).to_be_visible()

    # Move to › Things that always apply, through the row's menu.
    _row(page, "Has a cat called Miso").locator(".memory-row-more").click()
    page.locator(".memory-menu [data-action='move']").click()
    page.locator(".memory-menu [data-action='group'][data-group='constraints']").click()
    expect(_group(page, "constraints")).to_contain_text("Has a cat called Miso")
    expect(_group(page, "unsorted")).to_have_count(0)
    expect(_toast(page)).to_contain_text("Moved to Things that always apply")

    # Edit in place: Enter saves.
    _row(page, "Nurse on a cardiology ward").locator(".memory-row-text").click()
    field = _group(page, "role").locator("textarea")
    expect(field).to_be_focused()
    field.fill("Nurse on a paediatric ward")
    field.press("Enter")
    expect(_group(page, "role")).to_contain_text("Nurse on a paediatric ward")
    expect(_row(page, "Nurse on a paediatric ward").locator(".memory-row-text")).to_be_focused()

    # Recently changed reads the log when it opens; the edit is on top, as a diff.
    page.locator("#memoryChanges > summary").click()
    newest = page.locator("#memoryChanges .memory-change").first
    expect(newest).to_contain_text("You")
    expect(newest.locator("del")).to_have_text("cardiology")
    expect(newest.locator("ins")).to_have_text("paediatric")
    newest.locator(".memory-change-undo").click()
    expect(_group(page, "role")).to_contain_text("Nurse on a cardiology ward")
    expect(newest).to_have_class(re.compile(r"\bis-undone\b"))
    expect(newest.locator(".memory-change-undo")).to_have_count(0)

    # Delete from the menu, then Undo from the toast.
    _row(page, "Short answers, conclusion first").locator(".memory-row-more").click()
    page.locator(".memory-menu [data-action='delete']").click()
    expect(_row(page, "Short answers, conclusion first")).to_have_count(0)
    expect(_toast(page)).to_contain_text("Memory deleted")
    _toast(page).locator(".toast-action").click()
    # The deleted row still fades out in its group, so the group's text says
    # nothing about the answer of the server.
    expect(_row(page, "Short answers, conclusion first")).to_have_count(1)
    expect(_group(page, "style")).to_contain_text("Short answers, conclusion first")

    stored = _api(page, "GET", "/api/my/memory")["body"]["items"]
    assert sorted((item["text"], item.get("group")) for item in stored) == [
        ("Has a cat called Miso", "constraints"),
        ("Nurse on a cardiology ward", "role"),
        ("Short answers, conclusion first", "style"),
    ]
    assert get_console_errors() == []


def test_import_of_pasted_text_saves_one_change_with_one_undo(app_page, get_console_errors):
    page = app_page
    _fresh(page, [("Short answers, conclusion first", "style")])
    # The account agreed to the AI providers once (the import reads with a model).
    assert _api(page, "POST", "/api/my/ai-consent")["status"] == 200
    page.evaluate("() => window.App.aiConsent.set(window.auth.currentUser.uid, true)")
    _open_memory(page)

    page.locator("#memoryImportButton").click()
    dialog = page.locator("#memoryImportDialog")
    expect(dialog).to_be_visible()
    # The text is from Claude Code: the choice says what happens to it.
    expect(page.locator("#memoryImportFromChat")).to_have_attribute("aria-checked", "true")
    page.locator("#memoryImportFromClaude").click()
    expect(page.locator("#memoryImportFromClaude")).to_have_attribute("aria-checked", "true")
    expect(page.locator("#memoryImportTip p:not([hidden])")).to_contain_text("Paste CLAUDE.md")
    expect(page.locator("#memoryImportFrom")).to_have_attribute("data-measured", "true")
    page.locator("#memoryImportText").fill(
        "- I am a nurse in Hamburg\n- Short answers, conclusion first\n"
        "- Write tests before refactoring code\n- Always push after every commit")
    page.locator("#memoryImportNext").click()

    proposals = page.locator("#memoryImportList .memory-proposal")
    expect(proposals).to_have_count(2)
    expect(proposals.nth(1)).to_contain_text("When coding: write tests before refactoring code")
    expect(page.locator("#memoryImportSummary")).to_contain_text("1 was already in your memory.")
    expect(proposals.nth(0).locator("select")).to_have_value("role")
    expect(proposals.nth(1).locator("select")).to_have_value("")
    # Put the coding habit where it belongs, then add both as one change.
    proposals.nth(1).locator("select").select_option("style")
    expect(page.locator("#memoryImportNext")).to_have_text("Add 2 memories")
    page.locator("#memoryImportNext").click()

    expect(dialog).to_be_hidden()
    expect(_group(page, "role")).to_contain_text("I am a nurse in Hamburg")
    expect(_group(page, "style")).to_contain_text("When coding: write tests before refactoring code")
    expect(_row(page, "I am a nurse in Hamburg").locator(".memory-row-meta")).to_contain_text(
        "Imported from Claude Code")
    expect(_toast(page)).to_contain_text("2 memories imported")
    stored = _api(page, "GET", "/api/my/memory")["body"]["items"]
    assert {item["text"]: item.get("imported_from") for item in stored} == {
        "Short answers, conclusion first": None, "I am a nurse in Hamburg": "claude_code",
        "When coding: write tests before refactoring code": "claude_code"}
    _toast(page).locator(".toast-action").click()
    expect(_row(page, "I am a nurse in Hamburg")).to_have_count(0)
    expect(_row(page, "When coding")).to_have_count(0)
    expect(_group(page, "style")).to_contain_text("Short answers, conclusion first")
    stored = _api(page, "GET", "/api/my/memory")["body"]["items"]
    assert [item["text"] for item in stored] == ["Short answers, conclusion first"]
    assert get_console_errors() == []


def test_connecting_an_app_shows_a_token_once_that_works_until_removed(app_page, app_server, get_console_errors):
    page = app_page
    _fresh(page, [("Prefers metric units", "style")])
    _open_memory(page)

    page.locator("#memoryConnectButton").click()
    dialog = page.locator("#memoryConnectDialog")
    expect(dialog).to_be_visible()
    page.locator("#memoryConnectName").fill("Claude Code at work")
    page.locator("#memoryConnectCreate").click()
    token_node = page.locator("#memoryConnectToken")
    expect(token_node).not_to_be_empty()
    token = token_node.inner_text().strip()
    expect(page.locator("#memorySetupExport")).to_have_text(f"export CONSENS_TOKEN={token}")
    expect(page.locator("#memorySetupSnippet")).to_contain_text("claude mcp add-json consens")
    expect(page.locator("#memorySetupSnippet")).to_contain_text("/mcp")
    page.locator("#memorySetupTabCodex").click()
    expect(page.locator("#memorySetupSnippet")).to_contain_text('bearer_token_env_var = "CONSENS_TOKEN"')
    expect(page.locator("#memoryConnectionsList")).to_contain_text("Claude Code at work")

    # /mcp knows the token, as an app would send it. Whether the account is
    # still active asks Firebase Auth (api_account_cleanup.ensure_active),
    # which this server does not have: there the answer is 503, with Auth the
    # memory itself (tests/test_memory_mcp.py reads it with a fake account
    # check). An unknown token is 401 either way.
    called = _mcp(page, app_server, token, "tools/call", {"name": "get_memory", "arguments": {}})
    assert called.status in (200, 503), called.text()
    if called.status == 200:
        assert "Prefers metric units" in called.text()
    assert _mcp(page, app_server, "cns_mem_" + "x" * 43, "tools/list").status == 401

    # Closed after copying, the token is nowhere on the page any more.
    page.context.grant_permissions(["clipboard-read", "clipboard-write"])
    page.locator("#memoryConnectTokenCopy").click()
    expect(page.locator("#memoryConnectTokenCopy")).to_have_text("Copied")
    page.locator("#memoryConnectCreate").click()
    expect(dialog).to_be_hidden()
    assert token not in page.content()
    assert token not in page.evaluate("() => JSON.stringify({ ...localStorage, ...sessionStorage })")

    # Removing the connection stops the token at once.
    page.get_by_role("button", name="Remove connection: Claude Code at work").click()
    page.locator("#appConfirmDialog .confirm-accept").click()
    expect(page.locator("#memoryConnectionsList")).to_be_hidden()
    assert _mcp(page, app_server, token, "tools/list").status == 401
    assert get_console_errors() == []
