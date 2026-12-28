"""Only the browser can show whether a report carries the page address in its headers."""

from test_phase4_frontend import _real_firebase_page, phase4_server


def test_browser_sends_one_error_location_without_page_address_and_ignores_abort(browser, phase4_server):
    reports = []

    def capture(route):
        reports.append(route.request)
        route.fulfill(status=202, json={})

    context, page = _real_firebase_page(
        browser, phase4_server, before_goto=lambda tab: tab.route("**/api/client-errors", capture)
    )
    try:
        page.evaluate("""async () => {
          history.replaceState(null, "", "/app/private-view?q=fictiona");
          const pending = [];
          const send = window.fetch;
          window.fetch = (...args) => {
            const result = send(...args);
            if (args[0] === "/api/client-errors") pending.push(result);
            return result;
          };
          try {
            const error = new TypeError("fictiona@example.test /home/fictiona/note");
            const filename = location.origin + "/static/dist/app.012345abcdef.js?q=fictiona";
            for (let i = 0; i < 2; i++) {
              dispatchEvent(new ErrorEvent("error", { error, filename, lineno: 3, colno: 15 }));
            }
            App.reportCriticalError({ error: new DOMException("cancelled", "AbortError") });
            await Promise.all(pending);
          } finally {
            window.fetch = send;
          }
        }""")
        assert len(reports) == 1
        request = reports[0]
        assert request.method == "POST" and request.url == phase4_server + "/api/client-errors"
        headers = request.all_headers()
        assert "referer" not in headers
        assert headers.get("origin", phase4_server) == phase4_server
        assert "fictiona" not in request.post_data and "private-view" not in request.post_data
        body = request.post_data_json
        assert body["path"] == "/app/{view}"
        assert body["message"] == "unhandled_error" and body["error_name"] == "TypeError"
        assert (body["script"], body["line"], body["column"]) == ("app.012345abcdef.js", 3, 15)
    finally:
        context.close()
