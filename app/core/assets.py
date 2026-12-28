"""Content-hashed asset URLs for the /app frontend.

Two modes, one source of truth (``static/js/bundles.json``):

* **built** -- ``static/dist/manifest.json`` exists: the templates get the
  minified, content-hashed bundles produced by ``npm run build``.
* **source** -- no build output, or ``FRONTEND_DEV=1``: the templates get the
  individual files in the same order, each with a ``?v=<content hash>`` query.
  Editing a file changes its hash, so a stale cached copy is impossible.

Either way no version mark is maintained by hand: a hand-bumped ``?v=``
string has to change on every edit, and forgetting one serves stale JS or CSS
to returning users.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
from dataclasses import dataclass
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
STATIC_DIR = ROOT / "static"
BUNDLES_FILE = STATIC_DIR / "js" / "bundles.json"
MANIFEST_FILE = STATIC_DIR / "dist" / "manifest.json"

_HASH_LENGTH = 12


@dataclass(frozen=True)
class ScriptTag:
    src: str
    # Group name from bundles.json. index.html renders the "head" group above
    # the CDN libraries and everything else below them, so the relative order
    # of local and third-party scripts is preserved in both modes.
    group: str
    defer: bool = False
    module: bool = False


@dataclass(frozen=True)
class FrontendAssets:
    scripts: tuple[ScriptTag, ...]
    style: str
    built: bool
    # What static/js/later.js needs to know of the groups that come when they
    # are first wanted (bundles.json "later"), as index.html writes it.
    later: tuple[dict, ...] = ()


# Cache keyed by the inputs' (mtime_ns, size) so a source edit invalidates it
# without a restart, while a warm process never re-hashes on every request.
_cache: dict[str, tuple[object, object]] = {}


def _fingerprint(paths: list[Path]) -> tuple:
    stamps = []
    for path in paths:
        try:
            stat = path.stat()
        except OSError:
            stamps.append((str(path), None))
        else:
            stamps.append((str(path), stat.st_mtime_ns, stat.st_size))
    return tuple(stamps)


def _memoize(key: str, paths: list[Path], build):
    stamp = _fingerprint(paths)
    cached = _cache.get(key)
    if cached is not None and cached[0] == stamp:
        return cached[1]
    value = build()
    _cache[key] = (stamp, value)
    return value


def _content_hash(paths: list[Path]) -> str:
    digest = hashlib.sha256()
    for path in paths:
        try:
            digest.update(path.read_bytes())
        except OSError:
            # A missing file must still produce a stable, distinct hash rather
            # than crash the page render.
            digest.update(b"\0missing\0")
        digest.update(path.name.encode("utf-8"))
    return digest.hexdigest()[:_HASH_LENGTH]


def dev_mode() -> bool:
    return os.environ.get("FRONTEND_DEV") == "1"


def _load_bundles() -> dict:
    return _memoize(
        "bundles",
        [BUNDLES_FILE],
        lambda: json.loads(BUNDLES_FILE.read_text(encoding="utf-8")),
    )


def is_later_group(name: str) -> bool:
    return any(group["name"] == name for group in _load_bundles().get("later", []))


def _group_files(group: dict) -> list[str]:
    files = []
    for entry in group.get("files", []):
        files.append(entry if isinstance(entry, str) else entry["file"])
    return files


def _later(files) -> tuple[dict, ...]:
    """The later groups with their URLs, which ``files(group)`` answers as
    (scripts, styles)."""
    groups = []
    for group in _load_bundles().get("later", []):
        scripts, styles = files(group)
        groups.append({
            "name": group["name"], "scripts": scripts, "styles": styles,
            "opens": group.get("opens", []), "paths": group.get("paths", []), "provides": group.get("provides", {}),
            **{key: group[key] for key in ("when", "wakes", "rest", "afterInput") if key in group},
        })
    return tuple(groups)


def _source_assets() -> FrontendAssets:
    config = _load_bundles()
    scripts: list[ScriptTag] = []

    for group in config["groups"]:
        name = group["name"]
        if group.get("kind") == "module":
            relative = group["entry"]
            scripts.append(
                ScriptTag(
                    src=asset_url(f"/{relative}"), group=name, defer=False, module=True
                )
            )
            continue
        defer = bool(group.get("defer"))
        for relative in _group_files(group):
            scripts.append(
                ScriptTag(
                    src=asset_url(f"/{relative}"), group=name, defer=defer, module=False
                )
            )

    later = _later(lambda group: (
        [asset_url(f"/{relative}") for relative in _group_files(group)],
        [],  # style.css has every rule; only the build tells the groups' apart.
    ))
    return FrontendAssets(scripts=tuple(scripts), style=_source_style_url(), built=False, later=later)


def _source_style_url() -> str:
    """Hash style.css together with every file it can pull in.

    style.css is an ``@import`` aggregator: its own bytes never change when one
    of the imported component sheets is edited. Hashing the whole directory is
    coarse -- any CSS edit busts the whole sheet -- but in source mode that is
    exactly the intent.
    """

    entry = STATIC_DIR / "style.css"
    sheets = sorted((STATIC_DIR / "css").glob("*.css"))
    paths = [entry, *sheets]
    digest = _memoize("style-sources", paths, lambda: _content_hash(paths))
    return f"/static/style.css?v={digest}"


def _built_assets() -> FrontendAssets:
    manifest = _memoize(
        "manifest",
        [MANIFEST_FILE],
        lambda: json.loads(MANIFEST_FILE.read_text(encoding="utf-8")),
    )
    scripts = tuple(
        ScriptTag(
            src=item["src"],
            group=item["name"],
            defer=bool(item.get("defer")),
            module=bool(item.get("module")),
        )
        for item in manifest["scripts"]
    )
    built = {item["name"]: item for item in manifest.get("later", [])}
    later = _later(lambda group: ([built[group["name"]]["src"]],
                                  [style] if (style := built[group["name"]].get("style")) else []))
    return FrontendAssets(scripts=scripts, style=manifest["styles"]["app"], built=True, later=later)


def frontend_assets() -> FrontendAssets:
    """Scripts and stylesheet for index.html, in load order."""

    if not dev_mode() and MANIFEST_FILE.exists():
        return _built_assets()
    return _source_assets()


def source_fingerprint() -> str:
    """Hash of every file the build consumes, in the build's own order.

    Must stay byte-identical to ``sourceFingerprint`` in
    scripts/build_frontend.mjs -- comparing it against the value recorded in the
    manifest is how a forgotten ``npm run build`` is caught without node.
    """

    manifest = json.loads(MANIFEST_FILE.read_text(encoding="utf-8"))
    relatives = manifest.get("inputs")
    if not isinstance(relatives, list) or not all(
        isinstance(relative, str) for relative in relatives
    ):
        # Compatibility with a pre-input-list manifest: enough to report it as
        # stale and direct the developer to rebuild with the current script.
        config = _load_bundles()
        relatives = ["static/js/bundles.json", "scripts/build_frontend.mjs"]
        if (ROOT / "package-lock.json").is_file():
            relatives.append("package-lock.json")
        for group in config["groups"]:
            if group.get("kind") == "module":
                relatives.append(group["entry"])
            else:
                relatives.extend(_group_files(group))
        for group in config.get("later", []):
            relatives.extend(_group_files(group))
        for style in config["styles"]:
            relatives.append(style["entry"])
        relatives.extend(
            f"static/css/{sheet.name}"
            for sheet in sorted((STATIC_DIR / "css").glob("*.css"))
        )
        relatives = sorted(set(relatives))
    return _inputs_digest(relatives)


def _inputs_digest(relatives) -> str:
    """``inputsDigest``/``sourceFingerprint`` of scripts/build_frontend.mjs:
    path, NUL, LF-normalized text (vendor files byte for byte), NUL, per file."""

    digest = hashlib.sha256()
    for relative in relatives:
        digest.update(relative.encode("utf-8"))
        digest.update(b"\0")
        try:
            content = (ROOT / relative).read_bytes()
        except OSError:
            content = b"\0missing\0"
        if not relative.startswith("static/vendor/"):
            content = content.replace(b"\r\n", b"\n")
        digest.update(content)
        digest.update(b"\0")
    return digest.hexdigest()[:_HASH_LENGTH]


def _built_style_url(path: str) -> "str | None":
    """The built bundle for a public stylesheet entry, while it is current.

    landing.css and public-pages.css pull in public-tokens.css, which pulls in
    typography.css: three round trips before the first paint, the last one
    revalidated on every visit. ``npm run build`` folds each chain into one
    hashed file (bundles.json ``styles``). The bundle is handed out only while
    the sheets it was made from still hash to what the manifest recorded, so
    an edit without a rebuild serves the live source instead of stale CSS.
    """

    if dev_mode() or not MANIFEST_FILE.exists():
        return None
    entry = path.lstrip("/")
    name = next(
        (style.get("name") for style in _load_bundles().get("styles", []) if style.get("entry") == entry),
        None,
    )
    if not name:
        return None
    manifest = _memoize(
        "manifest",
        [MANIFEST_FILE],
        lambda: json.loads(MANIFEST_FILE.read_text(encoding="utf-8")),
    )
    url = (manifest.get("styles") or {}).get(name)
    record = (manifest.get("style_sources") or {}).get(name)
    if not url or not isinstance(record, dict) or record.get("entry") != entry:
        return None
    inputs = record.get("inputs")
    if not isinstance(inputs, list) or not all(isinstance(item, str) for item in inputs):
        return None
    digest = _memoize(
        f"style-inputs:{name}",
        [ROOT / item for item in inputs],
        lambda: _inputs_digest(inputs),
    )
    if digest != record.get("hash") or not (ROOT / url.lstrip("/")).is_file():
        return None
    return url


def build_is_stale() -> bool:
    """True when static/dist no longer matches the sources it was built from."""

    if not MANIFEST_FILE.exists():
        return False
    manifest = json.loads(MANIFEST_FILE.read_text(encoding="utf-8"))
    return manifest.get("sources") != source_fingerprint()


TYPOGRAPHY_FILE = STATIC_DIR / "css" / "typography.css"
# The upright Latin part of Inter: every page sets its text in it. The name
# carries the file's content hash (scripts/subset_inter_font.py).
_LATIN_FONT = re.compile(
    r"""url\(\s*['"]?\.\./(fonts/inter/InterVariable-latin\.[0-9a-f]{12}\.woff2)['"]?\s*\)"""
)


def font_preload_urls() -> list[str]:
    """Fonts every page preloads in its ``<head>``, at the exact URL
    typography.css resolves to (a different URL would download it twice).

    Without the preload the request starts only after the stylesheet chain
    has arrived and been parsed, so the first paint used the fallback face and
    the headline re-wrapped when Inter came in.
    """

    def read() -> list[str]:
        try:
            css = TYPOGRAPHY_FILE.read_text(encoding="utf-8")
        except OSError:
            return []
        return [f"/static/{match}" for match in dict.fromkeys(_LATIN_FONT.findall(css))]

    return _memoize("font-preloads", [TYPOGRAPHY_FILE], read)


def _push_key() -> str:
    """What this browser subscribes to notifications with, "" while they are off."""
    from app.services.web_push import public_key

    return public_key()


def _push_app() -> bool:
    """Whether this server reaches the iPhone app with notifications."""
    from app.services.apns import configured

    return configured()


def _own_plans() -> str:
    from app.services import connect_access

    return connect_access.public_plans()


def _app_downloads() -> dict[str, str]:
    from app.services import connect_access

    return connect_access.app_downloads()


def register_asset_globals(templates) -> None:
    """Expose the /app asset helpers to its Jinja2Templates instance."""

    templates.env.globals["asset_url"] = asset_url
    templates.env.globals["frontend_assets"] = frontend_assets
    templates.env.globals["font_preload_urls"] = font_preload_urls
    from app.core.answer_assets import register_answer_globals
    from app.core.math_assets import register_math_globals

    register_math_globals(templates)
    register_answer_globals(templates)
    # The footer stands on every page and links the guide only while it is public.
    templates.env.globals["own_plans"] = _own_plans
    templates.env.globals["push_key"] = _push_key
    templates.env.globals["push_app"] = _push_app
    templates.env.globals["app_downloads"] = _app_downloads


# Local dependencies a stylesheet or ES module pulls in by URL. Their bytes
# must count towards the importing file's hash: the nested URLs carry no
# version of their own, so editing foundation.css has to change the URL of
# public-pages.css (which imports public-tokens.css, which imports it).
_CSS_IMPORT = re.compile(r"""@import\s+(?:url\(\s*)?["']?([^"')\s;]+)""")
_JS_IMPORT = re.compile(
    r"""(?:\bimport\s*(?:[\w*{}\s,$]+\s*from\s*)?|\bexport\s*[\w*{}\s,$]+\s*from\s*|\bimport\s*\(\s*)["']([^"']+)["']"""
)


def _local_dependencies(path: Path) -> list[Path]:
    if path.suffix == ".css":
        pattern = _CSS_IMPORT
    elif path.suffix in (".js", ".mjs"):
        pattern = _JS_IMPORT
    else:
        return []
    try:
        text = path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        return []
    found = []
    for reference in pattern.findall(text):
        clean = reference.split("?", 1)[0].split("#", 1)[0]
        if "://" in clean or clean.startswith("//") or clean.startswith("data:"):
            continue
        if clean.startswith("/static/"):
            target = ROOT / clean.lstrip("/")
        elif clean.startswith("."):
            target = path.parent / clean
        else:
            continue  # bare specifiers and other origins are not ours to hash
        target = target.resolve()
        if target.is_file():
            found.append(target)
    return found


def _dependency_closure(entry: Path) -> list[Path]:
    seen: dict[Path, None] = {}
    pending = [entry.resolve()]
    while pending:
        current = pending.pop()
        if current in seen:
            continue
        seen[current] = None
        pending.extend(_local_dependencies(current))
    return list(seen)


# asset_url runs on every public page render. The dependency closure is only
# re-read when one of its known files changed (mtime/size), so a warm process
# pays a few stat() calls per URL, not a parse.
_closure_cache: dict[str, tuple[tuple, str]] = {}


def asset_url(path: str) -> str:
    """Append a content hash to a ``/static/...`` URL.

    Stylesheets and ES modules hash their local ``@import``/``import``
    dependencies too, transitively. Nested URLs therefore stay unversioned and
    are revalidated (``no-cache``, see static_delivery), while the entry URL
    changes whenever anything below it changes. An unknown path is returned
    unchanged rather than raising -- a missing favicon must not take the page
    down.
    """

    clean = path.split("?", 1)[0]
    if not clean.startswith("/static/"):
        return path
    if clean.endswith(".css"):
        built = _built_style_url(clean)
        if built:
            return built
    target = ROOT / clean.lstrip("/")
    if not target.is_file():
        return clean
    cached = _closure_cache.get(clean)
    if cached is not None:
        stamp, digest = cached
        if _fingerprint([Path(item[0]) for item in stamp]) == stamp:
            return f"{clean}?v={digest}"
    closure = _dependency_closure(target)
    stamp = _fingerprint(closure)
    digest = _content_hash(closure)
    _closure_cache[clean] = (stamp, digest)
    return f"{clean}?v={digest}"
