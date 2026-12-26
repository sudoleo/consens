"""The committed build output must match the sources it was built from.

Without this, the ``?v=`` trap comes back one level up: edit a JS or CSS file,
forget ``npm run build``, and production keeps serving the previous bundle.
The build records a fingerprint of its inputs; this recomputes it in Python so
the guard runs in the normal suite, with no node installed.
"""

from __future__ import annotations

import json
import re

import pytest

from app.core import assets


@pytest.fixture(autouse=True)
def clear_asset_cache():
    assets._cache.clear()
    yield
    assets._cache.clear()


requires_build = pytest.mark.skipif(
    not assets.MANIFEST_FILE.exists(),
    reason="no build output; run npm run build",
)


def test_build_fingerprint_survives_windows_linux_checkout_but_checks_vendor_bytes(tmp_path, monkeypatch):
    source = tmp_path / "static/js/example.js"
    vendor = tmp_path / "static/vendor/example/font.woff2"
    manifest = tmp_path / "manifest.json"
    source.parent.mkdir(parents=True)
    vendor.parent.mkdir(parents=True)
    manifest.write_text(json.dumps({"inputs": ["static/js/example.js", "static/vendor/example/font.woff2"]}))
    monkeypatch.setattr(assets, "ROOT", tmp_path)
    monkeypatch.setattr(assets, "MANIFEST_FILE", manifest)
    vendor.write_bytes(b"font\r\nbytes")
    source.write_bytes(b"const x = 1;\r\nconst y = 2;\r\n")
    windows_hash = assets.source_fingerprint()
    source.write_bytes(b"const x = 1;\nconst y = 2;\n")
    assert assets.source_fingerprint() == windows_hash
    vendor.write_bytes(b"font\nbytes")
    assert assets.source_fingerprint() != windows_hash


@requires_build
def test_dist_is_not_stale():
    manifest = json.loads(assets.MANIFEST_FILE.read_text(encoding="utf-8"))

    assert manifest["sources"] == assets.source_fingerprint(), (
        "static/dist was built from different sources. Run: npm run build"
    )
    assert assets.build_is_stale() is False


@requires_build
def test_manifest_records_every_input_needed_for_python_only_staleness_checks():
    manifest = json.loads(assets.MANIFEST_FILE.read_text(encoding="utf-8"))
    inputs = set(manifest["inputs"])
    config = json.loads(assets.BUNDLES_FILE.read_text(encoding="utf-8"))

    declared = {"static/js/bundles.json", "scripts/build_frontend.mjs", "scripts/frontend-output.mjs", "package-lock.json"}
    for group in config["groups"] + config["later"]:
        declared.update(group.get("styles", []))
        if group.get("kind") == "module":
            declared.add(group["entry"])
        else:
            declared.update(
                entry if isinstance(entry, str) else entry["file"]
                for entry in group["files"]
            )
    for style in config["styles"]:
        declared.add(style["entry"])

    assert declared <= inputs
    assert all((assets.ROOT / relative).is_file() for relative in inputs)


@requires_build
def test_every_file_the_manifest_points_at_exists():
    manifest = json.loads(assets.MANIFEST_FILE.read_text(encoding="utf-8"))
    urls = [item["src"] for item in manifest["scripts"]] + list(manifest["styles"].values())
    urls += [url for item in manifest["later"] for url in (item["src"], item.get("style")) if url]

    for url in urls:
        assert (assets.ROOT / url.lstrip("/")).is_file(), url
    for name in manifest.get("previous_assets", []):
        assert re.fullmatch(r"[a-z][a-z0-9-]*\.[a-f0-9]{12}\.(?:js|css)", name)
        assert (assets.STATIC_DIR / "dist" / name).is_file(), name


@requires_build
def test_bundling_actually_reduced_the_request_count_and_bytes():
    built = assets.frontend_assets()
    # Compare the same bytes on Windows and Linux. CRLF checkout expansion
    # would make this pass locally while the committed LF sources fail.
    def source_size(url):
        return len((assets.ROOT / url.split("?")[0].lstrip("/")).read_bytes().replace(b"\r\n", b"\n"))

    source_bytes = sum(
        source_size(tag.src)
        for tag in assets._source_assets().scripts
    )
    built_bytes = sum(
        source_size(tag.src) for tag in built.scripts
    )

    assert len(built.scripts) <= 6 < len(assets._source_assets().scripts)
    # User-facing copy cannot be minified. Allow modest variation around the
    # existing 50.8% LF baseline while still requiring at least 45% savings.
    assert built_bytes < source_bytes * 0.55, (
        f"minified {built_bytes} vs source {source_bytes}"
    )


@requires_build
def test_start_scripts_use_the_same_utf8_encoding_as_the_document():
    page = (assets.ROOT / "templates/index.html").read_text(encoding="utf-8")
    assert '<meta charset="utf-8">' in page[:1024].lower()
    scripts = [
        (assets.ROOT / tag.src.lstrip("/")).read_bytes().decode("utf-8")
        for tag in assets.frontend_assets().scripts
    ]
    # Escaping every non-ASCII character would silently shrink the remaining start budget.
    code = "".join(scripts)
    assert code.count("…") > code.count(r"\u2026")
    assert all("\ufffd" not in script for script in scripts)


@requires_build
def test_the_bundle_keeps_the_window_contracts_addressable():
    """Minification must not rename the top-level names the modules call each
    other by. esbuild only leaves them alone while the input is treated as a
    classic script -- a bundler flag that wrapped it in a module or IIFE would
    silently break every window.* handoff."""

    manifest = json.loads(assets.MANIFEST_FILE.read_text(encoding="utf-8"))
    app_bundle = next(item for item in manifest["scripts"] if item["name"] == "app")
    code = (assets.ROOT / app_bundle["src"].lstrip("/")).read_text(encoding="utf-8")

    for global_name in (
        "sendQuestion",
        "streamSSERequest",
        "injectMarkdown",
        "morphMarkdown",
        "renderMarkdownFragment",
    ):
        assert global_name in code, global_name

    # A module/IIFE wrapper is exactly the failure this guards against.
    assert not code.startswith("(()=>{")
    assert not code.startswith("(function(){")


@requires_build
def test_css_bundle_keeps_relative_asset_paths_resolvable():
    """static/dist is a sibling of static/css, so ../fonts and ../icons still
    point at the same files. If the output ever moves, the fonts vanish."""

    manifest = json.loads(assets.MANIFEST_FILE.read_text(encoding="utf-8"))
    # The public entry sheets are bundled the same way.
    assert {"app", "home", "landing", "public"} <= set(manifest["styles"])
    fonts = re.findall(r"\.\./fonts/inter/InterVariable-(?:latin|Italic-rest)\.[0-9a-f]{12}\.woff2", (
        assets.ROOT / "static/css/typography.css").read_text(encoding="utf-8"))
    assert len(fonts) == 2
    for name in ("app", "home", "landing", "public"):
        sheet = assets.ROOT / manifest["styles"][name].lstrip("/")
        css = sheet.read_text(encoding="utf-8")

        assert "@import" not in css, "imports must be inlined, not re-fetched"
        for relative in fonts:
            assert relative in css
            assert (sheet.parent / relative).resolve().is_file(), relative
    assert (assets.ROOT / "static/dist/../icons/consensus.png").resolve().is_file()


def test_app_vendor_assets_are_local_versioned_and_include_fonts_and_licenses():
    template = (assets.ROOT / "templates/index.html").read_text(encoding="utf-8")
    assert "cdn.jsdelivr.net" not in template
    paths = re.findall(r"asset_url\('(/static/vendor/[^']+)'\)", template)
    assert len(paths) == 5
    for url in paths:
        assert (assets.ROOT / url.lstrip('/')).is_file()
        assert '?v=' in assets.asset_url(url)
    pins = json.loads((assets.ROOT / 'package.json').read_text())['devDependencies']
    for package, license_name in [('marked', 'LICENSE.md'), ('dompurify', 'LICENSE'), ('katex', 'LICENSE')]:
        directory = assets.STATIC_DIR / 'vendor' / package / pins[package]
        assert (directory / license_name).is_file()
    css_path = assets.STATIC_DIR / 'vendor' / 'katex' / pins['katex'] / 'dist/katex.min.css'
    for relative in re.findall(r'url\(([^)]+)\)', css_path.read_text()):
        assert (css_path.parent / relative.strip('\"\'')).is_file(), relative


def test_public_pages_load_math_from_the_same_vendor_copy_as_the_app():
    """No page loads from jsDelivr (the CSP does not allow it), and the
    public pages pin the same KaTeX folder package.json vendors."""
    pins = json.loads((assets.ROOT / 'package.json').read_text())['devDependencies']
    for template_path in sorted((assets.ROOT / "templates").rglob("*.html")):
        template = template_path.read_text(encoding="utf-8")
        assert "cdn.jsdelivr.net/npm" not in template, template_path.name
        for url in re.findall(r"asset_url\('(/static/vendor/katex/[^']+)'\)", template):
            assert url.startswith(f"/static/vendor/katex/{pins['katex']}/"), (template_path.name, url)
            assert (assets.ROOT / url.lstrip('/')).is_file(), url
