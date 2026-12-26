"""Static caching and compression must never touch Server-Sent Events."""
import asyncio
import gzip
import pytest
from pathlib import Path

from fastapi import FastAPI
from fastapi.responses import HTMLResponse, JSONResponse, StreamingResponse
from fastapi.testclient import TestClient

from app.core.assets import asset_url
from app.core.static_delivery import IMMUTABLE_CACHE_CONTROL, StaticDeliveryMiddleware, is_hashed_dist_path

ROOT = Path(__file__).resolve().parents[1]


def _app():
    app = FastAPI()
    app.add_middleware(StaticDeliveryMiddleware)

    @app.get("/stream")
    def stream():
        def events():
            for index in range(3):
                yield f"event: delta\ndata: {{\"text\": \"{'x' * 900}{index}\"}}\n\n"
        return StreamingResponse(events(), media_type="text/event-stream")

    @app.get("/page")
    def page():
        return HTMLResponse("<!doctype html><p>" + "consens " * 400 + "</p>")

    @app.get("/data")
    def data():
        return JSONResponse({"value": "x" * 4000})

    from fastapi.staticfiles import StaticFiles
    app.mount("/static", StaticFiles(directory=str(ROOT / "static")), name="static")
    return app


def test_event_stream_is_never_gzip_encoded():
    client = TestClient(_app())
    response = client.get("/stream", headers={"Accept-Encoding": "gzip, br"})
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/event-stream")
    assert "content-encoding" not in response.headers
    assert "accept-encoding" not in response.headers.get("vary", "").lower()
    assert response.text.count("event: delta") == 3


def test_event_stream_frames_are_forwarded_one_by_one():
    """Each yielded SSE frame reaches the transport as its own body message."""
    sent = []

    async def app(scope, receive, send):
        await send({"type": "http.response.start", "status": 200,
                    "headers": [(b"content-type", b"text/event-stream; charset=utf-8")]})
        for index in range(3):
            await send({"type": "http.response.body", "body": f"data: {index}\n\n".encode(), "more_body": True})
        await send({"type": "http.response.body", "body": b"", "more_body": False})

    async def receive():
        return {"type": "http.request", "body": b"", "more_body": False}

    async def send(message):
        sent.append(message)

    scope = {"type": "http", "method": "POST", "path": "/agent",
             "headers": [(b"accept-encoding", b"gzip")]}
    asyncio.run(StaticDeliveryMiddleware(app)(scope, receive, send))
    bodies = [m["body"] for m in sent if m["type"] == "http.response.body"]
    assert bodies == [b"data: 0\n\n", b"data: 1\n\n", b"data: 2\n\n", b""]
    assert all(name != b"content-encoding" for name, _ in sent[0]["headers"])


def test_main_app_serves_dist_immutable_and_keeps_json_errors_uncompressed():
    import main

    assert any(m.cls is StaticDeliveryMiddleware for m in main.app.user_middleware)
    client = TestClient(main.app)
    name = next(p.name for p in (ROOT / "static" / "dist").glob("app.*.js") if is_hashed_dist_path(f"/static/dist/{p.name}"))
    asset = client.get(f"/static/dist/{name}", headers={"Accept-Encoding": "gzip"})
    assert asset.headers["cache-control"] == IMMUTABLE_CACHE_CONTROL
    assert asset.headers["content-encoding"] == "gzip"
    # A pre-stream refusal of an SSE endpoint is JSON and stays identity-encoded.
    refused = client.post("/agent", json={}, headers={"Accept-Encoding": "gzip"})
    assert refused.status_code in (401, 403, 422)
    assert "content-encoding" not in refused.headers


def test_hashed_dist_file_is_immutable_and_gzip_encoded():
    dist = sorted(p for p in (ROOT / "static" / "dist").glob("app.*.js") if is_hashed_dist_path(f"/static/dist/{p.name}"))
    assert dist, "npm run build must have produced a hashed bundle"
    client = TestClient(_app())
    path = f"/static/dist/{dist[-1].name}"
    response = client.get(path, headers={"Accept-Encoding": "gzip"})
    assert response.status_code == 200
    assert response.headers["cache-control"] == IMMUTABLE_CACHE_CONTROL
    assert response.headers["content-encoding"] == "gzip"
    assert "accept-encoding" in response.headers["vary"].lower()
    # httpx decodes transparently; the decoded bytes equal the file.
    assert response.content == dist[-1].read_bytes()
    raw = client.get(path, headers={"Accept-Encoding": "identity"})
    assert "content-encoding" not in raw.headers
    assert raw.headers["cache-control"] == IMMUTABLE_CACHE_CONTROL


def test_unhashed_static_file_keeps_revalidation():
    client = TestClient(_app())
    response = client.get("/static/style.css", headers={"Accept-Encoding": "gzip"})
    assert response.status_code == 200
    assert "immutable" not in response.headers.get("cache-control", "")
    assert response.headers.get("etag")


def test_html_is_compressed_but_api_json_is_not():
    client = TestClient(_app())
    page = client.get("/page", headers={"Accept-Encoding": "gzip"})
    assert page.headers["content-encoding"] == "gzip"
    assert "consens consens" in page.text
    data = client.get("/data", headers={"Accept-Encoding": "gzip"})
    assert "content-encoding" not in data.headers


def test_gzip_payload_round_trips():
    client = TestClient(_app())
    with client.stream("GET", "/page", headers={"Accept-Encoding": "gzip"}) as response:
        raw = b"".join(response.iter_raw())
    assert gzip.decompress(raw).startswith(b"<!doctype html>")


def test_hashed_dist_pattern():
    assert is_hashed_dist_path("/static/dist/app.909f83048173.js")
    assert is_hashed_dist_path("/static/dist/app.11dad8ad9bf7.css")
    assert not is_hashed_dist_path("/static/dist/manifest.json")
    assert not is_hashed_dist_path("/static/js/agent-chat.js")
    assert not is_hashed_dist_path("/static/dist/app.js")


def test_static_cache_policy_revalidates_unversioned_and_pins_content_hashes():
    client = TestClient(_app())
    current = asset_url("/static/css/foundation.css")
    assert current.startswith("/static/css/foundation.css?v=")
    plain = client.get("/static/css/foundation.css")
    hashed = client.get(current)
    other = client.get("/static/css/foundation.css?v=0123456789ab")
    manual = client.get("/static/css/foundation.css?v=20261002-fein2")
    assert plain.status_code == hashed.status_code == other.status_code == manual.status_code == 200
    # Unversioned (nested imports, images): always revalidate via ETag.
    assert plain.headers["cache-control"] == "no-cache"
    # asset_url's content hash never changes under its URL.
    assert hashed.headers["cache-control"] == IMMUTABLE_CACHE_CONTROL
    # Another hash is not this content: during a deploy an old instance
    # answers the new page's URL, and a year-long pin would keep its bytes.
    assert other.headers["cache-control"] == "no-cache"
    # A hand-written mark is no proof of content and is never pinned.
    assert manual.headers["cache-control"] == "no-cache"
    revalidated = client.get("/static/css/foundation.css", headers={"if-none-match": plain.headers["etag"]})
    assert revalidated.status_code == 304


def test_only_a_file_below_static_is_hashed_for_its_mark(monkeypatch):
    from app.core import static_delivery

    hashed = []
    monkeypatch.setattr(static_delivery, "asset_url", lambda path: hashed.append(path) or path)
    for path in ("/static/../app/main.py", "/static/css/../../requirements.txt"):
        assert static_delivery.static_cache_control(path, "v=0123456789ab") == "no-cache"
    assert hashed == []
    static_delivery.static_cache_control("/static/css/foundation.css", "v=0123456789ab")
    assert hashed == ["/static/css/foundation.css"]


def test_a_vendored_library_is_pinned_under_its_version_folder():
    # Mermaid's and pdf.js's modules import each other by relative path, so
    # no ?v= mark reaches them: the version in the folder is their proof.
    import json

    from app.core.static_delivery import static_cache_control

    pins = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["devDependencies"]
    client = TestClient(_app())
    chunk = client.get(f"/static/vendor/mermaid/{pins['mermaid']}/dist/mermaid.esm.min.mjs")
    assert chunk.status_code == 200 and chunk.headers["cache-control"] == IMMUTABLE_CACHE_CONTROL
    assert static_cache_control(f"/static/vendor/pdfjs/{pins['pdfjs-dist']}/build/pdf.min.mjs") == IMMUTABLE_CACHE_CONTROL
    # Not under a version: nothing says its bytes stay.
    for path in ("/static/vendor/mermaid/latest/dist/mermaid.esm.min.mjs", "/static/vendor/loose.js",
                 "/static/vendor/mermaid/12.3.0/"):
        assert static_cache_control(path) == "no-cache", path
    missing = client.get(f"/static/vendor/mermaid/{pins['mermaid']}/dist/gone.mjs")
    assert missing.status_code == 404 and "immutable" not in missing.headers.get("cache-control", "")


def test_a_font_under_its_name_from_before_the_hash_still_loads():
    # A tab opened before the deploy runs the old
    # stylesheet and fetches italic or latin-ext at its first such letter,
    # under the old name. It gets the same bytes, revalidated, never a 404.
    from app.core.static_delivery import legacy_font_target

    client = TestClient(_app())
    hashed = next((ROOT / "static" / "fonts" / "inter").glob("InterVariable-Italic-latin-ext.*.woff2"))
    old = "/static/fonts/inter/InterVariable-Italic-latin-ext.woff2"
    assert legacy_font_target(old) == "/static/fonts/inter/" + hashed.name
    response = client.get(old)
    assert response.status_code == 200
    assert response.content == hashed.read_bytes()
    assert response.headers["content-type"] == "font/woff2"
    assert "immutable" not in response.headers["cache-control"]
    # A name that never existed stays a 404; real files are never aliased.
    assert client.get("/static/fonts/inter/InterVariable-Bold.woff2").status_code == 404
    assert legacy_font_target("/static/fonts/inter/InterVariable.woff2") is None


def test_every_font_a_kept_stylesheet_names_is_served():
    # The retained bundles (manifest previous_assets: what open tabs of the
    # live version still run) and the current stylesheets.
    import json
    import re

    from app.core.static_delivery import legacy_font_target

    manifest = json.loads((ROOT / "static" / "dist" / "manifest.json").read_text(encoding="utf-8"))
    sheets = [ROOT / "static" / "dist" / name for name in manifest["previous_assets"] if name.endswith(".css")]
    sheets += sorted((ROOT / "static" / "css").glob("*.css"))
    assert any("dist" in sheet.parts for sheet in sheets)
    checked = 0
    for sheet in sheets:
        base = "/" + sheet.parent.relative_to(ROOT).as_posix() + "/"
        for ref in re.findall(r"url\(\s*['\"]?([^'\")]+\.woff2)['\"]?\s*\)", sheet.read_text(encoding="utf-8")):
            url = re.sub(r"[^/]+/\.\./", "", base + ref)
            checked += 1
            assert (ROOT / url.lstrip("/")).is_file() or legacy_font_target(url), (sheet.name, ref)
    assert checked >= 6


def test_another_spelling_of_a_path_is_never_hashed_or_kept():
    # asset_url keeps one entry per path it is given; any visitor can spell a
    # file's path in endless ways (dot segments, doubled slashes).
    from app.core import assets
    from app.core.static_delivery import static_cache_control

    current = asset_url("/static/css/foundation.css")
    digest = current.rsplit("=", 1)[1]
    assert static_cache_control("/static/css/foundation.css", f"v={digest}") == IMMUTABLE_CACHE_CONTROL
    kept = set(assets._closure_cache)
    for spelling in ("/static/./css/foundation.css", "/static/css/../css/foundation.css",
                     "/static//css/foundation.css", "/static/css/./././foundation.css"):
        assert static_cache_control(spelling, f"v={digest}") == "no-cache"
    assert set(assets._closure_cache) == kept


def test_a_path_longer_than_any_file_is_not_looked_up(monkeypatch):
    from app.core import static_delivery
    monkeypatch.setattr(static_delivery, "asset_url", lambda path: pytest.fail("looked up"))
    path = "/static/" + "a/" * 300 + "x.js"
    assert static_delivery.static_cache_control(path, "v=0123456789ab") == "no-cache"
    longest = max(len(str(file.relative_to(static_delivery.STATIC_ROOT.parent)))
                  for file in static_delivery.STATIC_ROOT.rglob("*") if file.is_file())
    assert longest * 2 < static_delivery._MAX_FILE_PATH


def _made(files, path):
    """Asks until the thread is through with the file."""
    import time
    for _ in range(400):
        found = files.get(path, {"br", "gzip"})
        if found:
            return found
        time.sleep(0.02)
    raise AssertionError("never compressed")


def _small_site(tmp_path):
    from fastapi.staticfiles import StaticFiles

    from app.core.static_delivery import CompressedFiles

    dist = tmp_path / "static" / "dist"
    dist.mkdir(parents=True)
    text = "window.App = window.App || {};\n" * 400
    (dist / "app.0123456789ab.js").write_text(text)
    (dist / "tiny.0123456789ab.js").write_text("1")
    (dist / "manifest.json").write_text('{"scripts": [{"src": "/static/dist/app.0123456789ab.js"}], "styles": {}}')
    files = CompressedFiles(tmp_path / "static")
    app = FastAPI()
    app.add_middleware(StaticDeliveryMiddleware, files=files)
    app.mount("/static", StaticFiles(directory=str(tmp_path / "static")), name="static")
    return TestClient(app), files, text


APP_JS = "/static/dist/app.0123456789ab.js"


def test_an_unchanging_file_goes_out_in_its_smallest_form_once_that_is_made(tmp_path):
    client, files, text = _small_site(tmp_path)
    # The first one does not wait for it.
    first = client.get(APP_JS, headers={"Accept-Encoding": "gzip"})
    assert first.headers["content-encoding"] == "gzip" and first.text == text
    _made(files, APP_JS)
    with client.stream("GET", APP_JS, headers={"Accept-Encoding": "gzip"}) as response:
        raw = b"".join(response.iter_raw())
    assert response.headers["content-length"] == str(len(raw))
    assert response.headers["content-encoding"] == "gzip" and response.headers["etag"].startswith("W/")
    assert response.headers["cache-control"] == IMMUTABLE_CACHE_CONTROL
    assert "accept-encoding" in response.headers["vary"].lower()
    assert gzip.decompress(raw).decode() == text
    # Whoever takes neither gets the file, whoever knows it nothing.
    plain = client.get(APP_JS, headers={"Accept-Encoding": "identity"})
    assert "content-encoding" not in plain.headers and plain.text == text
    refused = client.get(APP_JS, headers={"Accept-Encoding": "br;q=0, gzip;q=0.0"})
    assert "content-encoding" not in refused.headers and refused.text == text
    known = client.get(APP_JS, headers={"Accept-Encoding": "gzip", "If-None-Match": response.headers["etag"]})
    assert known.status_code == 304 and not known.content
    head = client.head(APP_JS, headers={"Accept-Encoding": "gzip"})
    assert head.headers["content-length"] == str(len(raw)) and not head.content


def test_brotli_comes_first_where_the_browser_takes_it(tmp_path):
    brotli = pytest.importorskip("brotli")
    client, files, text = _small_site(tmp_path)
    files.warm()
    assert _made(files, APP_JS)[0] == "br"
    with client.stream("GET", APP_JS, headers={"Accept-Encoding": "gzip, deflate, br, zstd"}) as response:
        raw = b"".join(response.iter_raw())
    assert response.headers["content-encoding"] == "br"
    assert brotli.decompress(raw).decode() == text


def test_a_file_that_may_change_is_never_kept_compressed(tmp_path):
    client, files, _ = _small_site(tmp_path)
    (tmp_path / "static" / "page.js").write_text("let a = 1;\n" * 400)
    client.get("/static/page.js", headers={"Accept-Encoding": "gzip"})
    client.get("/static/dist/gone.0123456789ab.js", headers={"Accept-Encoding": "gzip"})
    assert not files._asked
    # Edited under the running server (npm run build:watch keeps no old bytes).
    client.get(APP_JS, headers={"Accept-Encoding": "gzip"})
    _made(files, APP_JS)
    (tmp_path / APP_JS.lstrip("/")).write_text("changed();\n" * 400)
    assert client.get(APP_JS, headers={"Accept-Encoding": "gzip"}).text == "changed();\n" * 400


def test_a_file_is_kept_compressed_under_one_spelling_and_never_beyond_the_room_for_all(tmp_path):
    client, files, text = _small_site(tmp_path)
    # %2e: the client itself would tidy up a plain dot.
    for spelling in ("/static//dist/app.0123456789ab.js", "/static/%2e/dist/app.0123456789ab.js", "/static/dist//app.0123456789ab.js",
                     "/static/dist/%2e%2e/dist/app.0123456789ab.js", "/static/%2e%2e/static/dist/app.0123456789ab.js"):
        client.get(spelling, headers={"Accept-Encoding": "gzip"})
        assert files.get(spelling.replace("%2e", "."), {"gzip"}) is None
    assert not files._asked and not files._made
    files.get(APP_JS, {"gzip"})
    _made(files, APP_JS)
    # All of these are queued before the first one is counted.
    files.MAX_BYTES = files._size * 3
    dist = tmp_path / "static" / "dist"
    names = [f"/static/dist/more{number}.0123456789ab.js" for number in range(12)]
    for name in names:
        (dist / name.rsplit("/", 1)[1]).write_text(text)
    for name in names:
        files._queue(files._key(name))
    files._work.shutdown(wait=True)
    assert len(files._made) == 3 and files._size == sum(len(data) for made in files._made.values() for data in made.values()) <= files.MAX_BYTES


@pytest.mark.parametrize("path", ["/bookmarks", "/bookmarks/b_123", "/bookmarks/b_123/conversation"])
def test_chat_reads_compress_only_the_transfer(path):
    app = _app()
    payload = {"turns": [{"question": "Wofür?", "consensus": "Die Antwort. " * 5000}]}

    @app.get(path)
    def chat():
        return JSONResponse(payload, headers={"Cache-Control": "private, no-store"})

    client = TestClient(app)
    plain = client.get(path, headers={"Accept-Encoding": "gzip;q=0"})
    packed = client.get(path, headers={"Accept-Encoding": "br, gzip"})
    assert packed.json() == plain.json() == payload
    assert "content-encoding" not in plain.headers
    assert packed.headers["content-encoding"] == "gzip"
    assert "accept-encoding" in packed.headers["vary"].lower()
    assert packed.headers["cache-control"] == "private, no-store"
    assert int(packed.headers["content-length"]) < len(plain.content) // 5


@pytest.mark.parametrize("method, status, headers", [
    ("POST", 200, {}), ("GET", 400, {}), ("GET", 200, {"Cache-Control": "no-transform"}),
    ("GET", 200, {"Content-Range": "bytes 0-3999/8000"}),
])
def test_chat_compression_leaves_writes_errors_and_ranges_alone(method, status, headers):
    app = _app()

    @app.api_route("/bookmarks/b_123/conversation", methods=[method])
    def chat():
        return JSONResponse({"value": "a" * 4000}, status_code=status, headers=headers)

    response = TestClient(app).request(method, "/bookmarks/b_123/conversation", headers={"Accept-Encoding": "gzip"})
    assert response.status_code == status
    assert "content-encoding" not in response.headers
