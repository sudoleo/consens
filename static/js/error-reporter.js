// Critical browser failures only. Expected API errors and deliberate
// AbortController cancellations are reported by neither this module nor the
// global console; run modules opt in when a complete user flow has failed.
(function () {
  "use strict";

  window.App = window.App || {};

  const recentReports = new Map();
  const DEDUPE_MS = 5 * 60 * 1000;
  const MAX_RECENT = 40;
  const STATIC_ASSETS = new Set([
    "js/analytics-opt-out.js",
    "vendor/marked/12.0.2/marked.min.js",
    "vendor/dompurify/3.5.2/dist/purify.min.js",
    "vendor/katex/0.19.0/dist/katex.min.js",
    "vendor/katex/0.19.0/dist/katex.min.css",
    "vendor/katex/0.19.0/dist/contrib/auto-render.min.js"
  ]);

  const TYPES = new Set(["resource_load_failed", "run_failed", "consensus_failed", "unhandled_error",
    "unhandled_rejection", "dependency_unavailable"]);
  const PHASES = new Set(["answers", "asset_load", "browser", "browser_promise", "browser_runtime",
    "consensus", "consensus_connection", "markdown_render", "model_fanout", "preflight", "prepare"]);
  const FAILURE_KINDS = new Set(["request_failed", "stream_read_failed", "stream_handler_failed",
    "stream_incomplete", "consensus_processing_failed"]);
  const SAME_ORIGIN_CLASSES = new Set(["app_bundle", "static_asset", "same_origin_resource"]);
  const RESOURCE_CLASSES = new Set([...SAME_ORIGIN_CLASSES, "jsdelivr_dependency", "firebase_dependency", "unknown_resource"]);

  function knownBundle(name) {
    if (!name.startsWith("later-")) return true;
    try {
      const groups = JSON.parse(document.getElementById("laterGroups")?.dataset.groups || "[]");
      const groupName = name.split(".")[0];
      return groups.some(group => "later-" + group.name === groupName);
    } catch (_) { return false; }
  }

  function knownAsset(asset) {
    if (STATIC_ASSETS.has(asset)) return true;
    return typeof asset === "string" && /^dist\/(?:(?:head|auth|firebase|demo|app|later-[a-z-]+)\.[a-f0-9]{12}\.js|(?:app|later-[a-z-]+)\.[a-f0-9]{12}\.css)$/.test(asset)
      && knownBundle(asset.slice("dist/".length));
  }

  function criticalAssetName(target) {
    try {
      const url = new URL(target?.src || target?.href || "", window.location.href);
      if (url.origin === window.location.origin && url.pathname.startsWith("/static/")) return url.pathname.slice("/static/".length);
    } catch (_) { /* Unknown resources retain only their coarse class. */ }
    return "";
  }

  const ERROR_NAMES = new Set([
    "Error", "TypeError", "ReferenceError", "RangeError", "SyntaxError",
    "URIError", "EvalError", "AggregateError", "SecurityError", "InvalidStateError",
    "IndexSizeError", "QuotaExceededError", "NetworkError", "NotSupportedError"
  ]);

  const BUNDLE_PATH = /^\/static\/dist\/((?:head|auth|firebase|demo|app|later-[a-z-]+)\.[a-f0-9]{12}\.js)$/;
  const MAX_FRAMES = 5;

  function validCoordinate(number) {
    return Number.isInteger(number) && number > 0 && number <= 10000000;
  }

  // Same-origin app bundle name for a script URL, or "" for anything else.
  function bundleName(filename) {
    if (!filename) return "";
    try {
      const url = new URL(filename, window.location.href);
      const match = url.pathname.match(BUNDLE_PATH);
      return url.origin === window.location.origin && match && knownBundle(match[1]) ? match[1] : "";
    } catch (_) { return ""; }
  }

  // The app bundle this page runs; its content hash identifies the deploy.
  function currentBundle() {
    try {
      for (const script of document.querySelectorAll("script[src]")) {
        const name = bundleName(script.getAttribute("src"));
        if (name && name.startsWith("app.")) return name;
      }
    } catch (_) { /* No bundle in source mode. */ }
    return "";
  }

  function runtimeContext(value) {
    const context = {};
    const error = value.error || value.reason;
    const name = error?.name;
    if (ERROR_NAMES.has(name)) context.error_name = name;
    // Frames are (bundle, line, column) tuples only: never stack text, URLs
    // or function names. The server maps them through the bundle source maps.
    const frames = [];
    const stack = String(value.stack || error?.stack || "").slice(0, 4000);
    for (const match of stack.matchAll(/(https?:\/\/[^\s()]+):(\d+):(\d+)/g)) {
      const script = bundleName(match[1]);
      const line = Number(match[2]);
      const column = Number(match[3]);
      if (!script || !validCoordinate(line) || !validCoordinate(column)) continue;
      frames.push([script, line, column]);
      if (frames.length >= MAX_FRAMES) break;
    }
    const filename = bundleName(value.filename);
    if (filename) {
      context.script = filename;
      const { line, column } = value;
      if (validCoordinate(line)) context.line = line;
      if (validCoordinate(column)) context.column = column;
    } else if (frames.length) {
      [context.script, context.line, context.column] = frames[0];
    }
    if (frames.length) context.frames = frames;
    return context;
  }

  function isExpectedAbort(value) {
    if (!value) return false;
    if (value.name === "AbortError") return true;
    return value instanceof DOMException && value.name === "AbortError";
  }

  function routeFamily(path) {
    if (["/", "/app", "/app/watches", "/app/tasks", "/app/usage", "/app/chats", "/app/project", "/app/projects", "/admin", "/admin/benchmark"].includes(path)) return path;
    if (path.startsWith("/s/")) return "/s/{share_id}";
    if (path.startsWith("/topics/")) return "/topics/{slug}";
    if (path.startsWith("/app/")) return "/app/{view}";
    if (path.startsWith("/admin/")) return "/admin/{view}";
    return "/other";
  }

  function shouldSend(report) {
    const now = Date.now();
    const key = [
      report.type,
      report.phase,
      report.resource_class,
      report.asset,
      report.failure_kind,
      report.error_name,
      report.script,
      report.line,
      report.column,
      report.path
    ].join("|");
    const previous = recentReports.get(key) || 0;
    if (previous && now - previous < DEDUPE_MS) return false;
    recentReports.set(key, now);
    if (recentReports.size > MAX_RECENT) {
      for (const [storedKey, storedAt] of recentReports) {
        if (now - storedAt >= DEDUPE_MS || recentReports.size > MAX_RECENT) {
          recentReports.delete(storedKey);
        }
      }
    }
    return true;
  }

  function reportCriticalError(input) {
    // This runs from global error handlers: even a patched fetch or an
    // unusual error object must never create a second uncaught exception.
    try {
      sendCriticalError(input);
    } catch (_) { /* Reporting is best effort. */ }
  }

  function sendCriticalError(input) {
    const value = input || {};
    if (isExpectedAbort(value.error || value.reason)) return;
    const { type, phase, resource_class, asset, failure_kind } = value;
    const report = {
      type: TYPES.has(type) ? type : "unhandled_error",
      phase: PHASES.has(phase) ? phase : "browser",
      path: routeFamily(window.location.pathname)
    };
    // Older intakes require a nonempty message. Exception text, details and
    // raw stacks can all carry personal content, even for built-in errors.
    report.message = report.type;
    const bundle = currentBundle();
    if (bundle) report.bundle = bundle;
    if (report.type === "unhandled_error" || report.type === "unhandled_rejection") {
      Object.assign(report, runtimeContext(value));
    } else if (report.type === "consensus_failed" && FAILURE_KINDS.has(failure_kind)) {
      report.failure_kind = failure_kind;
    } else if (report.type === "resource_load_failed") {
      if (RESOURCE_CLASSES.has(resource_class)) report.resource_class = resource_class;
      if (knownAsset(asset)) report.asset = asset;
    }
    if (!shouldSend(report)) return;
    fetch("/api/client-errors", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(report),
      credentials: "same-origin",
      referrerPolicy: "no-referrer",
      keepalive: true
    }).catch(function () {
      // Reporting must never create another unhandled rejection.
    });
  }

  function criticalResourceClass(target) {
    const tag = String(target?.tagName || "").toUpperCase();
    const rel = String(target?.rel || "").toLowerCase().split(/\s+/);
    const explicitlyCritical = target?.dataset?.criticalResource === "true";
    const isRequiredScript = tag === "SCRIPT";
    const isRequiredStylesheet = tag === "LINK" && rel.includes("stylesheet");

    // Images, favicons, media and preloads are optional decoration unless a
    // future caller marks one explicitly. Their own components own fallbacks.
    if (!explicitlyCritical && !isRequiredScript && !isRequiredStylesheet) return "";

    const raw = target?.src || target?.href || "";
    if (!raw) return "unknown_resource";
    try {
      const url = new URL(raw, window.location.href);
      if (url.host === window.location.host) {
        if (url.pathname.startsWith("/static/dist/")) return "app_bundle";
        if (url.pathname.startsWith("/static/")) return "static_asset";
        return "same_origin_resource";
      }
      if (url.host === "cdn.jsdelivr.net") return "jsdelivr_dependency";
      if (url.host === "www.gstatic.com") return "firebase_dependency";
      return "";
    } catch (_) {
      return "unknown_resource";
    }
  }

  // Errors that carry neither an Error object nor one of our own files can
  // never point at a code location: cross-origin "Script error." (Google
  // picker, Firebase, extensions) and the benign ResizeObserver loop notice.
  // They only produced empty alerts.
  function isUnattributableError(event) {
    if (/^ResizeObserver loop/.test(String(event.message || ""))) return true;
    if (fromExtension(event.filename, event.error?.stack)) return true;
    if (event.error && typeof event.error === "object") return false;
    try {
      const url = new URL(event.filename || "", window.location.href);
      return !event.filename || url.origin !== window.location.origin;
    } catch (_) {
      return true;
    }
  }

  // Browser extensions run their own scripts in the page. An error thrown
  // there (chrome-extension://…, also with an Error object, or a rejection
  // whose stack holds only extension frames) is no fault of the app and
  // raised alerts without a place. A stack that also passes
  // through our own files is still reported.
  const EXTENSION_URL = /\b(?:chrome|moz|safari|safari-web|ms-browser)-extension:\/\//;
  function fromExtension(filename, stack) {
    if (EXTENSION_URL.test(String(filename || ""))) return true;
    const text = String(stack || "");
    return EXTENSION_URL.test(text) && !text.includes(window.location.origin);
  }

  // A browser that refuses a resource type itself fires the same error as an
  // outage: headless scrapers drop every stylesheet (Render log: a proxy
  // swarm fetched all scripts and no CSS, and each page raised two
  // "critical" alerts). Our own assets are critical only when the server
  // really does not deliver them, which one uncached HEAD request settles.
  // A probe without an answer proves nothing about the server: a reload cut
  // off the stylesheet's download (served 200) and the probe with it, which
  // never reached the server, and still alerted.
  function assetUnavailable(target) {
    const url = target?.src || target?.href || "";
    if (!url || typeof fetch !== "function") return Promise.resolve(true);
    try {
      return fetch(url, { method: "HEAD", cache: "no-store", credentials: "same-origin" })
        .then(response => !response?.ok, () => false);
    } catch (_) {
      return Promise.resolve(false);
    }
  }

  window.addEventListener("error", function (event) {
    if (event.target && event.target !== window) {
      const target = event.target;
      const resourceClass = criticalResourceClass(target);
      if (!resourceClass) return;
      const report = () => reportCriticalError({
        type: "resource_load_failed",
        phase: "asset_load",
        resource_class: resourceClass,
        asset: criticalAssetName(target)
      });
      if (!SAME_ORIGIN_CLASSES.has(resourceClass)) { report(); return; }
      assetUnavailable(target).then(unavailable => { if (unavailable) report(); });
      return;
    }
    if (isUnattributableError(event)) return;
    reportCriticalError({
      type: "unhandled_error",
      phase: "browser_runtime",
      error: event.error,
      filename: event.filename,
      line: event.lineno,
      column: event.colno
    });
  }, true);

  window.addEventListener("unhandledrejection", function (event) {
    if (isExpectedAbort(event.reason) || fromExtension("", event.reason?.stack)) return;
    reportCriticalError({
      type: "unhandled_rejection",
      phase: "browser_promise",
      reason: event.reason
    });
  });

  window.App.reportCriticalError = reportCriticalError;
})();
