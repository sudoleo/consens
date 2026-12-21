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
