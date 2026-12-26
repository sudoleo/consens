"""Transfer-level delivery for static assets, HTML pages and chat reads.

One ASGI middleware handles the following cases:

* Content-hashed build output (``static/dist/<group>.<12 hex>.js|css``),
  the content-hashed font files (``static/fonts/.../<name>.<12 hex>.woff2``,
  named by ``scripts/subset_inter_font.py``) and URLs carrying the content
  hash ``asset_url`` gives the file now (``?v=<12 hex>``) never change under
  their name, so browsers may keep them for a year without revalidation. A font
  that had to be asked for again on every visit (a 304 round trip) arrived
  after the first paint and swapped the text under the reader's eyes.
  Every other ``/static`` response is ``no-cache``: browsers and
  the CDN must revalidate (ETag, usually a 304). That covers the unversioned
  nested ``@import``/ESM URLs whose bytes are already folded into the entry
  file's hash, so no ``?v=`` mark is bumped by hand.
* Static text assets and HTML pages are gzip-compressed when the client asks
  for it. Of API responses only the chat list, detail and transcript (large
  single JSON bodies) are compressed. Server-Sent Events are never
  compressed or buffered: an SSE frame must reach the browser the moment the
  route yields it, and a compressor would hold it back until its window fills.
* A file that never changes under its URL is compressed once per process, as
  small as it gets (Brotli 11, gzip 9), in a thread of its own: at that level
  the /app bundle takes seconds, far too long for a request. The page's own
  bundles are done right after the start (``warm``; the dictionary of
  i18n_middleware.py, which the server writes itself, too), any other file after its
  first request; until then a request gets the quick gzip as it is streamed.
  The results are not committed: every build would add half a megabyte that git
  cannot pack.

* A font part asked for under its name from before the content hash
  (``InterVariable-latin.woff2``) gets its current hashed file. A tab opened
  before a deploy still runs the old stylesheet and loads italic or
  latin-ext only at its first such character -- otherwise that text fell
  back to a system font until the next reload.

The middleware decides per response, from the request path and the response
headers, before a single body byte is sent. Anything it does not explicitly
recognise passes through unchanged, message by message.
"""
import asyncio
import gzip
import json
import logging
import mimetypes
import os
import re
import threading
import zlib
from concurrent.futures import ThreadPoolExecutor
from functools import lru_cache
from pathlib import Path

try:
    import brotli
except ImportError:  # gzip alone then
    brotli = None
from starlette.datastructures import Headers, MutableHeaders

from app.core.assets import asset_url
from app.core.observability import call_on_path, safe_exception

# StaticFiles takes the type from the platform's table, and Windows (and some
# slim Linux images) know no .woff2: the fonts went out as
# application/octet-stream next to a preload that announces font/woff2.
mimetypes.add_type("font/woff2", ".woff2")
# pdf.js (static/vendor/pdfjs) is ES modules: a browser runs a module only
# with a script type, and nosniff forbids guessing one.
mimetypes.add_type("text/javascript", ".mjs")
# The install scripts of the user's own plans (static/connect): PowerShell
# reads a type it does not know in a legacy charset.
mimetypes.add_type("text/plain", ".ps1")
mimetypes.add_type("text/plain", ".sh")

IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable"
REVALIDATE_CACHE_CONTROL = "no-cache"
_CONTENT_VERSION = re.compile(r"(?:^|&)v=(?P<digest>[0-9a-f]{12})(?:&|$)")
_HASHED_DIST = re.compile(r"^/static/dist/[A-Za-z0-9_-]+\.[0-9a-f]{12}\.(?:js|css|mjs)$")
_HASHED_FONT = re.compile(r"^/static/fonts/(?:[A-Za-z0-9_-]+/)*[A-Za-z0-9_-]+\.[0-9a-f]{12}\.woff2$")
# A vendored library lives in a folder named after its pinned version
# (scripts/vendor_frontend.mjs; build:check compares its bytes with the npm
# package), so a file there never changes under its URL. Its ES modules
# import each other by relative path, without a content mark: revalidated,
# one diagram asked for Mermaid's 28 chunks again on every page.
_VERSIONED_VENDOR = re.compile(r"^/static/vendor/[A-Za-z0-9_-]+/\d+\.\d+\.\d+/[^?]+$")
_COMPRESSIBLE_STATIC = (
    "text/css",
    "text/javascript",
    "application/javascript",
    "application/json",
    "application/manifest+json",
    "image/svg+xml",
    "text/plain",
    "text/markdown",
)
_CHAT_READ = re.compile(r"/bookmarks(?:/[A-Za-z0-9_]{1,100}(?:/conversation)?)?")
MINIMUM_SIZE = 1024


def is_hashed_dist_path(path: str) -> bool:
    return bool(_HASHED_DIST.match(path or ""))


STATIC_ROOT = Path(__file__).resolve().parents[2] / "static"
_HASHED_FONT_FILE = re.compile(r"^(?P<part>[A-Za-z0-9_-]+)\.[0-9a-f]{12}\.woff2$")


@lru_cache(maxsize=4)
def _legacy_font_aliases(static_root: Path) -> dict[str, str]:
    """``/static/fonts/.../<part>.woff2`` -> ``/static/fonts/.../<part>.<hash>.woff2``
    for every hashed font file whose old, unhashed name no longer exists.
    Read once per process: fonts change only with a deploy."""
    aliases: dict[str, str] = {}
    for file in sorted((static_root / "fonts").rglob("*.woff2")):
        match = _HASHED_FONT_FILE.match(file.name)
        if not match:
            continue
        legacy = file.with_name(match["part"] + ".woff2")
        if legacy.exists():
            continue
        aliases["/static/" + legacy.relative_to(static_root).as_posix()] = (
            "/static/" + file.relative_to(static_root).as_posix()
        )
    return aliases


def legacy_font_target(path: str, static_root: Path = STATIC_ROOT) -> "str | None":
    """The hashed file an old font URL stands for, or None."""
    if not (path or "").startswith("/static/fonts/") or not path.endswith(".woff2"):
        return None
    return _legacy_font_aliases(static_root).get(path)


def static_cache_control(path: str, query_string: str = "") -> "str | None":
    """Cache-Control for a /static response, or None to leave it alone."""
    if is_hashed_dist_path(path) or _HASHED_FONT.match(path or "") or _VERSIONED_VENDOR.match(path or ""):
        return IMMUTABLE_CACHE_CONTROL
    if not (path or "").startswith("/static/"):
        return None
    version = _CONTENT_VERSION.search(query_string or "")
    if version and _is_current_version(path, version["digest"]):
        return IMMUTABLE_CACHE_CONTROL
    return REVALIDATE_CACHE_CONTROL


# No file below /static has a path near this long.
_MAX_FILE_PATH = 512


def _names_a_file(path: str, static_root: Path = STATIC_ROOT) -> bool:
    """Whether ``path`` is the one spelling of a place below /static. A
    request can spell a file's path in endless ways (dot segments, doubled
    slashes), so whatever keeps an entry per path asks here first."""
    if len(path) > _MAX_FILE_PATH:
        return False
    root = static_root.resolve()
    try:
        target = (root.parent / path.lstrip("/")).resolve()
    except (OSError, ValueError):
        return False
    return target.is_relative_to(root) and path == f"/{root.name}/{target.relative_to(root).as_posix()}"


def _is_current_version(path: str, digest: str) -> bool:
    """Whether ``digest`` is the hash asset_url gives ``path`` now.

    During a deploy the new page can ask an old instance for a new hash (or
    the other way round): pinned for a year, the old bytes would stay in the
    browser and the CDN under the new URL. Only files below /static are
    hashed.
    """
    return _names_a_file(path) and asset_url(path) == f"{path}?v={digest}"


def _media_type(headers: Headers) -> str:
    return headers.get("content-type", "").split(";", 1)[0].strip().lower()


def _should_compress(path: str, status: int, headers: Headers, method: str) -> bool:
    media_type = _media_type(headers)
    # Event streams are excluded first and unconditionally, whatever the path.
    if media_type == "text/event-stream" or not media_type:
        return False
    if status != 200 or "content-encoding" in headers or "content-range" in headers:
        return False
    if "no-transform" in headers.get("cache-control", "").lower():
        return False
    length = headers.get("content-length")
    if length is not None and length.isdigit() and int(length) < MINIMUM_SIZE:
        return False
    if media_type == "application/json" and method == "GET" and length and _CHAT_READ.fullmatch(path):
        return True
    if media_type == "text/html":
        return True
    return path.startswith("/static/") and media_type in _COMPRESSIBLE_STATIC


def accepted_encodings(value: str) -> set[str]:
    """The codings an Accept-Encoding header allows (``q=0`` forbids one)."""
    accepted = set()
    for part in value.lower().split(","):
        name, _, parameters = part.partition(";")
        if re.fullmatch(r"\s*q\s*=\s*0(?:\.0*)?\s*", parameters):
            continue
        accepted.add(name.strip())
    return accepted


class CompressedFiles:
    """Every unchanging file in its smallest form, made once."""

    MAX_FILE = 8 * 1024 * 1024
    MAX_BYTES = 32 * 1024 * 1024

    def __init__(self, root: Path = STATIC_ROOT) -> None:
        self.root = root
        self._made: dict[tuple, dict[str, bytes]] = {}
        self._asked: set[tuple] = set()
        self._size = 0
        self._lock = threading.Lock()
        self._work = ThreadPoolExecutor(max_workers=1, thread_name_prefix="static-compress")

    def _key(self, path: str) -> "tuple | None":
        # A file edited under a running server is another file.
        try:
            stat = os.stat(self.root.parent / path.lstrip("/"))
        except OSError:
            return None
        return (path, stat.st_mtime_ns, stat.st_size)

    def get(self, path: str, accepted: set[str]) -> "tuple[str, bytes] | None":
        """(coding, bytes) for a file StaticFiles has just found; without them
        yet, it is queued."""
        key = self._key(path)
        return self._smallest(key, accepted) if key else None

    def text(self, url: str, content: bytes, accepted: set[str]) -> "tuple[str, bytes] | None":
        """The same for something the server writes itself; another ``content``
        has another ``url`` (the dictionary, i18n_middleware.py)."""
        return self._smallest((url, 0, len(content)), accepted, content)

    def _smallest(self, key: tuple, accepted: set[str], content: "bytes | None" = None) -> "tuple[str, bytes] | None":
        made = self._made.get(key)
        if made is None:
            self._queue(key, content)
            return None
        for coding in ("br", "gzip"):
            if coding in accepted and coding in made:
                return coding, made[coding]
        return None

    def _queue(self, key: tuple, content: "bytes | None" = None) -> None:
        with self._lock:
            if key in self._asked or key[2] > self.MAX_FILE or self._size >= self.MAX_BYTES:
                return
            if content is None and not _names_a_file(key[0], self.root):
                return
            self._asked.add(key)
        self._work.submit(self._make, key, content)

    def _make(self, key: tuple, content: "bytes | None" = None) -> None:
        try:
            if content is None:
                content = (self.root.parent / key[0].lstrip("/")).read_bytes()
            made = {"gzip": gzip.compress(content, 9, mtime=0)}
            if brotli is not None:
                made["br"] = brotli.compress(content, mode=brotli.MODE_TEXT, quality=11, lgwin=22)
        except Exception as exc:
            logging.warning("static file not compressed: %s category=%s", key[0], safe_exception(exc))
            return
        size = sum(map(len, made.values()))
        with self._lock:
            # Many can have been queued before the first of them was counted.
            if self._size + size > self.MAX_BYTES:
                return
            self._size += size
            self._made[key] = made

    def warm(self) -> None:
        """What every visitor of /app loads (the later groups when the page
        rests), before the first one comes."""
        try:
            manifest = json.loads((self.root / "dist" / "manifest.json").read_text(encoding="utf-8"))
            paths = [item["src"] for item in manifest["scripts"]] + list(manifest["styles"].values())
            for item in manifest.get("later", []):
                paths += [item["src"], item["style"]] if item.get("style") else [item["src"]]
        except (OSError, ValueError, KeyError, TypeError):
            return
        for path in paths:
            key = self._key(path)
            if key:
                self._queue(key)


compressed_files = CompressedFiles()


class StaticDeliveryMiddleware:
    def __init__(self, app, compresslevel: int = 6, files: CompressedFiles = compressed_files) -> None:
        self.app = app
        self.compresslevel = compresslevel
        self.files = files

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        path = str(scope.get("path") or "")
        accepted = accepted_encodings(Headers(scope=scope).get("accept-encoding", ""))
        query = (scope.get("query_string") or b"").decode("latin-1")
        # Cache policy of the URL asked for: an old name is no content hash
        # and keeps revalidating.
        cache_control = static_cache_control(path, query)
        font = legacy_font_target(path)
        state = {"mode": None, "start": None, "compressor": None, "made": b""}

        async def wrapped_send(message):
            kind = message["type"]
            if kind == "http.response.start":
                headers = MutableHeaders(raw=list(message.get("headers") or []))
                status = int(message.get("status") or 200)
                if cache_control and status in (200, 304):
                    headers["Cache-Control"] = cache_control
                if _should_compress(path, status, headers, scope["method"]):
                    headers.add_vary_header("Accept-Encoding")
                    made = (self.files.get(font or path, accepted)
                            if cache_control == IMMUTABLE_CACHE_CONTROL else None)
                    if made:
                        state["mode"], state["made"] = "made", made[1]
                        headers["Content-Encoding"] = made[0]
                        headers["Content-Length"] = str(len(made[1]))
                        self._weaken_etag(headers)
                        await send({**message, "headers": headers.raw})
                        return
                    if "gzip" in accepted:
                        state["mode"] = "chat" if _CHAT_READ.fullmatch(path) else "gzip"
                        state["start"] = {**message, "headers": headers.raw}
                        return
                state["mode"] = "pass"
                await send({**message, "headers": headers.raw})
                return
            if state["mode"] == "chat":
                # Never collect a stream. Even one transcript page can be
                # several MB, so keep its CPU work off the event loop.
                start = state["start"]
                state["mode"] = "pass"
                if kind == "http.response.body" and not message.get("more_body"):
                    body = await asyncio.to_thread(gzip.compress, message.get("body", b""), 1)
                    headers = MutableHeaders(raw=start["headers"])
                    headers["Content-Encoding"] = "gzip"
                    headers["Content-Length"] = str(len(body))
                    self._weaken_etag(headers)
                    message = {**message, "body": body}
                await send(start)
                await send(message)
                return
            if state["mode"] == "made":
                # The file as it was read stays here; its compressed form goes
                # out whole with the first part of it.
                if kind in ("http.response.body", "http.response.pathsend") and state["made"] is not None:
                    body, state["made"] = state["made"], None
                    await send({"type": "http.response.body",
                                "body": b"" if scope["method"] == "HEAD" else body, "more_body": False})
                return
            if state["mode"] == "gzip" and kind == "http.response.pathsend" and state["start"] is not None:
                # Zero-copy file transfer cannot be re-encoded; send it as is.
                start, state["mode"], state["start"] = state["start"], "pass", None
                await send(start)
            if kind != "http.response.body" or state["mode"] != "gzip":
                await send(message)
                return
            await self._send_compressed(state, message, send)

        if font:
            await call_on_path(self.app, scope, font, receive, wrapped_send)
        else:
            await self.app(scope, receive, wrapped_send)

    @staticmethod
    def _weaken_etag(headers: MutableHeaders) -> None:
        etag = headers.get("etag")
        if etag and not etag.startswith("W/"):
            # The encoded bytes differ from the identity representation.
            headers["ETag"] = f"W/{etag}"

    async def _send_compressed(self, state, message, send):
        body = message.get("body", b"")
        more_body = bool(message.get("more_body", False))
        start = state["start"]
        if start is not None:
            state["start"] = None
            headers = MutableHeaders(raw=start["headers"])
            if not more_body and len(body) < MINIMUM_SIZE:
                # Small single-chunk body: compression would cost more than it saves.
                state["mode"] = "pass"
                await send(start)
                await send(message)
                return
            state["compressor"] = zlib.compressobj(self.compresslevel, zlib.DEFLATED, 31)
            headers["Content-Encoding"] = "gzip"
            if "content-length" in headers:
                del headers["content-length"]
            self._weaken_etag(headers)
            await send({**start, "headers": headers.raw})
        compressor = state["compressor"]
        data = compressor.compress(body)
        if not more_body:
            data += compressor.flush()
        await send({"type": "http.response.body", "body": data, "more_body": more_body})

