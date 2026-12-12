"""Real worklet and resampling, with a generated tone in place of a microphone."""
import base64
import struct

import pytest
from playwright.sync_api import expect

from tests.e2e.test_phase4_frontend import _json, _real_firebase_page, phase4_server  # noqa: F401


TONE = """navigator.mediaDevices.getUserMedia = async () => {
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
            expect(page.locator("#firstRunAudioConsent")).not_to_be_checked()
            page.locator("#firstRunAudio").click()
            page.locator("#firstRunDialog .confirm-accept").click()
        else:
            expect(page.locator("#appConfirmBody")).to_contain_text("OpenAI")
            page.locator("#appConfirmDialog .confirm-accept").click()
        stop = page.locator("#dictationStop")
        expect(stop).to_be_visible()
        assert consents == [{"allowed": True, "version": "openai-v1"}]
        assert not recordings
        expect(page.locator("#sendButton")).not_to_be_visible()
        assert stop.bounding_box()["x"] + stop.bounding_box()["width"] <= width
        page.wait_for_function("() => dictationTime.textContent === '1:29'")
        stop.click()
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
        expect(field).to_have_value("Vorher neuer Text danach")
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
