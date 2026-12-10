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
// app, where a download link does nothing.
(function () {
  "use strict";
  const App = (window.App = window.App || {});
  const SPOKEN = 1;

  function connect() {
    const manifest = window.consensNative;
    const handler = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.consens;
    if (!manifest || !handler || manifest.version !== SPOKEN || !Array.isArray(manifest.capabilities)) return null;
    const capabilities = new Set(manifest.capabilities);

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
      // Google's ID token, for signInWithCredential. Google refuses its
      // sign-in inside the app's web view, so the app shows it in Safari's
      // sheet. Rejects with code "cancelled" when the person closed it.
      signInWithGoogle: () => post("sign-in.google", {}, "").then(reply => reply.idToken),
    });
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
})();
