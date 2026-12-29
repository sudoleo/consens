// Telegram for the notifications of Watches: links the account to a chat with
// the bot. Loaded with the page Scheduled, whose panel "Notifications" shows it
// (watch-dashboard.js); adds to App.watchUi: connectTelegram(onConnected),
// cancelTelegramPairing(), onTelegramStatus(listener), telegramStatus().
(function () {
  "use strict";
  const App = window.App;
  const { api } = App.watchUi;

  async function load() {
    const data = await api("GET", "/api/my/telegram");
    App.watchState.setTelegram(data.telegram || { configured: false, connected: false });
    return App.watchState.telegram;
  }

  // One pairing at a time for the whole page. It waits as long as the link
  // is valid (10 min), checks at once when the reader comes back from
  // Telegram and never asks for a reload.
  const TELEGRAM_LINK_MS = 10 * 60 * 1000;
  const telegramListeners = new Set();
  let telegramPairing = null;

  function telegramStatus() {
    return telegramPairing ? telegramPairing.state : "idle";
  }

  function onTelegramStatus(listener) {
    telegramListeners.add(listener);
    return () => telegramListeners.delete(listener);
  }

  function emitTelegram(state, detail) {
    telegramListeners.forEach(listener => {
      try { listener(state, detail); } catch (_) { /* a closed surface */ }
    });
  }

  function cancelTelegramPairing() {
    if (!telegramPairing) return;
    telegramPairing.stop();
    telegramPairing = null;
    emitTelegram("idle");
  }

  async function connectTelegram(onConnected) {
    if (telegramPairing) return null;
    let pendingWindow = null;
    let stopped = false;
    let timer = null;
    // One ask at a time: a return to the page while one is under way starts
    // no second chain of asks. A throttle's wait holds for that return too.
    let asking = false;
    let quietUntil = 0;
    const startedAt = Date.now();
    const pairing = {
      state: "waiting",
      stop() {
        stopped = true;
        clearTimeout(timer);
        window.removeEventListener("focus", checkSoon);
        document.removeEventListener("visibilitychange", onVisible);
      }
    };
    telegramPairing = pairing;
    emitTelegram("waiting");
    function finish(state, detail) {
      if (telegramPairing !== pairing) return;
      pairing.stop();
      telegramPairing = null;
      emitTelegram(state, detail);
    }
    async function check() {
      if (stopped || asking) return;
      asking = true;
      let wait = 0;
      try {
        const state = await load();
        if (stopped) return;
        if (state.connected) {
          finish("connected", state);
          onConnected?.(state);
          return;
        }
      } catch (error) {
        // Throttled: asking sooner would only be refused again.
        if (Number(error?.status) === 429) wait = Math.max(5, Number(error.retryAfter) || 0) * 1000;
      } finally {
        asking = false;
      }
      if (stopped) return;
      quietUntil = wait ? Date.now() + wait : 0;
      clearTimeout(timer);
      const waited = Date.now() - startedAt;
      if (waited >= TELEGRAM_LINK_MS) {
        finish("expired");
        return;
      }
      // Quick at first (the reader is in Telegram right now), then calmer;
      // coming back to the page asks at once (checkSoon). The steps stay
      // well under the limit of GET /api/my/telegram (20 a minute).
      timer = setTimeout(check, Math.max(wait, waited < 40000 ? 4000 : waited < 120000 ? 5000 : 15000));
    }
    function checkSoon() {
      if (stopped || asking) return;
      clearTimeout(timer);
      timer = setTimeout(check, Math.max(250, quietUntil - Date.now()));
    }
    function onVisible() {
      if (document.visibilityState === "visible") checkSoon();
    }
    try {
      // The iPhone app has no tabs: it hands the link to iOS, which opens
      // Telegram, once the server has made it.
      const native = App.native?.can("open-external");
      pendingWindow = native ? null : window.open("about:blank", "_blank");
      if (pendingWindow) pendingWindow.opener = null;
      const data = await api("POST", "/api/my/telegram/link", {});
      if (stopped) {
        try { pendingWindow?.close(); } catch (_) { /* ignored */ }
        return null;
      }
      if (native) await App.native.openExternal(data.url);
      else if (pendingWindow) pendingWindow.location = data.url;
      else window.location.href = data.url;
      window.addEventListener("focus", checkSoon);
      document.addEventListener("visibilitychange", onVisible);
      timer = setTimeout(check, 4000);
    } catch (error) {
      try { pendingWindow?.close(); } catch (_) { /* ignored */ }
      finish("failed", error);
    }
    return pairing;
  }

  Object.assign(App.watchUi, { connectTelegram, cancelTelegramPairing, onTelegramStatus, telegramStatus });
})();
