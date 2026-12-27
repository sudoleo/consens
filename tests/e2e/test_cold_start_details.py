"""Fresh browser contexts, the first page of chat metadata and the first keystroke.
Timing is evidence for a comparison, never a pass/fail threshold on a shared machine.
"""
import json
import os
import re
from urllib.parse import parse_qs, urlsplit

import pytest
from playwright.sync_api import expect

from test_connect_frontend import Computer, _json, chat_row, device, open_app, phase4_server  # noqa: F401


def cold_start(browser, server, chats):
    requests, pages = [], []

    def bookmarks(route):
        query = parse_qs(urlsplit(route.request.url).query)
        start = int(query.get("cursor", ["0"])[0])
        end = start + int(query["limit"][0])
        pages.append(start)
        return _json(route, {"status": "success", "bookmarks": chats[start:end], "pinned": [],
                             "has_more": end < len(chats), "next_cursor": str(end) if end < len(chats) else None})

    def watch(page):
        page.on("request", lambda request: requests.append(urlsplit(request.url).path))
        page.route(re.compile(r"^https?://[^/]+/bookmarks\?limit="), bookmarks)

    context, page = open_app(browser, server, Computer(device()), extra=watch, before="""
      document.addEventListener('input', event => {
        if (event.isTrusted && event.target.id === 'questionInput') window.__typedAt ??= performance.now();
      }, true);
    """)
    try:
        if chats:
            page.wait_for_function("() => window.bookmarksData?.length >= 35")
        field = page.locator("#questionInput")
        expect(field).to_be_editable()
        assert pages == [0]
        assert not [path for path in requests if re.search(
            r"/later-(helper-window|project-files)\.|/bookmarks/[^/]+(?:/conversation)?$|/turns/[^/]+/changes/|/requests/[^/]+/live$", path)]
        field.press("x")
        expect(field).to_have_value("x")
        assert page.evaluate("() => !document.querySelector('#helperDialog, .changed-files')")
        return page.evaluate("() => ({typed: window.__typedAt, dom: performance.getEntriesByType('navigation')[0].domContentLoadedEventEnd})")
    finally:
        context.close()


@pytest.mark.parametrize("size", [0, 1000])
def test_closed_details_before_typing(browser, phase4_server, size, tmp_path):
    chats = [chat_row(i + 1, f"Chat {i + 1}") for i in range(size)]
    samples = [cold_start(browser, phase4_server, chats) for _ in range(int(os.environ.get("CONSENS_COLD_START_SAMPLES", "1")))]
    (tmp_path / f"cold-{size}.json").write_text(json.dumps(samples), encoding="utf-8")
