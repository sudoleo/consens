// The page's side of the iPhone app (docs/ios-app.md, "Brücke").
//
// In the app, WebKit defines window.consensNative ({version, capabilities})
// before any script runs and takes requests at
// webkit.messageHandlers.consens. This file wraps both as App.native; in a
// browser App.native is null. Apps stay installed on old versions for
// months while this file changes with every deploy, so the page asks for a
// capability (App.native?.can("save-file")), never for a version of the app.
// The messages are fixed in ios/ConsensKit/Tests/ConsensKitTests/Fixtures/
// bridge, which tests/js/native-bridge.test.mjs and the Swift tests both read.
//
// App.saveFile(blob, name) is the one way to hand a file to the person: a
// download in the browser, the share sheet ("Save to Files", AirDrop) in the
// app, where a download link does nothing. App.share({title, text, url}) and
// App.haptic(kind) are always there, for every module: the app's share sheet
// and Taptic Engine, navigator.share or nothing in a browser.
//
// The app keeps its launch image until the field and its keyboard can take
// the first tap. An unavailable account must not hold that frame back.
(function () {
  "use strict";
  const App = (window.App = window.App || {});
  const SPOKEN = 1;
  // Taps closer than this blur into one buzz on the Taptic Engine.

  // The text size chosen in iOS, for every list, page and sheet. Their sizes
  // are pixels, which WebKit multiplies by this percentage, line heights
  // included. Up to the largest standard size: the accessibility sizes above
  // it leave a row two words wide. What reads -apple-system-body has grown by
  // itself and opts out (native-navigation.css).
  const LARGEST_TEXT = 1.35, SMALLEST_TEXT = 0.88, SYSTEM_BODY = 17;
  function followTextSize() {
    const root = document.documentElement;
    if (!window.CSS?.supports?.("font", "-apple-system-body") || !window.ResizeObserver) return;
    const probe = document.createElement("span");
    probe.setAttribute("aria-hidden", "true");
    probe.style.cssText = "position:absolute;visibility:hidden;pointer-events:none;font:-apple-system-body;"
      + "-webkit-text-size-adjust:100%;width:1em;height:1em;contain:strict";
    const read = () => {
      const size = parseFloat(getComputedStyle(probe).fontSize);
      if (!size) return;
      const scale = Math.min(LARGEST_TEXT, Math.max(SMALLEST_TEXT, size / SYSTEM_BODY));
      if (Math.abs(scale - 1) < 0.01) root.style.removeProperty("-webkit-text-size-adjust");
      else root.style.setProperty("-webkit-text-size-adjust", Math.round(scale * 100) + "%");
    };
    // In the head there is no body yet, and the first picture must have its size.
    root.append(probe);
    read();
    new ResizeObserver(read).observe(probe);
  }

  function connect() {
    const manifest = window.consensNative;
    const handler = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.consens;
    if (!manifest || !handler || manifest.version !== SPOKEN || !Array.isArray(manifest.capabilities)) return null;
    const capabilities = new Set(manifest.capabilities);

    // A text cut in the middle of an emoji leaves half of it, which JSON in
    // the app cannot carry: it would refuse the whole message.
    const whole = ([key, value]) => [key, typeof value === "string" ? value.toWellFormed?.() ?? value : value];
    const legible = payload => Object.fromEntries(Object.entries(payload).map(whole));

    // Resolves with the reply, rejects with an Error carrying the app's
    // reason as `code` and `message` as a sentence for the person.
    function post(type, payload, sentence) {
      return Promise.resolve(handler.postMessage({ v: SPOKEN, type, payload })).then(reply => {
        if (reply && reply.ok === true) return reply;
        const error = new Error(sentence);
        error.code = (reply && reply.error) || "failed";
        throw error;
      });
    }

    return Object.freeze({
      version: manifest.version,
      can: name => capabilities.has(name),
      // True if the person saved or shared it, false if they closed the sheet.
      saveFile: (blob, name) =>
        base64(blob)
          .then(data => post("save-file", { name: String(name || ""), mime: mediaType(blob), data },
            "The file couldn’t be saved. Try again."))
          .then(reply => reply.completed === true),
      openExternal: url =>
        post("open-external", { url: String(url) }, "The link couldn’t be opened. Try again.").then(() => undefined),
      setAppearance: scheme => post("appearance", { scheme }, "").then(() => undefined),
      setNavigation: ({ tab, visible, language }) =>
        post("navigation", { tab, visible, language }, "").then(() => undefined),
      // Only a host that actually mounted the editor may replace the page's.
      setChatControls: state => post("chat-controls", legible(state), "").then(reply => reply.completed === true),
      scrollChat: async (channel, action, top) => {
        const reply = await post("chat-scroll", action === "stop" ? { channel, action } : { channel, action, top }, "");
        return reply.completed === true;
      },
      launchDictation: (action, account) => post("launch-dictation", { action, account }, "")
        .then(reply => reply.completed === true),
      // Apple's own sheet: {idToken, nonce} for signInWithCredential, `code`
      // for the server to end Apple's tokens with (deleting the account), and
      // `name` on the very first sign-in only. "cancelled" as below.
      signInWithApple: () => post("sign-in.apple", {}, "").then(({ idToken, nonce, code, name }) => ({ idToken, nonce, code, name })),
      // Google's ID token, for signInWithCredential. Google refuses its
      // sign-in inside the app's web view, so the app shows it in Safari's
      // sheet. Rejects with code "cancelled" when the person closed it.
      signInWithGoogle: () => post("sign-in.google", {}, "").then(reply => reply.idToken),
      // The sign-in page of a service, at its https address, in Safari's
      // sheet. Resolves with the address it came back to. Rejects with code
      // "cancelled" when the person closed it.
      webSignIn: url => post("web-sign-in", { url: String(url) }, "").then(reply => reply.callback),
      haptic: kind => post("haptics", { kind }, "").then(() => undefined),
      // True if the person shared it, false if they closed the sheet.
      share: content => post("share", legible(content), "").then(reply => reply.completed === true),
      // What other apps shared, one share at a time: "take" resolves with
      // {id, text, files} and without an id when nothing is left, "done"
      // removes that one, "clear" all of them.
      sharedItems: (action, id) =>
        post("shared-items", id === undefined ? { action } : { action, id }, "").then(reply => ({
          id: reply.id, text: reply.text, files: (Array.isArray(reply.files) ? reply.files : []),
        })),
      // Notifications while the app is closed: "status" resolves with
      // {permission, connected}, "ask" with the same after iOS's question
      // (from a tap alone), "register" with {token, environment} for the
      // server and never with a question, "unregister" ends it and clears
      // the Lock Screen.
      push: action => post("push", { action }, ""),
      // A running answer on the Lock Screen: ("start", chat, since in ms)
      // resolves with {token, environment} for the server, ("end", chat)
      // takes it away. Rejects where iOS or the person allows none.
      liveActivity: (action, chat, since) =>
        post("live-activity", since === undefined ? { action, chat } : { action, chat, since }, ""),
      // The one display for all running answers of the account: ("start",
      // chat, since in ms) resolves with {key, token, environment} for the
      // server, of the one that stands already if there is one, ("end") takes
      // it away. ("address") resolves with {token, environment} for the server
      // to begin one while the app is closed, without a token where the person
      // allows none.
      liveRuns: (action, chat, since) =>
        post("live-runs", action === "start" ? { action, chat, since } : { action }, ""),
      ready: () => post("ready", {}, "").then(() => undefined),
      // iOS' own search over the page, above the keyboard.
      find: () => post("find", {}, "").then(() => undefined),
      pickedFile,
      pickedData: file => originals.get(file),
      // Files from the app's own picker: source "camera", "photos" or
      // "files", at most `count`. WebKit tells the app neither an input's
      // accept nor its capture, so only a request can name one of them.
      // Resolves with File objects, [] when the person closed the picker.
      // A file over `maxBytes` comes without its bytes, as {name, type,
      // size}: enough to say it is too large. Rejects with "unsupported"
      // where the source is missing (a camera in the simulator).
      // `onPicked([{name, type}])`: what was picked, as soon as the picker
      // closes. Reading and converting photos takes the app a while longer. An
      // older app does not say it.
      pickFiles: ({ source, count, maxBytes, onPicked }) => {
        const heard = event => onPicked?.((event.detail?.files || []).map(({ name, mime }) => ({ name: String(name || "file"), type: String(mime || "") })));
        window.addEventListener("consens-native:picked", heard, { once: true });
        return post("pick-files", { source, count, maxBytes }, "The files couldn’t be opened. Try again.")
          .then(reply => (Array.isArray(reply.files) ? reply.files : []).map(pickedFile))
          .finally(() => window.removeEventListener("consens-native:picked", heard));
      },
      // The owner's home-screen widget, from the admin page: {action:
      // "status"}, {action: "connect", token} or {action: "disconnect"}.
      // Resolves with {ok, connected, tokenId}; tokenId is the SHA-256 the
      // server knows the token by, as the app never hands a token back.
      // Rejects with "invalid" for a token that is none, "failed" when the
      // phone's keychain refused.
      widgetAccess: ({ action, token } = {}) =>
        post("widget-access", token === undefined ? { action } : { action, token }, ""),
    });
  }

  // The picker already supplied the upload bytes in base64. Only the exact
  // immutable File can reuse them. A resized photo has a new Blob.
  const originals = new WeakMap();
  function pickedFile(file) {
    const name = String(file.name || "file");
    const type = String(file.mime || "");
    if (typeof file.data !== "string") return { name, type, size: Number(file.size) || 0 };
    const bytes = typeof Uint8Array.fromBase64 === "function" ? Uint8Array.fromBase64(file.data) : decodeBytes(file.data);
    const picked = new File([bytes], name, { type });
    originals.set(picked, file.data);
    return picked;
  }

  function decodeBytes(data) {
    const binary = atob(data);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }

  // The app accepts a bare media type: a charset or other parameter goes.
  function mediaType(blob) {
    return String((blob && blob.type) || "").split(";")[0].trim().toLowerCase() || "application/octet-stream";
  }

  function base64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const url = String(reader.result);
        resolve(url.slice(url.indexOf(",") + 1));
      };
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  }

  App.native = connect();
  // The page inside the app: CSS leaves out what the app's own frame
  // already gives (the legal line in the drawer, shell.css). A bridge this
  // file does not speak counts as a browser, the careful side.
  if (App.native) document.documentElement.classList.add("native-app");
  if (App.native) followTextSize();

  // "Reduce Transparency" and "Increase Contrast" of the phone, said by the
  // app with every page and every change: inside an app WebKit does not answer
  // the first media query, and the second not every time. An app that does
  // not say it leaves the glass as it is (native-glass.css).
  if (App.native?.can("transparency")) {
    window.addEventListener("consens-native:transparency", event => {
      const { reduced, contrast } = event.detail || {};
      document.documentElement.classList.toggle("no-glass", reduced === true || contrast === true);
      document.documentElement.classList.toggle("more-contrast", contrast === true);
    });
  }

  // Reserve the bar before the first frame, including when sign-in is slow.
  // Only the working navigation controller replaces the drawer controls.
  if (App.native?.can("navigation")) {
    const height = window.consensNative.tabBarHeight;
    if (Number.isFinite(height) && height >= 44 && height <= 100) {
      document.documentElement.style.setProperty("--native-tab-height", height + "px");
      document.documentElement.classList.add("native-tabs");
    }
  }

  App.saveFile = function (blob, name) {
    if (App.native && App.native.can("save-file")) {
      return App.native.saveFile(blob, name).then(() => undefined, error => {
        App.toast?.({ message: error.message, tone: "error" });
      });
    }
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    link.hidden = true;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    return Promise.resolve();
  };

  // Nothing vibrates, in the app or in a browser. The modules still name the
  // moments ("selection", "light", "medium", "success", "warning", "error"),
  // and this is the one place that decides what comes of them.
  App.haptic = function () {};

  // The system's share sheet for a text and/or a link: true once the person
  // shared, false if they closed it or nothing can share here. Never rejects.
  App.share = function ({ title, text, url } = {}) {
    const content = {};
    if (title) content.title = String(title);
    if (text) content.text = String(text);
    if (url) {
      try {
        content.url = new URL(String(url), window.location.href).href;
      } catch (_) {
        return Promise.resolve(false);
      }
    }
    if (!content.text && !content.url) return Promise.resolve(false);
    if (App.native && App.native.can("share")) {
      return App.native.share(content).catch(() => false);
    }
    if (typeof navigator.share !== "function") return Promise.resolve(false);
    try {
      return Promise.resolve(navigator.share(content)).then(() => true, () => false);
    } catch (_) {
      return Promise.resolve(false);
    }
  };

  // The first local deferred bundle wires typing before Firebase, Markdown
  // or the rest of the app. The second frame lets WebKit present the first.
  // Pages without a chat field (Watches) keep the document-ready fallback.
  let scheduled = false, presented;
  if (App.native?.can("launch-dictation")) App.nativePresented = new Promise(resolve => { presented = resolve; });
  function sayReady() {
    if (scheduled || !App.native?.can("ready")) return;
    scheduled = true;
    requestAnimationFrame(() => requestAnimationFrame(async () => {
      // Avoid dropping an already focused UIKit field for a single frame
      // between the page painting and its first controls acknowledgement.
      if (App.nativeChat?.ready) {
        await Promise.race([App.nativeChat.ready, new Promise(resolve => setTimeout(resolve, 150))]);
        // The acknowledgement has only just hidden the web's own controls.
        // Until WebKit presents that, the cover would fall on the web start.
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      }
      App.native.ready().then(() => presented?.(true), () => presented?.(false));
    }));
  }
  App.composerReady = sayReady;
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", sayReady, { once: true });
  else sayReady();
})();
