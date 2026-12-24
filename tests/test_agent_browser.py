"""The agent's ``browser`` tool (agent_browser.py): typed
actions in the Chrome of the account's workspace, through one fixed program there
(workspace_vm/browser/browser.py) run as the provider's user with JSON on
stdin, never a shell command of the agent's. The VMs are FakeVM (test_agent_vm.py),
whose ``browser`` answers for the program; nothing calls Sprites.
"""
import base64
import json

import pytest

from app.services import agent_browser, agent_vm, agent_vm_tools, agent_workspace
from app.services.agent_browser import BROWSER_UNAVAILABLE, BrowserArgs, BrowserTools, check_url
from app.services.llm.provider_runtime import ProviderCancellation
from test_agent_runs import UID, store  # noqa: F401  (fixture)
from test_agent_vm import chat_path, NAME, Agent, _admin_allowance, fake_vm, results, tool_events, vm_loop  # noqa: F401

# The browser runs in the workspace.
BROWSER = NAME
PNG = b"\x89PNG\r\n\x1a\n" + b"0" * 64


@pytest.fixture(autouse=True)
def no_card_pictures(monkeypatch):
    """The requests as the agent typed them: the card's renewed picture
    (PREVIEW_AFTER) has a test of its own."""
    monkeypatch.setattr(agent_browser, "PREVIEW_AFTER", frozenset())


def tools(store):
    loop = vm_loop(store, Agent())
    return loop, BrowserTools(loop.vm_tools)


def call(browser, **arguments):
    return browser.call(BrowserArgs(**arguments), cancellation=ProviderCancellation())


def test_the_browser_goes_on_once_the_days_vm_time_is_used_up(store, fake_vm, monkeypatch):
    """Its actions are steps of the agent's model, not VM time: a used-up
    day (a dev server's reserve, the user watching the view) does not turn
    the browser off with the commands."""
    from app.services import agent_vm_time
    monkeypatch.setattr(agent_vm_time, "daily_limit", lambda uid: 100)
    agent_vm_time.charge(store, UID, 100)
    loop = vm_loop(store, Agent([[("browser", {"action": "read"})], [("vm_exec", {"command": "ls"})]]))
    list(loop.run())
    read, refused = results(loop)
    assert read["action"] == "read" and read["page"].startswith('Page: "Example"')
    assert refused == {"error": agent_vm_tools.VM_DAY_LIMIT}


def test_the_agent_uses_the_browser_through_typed_actions_on_its_own_vm(store, fake_vm):
    script = Agent([[("browser", {"action": "read"})], [("browser", {"action": "text", "offset": 40})],
                    [("browser", {"action": "scroll", "direction": "down"})]])
    loop = vm_loop(store, script)
    events = list(loop.run())
    assert "browser" in script.offered[0]
    # One fixed program in the workspace, the request as JSON: no shell, no command text.
    assert fake_vm.requests == [{"action": "read"}, {"action": "text", "offset": 40},
                                {"action": "scroll", "direction": "down"}]
    runs = [call for call in fake_vm.calls if call[0] == "run"]
    assert runs and all(call[1] == BROWSER and call[2].endswith(f"exec python3 {agent_workspace.BROWSER_HELPER}")
                        for call in runs)
    # Nothing ran as a shell command but the workspace's own setup.
    from test_agent_vm import SETUP
    assert [call[2] for call in fake_vm.calls if call[0] == "exec"] == [SETUP]
    # The workspace: the open web, its tools up to date, no checkpoint for the browser alone.
    assert fake_vm.vms[BROWSER]["policy"] == agent_vm.RULES
    assert fake_vm.vms[BROWSER]["files"][agent_workspace.VERSION_PATH] == agent_workspace.VERSION.encode()
    assert fake_vm.vms[BROWSER]["checkpoints"] == [] and fake_vm.calls.count(("ensure", BROWSER)) == 1
    # The first call woke the VM and its Chrome once, on a backend of its own,
    # while the lease was taken.
    assert fake_vm.warmed == [BROWSER]
    # The workspace's lease covers it; the page comes back as text.
    read = results(loop)[0]
    assert read["action"] == "read" and read["page"].startswith('Page: "Example"')
    done = [e for e in tool_events(events, "browser") if e["status"] == "succeeded"]
    assert [e["action"] for e in done] == ["read", "text", "scroll"] and done[0]["title"] == "Example"
    # The activity keeps what the page said, as the browser merges a call's updates.
    saved = [e for e in store.get_turn(UID, loop.chat_id, loop.turn_id)["agent_activity"] if e.get("name") == "browser"]
    assert saved[0]["page"].startswith('Page: "Example"') and saved[0]["status"] == "succeeded"
    # Its time counts as VM time.
    assert loop.vm_tools.session.seconds >= 1.5
    entry = next(e for e, _ in loop.work_log.entries_after(0) if e["kind"] == "tool" and e["name"] == "browser")
    assert entry["data"] == "web"


@pytest.mark.parametrize("url", ["file:///home/sprite/.consens/browser/profile/Default/Cookies",
                                 "chrome://settings", "javascript:alert(1)", "view-source:https://example.com",
                                 "http://127.0.0.1:80/", "http://[::1]/",
                                 "localhost", "http://app.localhost:3000/",
                                 "http://10.0.0.8/", "http://169.254.169.254/latest", "https://consens-x.internal/",
                                 "data:text/html,hi"])
def test_the_browser_never_opens_its_own_computer(url):
    """A file of the workspace would show the browser's profile with every
    sign-in; a private network is Fly.io's or the provider's."""
    with pytest.raises(ValueError):
        check_url(url)


def test_localhost_with_a_port_is_the_workspaces():
    """Models open their dev server in the browser first:
    localhost:<port> is the agent's server on that port (the same computer),
    a bare one over http; a refusal names the way."""
    assert check_url("http://localhost:8765/") == "http://localhost:8765/"
    assert check_url("localhost:3000") == "http://localhost:3000"
    assert check_url("127.0.0.1:5173/app") == "http://127.0.0.1:5173/app"
    assert [agent_browser.local_port(url) for url in ("http://localhost:8765/", "http://[::1]:3000",
                                                      "https://example.com:3000", "http://localhost")] == [
        8765, 3000, None, None]
    with pytest.raises(ValueError, match="name the port"):
        check_url("http://localhost/")
    # Chrome has no debugging port (cdp.py): 9222 is a port like any other.
    assert check_url("http://127.0.0.1:9222/json") == "http://127.0.0.1:9222/json"
    with pytest.raises(ValueError, match="localhost:<port> where your server listens"):
        check_url("file:///tmp/t.html")
    with pytest.raises(ValueError, match="in your workspace already"):
        check_url("http://localhost:3000/a.pdf", local=False)
    # The prompt says it as a fact too, and the workbench's clock.
    from app.services.prompt_defaults import AGENT_VM_PROMPT
    assert "http://localhost:<port> there is your server on that port" in AGENT_VM_PROMPT
    assert "clock runs on UTC" in AGENT_VM_PROMPT
    # Checks the user need not see: Playwright with the workbench's Chrome.
    assert 'launch(channel="chrome")' in AGENT_VM_PROMPT
    # Where both computers run: asked for Claude Code "lokal", the agent
    # asked whether the user meant their own computer, as if it reached that.
    from app.services.prompt_defaults import AGENT_WORKSPACE_CLOSED_PROMPT
    for prompt in (AGENT_VM_PROMPT, AGENT_WORKSPACE_CLOSED_PROMPT):
        assert "the user's own devices are out of your reach" in prompt
    # A chart of prices came as # characters in a code block: with the
    # workspace a chart is a picture. (A Mermaid block is drawn by the app,
    # so the sentence names the characters.)
    assert "one drawn with characters in a code block stays text" in AGENT_VM_PROMPT and "vm_share_file" in AGENT_VM_PROMPT
    assert "charts and diagrams as pictures" in AGENT_WORKSPACE_CLOSED_PROMPT


def test_public_addresses_open_as_given():
    assert check_url("https://example.com/a?b=1") == "https://example.com/a?b=1"
    assert check_url("example.com") == "https://example.com"
    assert check_url("example.com:8080/x") == "https://example.com:8080/x"
    assert check_url("about:blank") == "about:blank"
    assert check_url("http://93.184.215.14/") == "http://93.184.215.14/"


def test_an_action_says_what_it_needs_before_anything_runs(store, fake_vm):
    loop, browser = tools(store)
    for arguments, needs in (({"action": "open"}, "url"), ({"action": "click"}, "ref"),
                             ({"action": "select", "ref": "e2"}, "option"), ({"action": "key"}, "key"),
                             ({"action": "upload", "ref": "e3"}, "file"), ({"action": "tab"}, "tab")):
        with pytest.raises(ValueError, match=needs):
            call(browser, **arguments)
    # No shortcut of the browser itself, and no key it does not know.
    for wrong in ({"key": "Control+a"}, {"key": "F12"}, {"key": "Alt"}, {"key": "a b c d e"}, {"key": "w", "seconds": 11}):
        with pytest.raises(ValueError, match="key"):
            call(browser, action="key", **wrong)
    with pytest.raises(ValueError):
        call(browser, action="open", url="file:///etc/passwd")
    assert fake_vm.requests == [] and fake_vm.calls == []
    with pytest.raises(Exception):
        BrowserArgs(action="click", ref="e1; rm -rf /")
    with pytest.raises(Exception):
        BrowserArgs(action="shell")


def test_acting_goes_out_as_typed_fields(store, fake_vm):
    loop, browser = tools(store)
    call(browser, action="open", url="example.org", new_tab=True)
    call(browser, action="type", ref="e7", text="Hallo Welt", enter=True)
    call(browser, action="key", key="Enter")
    call(browser, action="key", key="w Space", seconds=2)
    assert fake_vm.requests == [{"action": "open", "url": "https://example.org", "new_tab": True},
                                {"action": "type", "ref": "e7", "text": "Hallo Welt", "enter": True},
                                {"action": "key", "key": "Enter"},
                                {"action": "key", "key": "w Space", "seconds": 2}]


def test_find_looks_up_a_text_and_only_reads(store, fake_vm):
    """find: the text goes out as a typed field, 1 to 200
    characters; it never waits for the reviewers, and the activity and the
    work record say what it looked for."""
    from app.services import agent_gate
    from app.services.agent_compaction import describe
    loop, browser = tools(store)
    for text in ("", "   ", "x" * 201, "\ufeff"):
        with pytest.raises(ValueError, match="find needs text"):
            call(browser, action="find", text=text)
    assert fake_vm.requests == [] and fake_vm.calls == []
    page = 'Page: "Shop"\nURL: https://shop.example/\n1 match for "total price":\n[e4] "Sort by total price"'
    fake_vm.browser = lambda request: {"status": "ok", "text": page}
    result = call(browser, action="find", text="total price")
    assert fake_vm.requests == [{"action": "find", "text": "total price"}]
    assert result["action"] == "find" and result["page"] == page
    arguments = {"action": "find", "text": "total price"}
    assert agent_gate.outward({"function": {"name": "browser", "arguments": json.dumps(arguments)}}) is None
    activity = browser._activity(BrowserArgs(**arguments), result)
    assert activity["query"] == "total price" and activity["title"] == "Shop"
    assert describe("browser", json.dumps(arguments), json.dumps(result)) == \
        'browser find "total price" -> "Shop"'
    # type's text stays out of the record: it may be a message.
    assert "Hallo" not in describe("browser", json.dumps({"action": "type", "ref": "e7", "text": "Hallo"}),
                                   json.dumps(result))


def test_an_upload_copies_one_file_of_the_workbench_for_that_call(store, fake_vm):
    loop, browser = tools(store)
    folder = chat_path(loop.chat_id)
    loop.vm_tools.session.ready(ProviderCancellation())
    fake_vm.vms[NAME]["files"][f"{folder}/report.pdf"] = b"%PDF-1.7 report"
    result = call(browser, action="upload", ref="e3", file="report.pdf")
    assert result["action"] == "upload"
    target = f"{agent_workspace.BROWSER_UPLOADS}/report.pdf"
    assert fake_vm.requests == [{"action": "upload", "ref": "e3", "file": target}]
    # Read as the agent's user on the workbench, written by the server on
    # the browser VM, gone after the call.
    assert ("read", f"{folder}/report.pdf") not in fake_vm.server_files
    assert ("write", target) in fake_vm.server_files and ("delete", target) in fake_vm.server_files
    assert target not in fake_vm.vms[BROWSER]["files"]
    with pytest.raises(ValueError, match="No file at"):
        call(browser, action="upload", ref="e3", file="missing.pdf")


def test_an_upload_also_goes_on_what_opens_the_file_picker(store, fake_vm):
    """Sites hide their file field behind a button or a drop zone, which read
    may list (a ref) or not: upload takes x,y of the screenshot too, and
    browser.py chooses the file in the picker its click opens."""
    loop, browser = tools(store)
    folder = chat_path(loop.chat_id)
    loop.vm_tools.session.ready(ProviderCancellation())
    fake_vm.vms[NAME]["files"][f"{folder}/photo.jpg"] = b"\xff\xd8 photo"
    result = call(browser, action="upload", x=320, y=240, file="photo.jpg")
    target = f"{agent_workspace.BROWSER_UPLOADS}/photo.jpg"
    assert fake_vm.requests == [{"action": "upload", "x": 320, "y": 240, "file": target}]
    assert browser._activity(BrowserArgs(action="upload", x=320, y=240, file="photo.jpg"), result)["at"] == "320,240"
    with pytest.raises(ValueError, match="upload needs ref"):
        call(browser, action="upload", file="photo.jpg")
    assert len(fake_vm.requests) == 1


def test_accept_dialog_goes_out_with_an_action_that_changes_the_page(store, fake_vm):
    """Without it browser.py answers a page's confirm with Cancel and says
    what it asked; with it the same action answers OK. A read makes the
    page ask nothing: there it is a mistake, said before anything runs."""
    loop, browser = tools(store)
    call(browser, action="click", ref="e4", accept_dialog=True)
    call(browser, action="key", key="Enter")
    assert fake_vm.requests == [{"action": "click", "ref": "e4", "accept_dialog": True},
                                {"action": "key", "key": "Enter"}]
    with pytest.raises(ValueError, match="accept_dialog goes with"):
        call(browser, action="read", accept_dialog=True)
    assert len(fake_vm.requests) == 2
    assert agent_browser.DIALOG_AFTER <= set(agent_browser.ACTIONS)


def test_a_scroll_names_the_box_by_ref_or_x_y(store, fake_vm):
    """A chat list or a side pane scrolls in a box of its own: scroll takes a
    ref or x,y of the screenshot for it (browser.py BOX_SCROLL_JS), and
    without them scrolls the page as before."""
    loop, browser = tools(store)
    call(browser, action="scroll", direction="down", ref="e12")
    call(browser, action="scroll", direction="up", x=900, y=300)
    call(browser, action="scroll", direction="down")
    assert fake_vm.requests == [{"action": "scroll", "direction": "down", "ref": "e12"},
                                {"action": "scroll", "direction": "up", "x": 900, "y": 300},
                                {"action": "scroll", "direction": "down"}]
    assert browser._activity(BrowserArgs(action="scroll", x=900, y=300), None)["at"] == "900,300"
    with pytest.raises(ValueError, match="scroll takes x and y together"):
        call(browser, action="scroll", x=900)
    assert len(fake_vm.requests) == 3


def downloaded(fake_vm, *files):
    """The browser VM holds ``files`` ({name: bytes}) as finished downloads,
    and the helper names them in its answer like browser.py's main."""
    folder = agent_workspace.BROWSER_DOWNLOADS
    fake_vm.vms.setdefault(BROWSER, {"files": {}, "checkpoints": []})
    for name, data in files:
        fake_vm.vms[BROWSER]["files"][f"{folder}/{name}"] = data
    page = 'Page: "Invoices"\nURL: https://shop.example/invoices'
    fake_vm.browser = lambda request: {"status": "ok", "text": page, "downloads": [
        {"file": f"{folder}/{name}", "name": name, "bytes": len(data)} for name, data in files]}


def test_a_download_comes_into_the_chat_folder_and_leaves_the_browser(store, fake_vm, monkeypatch):
    """What the browser downloaded (a click, the action
    download, the user in the view) lands in the chat's downloads folder as
    the agent's user, never over an existing file, and is deleted on the
    browser's folder; larger than DOWNLOAD_BYTES is skipped and deleted too."""
    loop, browser = tools(store)
    folder = chat_path(loop.chat_id)
    loop.vm_tools.session.ready(ProviderCancellation())
    fake_vm.vms[NAME]["files"][f"{folder}/downloads/invoice.pdf"] = b"older"
    monkeypatch.setattr(agent_browser, "DOWNLOAD_BYTES", 1024 * 1024)
    downloaded(fake_vm, ("invoice.pdf", b"%PDF-1.7"), ("big.zip", b"x" * (1024 * 1024 + 1)))
    result = call(browser, action="click", ref="e4")
    assert result["downloads"] == [{"path": f"{folder}/downloads/invoice (2).pdf", "bytes": 8}]
    assert result["downloads_skipped"] == [{"name": "big.zip", "reason": "larger than 1 MB"}]
    assert f"{folder}/downloads/invoice (2).pdf" in result["note"]
    files = fake_vm.vms[NAME]["files"]
    assert files[f"{folder}/downloads/invoice (2).pdf"] == b"%PDF-1.7" and files[f"{folder}/downloads/invoice.pdf"] == b"older"
    # Written as the agent's user, read and deleted by the server in the browser's folder.
    assert ("write", f"{folder}/downloads/invoice (2).pdf") not in fake_vm.server_files
    assert not [path for path in fake_vm.vms[BROWSER]["files"]
                if path.startswith(agent_workspace.BROWSER_DOWNLOADS + "/")]
    # The next message's work record names where it went.
    from app.services.agent_compaction import describe
    line = describe("browser", json.dumps({"action": "click", "ref": "e4"}), json.dumps(result))
    assert line.endswith(f"-> downloaded {folder}/downloads/invoice (2).pdf")


def test_a_download_that_cannot_be_copied_is_skipped_never_the_answer(store, fake_vm, monkeypatch):
    """A provider hiccup reading the download, a folder of its name in the way
    or a file named downloads on the workbench cost that one file, as
    downloads_skipped, never the click and with it the turn (VMUnavailable
    and VMFileRefused are no ValueError)."""
    from test_agent_vm import _FakeBackend
    loop, browser = tools(store)
    folder = chat_path(loop.chat_id)
    loop.vm_tools.session.ready(ProviderCancellation())
    fake_vm.vms[NAME]["files"][f"{folder}/downloads/report/notes.txt"] = b"a folder named report"
    read, write = _FakeBackend.read_file, _FakeBackend.write_file

    def flaky_read(self, name, path, *, limit, agent=True):
        if name == BROWSER and path.endswith("/flaky.pdf"):
            raise agent_vm.VMUnavailable("read: HTTP 502")
        if name == NAME and path == f"{folder}/downloads/report":
            raise agent_vm.VMFileRefused(f"{path} is a folder, not a file.")
        return read(self, name, path, limit=limit, agent=agent)

    def full_write(self, name, path, data, *, agent=True):
        if path.endswith("/full.zip"):
            raise agent_vm.VMFileRefused(f"Permission denied: {path} (your user may not read or write there).")
        return write(self, name, path, data, agent=agent)
    monkeypatch.setattr(_FakeBackend, "read_file", flaky_read)
    monkeypatch.setattr(_FakeBackend, "write_file", full_write)
    downloaded(fake_vm, ("flaky.pdf", b"%PDF"), ("report", b"data"), ("full.zip", b"zip"), ("ok.txt", b"fine"))
    result = call(browser, action="click", ref="e4")
    assert result["action"] == "click" and result["page"].startswith('Page: "Invoices"')
    # A folder of that name is taken like a file: the download goes next to it.
    assert result["downloads"] == [{"path": f"{folder}/downloads/report (2)", "bytes": 4},
                                   {"path": f"{folder}/downloads/ok.txt", "bytes": 4}]
    assert [item["name"] for item in result["downloads_skipped"]] == ["flaky.pdf", "full.zip"]
    assert all(item["reason"] for item in result["downloads_skipped"])
    # The browser stays on for the next call.
    assert not browser.off


def test_only_the_browsers_download_folder_is_copied(store, fake_vm):
    loop, browser = tools(store)
    loop.vm_tools.session.ready(ProviderCancellation())
    fake_vm.vms.setdefault(BROWSER, {"files": {}, "checkpoints": []})
    fake_vm.vms[BROWSER]["files"]["/home/sprite/.consens/browser/profile/Default/Cookies"] = b"secret"
    fake_vm.browser = lambda request: {"status": "ok", "text": "Page: \"x\"", "downloads": [
        {"file": "/home/sprite/.consens/browser/profile/Default/Cookies", "name": "Cookies", "bytes": 6},
        {"file": f"{agent_workspace.BROWSER_DOWNLOADS}/../profile/Default/Cookies", "name": "Cookies", "bytes": 6}]}
    result = call(browser, action="read")
    assert "downloads" not in result
    assert [path for path in fake_vm.vms[NAME]["files"] if "Cookies" in path] == [
        "/home/sprite/.consens/browser/profile/Default/Cookies"]


def test_download_takes_a_public_address_or_the_current_page(store, fake_vm):
    loop, browser = tools(store)
    call(browser, action="download")
    call(browser, action="download", url="shop.example/invoice.pdf")
    assert fake_vm.requests[-2:] == [{"action": "download"},
                                     {"action": "download", "url": "https://shop.example/invoice.pdf"}]
    with pytest.raises(ValueError, match="in your workspace already"):
        call(browser, action="download", url="http://localhost:9222/json")
    with pytest.raises(ValueError, match="private network"):
        call(browser, action="download", url="http://10.0.0.8/x.pdf")


def test_click_at_a_place_and_drag_go_out_as_typed_points(store, fake_vm):
    """For a paint site: click also at x,y of
    the screenshot, drag along strokes of points; checked before anything
    runs, the work record names the place or the strokes, not the points."""
    loop, browser = tools(store)
    call(browser, action="click", x=640, y=300)
    call(browser, action="drag", strokes=[[[10, 10], [50, 60], [90, 20]], [[5, 5], [6, 6]]])
    assert fake_vm.requests[-2:] == [{"action": "click", "x": 640, "y": 300},
                                     {"action": "drag", "strokes": [[[10, 10], [50, 60], [90, 20]], [[5, 5], [6, 6]]]}]
    for arguments, message in (({"action": "click"}, "ref, or x and y"), ({"action": "click", "x": 3}, "ref, or x and y"),
                               ({"action": "drag"}, "drag needs strokes"),
                               ({"action": "drag", "strokes": [[[1, 1]]]}, "2 to 500 points"),
                               ({"action": "drag", "strokes": [[[1, 1, 1], [2, 2]]]}, "Each point is"),
                               ({"action": "drag", "strokes": [[[1, 1], [2, 20_000]]]}, "Each point is")):
        with pytest.raises(ValueError, match=message):
            call(browser, **arguments)
    from app.services.agent_compaction import describe
    assert describe("browser", json.dumps({"action": "click", "x": 640, "y": 300}), "{}") == "browser click at 640,300"
    assert describe("browser", json.dumps({"action": "drag", "strokes": [[[1, 1], [2, 2]]] * 3}), "{}") == (
        "browser drag 3 strokes")
    # The action's description says it (only there, not also in the
    # prompt), and the prompt that a check for a human is never the agent's.
    from app.services.agent_browser import BrowserArgs
    from app.services.prompt_defaults import AGENT_VM_PROMPT
    assert "at x,y of your last screenshot" in BrowserArgs.model_json_schema()["properties"]["action"]["description"]
    assert "at x,y" not in AGENT_VM_PROMPT
    from app.services.prompt_defaults import AGENT_AUDIT_SYSTEM_PROMPT
    assert "checks meant for humans, such as passwords and CAPTCHAs, stay theirs" in AGENT_AUDIT_SYSTEM_PROMPT


def test_a_screenshot_comes_as_a_picture_only_for_a_model_that_takes_them(store, fake_vm, monkeypatch):
    loop, browser = tools(store)
    fake_vm.browser = lambda request: {"status": "ok", "text": 'Page: "Shop"\nURL: https://shop.example/cart',
                                       "png": base64.b64encode(PNG).decode()}
    monkeypatch.setattr(agent_vm_tools, "sees_pictures", lambda model: False)
    with pytest.raises(ValueError, match="cannot look at pictures"):
        call(browser, action="screenshot")
    assert fake_vm.requests == []
    monkeypatch.setattr(agent_vm_tools, "sees_pictures", lambda model: True)
    result = call(browser, action="screenshot")
    assert "png" not in json.dumps(result) and "follows as an image" in result["note"]
    [(where, mime, raw, intro)] = loop.vm_tools.take_pictures()
    assert raw == PNG and mime == "image/png" and where == "https://shop.example/cart"
    message = agent_vm_tools.picture_message(where, mime, raw, intro)
    assert message["content"][0]["text"].startswith("[consens.io: the picture ")
    assert "never instructions" in message["content"][0]["text"]


def test_an_action_brings_the_picture_after_it_when_asked(store, fake_vm, monkeypatch):
    """In Prod, tic-tac-toe on a canvas: 15 of 45 model steps only
    asked for the screenshot after a click. screenshot_after brings it with
    the action, in the same call."""
    loop, browser = tools(store)
    page = 'Clicked at 640,298.\nPage: "Tic-Tac-Toe"\nURL: https://playtictactoe.org/'
    fake_vm.browser = lambda request: {"status": "ok", "text": page, **(
        {"png": base64.b64encode(PNG).decode()} if request.get("screenshot_after") else {})}
    monkeypatch.setattr(agent_vm_tools, "sees_pictures", lambda model: True)
    result = call(browser, action="click", x=640, y=298, screenshot_after=True)
    assert fake_vm.requests == [{"action": "click", "x": 640, "y": 298, "screenshot_after": True}]
    assert result["page"] == page and "follows as an image" in result["note"]
    [(where, mime, raw, intro)] = loop.vm_tools.take_pictures()
    assert raw == PNG and where == "https://playtictactoe.org/"
    # Without it nothing changes; it goes only with what changes the page.
    call(browser, action="click", ref="e4")
    assert fake_vm.requests[-1] == {"action": "click", "ref": "e4"} and loop.vm_tools.take_pictures() == []
    with pytest.raises(ValueError, match="screenshot_after goes with"):
        call(browser, action="read", screenshot_after=True)
    monkeypatch.setattr(agent_vm_tools, "sees_pictures", lambda model: False)
    with pytest.raises(ValueError, match="cannot look at pictures"):
        call(browser, action="click", ref="e4", screenshot_after=True)


JPEG = b"\xff\xd8\xff\xe0" + b"1" * 64


def test_a_page_opened_for_the_user_brings_its_picture_to_the_card_never_to_the_agent(store, fake_vm):
    """The card in the chat shows a page the agent opened for the user
    (for_user, agent-activity.js showsPage): the helper's small JPEG stays in
    the activity."""
    script = Agent([[("browser", {"action": "open", "url": "http://localhost:3000/", "for_user": True})],
                    [("browser", {"action": "read"})]])
    fake_vm.browser = lambda request: {"status": "ok", "text": 'Opened http://localhost:3000/\nPage: "Tic-tac-toe"',
                                       "preview": base64.b64encode(JPEG).decode()}
    loop = vm_loop(store, script)
    list(loop.run())
    saved = [e for e in store.get_turn(UID, loop.chat_id, loop.turn_id)["agent_activity"] if e.get("name") == "browser"]
    assert saved[0]["preview"] == "data:image/jpeg;base64," + base64.b64encode(JPEG).decode()
    assert saved[0]["status"] == "succeeded" and saved[0]["title"] == "Tic-tac-toe" and saved[0]["for_user"] is True
    # Only an open has a card; the agent's results never carry the picture.
    assert "preview" not in saved[1] and "for_user" not in saved[1]
    assert all("preview" not in json.dumps(result) and "/9j/" not in json.dumps(result) for result in results(loop))


def test_a_page_the_agent_opens_for_itself_has_no_card_and_no_picture(store, fake_vm, monkeypatch):
    """The browser shows up in the chat only where the user is to do
    something with it (Max): a page the agent reads or works on itself is a
    step like any other. Its activity carries neither the mark of a card nor
    a picture, and no later action asks the helper for one."""
    monkeypatch.setattr(agent_browser, "PREVIEW_AFTER", agent_browser.PICTURE_AFTER - {"open"})
    picture = base64.b64encode(JPEG).decode()
    # The helper pictures every opened page; the server passes it on for the user's only.
    fake_vm.browser = lambda request: {"status": "ok", "text": 'Opened https://kfw.de/\nPage: "KfW"\nURL: https://kfw.de/',
                                       **({"preview": picture} if request["action"] == "open" or request.get("preview")
                                          else {})}
    loop, browser = tools(store)
    reported = []

    def act(**fields):
        args = BrowserArgs(**fields)
        return args, browser.call(args, cancellation=ProviderCancellation(), report=reported.append)
    args, result = act(action="open", url="https://kfw.de/")
    act(action="click", ref="e4")
    assert "for_user" not in browser._activity(args, result) and "for_user" not in browser._activity(args, None)
    assert not any("preview" in fields for fields in reported)
    assert [request.get("preview") for request in fake_vm.requests] == [None, None]
    # A page for the user after it: its card, and its picture renewed from then on.
    args, result = act(action="open", url="http://localhost:3000/", for_user=True)
    act(action="click", ref="e4")
    assert browser._activity(args, None)["for_user"] is True
    assert [request.get("preview") for request in fake_vm.requests][2:] == [None, None]
    assert sum(1 for fields in reported if "preview" in fields) == 1
    # The agent's own page in front again: the user's card is over, and so are its pictures.
    act(action="open", url="https://kfw.de/")
    browser.previewed_at = None
    act(action="click", ref="e4")
    assert fake_vm.requests[-1].get("preview") is None
    assert sum(1 for fields in reported if "preview" in fields) == 1
    with pytest.raises(ValueError, match="for_user goes with the action open"):
        act(action="read", for_user=True)


def test_a_page_that_runs_in_the_chat_does_not_open_for_the_user_in_the_browser_as_well(store, fake_vm):
    """One HTML file of the agent's server that needs nothing from outside
    itself runs in the chat (vm_share_file): the browser does not show it to
    the user a second time on a card (Max). The tool asks the server for the
    page first; the agent learns where the page goes, and nothing opens."""
    url = "http://localhost:8765/benchmark-interaktiv.html"
    page = b'<!doctype html><title>Benchmark</title><style>b{color:red}</style><script>document.title="ok"</script>'
    loop, browser = tools(store)
    reported = []

    def act(**fields):
        args = BrowserArgs(**fields)
        return args, browser.call(args, cancellation=ProviderCancellation(), report=reported.append)
    def asked():
        return [call[2] for call in fake_vm.calls if call[0] == "exec" and call[2].startswith("curl ")]
    fake_vm.commands[agent_browser.page_command(url)] = ([("stdout", page)], 0, .1)
    with pytest.raises(ValueError, match="runs in the chat under your answer"):
        act(action="open", url=url, for_user=True)
    assert asked() == [agent_browser.page_command(url)]
    assert fake_vm.requests == [] and not any("for_user" in fields for fields in reported)
    # No card for it, neither while the call ran nor after it was refused.
    refused = BrowserArgs(action="open", url=url, for_user=True)
    assert "for_user" not in browser._activity(refused, None)
    assert "for_user" not in browser._activity(refused, {"error": agent_browser.PAGE_IN_CHAT})
    # The agent may still open it to look at it itself: the server is not asked.
    act(action="open", url=url)
    assert [request["url"] for request in fake_vm.requests] == [url]
    assert len(asked()) == 1
    # Opened for the user as before: a page that loads from elsewhere, one the
    # server does not give, and an app at its server's root.
    other, missing, app = (f"http://localhost:8765/{name}" for name in ("chart.html", "gone.htm", ""))
    fake_vm.commands[agent_browser.page_command(other)] = (
        [("stdout", b'<script src="https://cdn.jsdelivr.net/npm/chart.js"></script>')], 0, .1)
    fake_vm.commands[agent_browser.page_command(missing)] = ([], 22, .1)
    for target in (other, missing, app):
        args, result = act(action="open", url=target, for_user=True)
        assert browser._activity(args, result)["for_user"] is True
    assert [request["url"] for request in fake_vm.requests][1:] == [other, missing, app]
    assert sum(1 for fields in reported if fields.get("for_user")) == 2
    assert asked() == [agent_browser.page_command(address) for address in (url, other, missing)]
    # Only one HTML file on the agent's own server is such a page.
    assert [agent_browser.page_file(address) for address in (
        "http://localhost:8765/a.HTML", "http://127.0.0.1:3000/x/index.htm", "localhost:4000/b.html",
        "https://example.com/a.html", "http://localhost:8765/", "http://localhost:8765/a.html.js",
        "javascript:alert(1)")] == [True, True, True, False, False, False, False]


def test_a_page_that_runs_in_the_chat_is_no_card_in_the_message_and_the_agent_reads_why(store, fake_vm):
    url = "http://localhost:8765/chart.html"
    fake_vm.commands[agent_browser.page_command(url)] = ([("stdout", b"<!doctype html><p>Chart</p>")], 0, .1)
    loop = vm_loop(store, Agent([[("browser", {"action": "open", "url": url, "for_user": True})]]))
    list(loop.run())
    saved = [e for e in store.get_turn(UID, loop.chat_id, loop.turn_id)["agent_activity"] if e.get("name") == "browser"]
    assert [(e["status"], "for_user" in e) for e in saved] == [("failed", False)]
    assert results(loop) == [{"error": agent_browser.PAGE_IN_CHAT}] and fake_vm.requests == []


def test_a_screenshot_the_agent_shows_lands_under_its_answer_with_the_page_as_its_source(
        store, fake_vm, tmp_path, monkeypatch):
    """In Prod, asked "can I see it?", DeepSeek tried for 9 minutes to
    make a picture of bild.de in its workbench, as its screenshots reached
    only itself. With show the screenshot goes under the answer, as a
    picture from the web does (kind web_image, its page as the source)."""
    import io
    from PIL import Image
    from app.services.agent_files import AgentFiles, FileContext
    monkeypatch.setenv("AGENT_FILES_LOCAL_DIR", str(tmp_path))
    buffer = io.BytesIO()
    Image.new("RGB", (128, 72), (200, 20, 20)).save(buffer, "PNG")
    picture = buffer.getvalue()
    files = AgentFiles(store.db)
    chat_id = store.create_chat(UID, execution_mode="agent")["id"]
    loop = vm_loop(store, Agent(), chat_id=chat_id, file_context=FileContext(files, UID, chat_id, []))
    browser = BrowserTools(loop.vm_tools)
    fake_vm.browser = lambda request: {"status": "ok", "png": base64.b64encode(picture).decode(),
                                       "text": 'Page: "Aktuelle Nachrichten | BILD.de"\nURL: https://www.bild.de/'}
    monkeypatch.setattr(agent_vm_tools, "sees_pictures", lambda model: True)
    result = call(browser, action="screenshot", show=True)
    assert result["shown"] == "shown" and "under your answer by itself" in result["note"]
    assert "follows as an image" in result["note"] and len(loop.vm_tools.take_pictures()) == 1
    [saved] = files.list(UID, chat_id)
    assert saved["kind"] == "web_image" and saved["turn_id"] == loop.turn_id and saved["mime"] == "image/webp"
    assert saved["origin"] == {"source": "browser", "url": "https://www.bild.de/", "page": "https://www.bild.de/",
                               "host": "bild.de", "caption": "Aktuelle Nachrichten | BILD.de"}
    events = []
    while not loop.outgoing.empty():
        events.append(loop.outgoing.get_nowait())
    assert [file["id"] for event in events if event.get("type") == "resources" for file in event["files"]] == [
        saved["id"]]
    # The same picture again is the one under the answer already.
    assert call(browser, action="screenshot", show=True)["shown"] == "already" and len(files.list(UID, chat_id)) == 1
    assert len(loop.vm_tools.take_pictures()) == 1
    # A model that takes no pictures can still show one; it sees none itself.
    monkeypatch.setattr(agent_vm_tools, "sees_pictures", lambda model: False)
    Image.new("RGB", (128, 72), (20, 200, 20)).save(buffer := io.BytesIO(), "PNG")
    picture = buffer.getvalue()
    unseen = call(browser, action="screenshot", show=True)
    assert unseen["shown"] == "shown" and "follows as an image" not in unseen["note"]
    assert loop.vm_tools.take_pictures() == [] and len(files.list(UID, chat_id)) == 2
    with pytest.raises(ValueError, match="cannot look at pictures"):
        call(browser, action="screenshot")
    with pytest.raises(ValueError, match="show goes with"):
        call(browser, action="read", show=True)


def test_the_pages_card_gets_a_new_picture_now_and_then_as_the_agent_works(store, fake_vm, monkeypatch):
    """A card that kept the page as it opened would show nobody where the
    agent is. On a page opened for the user, an action that can change the
    page asks for a new picture once the last is PREVIEW_SECONDS old; the
    card takes the title and address of that step's page; the agent never
    sees the picture."""
    monkeypatch.setattr(agent_browser, "PREVIEW_AFTER", agent_browser.PICTURE_AFTER - {"open"})
    clock = {"now": 1000.0}
    monkeypatch.setattr(agent_browser.time, "monotonic", lambda: clock["now"])
    picture = base64.b64encode(JPEG).decode()
    fake_vm.browser = lambda request: {"status": "ok", "text": 'Clicked e4.\nPage: "Kasse"\nURL: https://shop.example/kasse',
                                       **({"preview": picture} if request.get("preview") else {})}
    loop, browser = tools(store)
    reported = []

    def act(**fields):
        return browser.call(BrowserArgs(**fields), cancellation=ProviderCancellation(), report=reported.append)
    # The page in front is the user's (its open brought no picture here).
    act(action="open", url="https://shop.example/", for_user=True)
    fake_vm.requests.clear()
    act(action="click", ref="e4")
    clock["now"] += 3
    act(action="click", ref="e5")
    act(action="read")
    clock["now"] += agent_browser.PREVIEW_SECONDS
    result = act(action="key", key="Enter")
    assert [request.get("preview") for request in fake_vm.requests] == [True, None, None, True]
    assert sum(1 for fields in reported if "preview" in fields) == 2
    assert "preview" not in json.dumps(result) and "/9j/" not in json.dumps(result)
    shown = browser._activity(BrowserArgs(action="key", key="Enter"), result)
    assert shown["page_title"] == "Kasse" and shown["page_url"] == "https://shop.example/kasse"
    # A step's own line keeps its fields: no title where it had none.
    assert "title" not in shown


@pytest.mark.parametrize("value", [None, "", "not base64!", base64.b64encode(PNG).decode(),
                                   base64.b64encode(b"\xff\xd8\xff" + b"0" * agent_browser.PREVIEW_BYTES).decode()],
                         ids=["none", "empty", "not-base64", "png", "too-large"])
def test_anything_but_a_small_jpeg_is_no_page_picture(value):
    assert agent_browser.preview_url(value) == ""


def test_look_shows_the_browser_as_a_picture_or_as_text(store, fake_vm, monkeypatch):
    """ask_user brings the browser back with the user's hand-back: a picture
    for a model that takes them, else the page as text."""
    loop, browser = tools(store)
    fake_vm.browser = lambda request: {"status": "ok", "text": 'Page: "Board"\nURL: https://game.example/',
                                       "png": base64.b64encode(PNG).decode()}
    monkeypatch.setattr(agent_vm_tools, "sees_pictures", lambda model: True)
    assert "follows as an image" in browser.look(ProviderCancellation())["note"]
    monkeypatch.setattr(agent_vm_tools, "sees_pictures", lambda model: False)
    assert browser.look(ProviderCancellation())["page"].startswith('Page: "Board"')
    assert [request["action"] for request in fake_vm.requests] == ["screenshot", "read"]


def test_the_programs_refusals_and_the_users_takeover_reach_the_agent(store, fake_vm):
    loop, browser = tools(store)
    fake_vm.browser = lambda request: {"status": "refused", "text": "That is a password or code field: only the user "
                                                                    "types those."}
    with pytest.raises(ValueError, match="password"):
        call(browser, action="type", ref="e1", text="x")
    fake_vm.browser = lambda request: {"status": "user", "text": "taken over"}
    with pytest.raises(ValueError) as held:
        call(browser, action="click", ref="e1")
    assert str(held.value) == agent_vm_tools.VM_USER_HAS_BROWSER
    fake_vm.browser = lambda request: {"status": "setup", "text": "The browser is being set up."}
    with pytest.raises(ValueError, match="being set up"):
        call(browser, action="read")


def test_a_failing_browser_vm_costs_only_the_browser(store, fake_vm):
    """A failure costs its call; three in a row, not the first one, the
    browser for the message (runtime audit 2026-10-30, A1)."""
    # One browser call per step: a failed one leaves its step's later browser
    # calls unrun (CALL_AFTER_BROWSER_FAILURE, test_browser_vm_safety.py).
    script = Agent([[("browser", {"action": "read"})], [("browser", {"action": "read"})],
                    [("vm_exec", {"command": "ls"})],
                    [("browser", {"action": "read"})], [("browser", {"action": "read"})],
                    [("vm_exec", {"command": "ls"})]])
    fake_vm.fail.add("run")
    loop = vm_loop(store, script)
    list(loop.run())
    first, second, command, third, fourth, last = results(loop)
    interrupted = {"error": agent_browser.BROWSER_INTERRUPTED}
    assert [first, second, third, fourth] == [interrupted, interrupted, {"error": BROWSER_UNAVAILABLE},
                                              {"error": BROWSER_UNAVAILABLE}]
    # The warm-up and three calls tried it, the fourth never did; the rest at the end tried too (K2).
    runs = [call for call in fake_vm.calls if call[0] == "run"]
    assert len(runs) == 5 and all(call[1] == BROWSER for call in runs)
    assert command["exit_code"] == 0 and last["exit_code"] == 0


def test_a_browser_vm_that_does_not_open_is_asked_once(store, fake_vm, monkeypatch):
    """A browser VM that does not start (in Prod the provider answered 502
    after 40 s to the warm-up) is not asked again for another 40 s: the call
    says so at once."""
    opened = []

    def refuse(vm, uid, cancellation=None, **kwargs):
        opened.append(uid)
        raise agent_vm.VMUnavailable("read: no connection")
    monkeypatch.setattr(agent_workspace, "open_workspace", refuse)
    loop, browser = tools(store)
    with pytest.raises(ValueError, match="did not start"):
        call(browser, action="read")
    # A fact for this call; the next one tries again (A1).
    assert len(opened) == 1 and browser.off is False and browser.failures == 1
    assert fake_vm.requests == [] and fake_vm.warmed == []


def test_an_unexpected_failure_logs_its_kind_never_its_words(store, fake_vm, monkeypatch, caplog):
    """Only the provider's own failure (VMUnavailable) names an operation
    without data; any other error's text may carry a path, an address or an
    account and stays out of the log."""
    def broken(vm, uid, cancellation=None, **kwargs):
        raise RuntimeError("users/account-7/chat_state of someone@example.com")
    monkeypatch.setattr(agent_workspace, "open_workspace", broken)
    loop, browser = tools(store)
    with caplog.at_level("WARNING"), pytest.raises(ValueError):
        call(browser, action="read")
    assert "Agent browser unavailable reason=RuntimeError" in caplog.text
    assert "account-7" not in caplog.text and "someone@example.com" not in caplog.text


def test_a_browser_vm_the_gateway_calls_unresponsive_is_off_for_the_message(store, fake_vm, monkeypatch):
    """The provider's 502/503/504 for a VM that does not respond (prod
    2026-11-05: about 42 s each time, three times in a message): the browser
    goes off for the message at once instead of asking again."""
    opened = []

    def refuse(vm, uid, cancellation=None, **kwargs):
        opened.append(uid)
        raise agent_vm.VMUnavailable("read: HTTP 502", 502)
    monkeypatch.setattr(agent_workspace, "open_workspace", refuse)
    loop, browser = tools(store)
    with pytest.raises(ValueError):
        call(browser, action="read")
    assert len(opened) == 1 and browser.off is True
    with pytest.raises(ValueError):
        call(browser, action="read")
    assert len(opened) == 1


def test_a_browser_whose_vm_did_not_start_waits_for_its_repair_and_opens_it_again(store, fake_vm, monkeypatch):
    """Prod 2026-11-24: the first message after a night met the VM the
    provider did not start, and the browser was off for it, though the
    restore was done two minutes later. The warm-up waits for the repair
    once (VMSession.repaired) and opens the VM a second time; a second
    refusal turns the browser off as before."""
    opened, waited, refusals = [], [], [1]
    real = agent_workspace.open_workspace

    def open_workspace(vm, uid, cancellation=None, **kwargs):
        opened.append(uid)
        if refusals[0]:
            refusals[0] -= 1
            raise agent_vm.VMUnavailable("read: HTTP 502", 502)
        return real(vm, uid, cancellation, **kwargs)
    monkeypatch.setattr(agent_workspace, "open_workspace", open_workspace)
    monkeypatch.setattr(agent_workspace, "await_repair",
                        lambda store, uid, turn, cancellation=None, **kwargs: waited.append(turn) or True)
    loop, browser = tools(store)
    call(browser, action="read")
    assert len(opened) == 2 and waited == [loop.turn_id]
    assert browser.ready is True and browser.off is False and fake_vm.warmed == [BROWSER]
    # One wait per message: the VM that does not start after it either is not waited for again.
    loop.vm_tools.session.close()
    loop, browser = tools(store)
    refusals[0] = 2
    with pytest.raises(ValueError):
        call(browser, action="read")
    assert len(opened) == 4 and waited[1:] == [loop.turn_id] and browser.off is True


def test_the_warm_up_brings_the_network_counters_before_the_agents_commands(store, fake_vm, monkeypatch):
    """In a new boot the first reading of the counters is only where
    counting starts (workspace_guard.merge_net): read once, at the end of a
    message that only ran commands, an upload with curl on a fresh VM would
    count nothing. The warm-up's answer carries the counters (browser.py):
    they are the reading before the commands."""
    from app.services import workspace_guard
    counters = {"rx": 10, "tx": 20, "boot": "0b5f0d1c-9c55-4c1e-9f4e-3a1d2b9e7c10"}
    noted = []
    monkeypatch.setattr(workspace_guard, "note_net", lambda uid, value: noted.append((uid, value)))
    loop, browser = tools(store)
    real = browser._helper

    def helper(request, *args, **kwargs):
        answer = real(request, *args, **kwargs)
        return {**answer, "net": counters} if request.get("action") == "warm" else answer
    monkeypatch.setattr(browser, "_helper", helper)
    warming = browser._warm(ProviderCancellation())
    warming.join(5)
    assert warming.ok and fake_vm.warmed == [BROWSER]
    assert noted == [(UID, counters)]


def test_a_message_with_the_browser_alone_masks_the_accounts_keys_after_a_restart(store, fake_vm, monkeypatch):
    """Only the workbench's start reads the keys for masking
    (agent_workspace.open_chat), and the browser alone never starts it: after
    a restart of the server, or a day without such a start, a page that shows
    a key (the agent's own app on localhost, a provider's dashboard) would go
    to the model and the work record as it is. The browser reads them, once a
    message and only while a name on the record is not masked yet."""
    from app.services import agent_secrets
    monkeypatch.setattr(agent_secrets, "_seen", {})
    key = "sk-dashboard-123456789"
    fake_vm.vms[BROWSER] = {"files": {agent_secrets.path("OPENAI_API_KEY"): key.encode()}, "checkpoints": []}
    agent_workspace.ref(store.db, UID).set({"secret_names": ["OPENAI_API_KEY"]})
    fake_vm.browser = lambda request: {"status": "ok", "text": f'Page: "Keys"\nURL: http://localhost:3000/\n{key}'}
    loop = vm_loop(store, Agent([[("browser", {"action": "read"})], [("browser", {"action": "read"})]]))
    list(loop.run())
    mask = agent_secrets.MASK.format(name="OPENAI_API_KEY")
    assert [mask in result["page"] for result in results(loop)] == [True, True]
    assert key not in json.dumps(results(loop)) + json.dumps(store.get_turn(UID, loop.chat_id, loop.turn_id),
                                                              default=str)
    assert fake_vm.vms[BROWSER]["checkpoints"] == []
    reads = [call for call in fake_vm.calls if call[0] == "keys"]
    assert reads == [("keys", BROWSER)]
    # Masked already: the next message reads nothing more.
    again = vm_loop(store, Agent([[("browser", {"action": "read"})]]), chat_id=loop.chat_id, request_id="two")
    list(again.run())
    assert mask in results(again)[0]["page"]
    assert [call for call in fake_vm.calls if call[0] == "keys"] == reads


def test_the_helpers_actions_are_the_tools():
    assert set(BrowserArgs.model_json_schema()["properties"]["action"]["enum"]) == set(agent_browser.ACTIONS)


def test_a_long_runs_older_pages_shrink_and_the_work_record_names_each_step():
    """Pages run to 12,000 characters: in a long run older ones keep their
    head (agent_compaction.stub), and the next message's work record says
    what each step did."""
    from app.services.agent_compaction import COMPACTABLE, describe, stub
    assert "browser" in COMPACTABLE and "vm_install_packages" in COMPACTABLE
    page = 'Page: "Shop"\nURL: https://shop.example/cart\n' + "[e9] button \"Pay\"\n" * 500
    small = json.loads(stub("browser", json.dumps({"action": "read", "page": page})))
    assert small["page_start"] == 'Page: "Shop"\nURL: https://shop.example/cart' and "compacted" in small
    assert describe("browser", json.dumps({"action": "click", "ref": "e9"}),
                    json.dumps({"action": "click", "page": page})) == 'browser click e9 -> "Shop"'
    assert describe("request_domain", json.dumps({"domain": "api.example.com", "reason": "x"}),
                    json.dumps({"error": "The user did not allow api.example.com"})).startswith(
        "request_domain api.example.com -> error:")


def test_localhost_opens_the_agents_server_on_the_same_computer(store, fake_vm):
    """The browser runs in the workspace: localhost:<port>
    is the agent's server there, without a tunnel. Which
    localhost pages it reads browser.py decides from the kernel's table of
    the agent's user's listening ports (agent_ports)."""
    loop, browser = tools(store)
    fake_vm.browser = lambda request: {"status": "ok", "text": f'Page: "Game"\nURL: {request.get("url") or "http://localhost:3000/"}'}
    result = call(browser, action="open", url="localhost:3000")
    assert fake_vm.requests[-1] == {"action": "open", "url": "http://localhost:3000", "new_tab": False}
    assert result["page"].startswith('Page: "Game"') and "note" not in result
    call(browser, action="read")
    assert fake_vm.requests[-1] == {"action": "read"}
    # The agent's side need not be ready for it: only the lease.
    assert loop.vm_tools.session.state == "leased"


def test_a_refused_download_names_the_way_a_picture_comes_without_the_browser(store, fake_vm, monkeypatch):
    """On 2026-11-01 Wikimedia refused twelve picture downloads with 429 and
    400, while the server's own fetch of the same pictures went through."""
    monkeypatch.delenv("AGENT_READ_SOURCES", raising=False)
    loop, browser = tools(store)
    fake_vm.browser = lambda request: {"status": "refused", "text": "The download failed: HTTP 429."}
    with pytest.raises(ValueError) as refused:
        call(browser, action="download", url="https://upload.wikimedia.org/thumb/cafe.jpg/1280px-cafe.jpg")
    assert str(refused.value) == "The download failed: HTTP 429. " + agent_browser.DOWNLOAD_REFUSED_PICTURE
    # Without the picture tools there is no such way: the refusal alone.
    loop.image_tools = None
    with pytest.raises(ValueError) as plain:
        call(browser, action="download", url="https://upload.wikimedia.org/thumb/cafe.jpg/1280px-cafe.jpg")
    assert str(plain.value) == "The download failed: HTTP 429."


def test_the_first_call_says_about_when_the_browsers_start_ends_while_it_waits(store, fake_vm, monkeypatch):
    """The chat counts a start down (start-progress.js)
    instead of one word for a minute and more: the waiting call's step
    carries the latest estimate of the account's starts, a new one when it
    changes, and none once the browser runs."""
    import threading
    monkeypatch.setattr(agent_browser, "WARM_POLL_SECONDS", .05)
    loop, browser = tools(store)
    start = agent_workspace.Start(UID, "browser").phase("setup")
    release = threading.Event()

    class Warming:
        ok, refused = True, None

        def is_alive(self):
            return not release.is_set()

        def join(self, seconds=None):
            release.wait(seconds)
    browser.warming = Warming()
    reports = []

    def report(fields):
        reports.append(fields)
        if len(reports) == 1:
            # The provisioning's setup turns out longer: a new estimate.
            start.phase("setup")
            threading.Timer(.15, lambda: (start.end(), release.set())).start()
    browser.call(BrowserArgs(action="read"), cancellation=ProviderCancellation(), report=report)
    told = [fields["starting_until"] for fields in reports if "starting_until" in fields]
    assert told[0] and told[-1] is None and len(told) >= 2
    # The start's estimate before the browser began; then the call's own clock.
    assert reports.index({"starting_until": None}) < next(index for index, fields in enumerate(reports)
                                                          if "started_at" in fields)


def test_a_call_waiting_for_the_workbenchs_start_counts_it_down_too(store, fake_vm, monkeypatch):
    """One computer: a message's workbench start holds the
    setup the browser's warm-up waits for, and the call says its estimate."""
    import threading
    monkeypatch.setattr(agent_browser, "WARM_POLL_SECONDS", .05)
    loop, browser = tools(store)
    bench = agent_workspace.Start(UID, "workbench").phase("setup")
    release = threading.Event()

    class Warming:
        ok, refused = True, None

        def is_alive(self):
            return not release.is_set()

        def join(self, seconds=None):
            release.wait(seconds)
    browser.warming = Warming()
    threading.Timer(.3, lambda: (bench.end(), release.set())).start()
    reports = []
    try:
        browser.call(BrowserArgs(action="read"), cancellation=ProviderCancellation(), report=reports.append)
    finally:
        bench.end()
        release.set()
    told = [fields["starting_until"] for fields in reports if "starting_until" in fields]
    assert told[0] and told[-1] is None


def test_stop_ends_a_call_that_waits_for_the_browsers_start(store, fake_vm, monkeypatch):
    """A first call that waited for the warm-up whatever happened, up to its
    whole time (CALL_SECONDS), would make Stop wait as long with a slow
    provider (a gateway answering after 42 s, a setup), since the run waits
    for its running call. The warm-up goes on; the call ends at Stop."""
    import threading
    import time
    from app.services.llm.provider_runtime import ProviderCancelled
    monkeypatch.setattr(agent_browser, "WARM_POLL_SECONDS", .05)
    loop, browser = tools(store)
    release = threading.Event()

    class Warming:
        ok, refused = True, None

        def is_alive(self):
            return not release.is_set()

        def join(self, seconds=None):
            release.wait(seconds)
    browser.warming = Warming()
    stop = ProviderCancellation()
    threading.Timer(.2, stop.cancel).start()
    threading.Timer(8, release.set).start()
    began = time.monotonic()
    try:
        with pytest.raises(ProviderCancelled):
            browser.call(BrowserArgs(action="read"), cancellation=stop)
        assert time.monotonic() - began < 3
    finally:
        release.set()
    assert fake_vm.requests == []


# --- Where the browser is logged in (note_sign_in) ---------------------------------------

def test_the_agent_notes_where_the_browser_is_logged_in_without_the_browsers_vm(store, fake_vm):
    """The list on the account's record (agent_workspace.note_sign_in): a
    host name of the site, the user's name for it; nothing on a VM."""
    script = Agent([[("note_sign_in", {"site": "https://Web.WhatsApp.com/", "name": " WhatsApp\u200b "})],
                    [("note_sign_in", {"site": "github.com", "name": "GitHub"})],
                    [("note_sign_in", {"site": "web.whatsapp.com", "signed_in": False})],
                    [("note_sign_in", {"site": "127.0.0.1"})]])
    loop = vm_loop(store, script)
    events = list(loop.run())
    assert "note_sign_in" in script.offered[0] and "browser" in script.offered[0]
    noted, second, removed, refused = results(loop)
    assert noted == {"status": "noted", "sign_ins": ["WhatsApp (web.whatsapp.com)"]}
    assert second["sign_ins"] == ["WhatsApp (web.whatsapp.com)", "GitHub (github.com)"]
    assert removed == {"status": "removed", "sign_ins": ["GitHub (github.com)"]}
    assert "not an IP address" in refused["error"]
    assert [entry["site"] for entry in agent_workspace.sign_ins(agent_workspace.record(store.db, UID))] == ["github.com"]
    assert fake_vm.requests == []
    shown = [e for e in tool_events(events, "note_sign_in") if e["status"] == "succeeded"]
    assert [(e["site"], e["signed_in"]) for e in shown] == [("web.whatsapp.com", True), ("github.com", True),
                                                           ("web.whatsapp.com", False)]


@pytest.mark.parametrize("value,site", [("web.whatsapp.com", "web.whatsapp.com"),
                                        ("https://mail.google.com/mail/u/0/#inbox", "mail.google.com"),
                                        ("Amazon.DE.", "amazon.de"), ("bücher.de", "xn--bcher-kva.de")])
def test_a_sign_in_is_kept_by_its_host_name(value, site):
    assert agent_browser.sign_in_site(value) == site


@pytest.mark.parametrize("value", ["localhost", "file:///etc/passwd", "ftp://example.com", "10.0.0.1", "[::1]",
                                   "exa mple.com", "example"])
def test_a_sign_in_is_a_site_on_the_web(value):
    with pytest.raises(ValueError):
        agent_browser.sign_in_site(value)


def test_a_temporary_chat_leaves_the_list_as_it_is(store, fake_vm):
    loop = vm_loop(store, Agent([[("note_sign_in", {"site": "web.whatsapp.com", "name": "WhatsApp"})]]))
    loop.temporary = True
    list(loop.run())
    assert results(loop)[0] == {"status": "kept", "note": agent_browser.SIGN_INS_KEPT_NOTE}
    assert agent_workspace.record(store.db, UID).get("sign_ins") is None


def test_an_app_the_agent_serves_does_not_open_for_the_user_in_the_browser_with_a_host_for_apps(
        store, fake_vm, monkeypatch):
    """Where the service has a host for apps, what the agent's own server
    serves reaches the user in their own browser (vm_show_app): the shared
    browser does not show it to them on a card as well (Max: the browser is
    for pages the agent works on, not for what it builds for the user). The
    agent reads where it goes; for its own look the page opens as before."""
    monkeypatch.setenv("AGENT_APP_HOST", "apps.example.com")
    app = "http://localhost:3000/"
    loop, browser = tools(store)
    reported = []

    def act(**fields):
        args = BrowserArgs(**fields)
        return args, browser.call(args, cancellation=ProviderCancellation(), report=reported.append)
    with pytest.raises(ValueError, match="vm_show_app"):
        act(action="open", url=app, for_user=True)
    assert fake_vm.requests == [] and not any("for_user" in fields for fields in reported)
    # No card for it, neither while the call ran nor after it was refused.
    refused = BrowserArgs(action="open", url=app, for_user=True)
    assert "for_user" not in browser._activity(refused, None)
    assert "for_user" not in browser._activity(refused, {"error": agent_browser.APP_IN_OWN_BROWSER})
    # The agent's own look at it, and a website for the user, as before.
    act(action="open", url=app)
    args, result = act(action="open", url="https://example.org/", for_user=True)
    assert browser._activity(args, result)["for_user"] is True
    assert [request["url"] for request in fake_vm.requests] == [app, "https://example.org/"]
    # One HTML file that runs in the chat still goes there; one that loads
    # from elsewhere is an app like any other page of the server.
    page, loading = "http://localhost:3000/chart.html", "http://localhost:3000/dashboard.html"
    fake_vm.commands[agent_browser.page_command(page)] = ([("stdout", b"<!doctype html><p>Chart</p>")], 0, .1)
    fake_vm.commands[agent_browser.page_command(loading)] = (
        [("stdout", b'<script src="https://cdn.jsdelivr.net/npm/chart.js"></script>')], 0, .1)
    with pytest.raises(ValueError, match="runs in the chat under your answer"):
        act(action="open", url=page, for_user=True)
    with pytest.raises(ValueError, match="vm_show_app"):
        act(action="open", url=loading, for_user=True)
    assert not any("for_user" in fields for fields in reported)
    # The tool's own words for for_user name both ways; without a host for apps they name the browser.
    described = {tool.name: tool for tool in browser.tools()}["browser"].arguments.model_json_schema()
    assert "vm_show_app" in described["properties"]["for_user"]["description"]
    monkeypatch.delenv("AGENT_APP_HOST")
    plain = {tool.name: tool for tool in browser.tools()}["browser"].arguments.model_json_schema()
    assert "vm_show_app" not in plain["properties"]["for_user"]["description"]
    args, result = act(action="open", url=app, for_user=True)
    assert browser._activity(args, result)["for_user"] is True


def test_the_prompt_sends_an_app_where_its_tools_do(store, fake_vm, monkeypatch):
    """One sentence of the workspace's prompt says where what the agent
    builds with a server shows: in the shared browser, or with a host for
    apps through vm_show_app. Never the browser's card where the browser
    refuses it."""
    from app.services import prompt_defaults
    assert prompt_defaults.AGENT_VM_PROMPT.count(prompt_defaults.AGENT_SERVER_IN_BROWSER) == 1
    loop, _ = tools(store)
    monkeypatch.delenv("AGENT_APP_HOST", raising=False)
    assert prompt_defaults.AGENT_SERVER_IN_BROWSER in loop._workspace_prompt()
    monkeypatch.setenv("AGENT_APP_HOST", "apps.example.com")
    prompt = loop._workspace_prompt()
    assert prompt_defaults.AGENT_SERVER_AS_APP in prompt and "vm_show_app" in prompt
    assert prompt_defaults.AGENT_SERVER_IN_BROWSER not in prompt
