// Following a running Agent turn without (or beside) its event stream.
//
// The server runs a turn independently of the connection that started it
// and keeps its frames in memory (GET /agent/chats/{chat}/live, the same
// frames as the POST stream). This module reads them in two situations:
//
// - Buffering networks: some company proxies and virus scanners hold a whole
//   SSE response back until it ends. When no byte at all has arrived
//   SILENCE_MS after the response's headers (`responded()`), or no response
//   at all UNANSWERED_MS after the request (a proxy that holds the headers
//   back too), polling starts and hands every frame to the run's dispatcher.
//   Counting from the headers keeps a slow start on the server (its reads
//   before the headers) from polling for nothing as a buffering network.
// - Reconnect (`reconnect()`): the stream broke or went silent (network drop,
//   a phone that put the tab to sleep, a half-open connection, a server
//   restart) or the page was reloaded while the turn ran. Polling then
//   continues until the turn ends: network errors only slow it down, `online`
//   and a visible tab poll at once, and a server that does not know the turn
//   (another instance after a deploy, an expired buffer) is asked for the
//   saved turn instead. Stream bytes that arrive meanwhile hold polling back
//   while the stream is healthy (the server sends a keepalive every 15 s).
//
// Each frame carries the run's sequence number (SSE `id:`), so a late flush
// of a buffered stream cannot apply a frame twice: `sequence()` is the one
// guard both paths pass through (agent-chat.js `deliver`). A reader that fell
// behind the server's window first receives the newest dropped frames that
// set lasting state, then `reset` with the answer text so far.
//
// Contract (App.agentLive):
//   sequence() -> { accept(seq, type) -> boolean, last }
//   watch({ chatId, requestId, headers (object | async () => object), signal,
//           deliver(type, data, seq), cursor() -> number,
//           recover() -> Promise<result with data.turn | 'running' | 'offline' | 'deferred' | null>,
//           onEngage(), onState({ reconnecting, offline, unreachable }),
//           catchUp(apply) (what was written while nobody could be reached
//           comes in one go: `apply` delivers it; without it, it is just delivered),
//           paused() -> boolean (a pause waits for the user: no follow limit),
//           unsent() -> boolean (the request may never have arrived: the first
//           "no such turn" ends the wait) })
//     -> { responded(), bytes(), stop(), reconnect(), finished: Promise<result|null> }
// `finished` resolves when polling ended the run: with the terminal frame
// (same shape as streamSSERequest's result) or recover()'s saved answer. After
// reconnect() it also resolves with null when the turn is gone for good, the
// follow limit passed or the watch was stopped, so the caller can fall back.
// `offline`: nobody answers for the turn. `unreachable`: this device gets no
// answer at all, so it is the connection here and not the user's computer.
// A buffering-mode watch that gave up stays able to reconnect(); only stop()
// (or the signal) ends it. `finished` never rejects.
(function () {
  'use strict';
  const App = window.App = window.App || {};
  const SILENCE_MS = 5000;
  // Far beyond the server's own start (reads, the turn, its history), which
  // ends with the headers; a header that never comes is a proxy's.
  const UNANSWERED_MS = 10000;
  const POLL_MS = 1500;
  const BUSY_POLL_MS = 5000;
  // A turn this server does not hold but that is still running elsewhere
  // (the previous instance during a deploy, a lease not yet expired): its
  // saved state is checked from this delay, doubling up to a minute.
  const RUNNING_ELSEWHERE_MS = 5000;
  const MAX_ELSEWHERE_MS = 60000;
  // Polls wait while the stream delivered a byte within this window; the
  // server's keepalive comes every 15 s, so longer silence means it is dead.
  const STREAM_QUIET_MS = 20000;
  const REQUEST_TIMEOUT_MS = 10000;
  const MISSED_MOST_MS = 1500;
  // Unreachable (no network, or the server answers for a computer that is
  // away, 5xx): the pauses grow up to this. Someone looking at the page sees
  // the run go on within seconds of the computer's return; `online` and a
  // visible tab poll at once.
  const MAX_BACKOFF_MS = 10000;
  const MAX_VISIBLE_BACKOFF_MS = 2500;
  // Another worker, a restart or an expired buffer: in buffering mode, stop
  // polling after this many consecutive "unknown" answers.
  const MAX_UNKNOWN = 4;
  // After reconnect(): "no turn, no saved answer" this often and for at least
  // GONE_MS (a turn may still be in preparation) ends the wait.
  const MAX_GONE = 3;
  const GONE_MS = 20000;
  // Following stops after this long without a new frame. A turn can run for
  // hours (Agent VM), and a pause for the user (a reviewer's halt) sends
  // nothing for up to 30 minutes. So stream bytes count as news too, the
  // limit is checked only after a poll that brought nothing, and never while
  // a pause waits for the user (`paused()`): a healthy run must not end as
  // "Connection lost", its card with it.
  const MAX_FOLLOW_MS = 40 * 60 * 1000;

  function sequence() {
    let applied = 0;
    return {
      accept(seq, type) {
        const value = Number(seq);
        // Frames without a number (an older server) are always new.
        if (!Number.isInteger(value) || value <= 0) return true;
        // A reset is the answer text at its number, and the lasting frame
        // dropped last comes just before it under the same number
        // (agent_live.py _slice): at the number reached it still counts.
        if (value < applied || (value === applied && type !== 'reset')) return false;
        applied = value;
        return true;
      },
      get last() { return applied; },
    };
  }

  function watch(options) {
    const { chatId, requestId, signal, deliver, recover, onEngage, onState } = options;
    const catchUp = typeof options.catchUp === 'function' ? options.catchUp : apply => apply();
    const headersOf = typeof options.headers === 'function' ? options.headers : async () => options.headers || {};
    const cursorOf = typeof options.cursor === 'function' ? options.cursor : () => 0;
    const pausedOf = typeof options.paused === 'function' ? options.paused : () => false;
    const unsentOf = typeof options.unsent === 'function' ? options.unsent : () => false;
    // Read at watch time, so tests can shorten them on App.agentLive.
    const silenceMs = api.SILENCE_MS, unansweredMs = api.UNANSWERED_MS, pollMs = api.POLL_MS;
    const elsewhereMs = api.RUNNING_ELSEWHERE_MS;
    const quietMs = api.STREAM_QUIET_MS, goneMs = api.GONE_MS, followMs = api.MAX_FOLLOW_MS;
    let resolveFinished;
    const finished = new Promise(resolve => { resolveFinished = resolve; });
    let stopped = false, polling = false, engaged = false, bytesSeen = false, persistent = false, answered = false;
    let silenceTimer = null, pollTimer = null, controller = null;
    let unknown = 0, gone = 0, goneSince = 0, failures = 0, cursor = 0, inFlight = false, offline = false, unreachable = false, woken = false;
    // The next frames were written while this page could not hear them.
    let behind = false;
    let elsewhereDelay = elsewhereMs, followSince = 0, lastByte = 0;

    function clearTimers() {
      clearTimeout(silenceTimer); silenceTimer = null;
      clearTimeout(pollTimer); pollTimer = null;
    }
    // Only a real answer about the turn is a way back: a 5xx, or frames this
    // server does not hold while the saved turn cannot be asked for, is none.
    // Otherwise the live line changes its mind with every poll.
    function reached() {
      failures = 0;
      // Nothing could be asked meanwhile, so that time was no silence.
      if (offline) followSince = Date.now();
      setOffline(false);
    }
    function setOffline(value, network = false) {
      if (value) behind = true;
      if (offline === value && unreachable === network) return;
      offline = value;
      unreachable = network;
      if (persistent) report();
    }
    function report() {
      try { onState?.({ reconnecting: persistent && !stopped, offline: offline && !stopped, unreachable: unreachable && !stopped }); } catch (_) { /* display only */ }
    }
    function stop() {
      if (stopped) return;
      stopped = true; polling = false;
      clearTimers();
      try { controller?.abort(); } catch (_) { /* already closed */ }
      signal?.removeEventListener?.('abort', stop);
      window.removeEventListener('online', wake);
      document.removeEventListener('visibilitychange', wake);
      if (persistent) { report(); resolveFinished(null); }
    }
    // Buffering mode gives up without ending the watch: a later reconnect()
    // (the stream broke after all) can still follow the turn.
    function idle() {
      polling = false;
      clearTimers();
    }
    function finish(result) {
      if (stopped) return;
      resolveFinished(result);
      stop();
    }
    function wake() {
      if (stopped || !polling || document.visibilityState === 'hidden') return;
      if (inFlight) {
        // A request that left before the network came back may hang until
        // its deadline. While the turn still counts as reachable it is kept.
        woken = true;
        if (offline) controller?.abort();
        return;
      }
      clearTimeout(pollTimer); pollTimer = null;
      poll();
    }
    function armSilence(ms = silenceMs) {
      clearTimeout(silenceTimer);
      silenceTimer = setTimeout(() => {
        silenceTimer = null;
        if (stopped || persistent) return;
        polling = true;
        poll();
      }, ms);
    }
    function schedule(ms = pollMs) {
      clearTimeout(pollTimer);
      // A healthy stream (a byte within quietMs) makes polling unnecessary.
      const quiet = persistent && lastByte ? quietMs - (Date.now() - lastByte) : 0;
      pollTimer = setTimeout(() => { pollTimer = null; poll(); }, Math.max(ms, quiet));
    }
    function backoff() {
      const most = document.visibilityState === 'hidden' ? MAX_BACKOFF_MS : MAX_VISIBLE_BACKOFF_MS;
      return Math.min(most, pollMs * 2 ** Math.min(failures - 1, 6));
    }
    async function savedState() {
      // The saved turn decides once this server holds no frames for it.
      let outcome = null;
      try { outcome = await recover?.(); } catch (_) { outcome = 'offline'; }
      return outcome;
    }
    async function poll() {
      if (stopped || !polling || inFlight) return;
      // One poll at a time, including its saved-state check: `online` and a
      // visible tab must not start a second one beside it.
      inFlight = true; woken = false;
      try { await pollOnce(); } catch (_) {
        // A frame its handler could not apply never ends the following: the
        // next poll asks after it (the cursor passed it already).
        if (!stopped && polling) { failures += 1; schedule(backoff()); }
      } finally { inFlight = false; }
      if (woken && failures) wake();
    }
    // Asked after a poll that brought no frame: nothing new for followMs,
    // neither polled nor streamed, and no pause waiting for the user.
    function expired() {
      let paused = false;
      try { paused = Boolean(pausedOf()); } catch (_) { /* no verdict: not paused */ }
      if (paused) { followSince = Date.now(); return false; }
      return persistent && Date.now() - followSince > followMs;
    }
    // After reconnect(): the server holds no frames (or ended without a
    // terminal frame). The saved turn decides.
    async function followSaved() {
      const outcome = await savedState();
      if (stopped || !polling) return;
      if (outcome?.data?.turn) { finish(outcome); return; }
      if (outcome === 'offline' || outcome === 'deferred') {
        failures += 1;
        if (outcome === 'offline') setOffline(true);
        schedule(backoff());
        return;
      }
      reached();
      // Confirmed to run: that is news, whatever time was spent out of reach.
      if (outcome === 'running') followSince = Date.now();
      if (expired()) { finish(null); return; }
      if (outcome === 'running') {
        gone = 0;
        schedule(elsewhereDelay);
        elsewhereDelay = Math.min(MAX_ELSEWHERE_MS, elsewhereDelay * 2);
        return;
      }
      if (unsentOf()) { finish(null); return; }
      if (!gone) goneSince = Date.now();
      if (++gone >= MAX_GONE && Date.now() - goneSince >= goneMs) { finish(null); return; }
      schedule();
    }
    // What was missed comes in pages and is handed over together: page by
    // page a long run went past whoever had just opened its chat.
    const missed = [];
    let missedSince = 0;
    function deliverMissed() {
      missedSince = 0;
      const frames = missed.splice(0);
      if (!frames.length) return;
      const apply = () => {
        for (const frame of frames) {
          if (stopped) return;
          deliver(...frame);
        }
      };
      if (!behind) { apply(); return; }
      behind = false;
      catchUp(apply);
    }
    async function pollOnce() {
      let data = null, busy = false, network = false;
      try {
        controller = new AbortController();
        const timer = setTimeout(() => controller?.abort(), REQUEST_TIMEOUT_MS);
        try {
          cursor = Math.max(cursor, Number(cursorOf()) || 0);
          const headers = await headersOf();
          const url = `/agent/chats/${encodeURIComponent(chatId)}/live?request_id=${encodeURIComponent(requestId)}&after=${cursor}`;
          const options = { headers, signal: controller.signal, cache: 'no-store' };
          const response = await (App.connect?.fetch?.(url, options) ?? fetch(url, options));
          busy = response.status === 429;
          data = response.ok ? await response.json() : null;
        } finally { clearTimeout(timer); }
      } catch (_) { data = null; network = true; } finally { controller = null; }
      if (data?.known !== true || !polling) deliverMissed();
      if (stopped || !polling) return;
      if (network) {
        // Offline, asleep or a broken connection: no verdict on the turn.
        failures += 1;
        setOffline(true, true);
        schedule(backoff());
        return;
      }
      if (busy) { reached(); schedule(BUSY_POLL_MS); return; }
      if (!data || data.known !== true) {
        if (persistent) { await followSaved(); return; }
        reached();
        if (++unknown >= MAX_UNKNOWN) { idle(); return; }
        schedule();
        return;
      }
      reached();
      unknown = 0; gone = 0; elsewhereDelay = elsewhereMs;
      if (!engaged && !bytesSeen && !persistent) {
        engaged = true;
        try { onEngage?.(); } catch (_) { /* analytics never breaks a run */ }
      }
      const reset = data.reset;
      if (reset && Number.isInteger(Number(reset.seq))) {
        // Lasting state from the dropped frames first, in order, then the text.
        for (const frame of Array.isArray(reset.frames) ? reset.frames : []) {
          if (frame?.type === 'final' || frame?.type === 'error') continue;
          missed.push([frame?.type, frame?.data, frame?.seq]);
        }
        cursor = Math.max(cursor, Number(reset.seq));
        missed.push(['reset', { text: typeof reset.text === 'string' ? reset.text : '' }, reset.seq]);
      }
      if (reset || data.events?.length) followSince = Date.now();
      for (const event of Array.isArray(data.events) ? data.events : []) {
        if (stopped || !polling) return;
        const seq = Number(event?.seq);
        if (Number.isInteger(seq)) cursor = Math.max(cursor, seq);
        if (event?.type === 'final' || event?.type === 'error') {
          // The same terminal frame the stream would deliver, so the run
          // ends exactly as it would have with a working stream.
          deliverMissed();
          finish({ ok: true, status: 200, data: event.data || {}, streamed: true });
          return;
        }
        missed.push([event?.type, event?.data, event?.seq]);
      }
      cursor = Math.max(cursor, Number(data.last_seq) || 0);
      if (data.more) {
        missedSince ||= Date.now();
        if (Date.now() - missedSince >= MISSED_MOST_MS) deliverMissed();
        schedule(0);
        return;
      }
      deliverMissed();
      if (stopped || !polling) return;
      if (data.done) {
        // Ended without a terminal frame in the buffer: ask for the saved
        // answer instead of waiting for the proxy to release the stream.
        if (persistent) { await followSaved(); return; }
        const outcome = await savedState();
        if (stopped || !polling) return;
        if (outcome?.data?.turn) { finish(outcome); return; }
        // reconnect() came meanwhile and left the next poll to this one.
        if (persistent) { schedule(); return; }
        idle();
        return;
      }
      if (!reset && !data.events?.length && expired()) { finish(null); return; }
      schedule();
    }

    if (signal?.aborted) stopped = true;
    else {
      signal?.addEventListener?.('abort', stop, { once: true });
      // Before the response's headers only a proxy that holds them back too
      // polls; the silence counts from them (responded()).
      armSilence(unansweredMs);
    }
    return {
      finished,
      stop,
      // The POST's response headers arrived: its silence counts from now.
      // The server sends its first bytes right after them (padding, then
      // `accepted`), so only a network that holds the body back stays silent.
      responded() {
        if (answered || stopped || persistent || bytesSeen) return;
        answered = true;
        // The longer wait for the headers already started polling.
        if (polling) return;
        // Polls before the headers could not find the turn yet (the server
        // makes its buffer just before them): they count for nothing now.
        unknown = 0;
        armSilence();
      },
      // The stream broke, went silent or never existed (a reload): follow the
      // turn by polling until it ends, whatever the network does meanwhile.
      reconnect() {
        if (stopped) { resolveFinished(null); return; }
        if (persistent) {
          // Already following: a second signal (stream error) polls now.
          if (!inFlight) { clearTimeout(pollTimer); pollTimer = null; lastByte = 0; poll(); }
          return;
        }
        persistent = behind = true;
        polling = true;
        unknown = 0;
        followSince = Date.now();
        lastByte = 0;
        clearTimeout(silenceTimer); silenceTimer = null;
        window.addEventListener('online', wake);
        document.addEventListener('visibilitychange', wake);
        report();
        if (!inFlight) { clearTimeout(pollTimer); pollTimer = null; poll(); }
      },
      // Stream bytes arrived: the stream is live (again). Buffering mode
      // pauses polling (renewed silence resumes it once it has engaged);
      // while following, polls wait until the stream falls silent.
      bytes() {
        bytesSeen = true;
        if (stopped) return;
        if (persistent) {
          // A live stream is news, as a polled frame is (MAX_FOLLOW_MS).
          lastByte = followSince = Date.now();
          setOffline(false);
          if (!inFlight && pollTimer) schedule();
          return;
        }
        polling = false;
        clearTimers();
        if (engaged) armSilence();
      },
      get engaged() { return engaged; },
      get polling() { return polling; },
      get reconnecting() { return persistent && !stopped; },
    };
  }

  const api = App.agentLive = { sequence, watch, SILENCE_MS, UNANSWERED_MS, POLL_MS, RUNNING_ELSEWHERE_MS,
    STREAM_QUIET_MS, GONE_MS, MAX_FOLLOW_MS };
})();
