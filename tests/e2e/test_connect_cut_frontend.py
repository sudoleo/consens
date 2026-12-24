"""The line to the computer breaks while an answer is being written: until it
is back, nothing on screen moves and the one live line says one thing
(agent-live.js pollOnce, docs/connect.md)."""
from playwright.sync_api import expect
from test_connect_frontend import (  # noqa: F401 - pytest finds the server here
    DESKTOP, OPUS, Computer, ask, device, frame, open_app, phase4_server, pick)

# What was painted: read in a task right after each frame. A state that lives
# between two animation callbacks shows only there.
WATCH = """() => {
  const seen = window.__painted = [];
  const channel = new MessageChannel();
  channel.port1.onmessage = () => {
    const words = document.querySelector('#agentAnswerBody p');
    const waits = document.querySelector('#agentAnswer').innerText.includes('Wartet auf MacBook Pro');
    seen.push([Math.round(performance.now()), Math.round(words.getBoundingClientRect().top + scrollY), waits]);
  };
  (function look() { channel.port2.postMessage(0); requestAnimationFrame(look); })();
}"""


def test_a_cut_line_moves_nothing_and_says_one_thing(browser, phase4_server):
    computer = Computer(device())
    context, page = open_app(browser, phase4_server, computer, DESKTOP)
    try:
        pick(page, OPUS)
        ask(page, "Wie lange ist die Kündigungsfrist?")
        asked = page.evaluate("() => window.__asked[0].body.chat_id || ''")
        frame(page, "accepted", chat_id=asked or "c" * 32, turn_id="d" * 32)
        frame(page, "delta", text="Für dich gelten drei Monate, weil du seit weniger als fünf Jahren dort wohnst.\n\n")
        expect(page.locator("#agentAnswerBody")).to_contain_text("drei Monate")
        page.wait_for_timeout(1200)
        computer.devices[0]["online"] = False
        # Asking for the turn again finds the computer away as well.
        page.evaluate("() => { window.__refuse = { status: 503, error: 'x', code: 'device_offline' }; window.__end(); }")
        expect(page.locator("#agentAnswer")).to_contain_text("Wartet auf MacBook Pro")
        # The line may arrive with its own motion; after that it stays.
        page.wait_for_timeout(500)
        page.evaluate(WATCH)
        # Several attempts to reach the computer fall into this time.
        page.wait_for_timeout(7000)
        seen = page.evaluate("() => window.__painted")
        assert sum("/live" in path for _, path in computer.calls) >= 2, "the page did not ask again"
        tops = {top for _, top, _ in seen}
        assert max(tops) - min(tops) <= 1, [entry for entry in seen if entry[1] != seen[0][1]][:8]
        assert all(waits for *_, waits in seen), [entry for entry in seen if not entry[2]][:8]
    finally:
        context.close()
