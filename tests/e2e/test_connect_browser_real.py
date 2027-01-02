"""The browser of a plan's AI beside the chat, for real (docs/connect.md, "Der
Browser der KI"): the built page, the app with its Firestore emulator, the
program with its own line and a real Chrome. Only the words of the plan are
played (tests/connect/fake_driver.mjs). No provider and no address on the web
is reached: what the browser shows is a project of the chat.
"""
import json
import re
import time

import pytest
from playwright.sync_api import TimeoutError as PlaywrightTimeoutError, expect
from test_connect_checks_real import Computer, ask, empty_account
from test_connect_frontend import DARK, DESKTOP, PHONE, shot, suffix
from test_connect_projects_real import begin
from test_connect_real import serving, until

from tests.e2e_worker import port

PORT = port(8052)
SECRET = "geheim-4711"
SERVER = r"""
const http = require("node:http");
const page = (title, body) => `<!doctype html><html lang="de"><head><title>${title}</title><meta name="viewport" content="width=device-width"><style>
body{margin:0;font:17px/1.5 system-ui;color:#2b211a;background:#faf6f0}header{display:flex;gap:24px;padding:18px 28px;background:#2f4a3c;color:#fff}header a{color:#fff}
main{max-width:900px;margin:0 auto;padding:32px 28px}h1{font-size:36px;line-height:1.1;margin:0 0 20px}label{display:block;margin:0 0 14px}input,select{display:block;box-sizing:border-box;width:100%;max-width:340px;height:44px;margin-top:4px;padding:0 12px;border:1px solid #c9bfb2;border-radius:8px;font:inherit;background:#fff}
button{padding:12px 20px;border:0;border-radius:10px;background:#b4532a;color:#fff;font:inherit}#light{position:fixed;left:0;bottom:0;width:40px;height:40px;background:#f00}</style></head>
<body><header><b>Rösterei Nord</b><a href="/">Start</a><a href="/konto">Konto</a></header><main><h1>${title}</h1>${body}</main></body></html>`;
http.createServer((request, response) => {
  response.setHeader("content-type", "text/html; charset=utf-8");
  if (request.url.startsWith("/konto")) response.end(page("Anmelden", `<form onsubmit="said.textContent='Hallo '+who.value+', '+[...code.value].length+' Zeichen, '+kind.value;return false"><label>E-Mail<input id="who" type="email"></label><label>Passwort<input id="code" type="password"></label><label>Sorte<select id="kind"><option>Brasilien<option>Äthiopien<option>Kolumbien</select></label><button>Anmelden</button></form><p id="said"></p>`));
  else if (request.url === "/ziele") response.end(page("Ziele", `
    <style>#pair{position:fixed;left:40px;top:80px;display:flex}#pair button{width:50px;height:48px;padding:0;border-radius:0;background:red}
    #pair button+button{background:blue}@media(orientation:portrait){#pair{flex-direction:row-reverse}}</style>
    <div id="pair"><button>A</button><button>B</button></div>
    <script>document.onclick = e => {document.title += '-' + (e.target.closest('button')?.textContent || 'Rand'); location.hash = document.title};</script>`));
  else response.end(page("Frisch gerösteter Kaffee", `<p>Kleine Mengen, jeden Dienstag frisch.</p><button onclick="light.style.background=light.style.background==='rgb(0, 0, 255)'?'rgb(255, 0, 0)':'rgb(0, 0, 255)'">Umschalten</button><div id="light"></div><div style="height:1800px"></div><p>Ganz unten</p>`));
}).listen(0, "127.0.0.1", function () { console.log("ready on http://localhost:" + this.address().port); });
"""


@pytest.fixture()
def place(tmp_path):
    folder = tmp_path / "shop"
    folder.mkdir()
    (folder / "server.cjs").write_text(SERVER, encoding="utf-8")
    return folder


@pytest.fixture()
def served(tmp_path, place, monkeypatch):
    empty_account()
    monkeypatch.setenv("CONSENS_TEST_FOLDER", str(place))
    monkeypatch.setenv("CONSENS_TEST_FULL_AUTO", "1")
    with serving(tmp_path, port=PORT, CONNECT_CHATGPT="all", AGENT_APP_HOST=f"apps.localhost:{PORT}") as (base, log):
        computer = Computer(base, "")
        try:
            yield base, computer
        finally:
            shown = (computer.home / "log.txt").read_text(encoding="utf-8")
            computer.close()
            print(shown[-3000:], log.read_text(encoding="utf-8")[-3000:])
    empty_account()


def use(page, *steps):
    ask(page, f"use {json.dumps(steps, ensure_ascii=False)}")


def running(page, place):
    """A project of this chat, and its address."""
    use(page, ["start_project", {"command": f"cd '{place}' && node server.cjs", "title": "Rösterei"}])
    expect(page.locator(".project-line").last).to_contain_text("Läuft auf MacBook Pro", timeout=60_000)
    return "http://localhost:" + str(page.evaluate("() => App.connectProjects.of(document.querySelector('.project-lines')._chat)[0].port"))


def there(page):
    """The page stands there as a picture, whole and still."""
    try:
        page.wait_for_function("() => { const one = document.querySelector('.browser-page'); return one && !one.hidden && one.width > 400; }", timeout=30_000)
    except PlaywrightTimeoutError:
        state = page.evaluate("""() => {
          const canvas = document.querySelector('.browser-page');
          return { width: canvas?.width, hidden: canvas?.hidden, stage: canvas?.parentElement?.clientWidth,
            tabs: document.querySelectorAll('.browser-tab').length,
            current: document.querySelectorAll('.browser-tab.is-now').length,
            notice: document.querySelector('.project-say-title')?.textContent,
            documentHidden: document.hidden };
        }""")
        pytest.fail(f"Browser did not show a picture. {state}, page errors {page.failures}")
    page.wait_for_timeout(400)


def at(page, text_x, text_y):
    box = page.locator(".browser-page").bounding_box()
    return box["x"] + text_x, box["y"] + text_y


def test_only_the_visible_button_receives_the_tap_after_rotation(browser, served, place):
    base, _ = served
    page = begin(browser, base, PHONE, "claude:opus")
    address = running(page, place)
    page.set_viewport_size({"width": 844, "height": 390})
    use(page, ["show_in_browser", {"addresses": [f"{address}/ziele"]}])
    there(page)
    title = page.locator(".browser-tab.is-now")
    expect(title).to_have_text("Ziele")
    # The buttons exchange places. Hold the portrait picture until the tap on
    # the old edge and the tap on what still looks like A have both finished.
    colour = """channel => {
      const c = document.querySelector('.browser-page'), by = c.width / parseFloat(c.style.width);
      const pixel = c.getContext('2d').getImageData(50 * by, 90 * by, 1, 1).data;
      return pixel[channel] - pixel[2 - channel] > 150;
    }"""
    def wait_for_colour(channel):
        try:
            page.wait_for_function(colour, arg=channel, timeout=8000)
        except PlaywrightTimeoutError:
            pytest.fail(str(page.locator(".browser-page").evaluate("""c => {
              const by = c.width / parseFloat(c.style.width);
              return [c.width, c.height, c.style.cssText, [...c.getContext('2d').getImageData(50*by, 90*by, 1, 1).data]];
            }""")))

    wait_for_colour(0)
    page.evaluate("""() => {
      const decode = window.createImageBitmap.bind(window);
      const paused = new Promise(done => { window.resumePicture = done; });
      window.createImageBitmap = async (...args) => {
        const image = await decode(...args);
        if (image.height > image.width) { window.portraitWaiting = true; await paused; }
        return image;
      };
      window.sentClicks = [];
      const send = WebSocket.prototype.send;
      WebSocket.prototype.send = function(data) {
        if (this.url.endsWith('/connect/screen') && data instanceof Uint8Array) {
          const message = JSON.parse(new TextDecoder().decode(data.subarray(4)));
          if (['down', 'up'].includes(message.k)) sentClicks.push(message.k);
        }
        return send.call(this, data);
      };
    }""")
    page.set_viewport_size({"width": 390, "height": 844})
    page.wait_for_function("() => window.portraitWaiting")
    page.touchscreen.tap(*at(page, 65, 100))
    page.touchscreen.tap(*at(page, 65, 480))
    page.evaluate("() => resumePicture()")
    wait_for_colour(2)
    assert page.evaluate("sentClicks") == []
    page.touchscreen.tap(*at(page, 65, 100))
    expect(title).to_have_text("Ziele-B", timeout=10_000)
    assert page.evaluate("sentClicks") == ["down", "up"]
    page.context.close()


@pytest.mark.parametrize("view", [DESKTOP, DARK, PHONE], ids=suffix)
def test_shown_on_request_used_by_hand_and_kept(browser, served, place, view):
    base, computer = served
    page, tag, phone = begin(browser, base, view, "claude:opus"), suffix(view), view[0] < 700
    address = running(page, place)
    assert page.locator(".browser-page").count() == 0, "nothing opens by itself"

    # "Mach das auf": the AI shows two pages, and the panel comes with them.
    began = time.monotonic()
    use(page, ["show_in_browser", {"addresses": [f"{address}/", f"{address}/konto"]}])
    there(page)
    print("asked to seen", round((time.monotonic() - began) * 1000), "ms")
    tabs = page.locator(".browser-tab-pick")
    expect(tabs).to_have_count(2)
    expect(tabs.nth(0)).to_contain_text("Frisch gerösteter Kaffee")
    expect(tabs.nth(1)).to_contain_text("Anmelden")
    shot(page, f"browser-1-gezeigt-{tag}")

    tabs.nth(0).click()
    expect(page.locator(".browser-tab.is-now")).to_contain_text("Frisch")
    canvas = page.locator(".browser-page")
    page.evaluate("""() => {
      const target = document.querySelector('.browser-page');
      window.took = [];
      window.testLight = () => {
        const by = target.width / parseFloat(target.style.width);
        const [r, , b] = target.getContext('2d').getImageData(20 * by, target.height - 20 * by, 1, 1).data;
        return r - b > 150 ? 'red' : b - r > 150 ? 'blue' : null;
      };
      let began = null;
      target.addEventListener('pointerdown', () => {
        const now = performance.now();
        if (testLight() === (took.length % 2 ? 'blue' : 'red')) began = now;
      }, true);
      const look = () => {
        if (began !== null && testLight() === (took.length % 2 ? 'red' : 'blue')) {
          took.push(performance.now() - began);
          began = null;
        }
        requestAnimationFrame(look);
      };
      look();
    }""")
    for count in range(1, 9):
        # The panel may still be resizing after switching tabs. Measure in the
        # current frame and let Playwright check stability and hit testing.
        position = {"x": 28 + 40, "y": toggle_center_y(page, count)}
        if phone:
            canvas.tap(position=position, timeout=5000)
        else:
            canvas.click(position=position, timeout=5000)
        page.wait_for_function("count => took.length >= count", arg=count, timeout=5000)
        page.wait_for_timeout(250)
    took = sorted(page.evaluate("() => took"))
    print("click to picture", [round(one) for one in took], "ms")
    assert took[len(took) // 2] < 300

    # The user signs in themselves. What they type is with nobody else.
    tabs.nth(1).click()
    expect(page.locator(".browser-tab.is-now")).to_contain_text("Anmelden")
    page.wait_for_timeout(500)
    fields = {"who": 215, "code": 300}
    for name, words in (("who", "kim@beispiel.de"), ("code", SECRET)):
        x, y = at(page, 28 + 60, fields[name])
        page.touchscreen.tap(x, y) if phone else page.mouse.click(x, y)
        page.wait_for_timeout(300)
        page.keyboard.insert_text(words)
        page.wait_for_timeout(300)
    page.keyboard.press("Enter")
    page.wait_for_timeout(500)
    shot(page, f"browser-2-anmelden-{tag}")
    if phone:
        close(page)

    # It goes on where they were: the AI sees what came of it, not what they typed as their password.
    use(page, ["look_at_page", {}], ["act_on_page", {"steps": [{"do": "wait", "seconds": 6}]}], ["look_at_page", {}])
    if phone:
        # The panel may still show the cached picture while reconnecting. Only a fresh frame accepts input.
        page.evaluate("""() => {
          const draw = CanvasRenderingContext2D.prototype.drawImage;
          CanvasRenderingContext2D.prototype.drawImage = function (...args) {
            const result = draw.apply(this, args);
            if (this.canvas.matches(".browser-page")) {
              window.livePicture = true;
              CanvasRenderingContext2D.prototype.drawImage = draw;
            }
            return result;
          };
        }""")
        page.locator("#browserButton").tap()
        page.wait_for_function("() => window.livePicture")
    expect(page.locator(".browser-works")).to_be_visible(timeout=20_000)
    x, y = at(page, 28 + 60, fields["who"])
    page.touchscreen.tap(x, y) if phone else page.mouse.click(x, y)
    back = page.locator(".browser-hand")
    expect(back).to_be_visible(timeout=20_000)
    page.wait_for_timeout(7000)
    expect(back).to_be_visible()
    seen = f"Hallo kim@beispiel.de, {len(SECRET)} Zeichen"
    looks = page.locator("#agentAnswerBody")
    before = looks.inner_text().count(seen)
    shot(page, f"browser-3-uebernommen-{tag}")
    back.click()
    expect(back).to_be_hidden()
    if phone:
        close(page)
    expect(looks).to_contain_text(re.compile(rf"(?:{re.escape(seen)}[\s\S]*){{3}}"), timeout=30_000)
    assert before < 3, "it went on although the user had the browser"
    assert SECRET not in page.content()
    assert SECRET not in (computer.home / "log.txt").read_text(encoding="utf-8")

    # Closed is closed, the pages are not gone.
    if not phone:
        close(page)
    expect(page.locator(".browser-page")).to_have_count(0)
    page.locator("#browserButton").click()
    there(page)
    expect(page.locator(".browser-tab-pick")).to_have_count(2)
    page.context.close()


def close(page):
    page.locator("#connectPanel .agent-sidebar-close:visible").last.click()
    page.wait_for_timeout(500)


def toggle_center_y(page, count):
    # Font metrics change how many lines precede the button. In the actual
    # picture its left padding is a solid strip of #b4532a, even after JPEG.
    return page.wait_for_function("""count => {
      const canvas = document.querySelector('.browser-page'), box = canvas.getBoundingClientRect();
      const stage = canvas.parentElement;
      if (canvas.hidden || box.width !== stage.clientWidth || box.height !== stage.clientHeight) return false;
      if (testLight() !== (count % 2 ? 'red' : 'blue')) return false;
      const x = Math.round((28 + 12) * canvas.width / box.width);
      const strip = canvas.getContext('2d').getImageData(x, 0, 1, canvas.height).data;
      let start = -1;
      for (let y = 0; y < canvas.height; y++) {
        const i = y * 4;
        if (Math.abs(strip[i] - 180) < 30 && Math.abs(strip[i + 1] - 83) < 30 && Math.abs(strip[i + 2] - 42) < 30) {
          if (start < 0) start = y;
        } else if (start >= 0) {
          if ((y - start) * box.height / canvas.height > 30) return (start + y) * box.height / (2 * canvas.height);
          start = -1;
        }
      }
      return false;
    }""", arg=count, timeout=5000).json_value()
