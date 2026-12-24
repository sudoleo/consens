// =====================================================================
// early-requests.js
// App.earlyRequests: what every signed-in start of /app asks the server for,
// asked from the head already. Firebase says who is signed in only after its
// modules came from Google and it has asked Google about the session; the
// account's own ID token lies in this browser meanwhile and is good for an
// hour. The server checks it as it checks every other.
//
// Nothing is drawn from here: the module that needs an answer takes it once
// Firebase has named the same account, and asks itself where there is none.
//
// In the head group after chat-address.js, which knows the chat to open.
//
// Exports: window.App.earlyRequests
//   take(path, uid, again)  the answer to `path` if it was asked for that
//                           account a moment ago, null otherwise; once each.
//                           `again` asks anew where the token was refused
//                           or the connection broke
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};
  // Later than this the answer may be old, and is asked for again.
  const FRESH_MS = 15000;
  // The token has to last until the server reads it.
  const SPARE_MS = 60000;
  const SERVER_CHAT = /^[\w-]{1,200}$/;
  const asked = new Map();
  let owner = "";

  function storedToken() {
    const session = App.expectedSession?.();
    if (window.location.pathname !== "/app" || session?.known || !session?.verified || !session.uid) return "";
    try {
      const token = window.localStorage.getItem("id_token") || "";
      const claims = JSON.parse(window.atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
      const good = (claims.user_id || claims.sub) === session.uid && claims.email_verified === true
        && claims.exp * 1000 > Date.now() + SPARE_MS;
      if (good) owner = session.uid;
      return good ? token : "";
    } catch (_) {
      return "";
    }
  }

  function ask(token, path, options = {}) {
    const answer = window.fetch(path, { ...options, headers: { Authorization: "Bearer " + token } });
    answer.catch(() => {});
    asked.set(path, { answer, at: Date.now() });
  }

  const token = storedToken();
  if (token) {
    ask(token, "/user_status");
    ask(token, "/bookmarks?limit=35");
    ask(token, "/api/my/settings", { cache: "no-store" });
    if (App.expectsAgent?.()) ask(token, "/agent/models");
    // A chat on the user's own computer is asked for there (connect.js).
    const chat = App.chatAddress?.expected?.() || "";
    if (SERVER_CHAT.test(chat) && !chat.startsWith("pc_")) {
      const path = "/bookmarks/" + encodeURIComponent(chat);
      ask(token, path);
      ask(token, path + "/conversation?order=newest&limit=20");
    }
  }

  function take(path, uid, again) {
    const early = uid && uid === owner ? asked.get(path) : null;
    asked.delete(path);
    if (!early || Date.now() - early.at > FRESH_MS) return null;
    return early.answer.then(response => (response.status === 401 ? again() : response), () => again());
  }

  App.earlyRequests = Object.freeze({ take });
})();
