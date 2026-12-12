(function () {
  "use strict";
  const App = window.App = window.App || {};
  const mic = document.getElementById("dictate");
  const input = document.getElementById("questionInput");
  if (!mic || !input) return;

  const composer = mic.closest(".chat-input-container");
  const bar = composer.querySelector(".dictation-bar");
  const cancel = document.getElementById("dictationCancel");
  const stop = document.getElementById("dictationStop");
  const status = document.getElementById("dictationStatus");
  const timer = document.getElementById("dictationTime");
  const meter = document.getElementById("dictationMeter");
  const revoke = document.getElementById("revokeDictation");
  const setting = document.getElementById("dictationSetting");
  const t = text => App.t ? App.t(text) : text;
  const supported = Boolean(window.isSecureContext && navigator.mediaDevices?.getUserMedia
    && window.AudioWorkletNode && window.AudioContext && window.OfflineAudioContext
    && (!window.consensNative || App.native?.can("microphone")));
  let account = null;
  let active = null;

  function render() {
    mic.hidden = !account?.enabled || !supported || Boolean(active);
    setting.hidden = !account?.allowed;
    bar.hidden = !active;
    composer.classList.toggle("is-dictating", Boolean(active));
    input.readOnly = Boolean(active);
    if (!active) return;
    const recording = active.phase === "recording";
    stop.hidden = meter.hidden = timer.hidden = !recording;
    status.textContent = recording ? t("Recording") : active.phase === "waiting"
      ? t("Waiting for microphone…") : t("Transcribing…");
  }

  function setAccount(uid, enabled, allowed) {
    if (uid !== account?.uid || !enabled || (account?.allowed && !allowed)) reset();
    account = uid ? { uid, enabled: enabled === true, allowed: allowed === true } : null;
    render();
  }

  async function saveConsent(allowed) {
    const owner = account;
    const user = window.auth?.currentUser;
    if (!owner || owner.uid !== user?.uid) return false;
    if (!allowed) reset();
    revoke.disabled = true;
    try {
      const token = await user.getIdToken();
      if (owner !== account) return false;
      const response = await fetch("/api/my/dictation-consent", {
        method: "PUT",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify({ version: "openai-v1", allowed }),
      });
      if (!response.ok) throw new Error();
      if (owner !== account) return false;
      owner.allowed = allowed;
      render();
      return true;
    } catch {
      App.toast({ message: t("Your consent could not be saved. Try again."), tone: "error" });
      return false;
    } finally {
      revoke.disabled = false;
    }
  }

  function release(session) {
    clearInterval(session.clock);
    session.stream?.getTracks().forEach(track => track.stop());
    session.node?.port.close();
    session.context?.close().catch(() => {});
    session.context = null;
    session.node = null;
    session.stream = null;
  }

  function reset(message) {
    if (!active) return;
    const session = active;
    active = null;
    clearTimeout(session.deadline);
    session.controller.abort();
    release(session);
    session.chunks.length = 0;
    render();
    if (message) App.toast({ message, tone: "error" });
  }

  function current(session) {
    if (active !== session) return false;
    if (session.uid === window.auth?.currentUser?.uid && input.value === session.draft
      && !input.disabled && !document.hidden) return true;
    reset();
    return false;
  }

  function tick(session) {
    if (!current(session)) return;
    const elapsed = Math.floor((performance.now() - session.started) / 1000);
    const left = Math.max(0, 90 - elapsed);
    timer.textContent = Math.floor(left / 60) + ":" + String(left % 60).padStart(2, "0");
    if (!left) finish();
  }

  function finish() {
    const session = active;
    if (session?.phase !== "recording") return;
    session.phase = "sending";
    clearInterval(session.clock);
    session.node.port.postMessage("finish");
    session.stream.getTracks().forEach(track => track.stop());
    render();
    cancel.focus({ preventScroll: true });
    session.deadline = setTimeout(() => {
      if (current(session)) reset(t("Recording was interrupted. Try again."));
    }, 2000);
  }

  async function encode(session) {
    const length = session.chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    if (length < session.rate / 4 || !session.audible) return null;
    const target = new OfflineAudioContext(1, Math.min(90 * 16000, Math.round(length * 16000 / session.rate)), 16000);
    const buffer = target.createBuffer(1, length, session.rate);
    let offset = 0;
    for (const chunk of session.chunks) {
      buffer.copyToChannel(chunk, 0, offset);
      offset += chunk.length;
    }
    session.chunks.length = 0;
    const source = target.createBufferSource();
    source.buffer = buffer;
    source.connect(target.destination);
    source.start();
    const samples = (await target.startRendering()).getChannelData(0);
    const bytes = new Uint8Array(samples.length * 2);
    const view = new DataView(bytes.buffer);
    for (let i = 0; i < samples.length; i++) {
      view.setInt16(i * 2, Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), true);
    }
    let binary = "";
    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(binary);
  }

  function insert(session, text) {
    const before = session.draft.slice(0, session.start);
    const after = session.draft.slice(session.end);
    if (/\S$/u.test(before) && !/[(\[{„“‘/]$/u.test(before) && !/^[.,?!:;)]/u.test(text)) text = " " + text;
    if (/^[^\s.,?!:;)\]}]/u.test(after)) text += " ";
    reset();
    input.setRangeText(text, session.start, session.end, "end");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    App.composer?.expand?.();
    input.focus({ preventScroll: true });
    App.haptic?.("success");
  }

  async function transcribe(session) {
    clearTimeout(session.deadline);
    release(session);
    session.phase = "sending";
    render();
    const failed = t("Couldn’t transcribe your recording. Your draft is unchanged.");
    const empty = t("No speech detected. Check your microphone and try again.");
    session.deadline = setTimeout(() => { if (current(session)) reset(failed); }, 45000);
    try {
      const pcm16 = await encode(session);
      if (!current(session)) return;
      if (!pcm16) return reset(empty);
      const token = await window.auth.currentUser.getIdToken();
      if (!current(session)) return;
      if (!account?.allowed) return reset();
      const response = await fetch("/api/my/dictation", {
        method: "POST",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify({ pcm16 }), signal: session.controller.signal,
      });
      const result = await response.json();
      if (!current(session)) return;
      if (!response.ok) {
        if (result.code === "audio_consent_required") account.allowed = false;
        App.aiConsent.refused(result);
        if (result.code === "dictation_limit") return reset(t("Daily dictation limit reached. Try again tomorrow."));
        if (response.status === 429) return reset(t("Too many recordings. Wait a moment and try again."));
        return reset(failed);
      }
      const text = typeof result.text === "string" ? result.text.trim() : "";
      if (!text) return reset(empty);
      insert(session, text);
    } catch {
      if (current(session)) reset(failed);
    }
  }

  function collect(session, chunk) {
    if (!current(session)) return;
    if (chunk === null) return void transcribe(session);
    session.chunks.push(chunk);
    let energy = 0;
    for (const value of chunk) energy += value * value;
    const rms = Math.sqrt(energy / (chunk.length || 1));
    if (rms > 0.001) session.audible = true;
    meter.style.setProperty("--level", String(Math.min(1, rms * 14)));
  }

  async function start() {
    if (active || mic.hidden || input.disabled || account?.uid !== window.auth?.currentUser?.uid) return;
    const session = {
      uid: account.uid, draft: input.value, start: input.selectionStart, end: input.selectionEnd,
      phase: "waiting", chunks: [], controller: new AbortController(),
    };
    try {
      active = session;
      const agreed = await App.aiConsent.ensure();
      if (!current(session)) return;
      if (!agreed) return reset();
      if (!account.allowed) {
        // Even when the microphone opened first run, agreeing to send
        // questions never authorizes audio or starts capture.
        const yes = await App.confirm({
          title: t("Dictate your question"),
          body: t("The microphone is only active while you dictate. You can stop or discard the recording at any time.")
            + "\n\n" + t("When you stop or reach 90 seconds, we send your recording through OpenRouter to OpenAI to turn it into text. Both providers may temporarily store the recording and text."),
          note: t("You can withdraw permission in Settings › Account."),
          confirmLabel: t("Start dictation"),
          link: { href: "/privacy#dictation", label: t("More in the privacy notice") },
        });
        if (!current(session)) return;
        if (!yes) return reset();
        const saved = await saveConsent(true);
        if (!current(session)) return;
        if (!saved) return reset();
      }
      if (!current(session)) return;
      render();
      cancel.focus({ preventScroll: true });
      const context = session.context = new AudioContext();
      session.rate = context.sampleRate;
      session.deadline = setTimeout(() => {
        if (current(session)) reset(t("Couldn’t start recording. Check your microphone and try again."));
      }, 30000);
      // WebKit can leave the context suspended until the page is capturing.
      const stream = await navigator.mediaDevices.getUserMedia({ audio: {
        channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true,
      } });
      if (!current(session)) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      session.stream = stream;
      await Promise.all([context.resume(), context.audioWorklet.addModule(mic.dataset.processor)]);
      if (!current(session)) return;
      clearTimeout(session.deadline);
      const node = session.node = new AudioWorkletNode(context, "dictation-capture", {
        channelCount: 1, channelCountMode: "explicit",
      });
      const interrupted = () => {
        if (active === session && session.phase === "recording") reset(t("Recording was interrupted. Try again."));
      };
      stream.getAudioTracks()[0].onended = interrupted;
      node.onprocessorerror = interrupted;
      context.onstatechange = () => { if (context.state === "interrupted") interrupted(); };
      node.port.onmessage = event => collect(session, event.data);
      context.createMediaStreamSource(stream).connect(node);
      node.connect(context.destination); // The processor writes no output.
      session.phase = "recording";
      session.started = performance.now();
      tick(session);
      session.clock = setInterval(() => tick(session), 250);
      render();
      stop.focus({ preventScroll: true });
    } catch (error) {
      if (current(session)) reset(error.name === "NotAllowedError"
        ? t("Allow microphone access in your browser or device settings to dictate.")
        : t("Couldn’t start recording. Check your microphone and try again."));
    }
  }

  mic.addEventListener("click", start);
  revoke.addEventListener("click", () => saveConsent(false));
  stop.addEventListener("click", finish);
  cancel.addEventListener("click", () => { reset(); mic.focus({ preventScroll: true }); });
  input.addEventListener("input", () => reset());
  document.addEventListener("keydown", event => {
    if (active && !bar.hidden && event.key === "Escape") {
      event.preventDefault();
      cancel.click();
    }
  });
  document.addEventListener("visibilitychange", () => { if (document.hidden) reset(); });
  for (const name of ["pagehide", "consensio:run-mode-change", "consensio:temporary-chat"]) {
    window.addEventListener(name, () => reset());
  }
  window.addEventListener("consensio:run-registry-change", event => {
    if (["created", "visible", "saved-view", "visible-cleared", "cleared", "conversation-selected"]
      .includes(event.detail?.type)) reset();
  });
  App.dictation = {
    setAccount, busy: () => Boolean(active),
  };
})();
