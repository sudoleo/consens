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
  const draft = document.getElementById("dictationDraft");
  const send = document.getElementById("sendButton");
  const status = document.getElementById("dictationStatus");
  const timer = document.getElementById("dictationTime");
  const meter = document.getElementById("dictationMeter");
  const revoke = document.getElementById("revokeDictation");
  const setting = document.getElementById("dictationSetting");
  const withdrawHint = document.getElementById("dictationWithdrawHint");
  const launchSetting = document.getElementById("dictationLaunchSetting");
  const launchSwitch = document.getElementById("dictationLaunchSwitch");
  const autoSetting = document.getElementById("dictationAutoSetting");
  const autoSwitch = document.getElementById("dictationAutoSwitch");
  const t = text => App.t ? App.t(text) : text;
  const supported = Boolean(window.isSecureContext && navigator.mediaDevices?.getUserMedia
    && window.AudioWorkletNode && window.AudioContext && window.OfflineAudioContext
    && (!window.consensNative || App.native?.can("microphone")));
  const canLaunch = supported && launchSwitch && App.native?.can("launch-dictation")
    && App.native.can("chat-controls") && App.native.can("navigation") && App.native.can("ready");
  const canDetect = supported && !!window.Worker && !!mic.dataset.detector;
  const nativeButtons = App.native?.can("chat-voice") && !!window.crypto?.randomUUID;
  let launching = Boolean(canLaunch);
  let account = null;
  let active = null;

  // An automatic capture must be unmistakable, including before the first
  // sound. Keep the same waveform and controls when started from UIKit.
  function presentRecorder(session) {
    const dialog = session.dialog = document.createElement("dialog");
    dialog.id = "launchDictationDialog";
    dialog.setAttribute("aria-label", t("Dictation"));
    dialog.append(bar);
    document.body.append(dialog);
    dialog.addEventListener("cancel", event => {
      event.preventDefault();
      if (active === session) reset();
    });
    dialog.showModal();
  }

  // The trace runs on with every frame of the screen. The sound comes in
  // portions, on a busy computer several at once: drawn as they come, the
  // trace would stand still and jump. One bar is one portion.
  const PORTION = 2048;
  function heard(session, rms) {
    session.levels.push(Math.tanh(Math.sqrt(Math.max(0, rms - .001) * 5)));
    if (session.reduced.matches || session.frame) return;
    let last = performance.now();
    const step = now => {
      session.frame = 0;
      if (active !== session || session.phase !== "recording") return;
      const behind = session.levels.length - session.at, bars = (now - last) / 1000 * session.rate / PORTION;
      last = now;
      // Where it ran dry, more is kept in hand from then on. The rest is a pace nobody sees change.
      if (behind <= bars) session.hand = Math.min(6, session.hand + 1);
      session.at = behind > 16 ? session.levels.length - session.hand : Math.min(session.levels.length, session.at + bars * Math.min(1.4, Math.max(.7, 1 + (behind - session.hand) * .08)));
      drawLevels(session);
      session.frame = requestAnimationFrame(step);
    };
    session.frame = requestAnimationFrame(step);
  }
  function drawLevels(session) {
    const ctx = meter.getContext("2d");
    if (!ctx) return;
    const { width, height } = meter, { levels, at, bars } = session;
    const step = width / bars, weight = session.dialog ? 11 : 6;
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = "#000";
    ctx.beginPath();
    // The newest grows out of the line while it comes in.
    for (let i = Math.ceil(at), left = bars + 1; left > 0; i -= 1, left -= 1) {
      const age = at - i + 1, h = weight + (height - weight) * (levels[i - 1] || 0) * Math.min(1, Math.max(0, age));
      const x = width - step * (age - .5) - weight / 2;
      if (ctx.roundRect) ctx.roundRect(x, (height - h) / 2, weight, h, weight / 2);
      else ctx.rect(x, (height - h) / 2, weight, h);
    }
    ctx.fill();
  }

  // With the group it is alone in: an empty one would leave a gap in the list.
  // Naming its class here would load the styles of the settings at the start.
  function showSetting(shown) {
    setting.hidden = setting.parentElement.hidden = !shown;
  }

  // What the first words would otherwise wait for lies in the browser's cache
  // by the time somebody presses. The microphone itself opens only then.
  let prepared = false;
  function prepare() {
    if (prepared) return;
    prepared = true;
    fetch(mic.dataset.processor, { priority: "low" }).then(answer => answer.arrayBuffer()).catch(() => { prepared = false; });
  }

  function render() {
    mic.hidden = !account?.enabled || !supported || Boolean(active);
    if (!mic.hidden) prepare();
    launchSetting.hidden = !canLaunch || !account?.enabled;
    autoSetting.hidden = !canDetect || !account?.enabled;
    showSetting(account?.allowed || !launchSetting.hidden || !autoSetting.hidden);
    revoke.hidden = withdrawHint.hidden = !account?.allowed;
    bar.hidden = !active;
    composer.classList.toggle("is-dictating", Boolean(active));
    input.readOnly = Boolean(active);
    App.nativeChat?.sync();
    if (!active) return;
    const recording = active.phase === "recording";
    const paused = active.phase === "paused";
    const retry = active.phase === "retry";
    timer.hidden = !recording;
    meter.hidden = !recording && !active.dialog;
    // Not yet to be spoken to: a line as faint as this is no recording.
    meter.style.opacity = active.phase === "waiting" ? ".25" : "";
    draft.hidden = !recording && !paused;
    stop.hidden = draft.hidden && !retry;
    stop.title = retry ? t("Try again") : paused ? t("Send recording") : t("Stop and send");
    stop.setAttribute("aria-label", stop.title);
    stop.querySelector("span").textContent = paused || retry ? stop.title : t("Stop & send");
    bar.dataset.phase = active.phase;
    bar.dataset.auto = active.detection || "";
    let message;
    if (retry) message = t("Transcription failed");
    else if (paused || active.phase === "finishing") message = t("Recording finished");
    else if (active.phase === "waiting") message = t("Waiting for microphone…");
    else if (!recording) message = t("Transcribing…");
    else if (active.manualStop) message = t("Stop manually");
    else if (active.detection === "pause") message = t("Sending soon…");
    else message = active.detector ? t("Listening…") : t("Recording");
    if (status.textContent !== message) status.textContent = message;
    if (active.dialog) active.dialog.dataset.phase = active.phase;
    if (nativeButtons && active.dialog && active.voice?.phase !== active.phase) {
      // A late second tap must never retry an upload or stop the next capture.
      active.voice = { key: crypto.randomUUID(), phase: active.phase };
    }
  }

  function setAccount(uid, enabled, allowed, aiAllowed) {
    if (account && uid !== account.uid) {
      interruptLaunch();
      forgetLaunch(account);
      forgetAuto(account);
    }
    if (uid !== account?.uid || !enabled || (account?.allowed && !allowed) || aiAllowed === false) reset();
    account = uid ? { uid, enabled: enabled === true, allowed: allowed === true } : null;
    if (account && (allowed === false || aiAllowed === false)) forgetAuto(account);
    autoSwitch.checked = canDetect && account?.enabled && allowed && aiAllowed && autoEnabled(account);
    autoSwitch.disabled = false;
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
    reset();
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
        showSetting(owner.allowed || !autoSetting.hidden);
      }
    } finally {
      if (account === owner) launching = false;
    }
  }

  function autoKey(owner) {
    return "consens.speechEnd." + owner.uid;
  }

  function autoEnabled(owner) {
    try { return localStorage.getItem(autoKey(owner)) === "yes"; }
    catch { return false; }
  }

  function forgetAuto(owner) {
    autoSwitch.checked = false;
    try { localStorage.removeItem(autoKey(owner)); } catch {}
  }

  async function changeAuto() {
    const owner = account;
    if (!canDetect || !owner?.enabled || owner.uid !== window.auth?.currentUser?.uid) return;
    if (!autoSwitch.checked) {
      forgetAuto(owner);
      App.haptic?.("selection");
      return;
    }
    autoSwitch.checked = false;
    autoSwitch.disabled = true;
    interruptLaunch();
    try {
      if (!await App.aiConsent.ensure() || owner !== account) return;
      if (!owner.allowed && !await allowAudio(owner)) return;
      if (owner !== account || !await App.confirm({
        title: t("Send after a pause?"),
        body: t("Your device detects when you pause. After about 1.6 seconds of silence, the recording goes through OpenRouter to OpenAI for transcription and the message goes to your chat. A thinking pause or another person’s voice can also trigger sending.")
          + "\n\n" + (canLaunch ? t("This also applies when you dictate on launch. Cancel with × or tap the pencil to edit first.")
            : t("Cancel with × or use the pencil to edit first.")),
        confirmLabel: t("Turn on"),
      })) return;
      if (owner !== account || !owner.allowed || owner.uid !== window.auth?.currentUser?.uid) return;
      localStorage.setItem(autoKey(owner), "yes");
      autoSwitch.checked = true;
      App.haptic?.("selection");
    } catch {
      if (owner === account) App.toast({ message: t("Your preference could not be saved. Try again."), tone: "error" });
    } finally {
      if (owner === account) autoSwitch.disabled = false;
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
      forgetAuto(owner);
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
    cancelAnimationFrame(session.frame);
    session.frame = 0;
    clearInterval(session.clock);
    stopDetection(session);
    if (session.track) session.track.onmute = session.track.onended = null;
    session.stream?.getTracks().forEach(track => track.stop());
    if (session.node) {
      session.node.onprocessorerror = session.node.port.onmessage = null;
      session.node.port.close();
      session.node.disconnect();
    }
    session.source?.disconnect();
    if (session.context) session.context.onstatechange = null;
    session.track = session.source = null;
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
    session.controller?.abort();
    release(session);
    session.chunks.length = 0;
    session.pcm = null;
    if (session.dialog) {
      session.dialog.close();
      mic.after(bar);
      session.dialog.remove();
    }
    meter.getContext("2d")?.clearRect(0, 0, meter.width, meter.height);
    render();
    if (message) App.toast({ message, tone: "error" });
  }

  function interrupted(session) {
    if (active === session) reset(t("Recording was interrupted. Try again."));
  }

  function live(track) {
    return track?.readyState === "live" && track.enabled && !track.muted;
  }

  // A project borrows the chat field. Its address can change without a new chat intent.
  const project = () => document.body.classList.contains("is-project-view") ? App.projectPage?.target?.() ?? false : null;

  function current(session) {
    if (active !== session) return false;
    if (session.project === false || (session.project !== null && session.project !== project())) { interrupted(session); return false; }
    if (session.uid === window.auth?.currentUser?.uid && session.uid === account?.uid
      && session.chatIntent === App.runRegistry?.intent() && !App.runRegistry?.opening()
      && input.value === session.draft && !input.disabled && !document.hidden) {
      // A stop or the detector's last message may beat the device event.
      // During the final flush we have already stopped the track ourselves.
      if (session.phase === "recording" && (!live(session.track) || session.context.state !== "running")) {
        interrupted(session);
        return false;
      }
      return true;
    }
    reset();
    return false;
  }

  function obscured() {
    return document.body.matches(".is-watch-view:not(.is-project-view.is-project-laid), .workspace-view-open:not(.workspace-view-docked), .file-viewer-covers, .side-chat-covers, .answer-reader-modal")
      || !!document.querySelector("dialog[open]:not(#launchDictationDialog, .is-docked), .sidebar.active, [data-sheet]:not([data-sheet=ghost])");
  }

  function tick(session) {
    if (!current(session)) return;
    if ((session.automatic || session.handsFree) && obscured()) return interrupted(session);
    const elapsed = Math.floor((performance.now() - session.started) / 1000);
    const left = Math.max(0, 90 - elapsed);
    const clock = seconds => Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
    // Counts up like every recorder, and only near its limit says what is left.
    const time = left > 15 ? clock(elapsed) : App.t("{time} left", { time: clock(left) });
    if (timer.textContent !== time) timer.textContent = time;
    if (!left) finish("limit");
  }

  function emptyMessage() {
    return !input.value && !window.pendingAttachments?.length && !App.attachments?.isImporting()
      && !App.quote?.has() && !window.isRunActive?.();
  }

  function stopDetection(session) {
    clearTimeout(session.loading);
    session.detector?.terminate();
    session.detector = null;
    session.detection = "";
  }

  function manualStop(session) {
    if (active !== session || session.manualStop || !["waiting", "recording"].includes(session.phase)) return;
    stopDetection(session);
    session.manualStop = true;
    render();
    // A native recorder is a top-layer dialog. A toast behind it is invisible.
    if (!session.dialog) App.toast({ message: t("Automatic sending is unavailable. Tap Stop and send when you finish."), tone: "error" });
  }

  function detectSpeech(session) {
    session.handsFree = autoSwitch.checked && autoEnabled(account);
    if (!canDetect || !session.handsFree || !emptyMessage()) return;
    session.samples = 0;
    const unavailable = () => manualStop(session);
    try {
      const worker = session.detector = new Worker(mic.dataset.detector, { type: "module" });
      session.loading = setTimeout(unavailable, 10000);
      worker.onmessageerror = unavailable;
      worker.onerror = event => {
        event.preventDefault();
        if (worker === session.detector) unavailable();
      };
      worker.onmessage = ({ data }) => {
        if (worker !== session.detector || !current(session)) return;
        if (data.phase === "failed") return unavailable();
        if (data.phase === "ready") { clearTimeout(session.loading); return; }
        // A slow model download can replay an old pause after the speaker
        // has continued. Only decisions about the live edge are actionable.
        if (session.phase !== "recording" || !Number.isInteger(data.samples) || data.samples > session.samples
            || session.samples - data.samples > session.rate / 10) return;
        if (!emptyMessage() || !autoSwitch.checked || !account.allowed) return unavailable();
        if (data.phase === "end") {
          if (!autoEnabled(account)) return unavailable();
          return finish("speech");
        }
        if (session.detection !== data.phase) {
          session.detection = data.phase;
          render();
        }
      };
    } catch { unavailable(); }
  }

  function finish(intent) {
    const session = active;
    if (!session || !["recording", "paused"].includes(session.phase) || !current(session)) return;
    session.intent = intent;
    if (session.phase === "paused") return void transcribe(session);
    session.phase = intent === "limit" && (session.automatic || session.handsFree) ? "finishing" : "sending";
    clearInterval(session.clock);
    stopDetection(session);
    if (intent !== "limit" && !session.voice) App.haptic?.("light");
    session.node.port.postMessage("finish");
    session.stream.getTracks().forEach(track => track.stop());
    render();
    cancel.focus({ preventScroll: true });
    session.deadline = setTimeout(() => {
      if (current(session)) reset(t("Recording was interrupted. Try again."));
    }, 2000);
  }

  async function encode(session) {
    let length = session.chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    // Keep the end of the last word. Only the detector's confirmed
    // trailing silence is expendable, never a manually stopped syllable.
    if (session.intent === "speech") length -= Math.floor(session.rate);
    if (length < session.rate / 4 || !session.audible) return null;
    const target = new OfflineAudioContext(1, Math.min(90 * 16000, Math.round(length * 16000 / session.rate)), 16000);
    const buffer = target.createBuffer(1, length, session.rate);
    let offset = 0;
    for (const chunk of session.chunks) {
      if (offset >= length) break;
      buffer.copyToChannel(chunk.subarray(0, length - offset), 0, offset);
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
    if (bytes.toBase64) return bytes.toBase64();
    let binary = "";
    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(binary);
  }

  function insert(session, text) {
    const submit = session.intent === "send" || (session.intent === "speech" && emptyMessage() && autoEnabled(account));
    const before = session.draft.slice(0, session.start);
    const after = session.draft.slice(session.end);
    if (/\S$/u.test(before) && !/[(\[{„“‘/]$/u.test(before) && !/^[.,?!:;)]/u.test(text)) text = " " + text;
    if (/^[^\s.,?!:;)\]}]/u.test(after)) text += " ";
    reset();
    App.dictated.insert(input, text, session.start, session.end);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    // The real button owns validation, consent, quota, steering and draft
    // recovery. A delayed transcript must never become a Stop command.
    if (submit && !send.disabled && !send.classList.contains("is-cancel-action")
        && (!window.isRunActive?.() || App.agentChat?.steering?.()) && !input.disabled
        && !document.hidden && !App.attachments?.isImporting() && !App.aiConsent.needed()
        && !obscured()
        && session.uid === window.auth?.currentUser?.uid) {
      send.click();
      return;
    }
    if (submit) App.toast({ message: t("Message not sent. Your text is in the input field."), tone: "error" });
    App.composer?.expand?.();
    if (!App.nativeChat?.focus()) input.focus({ preventScroll: true });
    if (!submit) App.haptic?.("success");
  }

  function offerRetry(session) {
    if (!current(session)) return;
    clearTimeout(session.deadline);
    if (!session.pcm || session.retried) return reset(t("Couldn’t transcribe your recording. Your draft is unchanged."));
    session.transcribing = false;
    session.phase = "retry";
    render();
    stop.focus({ preventScroll: true });
    // Keep at most one retry in memory. An automatic send never retries
    // by itself, even when the network comes back.
    session.deadline = setTimeout(() => {
      if (active === session) reset(t("Recording expired. Your draft is unchanged."));
    }, 60000);
  }

  function retry() {
    if (active?.phase !== "retry" || !current(active)) return;
    active.retried = true;
    void transcribe(active);
  }

  async function transcribe(session) {
    if (session.transcribing) return;
    session.transcribing = true;
    clearTimeout(session.deadline);
    release(session);
    session.phase = "sending";
    render();
    const failed = t("Couldn’t transcribe your recording. Your draft is unchanged.");
    const empty = t("No speech detected. Check your microphone and try again.");
    session.deadline = setTimeout(() => {
      if (!current(session)) return;
      session.controller.abort();
      offerRetry(session);
    }, 45000);
    const controller = session.controller = new AbortController();
    try {
      // Start authentication immediately. Keep the audio eligible for a
      // manual retry even if token refresh fails before encoding finishes.
      const credentials = window.auth.currentUser.getIdToken().catch(() => null);
      const pcm16 = session.pcm || await encode(session);
      if (controller.signal.aborted || !current(session)) return;
      if (!pcm16) return reset(empty);
      session.pcm = pcm16;
      const token = await credentials;
      if (controller.signal.aborted || !current(session)) return;
      if (!token) return offerRetry(session);
      if (!account?.allowed || App.aiConsent.needed() || obscured()) return reset(failed);
      if (session.intent === "speech" && (!autoEnabled(account) || !emptyMessage())) return reset();
      const response = await fetch("/api/my/dictation", {
        method: "POST",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify({ pcm16 }), signal: controller.signal,
      });
      if (controller.signal.aborted || !current(session)) return;
      if (response.status >= 500) return offerRetry(session);
      const result = await response.json();
      if (controller.signal.aborted || !current(session)) return;
      if (!response.ok) {
        if (result.code === "audio_consent_required") account.allowed = false;
        if (!account.allowed || result.code === "ai_consent_required") {
          forgetLaunch(account);
          forgetAuto(account);
        }
        App.aiConsent.refused(result);
        if (result.code === "dictation_limit") return reset(t("Daily dictation limit reached. Try again tomorrow."));
        if (response.status === 429) return reset(t("Too many recordings. Wait a moment and try again."));
        return reset(failed);
      }
      const text = typeof result.text === "string" ? result.text.trim() : "";
      if (!text) return reset(empty);
      insert(session, text);
    } catch {
      if (!controller.signal.aborted) offerRetry(session);
    }
  }

  // Some microphones give nothing but zeros while they warm up. A muted one
  // does so for good, and is told apart by the end of this time.
  const WARMS_UP = .7;
  // Only now is what somebody says kept, so only now does it look and feel like a recording.
  function begin(session, chunk) {
    session.warming = (session.warming || 0) + chunk.length / session.rate;
    if (session.warming < WARMS_UP && !chunk.some(value => value !== 0)) return;
    clearTimeout(session.deadline);
    session.phase = "recording";
    App.haptic?.("light");
    session.started = performance.now();
    session.clock = setInterval(() => tick(session), 250);
    tick(session);
    if (active !== session) return;
    render();
    stop.focus({ preventScroll: true });
  }

  function collect(session, chunk) {
    if (!current(session) || !session.node) return;
    // A worklet may reach its sample cap before the clock. Neither the
    // launch nor hands-free setting authorizes an upload on timeout.
    if (chunk === null && (session.automatic || session.handsFree) && (!session.intent || session.intent === "limit")) {
      clearTimeout(session.deadline);
      release(session);
      session.phase = "paused";
      render();
      stop.focus({ preventScroll: true });
      return;
    }
    if (chunk === null) return void transcribe(session);
    if (session.phase === "waiting") begin(session, chunk);
    if (session.detector) {
      session.samples += chunk.length;
      try { session.detector.postMessage({ chunk, rate: session.rate }); }
      catch { manualStop(session); }
    }
    session.chunks.push(chunk);
    let energy = 0;
    for (const value of chunk) energy += value * value;
    const rms = Math.sqrt(energy / (chunk.length || 1));
    if (rms > 0.001) session.audible = true;
    if (session.phase === "recording") heard(session, rms);
  }

  async function allowAudio(owner, session = null) {
    // Agreement to send questions never authorizes audio.
    const forLaunch = !session;
    const yes = await App.confirm({
      title: t("Dictate your question"),
      body: t("The microphone is only active while you dictate. You can stop or discard the recording at any time.")
        + "\n\n" + t("Your recording goes through OpenRouter to OpenAI for transcription. Both providers may temporarily store the recording and text. Stop and send submits the message to your chat. The pencil lets you edit first.")
        + "\n\n" + t("At 90 seconds, recordings started on launch wait for your confirmation. Manual dictation becomes a draft. With automatic sending enabled, the time limit always waits for you."),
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
      automatic, project: project(), chatIntent: App.runRegistry?.intent(),
      uid: account.uid, draft: input.value, start: input.selectionStart, end: input.selectionEnd,
      phase: "waiting", chunks: [],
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
      // First of all: a phone needs a moment to open it, and all else fits into that.
      const opening = navigator.mediaDevices.getUserMedia({ audio: {
        channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true,
      } });
      opening.then(stream => {
        if (active === session) session.stream = stream;
        else stream.getTracks().forEach(track => track.stop());
      }, () => {});
      if (automatic || (nativeButtons && document.documentElement.classList.contains("native-chat"))) presentRecorder(session);
      session.reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
      Object.assign(session, { levels: [], at: 0, hand: 1.5, bars: session.dialog ? 45 : 56, frame: 0 });
      meter.width = session.dialog ? 900 : 672;
      meter.height = session.dialog ? 270 : 88;
      drawLevels(session);
      render();
      cancel.focus({ preventScroll: true });
      const context = session.context = new AudioContext();
      session.rate = context.sampleRate;
      session.deadline = setTimeout(() => {
        if (current(session)) reset(t("Couldn’t start recording. Check your microphone and try again."));
      }, 30000);
      // Fetch the processor while WebKit opens the mic. A late permission
      // result still owns its stream, including after Cancel or a load error.
      detectSpeech(session);
      const interrupt = () => interrupted(session);
      const capture = opening.then(async stream => {
        if (!current(session)) return stream.getTracks().forEach(track => track.stop());
        session.stream = stream;
        const track = session.track = stream.getAudioTracks()[0];
        if (!live(track)) return interrupt();
        track.onmute = track.onended = interrupt;
        // A new context can be suspended until permission has been granted.
        await context.resume();
        if (!current(session)) return;
        context.onstatechange = () => {
          if (context.state !== "running") interrupt();
        };
        context.onstatechange();
      });
      await Promise.all([capture, context.audioWorklet.addModule(mic.dataset.processor)]);
      if (!current(session)) return;
      if (!live(session.track) || context.state !== "running") return interrupt();
      const node = session.node = new AudioWorkletNode(context, "dictation-capture", {
        channelCount: 1, channelCountMode: "explicit",
      });
      node.onprocessorerror = interrupt;
      node.port.onmessage = event => collect(session, event.data);
      session.source = context.createMediaStreamSource(session.stream);
      session.source.connect(node);
      node.connect(context.destination); // The processor writes no output.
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
  }
  mic.addEventListener("click", () => start());
  revoke.addEventListener("click", () => saveConsent(false));
  autoSwitch.addEventListener("change", changeAuto);
  stop.addEventListener("click", () => active?.phase === "retry" ? retry() : finish("send"));
  draft.addEventListener("click", () => finish("draft"));
  cancel.addEventListener("click", () => { reset(); mic.focus({ preventScroll: true }); });
  input.addEventListener("input", () => reset());
  document.addEventListener("keydown", event => {
    if (!event.defaultPrevented && active && !bar.hidden && event.key === "Escape") {
      event.preventDefault();
      cancel.click();
    }
  });
  window.addEventListener("pagehide", interruptLaunch);
  window.addEventListener("consensio:view-changed", () => {
    if (document.body.classList.contains("is-watch-view")) interruptLaunch();
  });
  document.addEventListener("visibilitychange", () => { if (document.hidden) interruptLaunch(); });
  for (const name of ["consensio:run-mode-change", "consensio:temporary-chat"]) {
    window.addEventListener(name, () => reset());
  }
  window.addEventListener("consensio:run-registry-change", event => {
    const { type, runId, visibleRunId } = event.detail || {};
    // Restoring another chat after a reload leaves the recorder in this one.
    if (type === "created" && runId !== visibleRunId) return;
    if (["opening", "created", "visible", "saved-view", "visible-cleared", "cleared", "conversation-selected"].includes(type)) reset();
  });
  App.dictation = {
    setAccount, interruptLaunch, busy: () => Boolean(active),
    voice: () => active?.voice ?? null,
    control({ action, key }) {
      if (!key || key !== active?.voice?.key || !current(active)) return false;
      if (action === "voiceCancel") reset();
      else if (action === "voiceRetry" && active.phase === "retry") retry();
      else if (action === "voiceDraft" && !draft.hidden) finish("draft");
      else if (action === "voiceSend" && !draft.hidden) finish("send");
      else return false;
      return true;
    },
  };
})();
