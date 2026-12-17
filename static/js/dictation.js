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
  const withdrawHint = document.getElementById("dictationWithdrawHint");
  const launchSetting = document.getElementById("dictationLaunchSetting");
  const launchSwitch = document.getElementById("dictationLaunchSwitch");
  const t = text => App.t ? App.t(text) : text;
  const supported = Boolean(window.isSecureContext && navigator.mediaDevices?.getUserMedia
    && window.AudioWorkletNode && window.AudioContext && window.OfflineAudioContext
    && (!window.consensNative || App.native?.can("microphone")));
  const canLaunch = supported && launchSwitch && App.native?.can("launch-dictation")
    && App.native.can("chat-controls") && App.native.can("navigation") && App.native.can("ready");
  let launching = Boolean(canLaunch);
  let account = null;
  let active = null;

  // An automatic capture must be unmistakable, including before the first
  // sound. The modal uses the same real Stop and Cancel as manual dictation.
  function presentRecorder(session) {
    const dialog = session.dialog = document.createElement("dialog");
    dialog.id = "launchDictationDialog";
    dialog.setAttribute("aria-label", t("Dictation"));
    const wave = session.wave = document.createElement("canvas");
    wave.width = 900;
    wave.height = 270;
    wave.setAttribute("aria-hidden", "true");
    const label = session.label = document.createElement("span");
    label.setAttribute("aria-hidden", "true");
    session.levels = new Float32Array(45);
    session.reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    stop.append(label);
    bar.append(wave);
    dialog.append(bar);
    document.body.append(dialog);
    dialog.addEventListener("cancel", event => {
      event.preventDefault();
      if (active === session) reset();
    });
    dialog.showModal();
  }

  function drawLevel(session, rms) {
    if (session.reduced.matches && session.drawn) return;
    const ctx = session.wave.getContext("2d");
    if (!ctx) return;
    const levels = session.levels;
    levels.copyWithin(0, 1);
    levels[levels.length - 1] = Math.min(1, Math.sqrt(Math.max(0, rms - .001) * 8));
    ctx.clearRect(0, 0, 900, 270);
    ctx.fillStyle = "#000";
    ctx.beginPath();
    for (let i = 0; i < levels.length; i++) {
      const height = 11 + 252 * levels[i];
      ctx.roundRect(20 * i + 4.5, (270 - height) / 2, 11, height, 5.5);
    }
    ctx.fill();
    session.drawn = true;
  }

  function render() {
    mic.hidden = !account?.enabled || !supported || Boolean(active);
    launchSetting.hidden = !canLaunch || !account?.enabled;
    setting.hidden = !account?.allowed && launchSetting.hidden;
    revoke.hidden = withdrawHint.hidden = !account?.allowed;
    bar.hidden = !active;
    composer.classList.toggle("is-dictating", Boolean(active));
    input.readOnly = Boolean(active);
    if (!active) return;
    const recording = active.phase === "recording";
    const paused = active.phase === "paused";
    meter.hidden = timer.hidden = !recording;
    stop.hidden = !recording && !paused;
    stop.title = paused ? t("Transcribe recording") : t("Stop and transcribe");
    stop.setAttribute("aria-label", stop.title);
    status.textContent = paused || active.phase === "finishing" ? t("Recording finished") : recording ? t("Recording") : active.phase === "waiting"
      ? t("Waiting for microphone…") : t("Transcribing…");
    if (active.dialog) {
      active.dialog.dataset.phase = active.phase;
      active.label.textContent = paused ? t("Transcribe") : t("Stop");
    }
  }

  function setAccount(uid, enabled, allowed, aiAllowed) {
    if (account && uid !== account.uid) {
      interruptLaunch();
      forgetLaunch(account);
    }
    if (uid !== account?.uid || !enabled || (account?.allowed && !allowed) || (active?.automatic && !aiAllowed)) reset();
    account = uid ? { uid, enabled: enabled === true, allowed: allowed === true } : null;
    launchSwitch.checked = false;
    launchSwitch.disabled = true;
    render();
    if (!canLaunch) return;
    if (!account) return interruptLaunch();
    if (allowed === false || aiAllowed === false) forgetLaunch(account);
    if (account.enabled) void configureLaunch(account, aiAllowed === true);
  }

  function interruptLaunch() {
    launching = false;
    if (active?.automatic) reset();
  }

  function forgetLaunch(owner) {
    if (!canLaunch || !owner) return;
    launchSwitch.checked = false;
    App.native.launchDictation("disable", owner.uid).catch(() => {});
  }

  function emptyStart(owner) {
    return launching && owner === account && owner.uid === window.auth?.currentUser?.uid
      && owner.allowed && !App.aiConsent.needed() && !document.hidden && !active
      && !input.value && !input.disabled && !input.readOnly && document.activeElement !== input
      && !window.pendingAttachments?.length && !App.attachments?.isImporting() && !App.quote?.has()
      && !document.body.matches(".temporary-chat, .project-armed, .keyboard-open")
      && document.documentElement.classList.contains("native-chat")
      && App.nativeNavigation?.chatInFront() && App.composer.isStartScreen();
  }

  // A fresh server status and a visible blank chat must both arrive before
  // the user touches the app. A token refresh or a page reload is no launch.
  async function configureLaunch(owner, agreed) {
    try {
      const enabled = await App.native.launchDictation("status", owner.uid);
      if (account !== owner) return;
      launchSwitch.checked = enabled && owner.allowed && agreed;
      launchSwitch.disabled = false;
      if (!launching || !launchSwitch.checked || !await App.nativePresented) return;
      await App.nativeChat?.ready;
      if (emptyStart(owner) && await App.native.launchDictation("begin", owner.uid) && emptyStart(owner)) {
        void start(true);
      }
    } catch {
      // An older or unavailable host always leaves manual dictation usable.
      if (account === owner && launchSwitch.disabled) {
        launchSetting.hidden = true;
        setting.hidden = !owner.allowed;
      }
    } finally {
      if (account === owner) launching = false;
    }
  }

  async function changeLaunch() {
    const owner = account;
    if (!canLaunch || !owner?.enabled || owner.uid !== window.auth?.currentUser?.uid) return;
    const enable = launchSwitch.checked;
    launchSwitch.disabled = true;
    launchSwitch.checked = !enable;
    interruptLaunch();
    try {
      if (enable) {
        if (!await App.aiConsent.ensure() || owner !== account) return;
        if (!owner.allowed && !await allowAudio(owner)) return;
      }
      if (owner !== account || owner.uid !== window.auth?.currentUser?.uid) return;
      const saved = await App.native.launchDictation(enable ? "enable" : "disable", owner.uid);
      if (owner !== account) return;
      if (saved) {
        launchSwitch.checked = enable;
        App.haptic?.("selection");
      }
    } catch (error) {
      if (owner === account) App.toast({ message: error.code === "forbidden"
        ? t("Allow microphone access in Settings on this iPhone to dictate on launch.")
        : t("Your preference could not be saved. Try again."), tone: "error" });
    } finally {
      if (owner === account) launchSwitch.disabled = false;
    }
  }

  async function saveConsent(allowed) {
    const owner = account;
    const user = window.auth?.currentUser;
    if (!owner || owner.uid !== user?.uid) return false;
    if (!allowed) {
      reset();
      forgetLaunch(owner);
    }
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
    if (session.dialog) {
      session.dialog.close();
      session.wave.remove();
      session.label.remove();
      mic.after(bar);
      session.dialog.remove();
    }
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
    const time = Math.floor(left / 60) + ":" + String(left % 60).padStart(2, "0");
    if (timer.textContent !== time) timer.textContent = time;
    if (!left) finish(true);
  }

  function finish(limit = false) {
    const session = active;
    if (session?.phase === "paused" && !limit && current(session)) return void transcribe(session);
    if (session?.phase !== "recording") return;
    session.requested = !limit;
    session.phase = limit && session.automatic ? "finishing" : "sending";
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
    if (!App.nativeChat?.focus()) input.focus({ preventScroll: true });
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
        if (!account.allowed || result.code === "ai_consent_required") forgetLaunch(account);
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
    // The automatic recorder never uploads on a timer. The worklet can
    // still flush its last samples after the microphone has stopped.
    if (chunk === null && session.automatic && !session.requested) {
      clearTimeout(session.deadline);
      release(session);
      session.phase = "paused";
      render();
      stop.focus({ preventScroll: true });
      return;
    }
    if (chunk === null) return void transcribe(session);
    session.chunks.push(chunk);
    let energy = 0;
    for (const value of chunk) energy += value * value;
    const rms = Math.sqrt(energy / (chunk.length || 1));
    if (rms > 0.001) session.audible = true;
    if (session.wave) drawLevel(session, rms);
    else meter.style.setProperty("--level", String(Math.min(1, rms * 14)));
  }

  async function allowAudio(owner, session = null) {
    // Agreement to send questions never authorizes audio.
    const forLaunch = !session;
    const yes = await App.confirm({
      title: t("Dictate your question"),
      body: t("The microphone is only active while you dictate. You can stop or discard the recording at any time.")
        + "\n\n" + (forLaunch
          ? t("Tap Stop to send your recording through OpenRouter to OpenAI for transcription. Both providers may temporarily store the recording and text.")
            + "\n\n" + t("At 90 seconds, recordings started on launch wait for your confirmation. Manually started recordings are transcribed automatically.")
          : t("When you stop or reach 90 seconds, we send your recording through OpenRouter to OpenAI to turn it into text. Both providers may temporarily store the recording and text.")),
      note: t("You can withdraw permission in Settings › Account."),
      confirmLabel: forLaunch ? t("Allow dictation") : t("Start dictation"),
      link: { href: "/privacy#dictation", label: t("More in the privacy notice") },
    });
    if (!yes || owner !== account || (session && !current(session))) return false;
    return saveConsent(true);
  }

  async function start(automatic = false) {
    if (active || mic.hidden || input.disabled || account?.uid !== window.auth?.currentUser?.uid) return;
    const session = {
      automatic,
      uid: account.uid, draft: input.value, start: input.selectionStart, end: input.selectionEnd,
      phase: "waiting", chunks: [], controller: new AbortController(),
    };
    try {
      active = session;
      if (!automatic) {
        const agreed = await App.aiConsent.ensure();
        if (!current(session)) return;
        if (!agreed) return reset();
        if (!account.allowed) {
          const saved = await allowAudio(account, session);
          if (!current(session)) return;
          if (!saved) return reset();
        }
      }
      if (!current(session)) return;
      if (automatic) presentRecorder(session);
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
      if (automatic) App.haptic?.("light");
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

  if (canLaunch) {
    launchSwitch.addEventListener("change", changeLaunch);
    for (const name of ["pointerdown", "keydown", "input"]) {
      document.addEventListener(name, () => { launching = false; }, { capture: true, once: true });
    }
    window.addEventListener("pagehide", interruptLaunch);
    document.addEventListener("visibilitychange", () => { if (document.hidden) interruptLaunch(); });
  }
  mic.addEventListener("click", () => start());
  revoke.addEventListener("click", () => saveConsent(false));
  stop.addEventListener("click", () => finish());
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
    setAccount, interruptLaunch, busy: () => Boolean(active),
  };
})();
