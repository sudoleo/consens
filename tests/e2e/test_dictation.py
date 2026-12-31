"""Real worklet and resampling, with a generated tone in place of a microphone."""
import base64
import struct

import pytest
from playwright.sync_api import expect

from tests.e2e.test_phase4_frontend import _json, _real_firebase_page, phase4_server  # noqa: F401


# The countdown measures wall time, not how much sound reached the worklet.
# A late device can still be silent when the first second has elapsed.
CAPTURE = """
window.AudioWorkletNode = class extends AudioWorkletNode {
    constructor(context, name, options) {
        super(context, name, options);
        if (name !== "dictation-capture") return;
        window.captureNode = this;
        this.audibleSamples = 0;
        this.port.addEventListener("message", ({data}) => {
            if (data?.some(value => Math.abs(value) > .01)) this.audibleSamples += data.length;
        });
    }
};
"""


def wait_for_sound(page):
    page.wait_for_function("""() => window.captureNode && captureNode.audibleSamples >= captureNode.context.sampleRate / 4
        && dictationTime.textContent > '0:00'""", timeout=6000)


TONE = CAPTURE + """window.microphoneStarts = 0;
navigator.mediaDevices.getUserMedia = async () => {
    window.microphoneStarts++;
    const source = window.toneSource = new AudioContext();
    const tone = source.createOscillator();
    const destination = source.createMediaStreamDestination();
    tone.connect(destination);
    tone.start();
    await source.resume();
    window.track = destination.stream.getAudioTracks()[0];
    return destination.stream;
};"""


@pytest.mark.parametrize("width,first", [(320, True), (1280, False)])
def test_dictation_edits_only_the_selection_and_can_be_cancelled(browser, phase4_server, width, first):
    recordings, consents = [], []

    def routes(page):
        def transcribe(route):
            recordings.append(base64.b64decode(route.request.post_data_json["pcm16"]))
            _json(route, {"text": "neuer Text"})

        def consent(route):
            consents.append(route.request.post_data_json)
            _json(route, {"audio_consent": True})

        page.route("**/user_status", lambda route: _json(route, {
            "dictation": True, "audio_consent": False, "ai_consent": not first, "agent_access": True,
        }))
        page.route("**/api/my/ai-consent", lambda route: _json(route, {"ai_consent": True}))
        page.route("**/api/my/dictation-consent", consent)
        page.route("**/api/my/dictation", transcribe)

    context, page = _real_firebase_page(browser, phase4_server, init_script=TONE, before_goto=routes)
    try:
        page.set_viewport_size({"width": width, "height": 780})
        field = page.locator("#questionInput")
        field.fill("Vorher alt danach")
        field.evaluate("el => el.setSelectionRange(7, 10)")
        mic = page.locator("#dictate")
        mic.click()
        if first:
            page.locator("#firstRunDialog .first-run-next").click()
            expect(page.locator("#firstRunAudioConsent")).to_have_count(0)
            page.locator("#firstRunDialog").get_by_role("button", name="Agree and start").click()
        dialog = page.locator("#appConfirmDialog")
        expect(dialog).to_be_visible()
        expect(dialog.locator("#appConfirmTitle")).to_have_text("Dictate your question")
        expect(dialog.locator("#appConfirmBody")).to_contain_text("only active while you dictate")
        expect(dialog.locator("#appConfirmBody")).to_contain_text("OpenRouter to OpenAI")
        expect(dialog.locator("#appConfirmLink a")).to_have_attribute("href", "/privacy#dictation")
        if width <= 640:
            link = dialog.locator("#appConfirmLink a").bounding_box()
            note = dialog.locator("#appConfirmNote").bounding_box()
            assert link["height"] >= 44 and link["y"] >= note["y"] + note["height"] - 1
            expect(dialog.locator(".confirm-modal-content")).to_have_css("border-bottom-left-radius", "0px")
        else:
            expect(dialog.locator(".confirm-modal-content")).to_have_css("border-radius", "24px")
        assert not consents and not recordings and page.evaluate("window.microphoneStarts") == 0
        dialog.get_by_role("button", name="Start dictation").click()
        stop = page.locator("#dictationStop")
        expect(stop).to_be_visible()
        assert consents == [{"allowed": True, "version": "openai-v1"}]
        assert not recordings
        expect(page.locator("#sendButton")).not_to_be_visible()
        assert stop.bounding_box()["x"] + stop.bounding_box()["width"] <= width
        wait_for_sound(page)
        page.locator("#dictationDraft").click()
        expect(field).to_have_value("Vorher neuer Text danach")
        assert page.evaluate("track.readyState") == "ended"
        assert len(recordings) == 1
        assert 8000 <= len(recordings[0]) <= 160000
        assert max(sample for sample, in struct.iter_unpack("<h", recordings[0])) > 500
        mic.click()
        expect(stop).to_be_visible()
        page.locator("#dictationCancel").click()
        expect(mic).to_be_visible()
        assert page.evaluate("track.readyState") == "ended"
        assert len(recordings) == len(consents) == 1
        assert page.evaluate("window.microphoneStarts") == 2
        expect(field).to_have_value("Vorher neuer Text danach")
    finally:
        context.close()


def test_only_the_microphone_offers_dictation_and_cancel_leaves_the_draft(browser, phase4_server):
    from test_agent_chat_frontend import CATALOG

    calls = []

    def routes(page):
        page.route("**/agent/models", lambda route: _json(route, CATALOG))
        page.route("**/user_status", lambda r: _json(r, {
            "dictation": True, "audio_consent": False, "ai_consent": False, "agent_access": True,
        }))
        page.route("**/api/my/ai-consent", lambda r: _json(r, {"ai_consent": True}))
        page.route("**/api/my/dictation*", lambda r: calls.append(r.request.url) or _json(r, {}))

    context, page = _real_firebase_page(browser, phase4_server, init_script=TONE, before_goto=routes)
    try:
        page.set_viewport_size({"width": 390, "height": 844})
        field = page.locator("#questionInput")
        field.fill("Keep this")
        page.click("#sendButton")
        first = page.locator("#firstRunDialog")
        first.get_by_role("button", name="Next").click()
        expect(first.locator("#firstRunAudio")).to_have_count(0)
        expect(first).not_to_contain_text("dictation")
        first.locator('.first-run-content:not([data-sheet="ghost"]) .close-button').click()
        expect(field).to_have_value("Keep this")
        page.locator("#dictate").click()
        first.get_by_role("button", name="Next").click()
        first.get_by_role("button", name="Agree and start").click()
        dialog = page.locator("#appConfirmDialog")
        dialog.locator(".confirm-cancel").click()
        expect(dialog).to_be_hidden()
        expect(field).to_have_value("Keep this")
        expect(field).to_be_editable()
        page.locator("#dictate").click()
        expect(dialog).to_be_visible()
        page.keyboard.press("Escape")
        expect(dialog).to_be_hidden()
        expect(field).to_have_value("Keep this")
        assert not calls and page.evaluate("window.microphoneStarts") == 0
    finally:
        context.close()


@pytest.fixture(scope="module")
def dictation_phone(browser):
    # A muted oscillator needs a playback gesture. A synthetic capture
    # device gives the worklet the same activation as the iPhone's mic.
    phone = browser.browser_type.launch(args=["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"])
    yield phone
    phone.close()


def launch_page(browser, server, *, enabled=False, path="/app", audio=True, ai=True, delayed=False,
                native_voice=False):
    from test_agent_chat_frontend import CATALOG
    from test_ios_navigation import host

    uploads, consents = [], []
    bridge = host(native_chat=True) + CAPTURE + """
        window.microphoneStarts = 0;
        const capture = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
        navigator.mediaDevices.getUserMedia = async constraints => {
            window.microphoneStarts++;
            const stream = await capture(constraints);
            window.track = stream.getAudioTracks()[0];
            return stream;
        };
        const realHost = webkit.messageHandlers.consens.postMessage;
        window.launchRequests = [];
        webkit.messageHandlers.consens.postMessage = async message => {
            if (message.type !== "launch-dictation") return realHost(message);
            const { action, account } = message.payload;
            launchRequests.push(message.payload);
            if (action === "disable") sessionStorage.setItem("opt-in", "no");
            if (action === "enable") sessionStorage.setItem("opt-in", "yes");
            if (action === "begin" && window.delayGrant)
                await new Promise(resolve => { window.releaseGrant = resolve; });
            return {ok: true, completed: action === "disable" ||
                (sessionStorage.getItem("opt-in") || window.launchDefault) === "yes"};
        };
    """ + f"window.launchDefault = '{'yes' if enabled else 'no'}'; window.delayGrant = {str(delayed).lower()};"
    if not native_voice:
        bridge += "consensNative.capabilities = consensNative.capabilities.filter(c => c !== 'chat-voice');"

    def routes(page):
        page.set_viewport_size({"width": 390, "height": 844})
        page.route("**/agent/models", lambda r: _json(r, CATALOG))
        page.route("**/user_status", lambda r: _json(r, {
            "dictation": True, "audio_consent": audio, "ai_consent": ai, "agent_access": True,
            "tier": "pro", "is_pro": True,
        }))
        page.route("**/api/my/dictation", lambda r: uploads.append(r.request.post_data_json) or _json(r, {"text": "My words"}))
        page.route("**/api/my/dictation-consent", lambda r: consents.append(r.request.post_data_json) or _json(r, {}))

    context, page = _real_firebase_page(browser, server, path=path, init_script=bridge, has_touch=True, before_goto=routes)
    return context, page, uploads, consents


def open_dictation_settings(page):
    from test_ios_navigation import tap, state

    state(page, "chat")
    tap(page, "profile")
    page.locator("#settingsAccountRow").tap()
    page.locator('[data-settings-open-page="dictationSetting"]').tap()
    return page.locator("#dictationLaunchSwitch")


def record_messages(page):
    from test_agent_audit_frontend import finished_events, CHAT
    from test_agent_chat_frontend import _agent_frames

    sent = []

    def answer(route):
        sent.append(route.request.post_data_json["question"])
        route.fulfill(content_type="text/event-stream", body=_agent_frames(finished_events()))

    page.route("**/chats", lambda route: _json(route, {"chat": {"id": CHAT, "execution_mode": "agent"}}))
    page.route("**/agent", answer)
    return sent


@pytest.mark.parametrize("language,width", [("en", 1280), ("de", 320)])
def test_stop_sends_the_selected_edit_in_the_current_chat(browser, phase4_server, language, width):
    from test_agent_chat_frontend import CATALOG

    def routes(page):
        page.set_viewport_size({"width": width, "height": 790})
        page.context.add_cookies([{"name": "consens_lang", "value": language, "url": phase4_server}])
        page.route("**/agent/models", lambda r: _json(r, CATALOG))
        page.route("**/user_status", lambda r: _json(r, {
            "dictation": True, "audio_consent": True, "ai_consent": True, "agent_access": True,
            "tier": "pro", "is_pro": True,
        }))
        page.route("**/api/my/dictation", lambda r: _json(r, {"text": "My words"}))

    context, page = _real_firebase_page(browser, phase4_server, init_script=TONE, before_goto=routes)
    try:
        sent = record_messages(page)
        field = page.locator("#questionInput")
        field.fill("Start old end")
        field.evaluate("el => el.setSelectionRange(6, 9)")
        page.locator("#dictate").click()
        stop = page.locator("#dictationStop")
        expect(stop).to_have_accessible_name("Stop and send" if language == "en" else "Stoppen und senden")
        expect(stop).to_be_visible()
        wait_for_sound(page)
        assert stop.bounding_box()["x"] + stop.bounding_box()["width"] <= width
        assert not page.evaluate("App.letterClouds?.state().running")
        with page.expect_response("**/agent", timeout=6000) as answered:
            stop.click()
        assert answered.value.request.post_data_json["dictated"] is True
        expect(field).to_have_value("")
        assert page.evaluate("track.readyState") == "ended"
        assert sent == ["Start My words end"]
    finally:
        context.close()


@pytest.mark.parametrize("panel", ["file-viewer", "workspace-view", "answer-reader"])
def test_a_docked_panel_leaves_dictation_in_the_chat(browser, phase4_server, panel):
    uploads = []

    def routes(page):
        page.set_viewport_size({"width": 1440, "height": 900})
        page.route("**/user_status", lambda r: _json(r, {
            "dictation": True, "audio_consent": True, "ai_consent": True, "agent_access": True,
        }))
        page.route("**/api/my/dictation", lambda r: uploads.append(r.request.url) or _json(r, {"text": "My words"}))

    context, page = _real_firebase_page(browser, phase4_server, init_script=TONE, before_goto=routes)
    try:
        page.evaluate("""panel => {
            document.body.classList.add(panel + '-open', panel + '-docked');
            if (panel === 'answer-reader') {
                const dialog = document.createElement('dialog');
                dialog.className = 'answer-reader-dialog is-docked';
                document.body.append(dialog);
                dialog.show();
            }
        }""", panel)
        page.locator("#dictate").click()
        wait_for_sound(page)
        page.locator("#dictationDraft").click()
        expect(page.locator("#questionInput")).to_have_value("My words")
        assert len(uploads) == 1 and page.evaluate("track.readyState") == "ended"
    finally:
        context.close()


@pytest.mark.parametrize("action", ["search", "usage", "background-run"])
def test_what_ends_a_desktop_recording(browser, phase4_server, action):
    uploads = []

    def routes(page):
        page.set_viewport_size({"width": 1440, "height": 900})
        page.route("**/user_status", lambda r: _json(r, {
            "dictation": True, "audio_consent": True, "ai_consent": True, "agent_access": True,
            "tier": "pro", "is_pro": True,
        }))
        page.route("**/api/my/usage", lambda r: _json(r, {}))
        page.route("**/api/my/dictation", lambda r: uploads.append(r.request.url) or _json(r, {"text": "My words"}))

    context, page = _real_firebase_page(browser, phase4_server, init_script=TONE, before_goto=routes)
    try:
        page.locator("#dictate").click()
        wait_for_sound(page)
        if action == "search":
            page.locator("#bookmarkSearchTrigger").click()
            # fill() would focus the field before the opening animation frame,
            # whose pending focus could then take the second Escape as well.
            expect(page.locator("#chatSearch")).to_be_focused()
            page.locator("#chatSearch").fill("Weekend")
            page.keyboard.press("Escape")
            expect(page.locator("#chatSearch")).to_have_value("")
            assert page.evaluate("App.dictation.busy() && track.readyState === 'live'")
            page.keyboard.press("Escape")
        elif action == "background-run":
            run_id = page.evaluate("""() => App.runRegistry.create({ question: 'Restored', background: true,
                mode: 'Agent', bookmarkId: 'earlier', config: { executionMode: 'agent' } }).runId""")
            assert page.evaluate("App.dictation.busy() && track.readyState === 'live'")
            page.evaluate("id => App.runRegistry.show(id)", run_id)
        else:
            page.evaluate("App.watch.openUsage()")
            page.wait_for_function("() => document.body.classList.contains('is-watch-view')")
        assert page.evaluate("!App.dictation.busy() && track.readyState === 'ended'")
        assert not uploads
    finally:
        context.close()


def test_the_processor_is_there_before_the_press_and_only_sound_is_a_recording(browser, phase4_server):
    # A microphone that is open at once and gives zeros for a while, as those of phones do.
    warms_up = TONE.replace("tone.connect(destination);", """const volume = new GainNode(source, { gain: 0 });
    tone.connect(volume).connect(destination);
    volume.gain.setValueAtTime(0, 0);
    volume.gain.setValueAtTime(1, source.currentTime + .4);""")
    seen = """
    window.phases = [];
    document.addEventListener("DOMContentLoaded", () => new MutationObserver(() => {
        const phase = document.querySelector(".dictation-bar").dataset.phase;
        if (phases.at(-1)?.phase !== phase) phases.push({ phase, time: performance.now(), sound: window.captureNode?.audibleSamples || 0, faint: dictationMeter.style.opacity });
    }).observe(document.querySelector(".dictation-bar"), { attributes: true }));
    """
    loaded = []

    def routes(page):
        page.on("request", lambda request: loaded.append(request.url) if "/audio/dictation" in request.url else None)
        page.route("**/user_status", lambda r: _json(r, {"dictation": True, "audio_consent": True, "ai_consent": True, "agent_access": True}))

    context, page = _real_firebase_page(browser, phase4_server, init_script=warms_up + seen, before_goto=routes)
    try:
        expect(page.locator("#dictate")).to_be_visible()
        page.wait_for_function("() => performance.getEntriesByType('resource').some(one => one.name.includes('/audio/dictation'))")
        assert loaded and page.evaluate("window.microphoneStarts") == 0
        page.evaluate("() => { App.haptic = kind => { window.felt = [...(window.felt || []), kind]; }; }")
        page.locator("#dictate").click()
        expect(page.locator("#dictationStop")).to_be_visible()
        waiting, recording = page.evaluate("phases")
        assert (waiting["phase"], waiting["faint"], recording["phase"], recording["faint"]) == ("waiting", "0.25", "recording", "")
        assert recording["time"] - waiting["time"] > 250
        assert page.evaluate("window.felt") == ["light"]
        page.locator("#dictationCancel").click()
        assert page.evaluate("track.readyState") == "ended"
    finally:
        context.close()


def test_the_trace_of_the_sound_glides_also_when_the_sound_comes_in_bunches(browser, phase4_server):
    # Four portions at once, as on a busy computer. The page still sees each of them.
    bunched = """
    const hears = Object.getOwnPropertyDescriptor(MessagePort.prototype, "onmessage");
    Object.defineProperty(MessagePort.prototype, "onmessage", { ...hears, set(listener) {
        const held = [];
        hears.set.call(this, listener && !(this instanceof Worker) ? event => {
            if (!(event.data instanceof Float32Array)) return listener(event);
            held.push(event);
            if (held.length === 4) held.splice(0).forEach(listener);
        } : listener);
    } });
    window.traces = [];
    const clear = CanvasRenderingContext2D.prototype.clearRect, bar = CanvasRenderingContext2D.prototype.roundRect;
    CanvasRenderingContext2D.prototype.clearRect = function(...at) { if (this.canvas.id === "dictationMeter") traces.push({ time: performance.now(), x: null }); return clear.apply(this, at); };
    CanvasRenderingContext2D.prototype.roundRect = function(x, ...at) { if (this.canvas.id === "dictationMeter") traces.at(-1).x ??= x; return bar.call(this, x, ...at); };
    """
    def routes(page):
        page.route("**/user_status", lambda r: _json(r, {"dictation": True, "audio_consent": True, "ai_consent": True, "agent_access": True}))

    context, page = _real_firebase_page(browser, phase4_server, init_script=TONE + bunched, before_goto=routes)
    try:
        page.locator("#dictate").click()
        wait_for_sound(page)
        # By then it knows how much it has to keep in hand.
        page.wait_for_timeout(1200)
        page.evaluate("() => { traces.length = 0; }")
        page.wait_for_function("() => traces.length && traces.at(-1).time - traces[0].time > 1500", timeout=8000)
        # How far the bars go to the left from one frame to the next, a bar being 12 wide.
        ways = page.evaluate("() => traces.slice(1).map((now, i) => (((traces[i].x - now.x) % 12) + 12) % 12)")
        times = page.evaluate("() => traces.slice(1).map((now, i) => now.time - traces[i].time)")
        speeds = sorted(way / time for way, time in zip(ways, times, strict=True) if 4 < time < 40)
        assert len(speeds) > 30, times
        # 12 for each 2048 samples of 48 kHz (or 44.1) are 0.26 to 0.28 a millisecond.
        assert speeds[len(speeds) // 10] > 0.1 and speeds[-len(speeds) // 10] < 0.6, speeds
        page.locator("#dictationCancel").click()
        count = page.evaluate("() => traces.length")
        page.wait_for_timeout(200)
        assert page.evaluate("() => traces.length") <= count + 1
    finally:
        context.close()


def test_desktop_tone_does_not_send_and_muting_releases_capture(browser, phase4_server):
    uploads = []

    def routes(page):
        page.route("**/user_status", lambda r: _json(r, {
            "dictation": True, "audio_consent": True, "ai_consent": True, "agent_access": True,
            "tier": "pro", "is_pro": True,
        }))
        page.route("**/api/my/dictation", lambda r: uploads.append(r.request.url) or _json(r, {"text": "My words"}))

    script = TONE + "localStorage.setItem('consens.speechEnd.account-a', 'yes');"
    context, page = _real_firebase_page(browser, phase4_server, init_script=script, before_goto=routes)
    try:
        sent = record_messages(page)
        expect(page.locator("#dictationAutoSwitch")).to_be_checked()
        page.locator("#dictate").click()
        bar = page.locator(".dictation-bar")
        # Exercise the shipped network, including its loaded weights. A
        # pure tone followed by real silence never arms the send action.
        expect(bar).to_have_attribute("data-auto", "waiting", timeout=10000)
        page.evaluate("toneSource.suspend()")
        page.wait_for_function("() => dictationTime.textContent >= '0:04'")
        expect(bar).to_have_attribute("data-auto", "waiting")
        page.evaluate("track.dispatchEvent(new Event('mute'))")
        expect(bar).to_be_hidden()
        assert page.evaluate("track.readyState") == "ended"
        assert not uploads and not sent
    finally:
        context.close()


@pytest.mark.parametrize("reason", ["muted", "disabled", "silence", "suspended", "background", "mute-in-speech"])
def test_failed_capture_never_sends_or_replaces_the_draft(browser, phase4_server, reason):
    uploads = []

    def routes(page):
        page.route("**/user_status", lambda r: _json(r, {
            "dictation": True, "audio_consent": True, "ai_consent": True, "agent_access": True,
        }))
        page.route("**/api/my/dictation", lambda r: uploads.append(r.request.url) or _json(r, {"text": "My words"}))
        if reason == "mute-in-speech":
            page.route("**/vendor/silvero-vad-js/*/src/silero_vad.js*", lambda r: r.fulfill(
                content_type="text/javascript", body="export class SileroVADJS { process() { return .98; } }"))

    script = TONE + """
        const tone = navigator.mediaDevices.getUserMedia;
        navigator.mediaDevices.getUserMedia = async () => {
            // The first thing the tone does is to make a context of its own.
            window.toning = true;
            const opens = tone();
            window.toning = false;
            const stream = await opens;
            if (window.startMuted) Object.defineProperty(track, 'muted', {value: true});
            return stream;
        };
        window.AudioContext = class extends AudioContext {
            constructor() { super(); if (!window.toning) window.recorder ??= this; }
        };
    """
    if reason == "mute-in-speech":
        script += """
            localStorage.setItem('consens.speechEnd.account-a', 'yes');
            window.Worker = class extends Worker {
                constructor(...args) {
                    super(...args);
                    if (String(args[0]).includes('voice-activity')) window.detector = this;
                }
                terminate() { super.terminate(); this.stopped = true; }
            };
        """
    if reason == "silence":
        script = script.replace("tone.start();", "")
    context, page = _real_firebase_page(browser, phase4_server, init_script=script, before_goto=routes)
    try:
        sent = record_messages(page)
        field = page.locator("#questionInput")
        text = "" if reason in ("silence", "mute-in-speech") else "Keep this"
        field.fill(text)
        if reason == "muted":
            page.evaluate("window.startMuted = true")
        page.locator("#dictate").click()
        page.wait_for_function("() => !!window.track")
        if reason != "muted":
            expect(page.locator("#dictationStop")).to_be_visible()
            page.wait_for_function("() => dictationTime.textContent === '0:01'")
            if reason == "mute-in-speech":
                expect(page.locator(".dictation-bar")).to_have_attribute("data-auto", "speaking")
                page.evaluate("track.dispatchEvent(new Event('mute'))")
            elif reason == "suspended":
                page.evaluate("recorder.suspend()")
            elif reason == "background":
                page.evaluate("App.dictation.interruptLaunch()")
            elif reason == "disabled":
                # Disabling the track fires no event. Stop can beat the next clock tick.
                page.evaluate("() => { track.enabled = false; dictationStop.click(); }")
            else:
                page.locator("#dictationStop").click()
        page.wait_for_function("() => track.readyState === 'ended' && recorder.state === 'closed'")
        expect(field).to_be_editable()
        expect(field).to_have_value(text)
        assert page.evaluate("!App.dictation.busy() && !track.onmute && !track.onended && !recorder.onstatechange")
        if reason == "mute-in-speech":
            assert page.evaluate("detector.stopped")
        assert not uploads and not sent
    finally:
        context.close()


@pytest.mark.parametrize("change", ["seeking", "opening", "background"])
def test_late_transcript_cannot_send_into_another_chat(browser, phase4_server, change):
    def routes(page):
        page.route("**/user_status", lambda r: _json(r, {
            "dictation": True, "audio_consent": True, "ai_consent": True, "agent_access": True,
        }))

    context, page = _real_firebase_page(browser, phase4_server, init_script=TONE, before_goto=routes)
    try:
        sent = record_messages(page)
        # Deliver even after abort, as if parsing an already received reply.
        page.evaluate("""() => {
            const request = window.fetch;
            window.fetch = (url, options) => {
                if (url !== '/api/my/dictation') return request(url, options);
                window.upload = options.signal;
                return Promise.resolve({ok: true, json: () => new Promise(resolve => {
                    window.reply = () => resolve({text: 'Old chat'});
                })});
            };
        }""")
        page.locator("#dictate").click()
        wait_for_sound(page)
        page.locator("#dictationStop").click()
        page.wait_for_function("() => !!window.reply")
        if change == "seeking":
            page.evaluate("""() => {
                App.runRegistry.choose('next', () => new Promise(resolve => { window.complete = resolve; }));
            }""")
        elif change == "opening":
            page.evaluate("App.runRegistry.beginOpening('next')")
        else:
            page.evaluate("App.dictation.interruptLaunch()")
        page.evaluate("reply()")
        page.wait_for_function("() => !App.dictation.busy()")
        assert page.evaluate("upload.aborted && track.readyState === 'ended'")
        expect(page.locator("#questionInput")).to_have_value("")
        assert not sent
    finally:
        context.close()


def test_iphone_launch_is_opt_in_and_stop_submits_once(dictation_phone, phase4_server):
    context, page, uploads, consents = launch_page(dictation_phone, phase4_server)
    try:
        switch = open_dictation_settings(page)
        expect(switch).not_to_be_checked()
        switch.tap()
        expect(switch).to_be_checked()
        assert page.evaluate("microphoneStarts") == 0
        assert not consents and not uploads
        sent = record_messages(page)
        # A fresh host, with its own one-shot launch permission.
        page.reload()
        dialog = page.locator("#launchDictationDialog")
        stop = dialog.locator("#dictationStop")
        expect(stop).to_be_visible()
        wait_for_sound(page)
        assert page.evaluate("microphoneStarts") == 1
        assert page.evaluate("launchRequests") == [{"action": action, "account": "account-a"} for action in ("status", "begin")]
        assert not uploads
        with page.expect_response("**/agent", timeout=6000):
            stop.tap()
        expect(page.locator("#questionInput")).to_have_value("")
        expect(dialog).to_have_count(0)
        assert sent == ["My words"]
        assert len(uploads) == 1 and len(uploads[0]["pcm16"]) > 8000
        assert page.evaluate("track.readyState") == "ended"
        assert not consents
    finally:
        context.close()


def test_speech_detection_waits_through_a_short_pause_and_submits_once(dictation_phone, phase4_server):
    context, page, uploads, _ = launch_page(dictation_phone, phase4_server)
    try:
        sent = record_messages(page)
        launch = open_dictation_settings(page)
        launch.tap()
        expect(launch).to_be_checked()
        auto = page.locator("#dictationAutoSwitch")
        auto.tap()
        page.locator("#appConfirmDialog").get_by_role("button", name="Turn on").tap()
        expect(auto).to_be_checked()
        assert page.evaluate("microphoneStarts") == 0
        # Only the speech scores are scripted. Keep the real capture, worker,
        # weights, sample clock and pause logic. The first pause is 1.06 s.
        page.route("**/vendor/silvero-vad-js/*/src/silero_vad.js*", lambda r: r.fulfill(
            content_type="text/javascript", body="""export class SileroVADJS {
              n = 0;
              process() {
                const frame = this.n++;
                return frame < 14 || (frame >= 47 && frame < 64) ? .98 : .02;
              }
            }"""))
        with page.expect_response("**/agent", timeout=14000):
            page.reload()
            expect(page.locator("#dictationStop")).to_be_visible()
        expect(page.locator("#launchDictationDialog")).to_have_count(0)
        assert sent == ["My words"]
        assert len(uploads) == 1
        assert len(base64.b64decode(uploads[0]["pcm16"])) >= 2.5 * 32000
        assert page.evaluate("track.readyState") == "ended"
    finally:
        context.close()


@pytest.mark.parametrize("reason", ["manual", "failed", "draft", "background"])
def test_manual_dictation_keeps_stop_available_and_respects_intent(dictation_phone, phase4_server, reason):
    from test_ios_navigation import command

    context, page, uploads, _ = launch_page(dictation_phone, phase4_server)
    try:
        sent = record_messages(page)
        if reason == "failed":
            page.route("**/voice-activity.js*", lambda r: r.abort())
        if reason != "manual":
            page.evaluate("localStorage.setItem('consens.speechEnd.account-a', 'yes')")
            page.reload()
            expect(page.locator("#dictationAutoSwitch")).to_be_checked()
        page.wait_for_function("() => snapshots.at(-1)?.dictate")
        text = "Keep this" if reason == "draft" else ""
        assert command(page, "dictate", text=text, start=len(text), end=len(text))
        expect(page.locator("#dictationStop")).to_be_visible()
        if reason == "failed":
            expect(page.locator("#dictationStatus")).to_have_text("Stop manually")
        wait_for_sound(page)
        if reason == "background":
            page.evaluate("App.dictation.interruptLaunch()")
            expect(page.locator("#dictationStop")).to_be_hidden()
            assert not uploads and not sent
        elif reason == "draft":
            page.locator("#dictationDraft").tap()
            expect(page.locator("#questionInput")).to_have_value("Keep this My words")
            page.wait_for_function("() => snapshots.at(-1)?.text === 'Keep this My words' && snapshots.at(-1).focus > 0")
            assert len(uploads) == 1 and not sent
        else:
            with page.expect_response("**/agent", timeout=6000):
                page.locator("#dictationStop").tap()
            assert sent == ["My words"]
            assert len(uploads) == 1
        assert page.evaluate("track.readyState") == "ended"
    finally:
        context.close()


def test_native_recorder_rejects_late_buttons_and_retries_only_on_request(dictation_phone, phase4_server):
    from test_ios_navigation import command

    context, page, _, _ = launch_page(dictation_phone, phase4_server, native_voice=True)
    requests = []

    def transcribe(route):
        requests.append(route.request.post_data_json["pcm16"])
        if len(requests) == 1:
            route.fulfill(status=503, body="Unavailable")
        else:
            _json(route, {"text": "My words"})

    def voice(phase):
        page.wait_for_function("phase => snapshots.at(-1)?.voice?.phase === phase", arg=phase, timeout=6000)
        return page.evaluate("snapshots.at(-1).voice.key")

    try:
        page.route("**/api/my/dictation", transcribe)
        sent = record_messages(page)
        page.wait_for_function("() => snapshots.at(-1)?.dictate")
        assert command(page, "dictate")
        first = voice("recording")
        expect(page.locator("#dictationStop")).to_be_hidden()
        assert command(page, "voiceCancel", key=first)
        page.wait_for_function("() => !snapshots.at(-1)?.voice")
        assert command(page, "dictate")
        second = voice("recording")
        assert first != second
        assert not command(page, "voiceSend", key=first)
        assert not command(page, "voiceRetry", key=second)
        wait_for_sound(page)
        assert command(page, "voiceSend", key=second)
        assert not command(page, "voiceSend", key=second)
        key = voice("retry")
        assert len(requests) == 1 and not sent
        assert not command(page, "voiceRetry", key=second)
        with page.expect_response("**/agent", timeout=6000):
            assert command(page, "voiceRetry", key=key)
        assert sent == ["My words"]
        assert len(requests) == 2 and requests[0] == requests[1]
        assert page.evaluate("microphoneStarts") == 2
        assert page.evaluate("track.readyState") == "ended"
        assert not command(page, "voiceRetry", key=key)
    finally:
        context.close()


@pytest.mark.parametrize("reason", ["cancel", "background", "limit", "timer"])
def test_iphone_auto_recording_never_uploads_by_itself(dictation_phone, phase4_server, reason):
    context, page, uploads, consents = launch_page(dictation_phone, phase4_server, enabled=True)
    try:
        dialog = page.locator("#launchDictationDialog")
        expect(dialog.locator("#dictationStop")).to_be_visible()
        assert dialog.locator("canvas").evaluate("""wave => {
            const r = wave.getBoundingClientRect();
            return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === wave;
        }""")
        if reason in ("limit", "timer"):
            # Either the worklet runs out of samples first, or the clock
            # tells it to flush. Neither one is a tap on Stop.
            if reason == "limit":
                page.evaluate("captureNode.port.postMessage('finish')")
            else:
                page.evaluate("() => { const now = performance.now(); performance.now = () => now + 91000; }")
            expect(dialog).to_have_attribute("data-phase", "paused")
            expect(dialog.get_by_role("button", name="Send recording")).to_be_visible()
            assert page.evaluate("track.readyState") == "ended"
        if reason == "background":
            page.evaluate("App.dictation.interruptLaunch()")
        else:
            dialog.locator("#dictationCancel").tap()
        expect(dialog).to_have_count(0)
        expect(page.locator("#questionInput")).to_have_value("")
        assert page.evaluate("track.readyState") == "ended"
        assert not consents and not uploads
    finally:
        context.close()


def test_iphone_launch_switch_requests_audio_consent_and_revocation_disables_it(dictation_phone, phase4_server):
    context, page, uploads, consents = launch_page(dictation_phone, phase4_server, audio=False)
    try:
        switch = open_dictation_settings(page)
        switch.tap()
        confirm = page.locator("#appConfirmDialog")
        expect(confirm).to_contain_text("OpenRouter to OpenAI")
        expect(confirm).to_contain_text("recordings started on launch wait for your confirmation")
        confirm.get_by_role("button", name="Allow dictation").click()
        expect(switch).to_be_checked()
        assert consents == [{"version": "openai-v1", "allowed": True}]
        switch.tap()
        expect(switch).not_to_be_checked()
        switch.tap()
        expect(switch).to_be_checked()
        auto = page.locator("#dictationAutoSwitch")
        expect(auto).not_to_be_checked()
        auto.tap()
        expect(confirm).to_contain_text("1.6 seconds")
        confirm.locator(".confirm-cancel").tap()
        expect(auto).not_to_be_checked()
        auto.tap()
        confirm.get_by_role("button", name="Turn on").tap()
        expect(auto).to_be_checked()
        page.locator("#revokeDictation").tap()
        expect(switch).not_to_be_checked()
        expect(auto).not_to_be_checked()
        assert not page.evaluate('localStorage.getItem("consens.speechEnd.account-a")')
        expect(page.locator("#revokeDictation")).to_be_hidden()
        assert consents[-1]["allowed"] is False
        assert page.evaluate("launchRequests.at(-1).action") == "disable"
        assert not uploads and page.evaluate("microphoneStarts") == 0
    finally:
        context.close()


@pytest.mark.parametrize("reason", ["draft", "ai", "audio", "typing", "background"])
def test_iphone_never_starts_over_a_draft_or_without_both_consents(dictation_phone, phase4_server, reason):
    delayed = reason in ("typing", "background")
    context, page, uploads, consents = launch_page(
        dictation_phone, phase4_server, enabled=True, path="/app#q=My%20draft" if reason == "draft" else "/app",
        audio=reason != "audio", ai=reason != "ai", delayed=delayed)
    try:
        page.wait_for_function("() => !dictationLaunchSwitch.disabled")
        if delayed:
            page.wait_for_function("() => !!window.releaseGrant")
            if reason == "typing":
                from test_ios_navigation import command
                assert command(page, "edit", text="My draft")
            else:
                page.evaluate("App.dictation.interruptLaunch()")
            page.evaluate("releaseGrant()")
        if reason in ("typing", "draft"):
            expect(page.locator("#questionInput")).to_have_value("My draft")
        page.evaluate("App.dictation.setAccount('account-a', true, true, true)")
        page.wait_for_function("() => !dictationLaunchSwitch.disabled")
        assert page.evaluate("microphoneStarts") == 0
        expect(page.locator("#launchDictationDialog, dialog[open]")).to_have_count(0)
        assert not consents and not uploads
    finally:
        context.close()


def test_refusal_pending_capture_and_navigation_never_upload(browser, phase4_server):
    uploads = []

    def routes(page):
        page.route("**/user_status", lambda route: _json(route, {
            "dictation": True, "audio_consent": True, "ai_consent": True, "agent_access": True,
        }))
        page.route("**/api/my/dictation", lambda route: uploads.append(route.request.url) or _json(route, {}))

    context, page = _real_firebase_page(browser, phase4_server, init_script=TONE, before_goto=routes)
    try:
        field = page.locator("#questionInput")
        field.fill("Keep this")
        mic = page.locator("#dictate")
        page.evaluate("""() => {
            window.tone = navigator.mediaDevices.getUserMedia;
            navigator.mediaDevices.getUserMedia = async () => { throw new DOMException("", "NotAllowedError"); };
        }""")
        mic.click()
        expect(mic).to_be_visible()
        expect(field).to_be_editable()
        page.evaluate("""() => {
            navigator.mediaDevices.getUserMedia = () => new Promise(resolve => {
                window.giveAccess = () => resolve(window.tone());
            });
        }""")
        mic.click()
        page.wait_for_function("() => !!window.giveAccess")
        page.locator("#dictationCancel").click()
        page.evaluate("giveAccess()")
        page.wait_for_function("() => window.track?.readyState === 'ended'")
        page.evaluate("() => { navigator.mediaDevices.getUserMedia = window.tone; }")
        mic.click()
        expect(page.locator("#dictationStop")).to_be_visible()
        page.evaluate("() => App.runRegistry.clearVisible()")
        expect(mic).to_be_visible()
        assert page.evaluate("track.readyState") == "ended"
        assert not uploads
        expect(field).to_have_value("Keep this")
    finally:
        context.close()


@pytest.mark.parametrize("width", [320, 393, 1024])
def test_dictation_touch_targets_stay_clear_of_send_and_model_picker(browser, phase4_server, width):
    from test_touch_targets import _agent_answer_with_sources, assert_tappable
    from test_agent_chat_frontend import CATALOG

    def routes(page):
        page.route("**/agent/models", lambda route: _json(route, CATALOG))
        page.route("**/user_status", lambda route: _json(route, {
            "dictation": True, "audio_consent": True, "ai_consent": True, "agent_access": True,
            "tier": "pro", "is_pro": True,
        }))

    context, page = _real_firebase_page(browser, phase4_server, init_script=TONE, has_touch=True, before_goto=routes)

    def check_row():
        page.wait_for_function("""() => !document.body.classList.contains('composer-animating')
          && !document.body.classList.contains('composer-gliding')""")
        assert_tappable(page, "#dictate")
        assert_tappable(page, "#sendButton")
        container = page.locator(".chat-input-container").bounding_box()
        send = page.locator("#sendButton").bounding_box()
        mic = page.locator("#dictate").bounding_box()
        assert 0 <= container["x"] + container["width"] - send["x"] - send["width"] <= 18
        assert send["x"] - mic["x"] - mic["width"] >= 4
        assert abs(send["y"] + send["height"] / 2 - mic["y"] - mic["height"] / 2) <= 1

    try:
        page.set_viewport_size({"width": width, "height": 850})
        page.emulate_media(reduced_motion="reduce")
        expect(page.locator("#dictate")).to_be_visible()
        if width <= 640:
            page.wait_for_function("() => document.body.classList.contains('composer-collapsed')")
            check_row()
            expect(page.locator("#sendButton")).to_be_disabled()
            mic_x = page.locator("#dictate").bounding_box()["x"]
            page.locator("#questionInput").tap()
            expect(page.locator("#sendButton")).to_be_visible()
            assert abs(page.locator("#dictate").bounding_box()["x"] - mic_x) <= 1
        page.locator("#questionInput").fill("First question")
        check_row()
        if width <= 640:
            assert abs(page.locator("#dictate").bounding_box()["x"] - mic_x) <= 1
        _agent_answer_with_sources(page)
        page.locator("#questionInput").fill("Follow-up")
        check_row()
        page.locator("#dictate").tap()
        expect(page.locator("#dictationStop")).to_be_visible()
        assert_tappable(page, "#dictationCancel")
        assert_tappable(page, "#dictationDraft")
        assert_tappable(page, "#dictationStop")
        page.locator("#dictationCancel").tap()
    finally:
        context.close()


def test_iphone_project_field_sends_as_soon_as_audio_is_ready(dictation_phone, phase4_server):
    context, page, uploads, _ = launch_page(dictation_phone, phase4_server, native_voice=True)
    try:
        sent = record_messages(page)
        page.route("**/projects", lambda r: _json(r, {"status": "success"}))
        page.evaluate('App.watch.openProject("")')
        page.locator("#dictate").tap()
        page.wait_for_function("""() => window.captureNode &&
            captureNode.audibleSamples >= captureNode.context.sampleRate / 4""", timeout=6000)
        with page.expect_request("**/projects") as project, page.expect_request("**/agent") as ask:
            page.locator("#dictationStop").tap()
        assert ask.value.post_data_json["project_id"] == project.value.post_data_json["id"]
        assert ask.value.post_data_json["dictated"] is True
        expect(page.locator("#threadAsk")).to_contain_text("My words")
        assert len(uploads) == 1 and sent == ["My words"]
    finally:
        context.close()
