"""Playwright-Smoke-Suite: automatisiert die risikoreichsten Punkte aus
docs/smoke-checklist.md gegen den Mock-Server (MOCK_LLM/MOCK_AUTH).

Die Firebase-Clientintegration bleibt hier ein UI-Stub. Persistierte
Nutzerreisen und echte Owner-/Buchungsgrenzen prueft test_persisted_journeys.py;
weitere Abdeckungsgrenzen stehen in tests/e2e/README.md.
"""

import re

from playwright.sync_api import expect

QUESTION = "When was the Eiffel Tower completed?"

# Provider -> (Checkbox-ID, Response-Box-ID, eindeutiger Fixture-Marker aus
# app/services/llm/mock_llm.py).
PROVIDERS = {
    "OpenAI": ("selectOpenAI", "openaiResponse", "OpenAI mock answer"),
    "Mistral": ("selectMistral", "mistralResponse", "Mistral mock answer"),
    "Anthropic": ("selectClaude", "claudeResponse", "Claude mock answer"),
    "Gemini": ("selectGemini", "geminiResponse", "Gemini mock answer"),
    "DeepSeek": ("selectDeepSeek", "deepseekResponse", "DeepSeek mock answer"),
    "Grok": ("selectGrok", "grokResponse", "Grok mock answer"),
}

ALL_CHECKBOX_IDS = [check_id for check_id, _, _ in PROVIDERS.values()]


def _select_all_models(page):
    """Alle sechs Modelle einschalten (klickt die Checkbox, damit die
    model-picker-Handler inkl. .excluded-Sync und Persistenz laufen)."""
    page.evaluate(
        """(ids) => {
          for (const id of ids) {
            const cb = document.getElementById(id);
            if (cb && !cb.checked) cb.click();
          }
        }""",
        ALL_CHECKBOX_IDS,
    )


def _send_question(page, question=QUESTION):
    # Die Suite prüft Frontend/SSE, nicht die Quotenlogik. Dummy-Eigenkeys
    # halten die Runs unabhängig vom aktuell aus Firestore geladenen Free-Limit;
    # MOCK_LLM verhindert weiterhin jeden echten Provider-Aufruf.
    page.evaluate(
        """() => {
          const keys = [
            'openrouterKey',
          ];
          for (const key of keys) localStorage.setItem(key, 'e2e-dummy-key');
          const ownKeys = document.getElementById('useOwnKeysSwitch');
          if (ownKeys) ownKeys.checked = true;
        }"""
    )
    _select_all_models(page)
    page.fill("#questionInput", question)
    page.click("#sendButton")


def _wait_for_all_final_answers(page):
    for _, (_, response_id, marker) in PROVIDERS.items():
        expect(page.locator(f"#{response_id}")).to_contain_text(marker, timeout=15000)
    # Letztes Fixture-Fragment jeder Antwort abwarten (Stream beendet).
    expect(page.locator("#openaiResponse")).to_contain_text("330 metres tall", timeout=15000)


def _settle_field(page):
    """The field is measured in the frame after typing and grows softly on
    the start screen (composer-autosize.js): wait for its height to stand."""
    page.evaluate("""async () => {
      const el = document.getElementById('questionInput');
      for (let i = 0; i < 90; i++) {
        await new Promise(requestAnimationFrame);
        if (!el.getAnimations().length) break;
      }
    }""")


def _wait_for_composer_width(page):
    """Wait for the real responsive width transition, not an arbitrary delay."""
    page.evaluate("""async () => {
      await new Promise(requestAnimationFrame);
      await Promise.all(document.querySelector('.container').getAnimations()
        .map(animation => animation.finished.catch(() => {})));
      await new Promise(requestAnimationFrame);
    }""")


def _show_insight_fixture(page):
    """Renderer fixtures need a visible answer for real pointer/keyboard use."""
    page.evaluate("""() => {
      window.exitHeroMode(); window.revealConsensusOutput();
      const highlights = document.getElementById('consensusHighlightsSelect');
      highlights.value = 'all'; highlights.dispatchEvent(new Event('change'));
    }""")
    expect(page.locator('#consensusOutput')).to_be_visible()


def test_app_loads_without_console_errors(app_page, get_console_errors):
    """Smoke-Checkliste 'Browser-Konsole' + Script-Ladereihenfolge (§8):
    die zentralen window.*-Vertraege muessen nach dem Laden existieren."""
    missing = app_page.evaluate(
        """() => [
          "sendQuestion", "openShareDialog",
          "injectMarkdown", "updateUserTierUI",
        ].filter((name) => typeof window[name] !== "function")"""
    )
    assert missing == [], f"Fehlende window-Funktionen (Ladereihenfolge?): {missing}"
    assert app_page.evaluate("() => window.App.authState.snapshot()") == {
        'known': True, 'uid': 'e2e-mock-user', 'generation': 1,
    }
    assert app_page.evaluate("() => window.App.state.get('userTier')") == 'free'
    # The browser runs no Consensus; a saved answer keeps
    # its footer (consensus-footer.js).
    assert app_page.evaluate("() => typeof window.App.consensusFooter") == "object"
    assert app_page.evaluate("() => typeof window.getConsensus") == "undefined"
    expect(app_page).to_have_title("consens.io")

    # Kurze Nachlaufzeit fuer asynchrone Init-Fehler (Tooltips, Usage-Fetch).
    app_page.wait_for_timeout(1500)
    errors = get_console_errors()
    assert errors == [], f"Konsolen-Fehler beim Laden: {errors}"


def test_sidebar_header_hover_search_and_provider_picker(app_page):
    sidebar = app_page.locator(".sidebar")
    if sidebar.get_attribute("aria-hidden") == "true":
        app_page.locator(".app-nav-float .sidebar-toggle").click()

    metrics = app_page.evaluate(
        """() => {
          const sidebar = document.querySelector('.sidebar');
          const box = id => document.getElementById(id).getBoundingClientRect();
          const head = document.querySelector('.sidebar-head').getBoundingClientRect();
          const parts = [box('newRunButton'), box('bookmarkSearchTrigger'), box('sidebarToggleInner')];
          return {
            centers: parts.map(part => part.top + part.height / 2),
            edges: parts.flatMap(part => [part.left, part.right]),
            headWidth: head.width,
            sidebarInnerWidth: sidebar.clientWidth - 24,
          };
        }"""
    )
    # The head is one row: New chat, the search glyph, the panel glyph, on
    # one centre line and none over another.
    assert max(metrics["centers"]) - min(metrics["centers"]) <= 1
    assert metrics["edges"] == sorted(metrics["edges"])
    # One grid: the head spans the sidebar's inner width, like the chat rows
    # (shell.css, "Desktop head on one grid").
    assert abs(metrics["headWidth"] - metrics["sidebarInnerWidth"]) <= 1

    search = app_page.locator(".sidebar-search-box")
    search_trigger = app_page.locator("#bookmarkSearchTrigger")
    expect(search).to_have_css("opacity", "0")
    expect(search).to_have_css("visibility", "hidden")
    expect(search_trigger).to_be_visible()
    trigger_metrics = search_trigger.evaluate(
        """element => {
          const style = getComputedStyle(element);
          const rect = element.getBoundingClientRect();
          return {
            width: rect.width,
            height: rect.height,
            paddingLeft: style.paddingLeft,
            paddingRight: style.paddingRight,
          };
        }"""
    )
    assert trigger_metrics == {
        "width": 34,
        "height": 34,
        "paddingLeft": "0px",
        "paddingRight": "0px",
    }
    search_trigger.click()
    expect(search).to_have_css("opacity", "1")
    expect(search).to_have_css("visibility", "visible")
    expect(app_page.locator("#chatSearch")).to_be_focused()
    # The field lies over New chat's row; the panel glyph stays, so the
    # sidebar can still be closed while searching.
    expect(app_page.locator("#newRunButton")).to_be_hidden()
    expect(app_page.locator("#sidebarToggleInner")).to_be_visible()
    app_page.keyboard.press("Escape")
    expect(search_trigger).to_be_focused()
    expect(app_page.locator("#newRunButton")).to_be_visible()

    app_page.locator("#sidebarModelPicker").click()
    picker = app_page.locator("#consensusModelDropdown").locator("xpath=..")
    expect(picker.locator(".model-picker-menu")).to_have_class(re.compile(r"\bis-open\b"))
    assert sidebar.evaluate("element => element.scrollTop") == 0
    # Daily compares two models; Compare needs two, so one
    # left out asks for another.
    expect(app_page.locator("#sidebarModelCount")).to_have_text("2 providers selected")
    picker.locator(".model-picker-custom-option").click()
    picker.locator('.model-picker-row-toggle[aria-checked="true"]').last.click()
    expect(app_page.locator("#sidebarModelCount")).to_have_text("1 provider · choose at least 2")


def test_question_input_grows_and_caps_on_desktop_and_mobile(app_page):
    input_box = app_page.locator("#questionInput")

    input_box.fill("")
    _settle_field(app_page)
    base_height = input_box.bounding_box()["height"]

    input_box.fill("\n".join(f"Line {index}" for index in range(6)))
    _settle_field(app_page)
    grown_height = input_box.bounding_box()["height"]
    assert grown_height > base_height
    assert grown_height < 220

    input_box.fill("\n".join(f"Line {index}" for index in range(40)))
    _settle_field(app_page)
    desktop = input_box.evaluate(
        """el => ({
          lineHeight: parseFloat(getComputedStyle(el).lineHeight),
          scrollHeight: el.scrollHeight,
          clientHeight: el.clientHeight,
          overflowY: getComputedStyle(el).overflowY,
        })"""
    )
    assert desktop["clientHeight"] == round(9 * desktop["lineHeight"])
    assert desktop["scrollHeight"] > desktop["clientHeight"]
    assert desktop["overflowY"] == "auto"

    # No slivers of the following line peek out above the tools.
    for width, height, lines in [(320, 568, 3), (375, 667, 4), (390, 844, 5)]:
        app_page.set_viewport_size({"width": width, "height": height})
        _settle_field(app_page)
        mobile = input_box.evaluate(
            """el => ({
              textHeight: el.clientHeight,
              lineHeight: parseFloat(getComputedStyle(el).lineHeight),
              overflowY: getComputedStyle(el).overflowY,
            })"""
        )
        assert mobile["textHeight"] == round(lines * mobile["lineHeight"])
        assert mobile["overflowY"] == "auto"

    input_box.fill("")
    _wait_for_composer_width(app_page)
    _settle_field(app_page)
    expect(input_box).to_have_css("height", f"{round(base_height)}px")
    reset = input_box.evaluate(
        """el => ({
          height: el.getBoundingClientRect().height,
          overflowY: getComputedStyle(el).overflowY,
          value: el.value, placeholder: el.placeholder, inline: el.style.height,
          scrollHeight: el.scrollHeight, width: el.getBoundingClientRect().width,
          minHeight: getComputedStyle(el).minHeight, maxHeight: getComputedStyle(el).maxHeight,
        })"""
    )
    assert round(reset["height"]) == round(base_height), reset
    assert reset["overflowY"] == "hidden"

    # A new line with a keyboard is Shift+Enter at every width; Enter alone
    # sends (the device decides, not the window's width).
    input_box.fill("First line")
    input_box.press("Shift+Enter")
    expect(input_box).to_have_value("First line\n")


def _composer_state(page):
    return page.evaluate(
        """() => ({
          height: document.querySelector(".input-section").getBoundingClientRect().height,
          collapsed: document.body.classList.contains("composer-collapsed"),
          switchVisible: !!document.querySelector(
            ".chat-input-container .composer-models"
          ).offsetParent,
          footerVisible: !!document.querySelector(".app-footer").offsetParent,
          inputVisible: !!document.getElementById("questionInput").offsetParent,
          sendVisible: !!document.getElementById("sendButton").offsetParent,
          focused: document.activeElement === document.getElementById("questionInput"),
        })"""
    )


def _settle_composer(page):
    """Auf- und Zuklappen ist eine Transition; erst danach steht die Hoehe."""
    page.wait_for_function(
        "() => !document.body.classList.contains('composer-animating') && !document.body.classList.contains('composer-gliding')"
    )


def test_mobile_composer_collapses_after_a_question_and_opens_on_tap(app_page):
    """Auf dem Handy hat der fixierte Composer mit Lauf-Schalter und Fuss ein
    Drittel des Bildschirms belegt. Sobald der Thread steht, bleibt nur die
    Eingabezeile — angetippt kommt der Rest zurueck, und zwar mit dem Cursor
    IM Feld: aufgeklappt liegt an der Stelle des Taps die Knopfzeile."""
    app_page.set_viewport_size({"width": 390, "height": 844})
    app_page.evaluate("() => window.exitHeroMode()")

    # Kein Scrollen noetig: der Thread beginnt eingeklappt.
    expect(app_page.locator("body")).to_have_class(
        re.compile(r"\bcomposer-collapsed\b")
    )
    _settle_composer(app_page)
    collapsed = _composer_state(app_page)

    assert collapsed["switchVisible"] is False
    assert collapsed["footerVisible"] is False
    # Fragen bleibt jederzeit moeglich - nur leiser.
    assert collapsed["inputVisible"] is True
    assert collapsed["sendVisible"] is True

    app_page.locator("#questionInput").click()
    _settle_composer(app_page)
    expanded = _composer_state(app_page)

    assert expanded["collapsed"] is False
    assert expanded["switchVisible"] is True
    assert expanded["footerVisible"] is True
    assert expanded["focused"] is True
    assert expanded["height"] > collapsed["height"]


# Senden und Demo teilen sich einen Platz: bei leerem Feld steht dort der
# Demo-Knopf, und der (deaktivierte) Senden-Kreis tritt zur Seite
# (components-misc.css). Gemessen wird, was den Platz gerade fuellt; genau
# einer der beiden ist sichtbar.
SEND_SLOT_JS = """() => {
  const rendered = [
    document.getElementById("sendButton"),
    document.querySelector(".input-actions-container > .demo-chip"),
  ].filter(el => el && el.getBoundingClientRect().width > 0);
  if (rendered.length !== 1) throw new Error(`send slot holds ${rendered.length} controls`);
  return rendered[0];
}"""


def _desktop_row_geometry(page):
    return page.evaluate(
        """() => {
          const sendSlot = """ + SEND_SLOT_JS + """;
          const box = (sel) => {
            const el = typeof sel === "string" ? document.querySelector(sel) : sel;
            if (!el) return null;
            const b = el.getBoundingClientRect();
            return {
              x: Math.round(b.x),
              y: Math.round(b.y),
              w: Math.round(b.width),
              h: Math.round(b.height),
              bottom: Math.round(b.bottom),
              mid: Math.round(b.top + b.height / 2),
            };
          };
          return {
            collapsedClass: document.body.classList.contains("composer-collapsed"),
            multiline: document.querySelector(
              ".chat-input-container"
            ).classList.contains("is-multiline"),
            sectionHeight: Math.round(
              document.querySelector(".input-section").getBoundingClientRect().height
            ),
            field: box("#questionInput"),
            attach: box(".attach-trigger"),
            picker: box(".composer-models .consensus-model .model-picker-display"),
            send: box(sendSlot()),
            footerVisible: !!document.querySelector(".app-footer").offsetParent,
            fieldInline: document.getElementById("questionInput").style.height,
            focused: document.activeElement === document.getElementById("questionInput"),
          };
        }"""
    )


def test_desktop_composer_is_one_row_without_a_collapsed_state(app_page):
    """Auf dem Desktop ist die eine Zeile ab der ersten Frage einfach die
    Form des Composers — sie klappt NICHT auf, weil sie dort reicht. Kein `composer-collapsed`, keine Bewegung: reines CSS. Und das
    (+) steht ganz links, vor dem Feld."""
    app_page.set_viewport_size({"width": 1440, "height": 900})
    app_page.evaluate("() => window.exitHeroMode()")
    # The step out of the start screen glides box and shape together
    # (app-core.js glideComposer); measured once it stands.
    app_page.wait_for_function("() => !document.body.classList.contains('composer-gliding')")
    row = _desktop_row_geometry(app_page)

    # Der Klappzustand ist dem Desktop fremd — er gehoert composer-collapse.js,
    # und das haelt sich ueber 1099px komplett raus.
    assert row["collapsedClass"] is False
    assert row["field"]["h"] == 34
    assert row["fieldInline"] == "34px"
    assert row["footerVisible"] is True

    # (+) ganz links (der Modus steckt in seinem Menue),
    # dann das Feld, dann Lauf-Schalter und Senden.
    assert row["attach"]["x"] < row["field"]["x"] < row["picker"]["x"] < row["send"]["x"]
    # Und alle wirklich auf EINER Zeile, auf derselben Mittellinie.
    for name in ("field", "attach", "picker"):
        assert abs(row[name]["mid"] - row["send"]["mid"]) <= 2, name

    # Ein Klick fokussiert das Feld und sonst nichts: keine Hoehenaenderung.
    app_page.locator("#questionInput").click()
    app_page.wait_for_timeout(300)
    clicked = _desktop_row_geometry(app_page)
    assert clicked["focused"] is True
    assert clicked["collapsedClass"] is False
    assert clicked["sectionHeight"] == row["sectionHeight"]
    assert clicked["field"]["h"] == 34

    # Ein kurzer Text bleibt in der einen Zeile — sonst haette der Composer bei
    # jedem angefangenen Wort die Form gewechselt.
    app_page.locator("#questionInput").type("Kurze Frage?")
    app_page.wait_for_timeout(200)
    short = _desktop_row_geometry(app_page)
    assert short["multiline"] is False
    assert short["attach"]["x"] < short["field"]["x"]


LONG_QUESTION = (
    "Welche der sechs Modelle sind sich bei dieser Frage eigentlich uneinig, "
    "und woran genau laesst sich das im direkten Vergleich der Antworten "
    "festmachen, ohne alle vollstaendig nebeneinander zu lesen?"
)


def test_desktop_long_question_takes_the_full_width_and_drops_the_buttons(app_page):
    """Eine lange Frage wurde in eine schmale Spalte
    neben (+), Modellwahl und Senden gequetscht. Ab der zweiten Zeile gilt
    deshalb die Chat-Client-Form — Text ueber die ganze Breite, Knopfzeile
    darunter. Kein "\\n" tippen: Enter sendet hier."""
    app_page.set_viewport_size({"width": 1440, "height": 900})
    app_page.evaluate("() => window.exitHeroMode()")
    app_page.wait_for_timeout(200)
    # Gleicher Inhalt vor und nach dem langen Entwurf. Im leeren Feld
    # nimmt das Demo-Angebot einen Teil der Textbreite ein.
    field = app_page.locator("#questionInput")
    field.fill("And tomorrow?")
    app_page.wait_for_timeout(250)
    one_row = _desktop_row_geometry(app_page)
    assert one_row["multiline"] is False
    field.select_text()
    field.type(LONG_QUESTION)
    app_page.wait_for_timeout(250)
    grown = _desktop_row_geometry(app_page)

    assert grown["multiline"] is True
    assert grown["field"]["h"] > one_row["field"]["h"]
    # Der Text nimmt die ganze Breite ...
    assert grown["field"]["w"] > one_row["field"]["w"] + 100
    # ... und jeder Knopf steht UNTER ihm, nicht daneben.
    for name in ("attach", "picker", "send"):
        assert grown[name]["y"] >= grown["field"]["bottom"] - 2, name
    # (+) bleibt links (der Modus steckt in seinem Menue);
    # Modelle und Senden stehen rechts.
    assert grown["attach"]["x"] < grown["picker"]["x"] < grown["send"]["x"]

    # Auch ein kurzer Rest passt wieder neben die Werkzeuge.
    field.fill("And tomorrow?")
    app_page.wait_for_timeout(200)
    shrunk = _desktop_row_geometry(app_page)
    assert shrunk["multiline"] is False
    assert shrunk["field"] == one_row["field"]
    assert shrunk["send"] == one_row["send"]

    app_page.evaluate(
        """() => {
          const q = document.getElementById("questionInput");
          q.value = "";
          q.dispatchEvent(new Event("input", { bubbles: true }));
        }"""
    )
    app_page.wait_for_timeout(200)
    emptied = _desktop_row_geometry(app_page)
    assert emptied["multiline"] is False
    assert emptied["field"]["h"] == 34
    assert emptied["attach"]["x"] < emptied["field"]["x"]


def test_desktop_composer_does_not_flip_forms_while_editing(app_page):
    """Die Umschaltung aendert die Breite des Feldes, und derselbe Text braucht
    breit oft eine Zeile weniger als schmal. Haengt der Ausstieg an der
    Zeilenzahl, springt der Composer im Grenzbereich bei JEDEM Tastendruck hin
    und her. Entscheidend ist der Platz zwischen den Werkzeugen."""
    app_page.set_viewport_size({"width": 1440, "height": 900})
    app_page.evaluate("() => window.exitHeroMode()")
    app_page.wait_for_timeout(200)

    app_page.locator("#questionInput").click()
    app_page.locator("#questionInput").fill(LONG_QUESTION)
    app_page.wait_for_timeout(250)
    assert _desktop_row_geometry(app_page)["multiline"] is True

    # Zeichen fuer Zeichen bis leer loeschen und dabei die Formwechsel zaehlen.
    flips = app_page.evaluate(
        """() => new Promise((resolve) => {
          const container = document.querySelector(".chat-input-container");
          let flips = 0;
          const observer = new MutationObserver(() => { flips += 1; });
          observer.observe(container, { attributes: true, attributeFilter: ["class"] });
          const q = document.getElementById("questionInput");
          const step = () => {
            // The field measures once per frame (Apple-Audit D3): the last
            // change lands in the frame after the last key press.
            if (!q.value.length) {
              requestAnimationFrame(() => requestAnimationFrame(() => { observer.disconnect(); resolve(flips); }));
              return;
            }
            q.value = q.value.slice(0, -1);
            q.dispatchEvent(new Event("input", { bubbles: true }));
            setTimeout(step, 0);
          };
          step();
        })"""
    )
    # Sobald der Text wieder zwischen die Werkzeuge passt, bleibt er dort.
    assert flips <= 1, f"Composer springt zwischen den Formen: {flips} Wechsel"
    assert _desktop_row_geometry(app_page)["multiline"] is False


def test_desktop_one_row_keeps_the_run_switch_and_attachments_usable(app_page):
    """Weil der Desktop-Composer nie mehr aufklappt, muss in der einen Zeile
    alles erreichbar bleiben: die Menues oeffnen direkt (statt dass ein Tap
    zuerst im Aufklappen versickert), und eine Anhangleiste bekommt ihre eigene
    Zeile UEBER der Eingabezeile, statt ausgeblendet zu bleiben."""
    app_page.set_viewport_size({"width": 1440, "height": 900})
    app_page.evaluate("() => window.exitHeroMode()")
    app_page.wait_for_timeout(200)

    app_page.locator(".composer-models .consensus-model .model-picker-display").click()
    picker_menu = (
        app_page.locator("#consensusModelDropdown").locator("xpath=..").locator(".model-picker-menu")
    )
    expect(picker_menu).to_have_class(re.compile(r"\bis-open\b"))
    assert app_page.evaluate(
        """() => {
          const b = document.querySelector(
            ".composer-models .consensus-model .model-picker-menu"
          ).getBoundingClientRect();
          return b.top >= 0 && b.bottom <= window.innerHeight;
        }"""
    ), "Preset-Menue muss im Viewport liegen"
    app_page.keyboard.press("Escape")

    app_page.locator(".chat-input-container .attach-trigger").click()
    expect(app_page.locator("#attachMenu")).to_be_visible()
    app_page.keyboard.press("Escape")

    # Anhaenge: eigene Zeile ueber dem Feld, nicht versteckt.
    app_page.evaluate(
        """() => {
          const bar = document.getElementById("attachmentBar");
          bar.hidden = false;
          bar.innerHTML = '<span class="attachment-chip">report.pdf</span>';
        }"""
    )
    app_page.wait_for_timeout(150)
    placement = app_page.evaluate(
        """() => {
          const bar = document.getElementById("attachmentBar");
          const b = bar.getBoundingClientRect();
          const f = document.getElementById("questionInput").getBoundingClientRect();
          return { visible: !!bar.offsetParent, aboveField: b.bottom <= f.top + 1 };
        }"""
    )
    assert placement["visible"] is True
    assert placement["aboveField"] is True


def test_mobile_composer_stays_small_when_scrolling_back_up(app_page):
    """Das Aufklappen beim Hochscrollen hat den
    Composer beim Zurueckblaettern wieder vor die Antwort geschoben. Nach
    unten zuklappen bleibt, nach oben passiert nichts."""
    app_page.set_viewport_size({"width": 390, "height": 844})
    app_page.evaluate("() => window.exitHeroMode()")
    _settle_composer(app_page)

    # Genug Seite zum Scrollen, dann runter und wieder hoch.
    app_page.evaluate(
        """() => {
          const filler = document.createElement("div");
          filler.id = "scrollFiller";
          filler.style.height = "2400px";
          document.querySelector(".container").prepend(filler);
          window.scrollTo(0, 1200);
        }"""
    )
    app_page.wait_for_timeout(120)
    app_page.evaluate("() => window.scrollTo(0, 0)")
    app_page.wait_for_timeout(200)
    _settle_composer(app_page)

    assert _composer_state(app_page)["collapsed"] is True

    # Und was ihn wirklich oeffnet, oeffnet ihn auch: das Tippen.
    app_page.locator("#questionInput").click()
    _settle_composer(app_page)
    assert _composer_state(app_page)["collapsed"] is False

    app_page.evaluate("() => document.getElementById('scrollFiller').remove()")


def test_typing_into_the_collapsed_composer_keeps_the_cursor_in_the_field(app_page):
    """Das Feld wuchs beim Antippen, der Cursor sprang
    aber sichtbar heraus. Ursache war die INLINE-Hoehe des Autosizers, die
    nach dem Umschalten stehenblieb — plus `parseFloat(minHeight) || 52`, das
    eine 0 als falsy verwirft. Beide Zustaende muessen zur Feldhoehe passen."""
    app_page.set_viewport_size({"width": 390, "height": 844})
    app_page.evaluate("() => window.exitHeroMode()")
    expect(app_page.locator("body")).to_have_class(
        re.compile(r"\bcomposer-collapsed\b")
    )
    _settle_composer(app_page)

    collapsed = app_page.evaluate(
        """() => {
          const input = document.getElementById("questionInput");
          return {
            inline: input.style.height,
            box: Math.round(input.getBoundingClientRect().height),
          };
        }"""
    )
    # Eingeklappt gilt die eine Zeile - nicht die stehengebliebene Vollhoehe;
    # am Handy die Zeile der 52px-Pille (38px, composer.css).
    assert collapsed["inline"] == "38px"
    assert collapsed["box"] == 38

    field = app_page.locator("#questionInput")
    field.click()
    field.type(
        "Und was bedeutet das fuer die zweite Jahreshaelfte, wenn die Modelle "
        "sich schon beim Jahr uneinig sind?"
    )
    # The field measures once per frame, before it is painted
    # (composer-autosize.js): read it as painted, not between the last key
    # and that frame (at 17px "sind?" wraps with the very last keys).
    app_page.evaluate("() => new Promise(resolve => requestAnimationFrame(() => resolve()))")

    typed = app_page.evaluate(
        """() => {
          const input = document.getElementById("questionInput");
          return {
            focused: document.activeElement === input,
            collapsed: document.body.classList.contains("composer-collapsed"),
            inline: input.style.height,
            box: Math.round(input.getBoundingClientRect().height),
            scrollTop: input.scrollTop,
            hiddenText: input.scrollHeight - input.clientHeight,
            caretAtEnd: input.selectionStart === input.value.length,
          };
        }"""
    )
    assert typed["focused"] is True
    assert typed["collapsed"] is False
    assert typed["caretAtEnd"] is True
    # Der getippte Text steht vollstaendig im sichtbaren Feld: nichts ist nach
    # oben weggescrollt, und die Inline-Hoehe entspricht der echten Box.
    assert typed["scrollTop"] == 0
    assert typed["hiddenText"] <= 1
    assert typed["box"] > 38
    assert typed["inline"] == f"{typed['box']}px"


def test_latex_is_typeset_after_markdown_rendering(app_page):
    result = app_page.evaluate(
        r"""async () => {
          const host = document.createElement("div");
          document.body.appendChild(host);
          window.injectMarkdown(
            host,
            String.raw`\[ \det(DF)\equiv -2 \] and \(F:\mathbb C^3\to\mathbb C^3\)`
          );
          // KaTeX loads with the first formula (Apple-Audit B12), then typesets.
          for (let i = 0; i < 300 && host.querySelectorAll(".katex").length < 2; i++) await new Promise(requestAnimationFrame);
          const result = {
            displays: host.querySelectorAll(".katex-display").length,
            expressions: host.querySelectorAll(".katex").length,
            errors: host.querySelectorAll(".katex-error").length,
            fontFamily: getComputedStyle(host.querySelector(".katex")).fontFamily,
          };
          host.remove();
          return result;
        }"""
    )
    assert result["displays"] == 1
    assert result["expressions"] == 2
    assert result["errors"] == 0
    assert "KaTeX" in result["fontFamily"]


def test_dollar_math_is_typeset_without_losing_the_result(app_page):
    """Die Modelle schreiben Inline-Math meist als "$...$" - und im selben
    Satz steht "$" als Waehrung. Beides muss durch Markdown UND KaTeX
    kommen: die Formel getypt (samt Prozentzeichen, das als roher
    TeX-Kommentar den Rest der Zeile verschluckt haette), der Betrag als
    Text."""
    result = app_page.evaluate(
        r"""async () => {
          const host = document.createElement("div");
          document.body.appendChild(host);
          window.injectMarkdown(
            host,
            String.raw`Von 5,7 Mrd. $ in Q1 auf 6,7 Mrd. $ in Q2, also $6{,}7 / 5{,}7 - 1 \approx 17{,}5\%$.`
          );
          for (let i = 0; i < 300 && !host.querySelector(".katex"); i++) await new Promise(requestAnimationFrame);
          const result = {
            expressions: host.querySelectorAll(".katex").length,
            errors: host.querySelectorAll(".katex-error").length,
            typeset: Array.from(host.querySelectorAll(".katex-html"))
              .map(node => node.textContent),
            plain: host.querySelector("p")?.firstChild?.textContent || "",
          };
          host.remove();
          return result;
        }"""
    )
    assert result["expressions"] == 1
    assert result["errors"] == 0
    assert "17,5%" in result["typeset"][0].replace(chr(0x2009), "").replace(" ", "")
    # Der Betrag bleibt Text - er darf nicht zur Formel zwischen zwei
    # Dollarzeichen werden.
    assert result["plain"].startswith("Von 5,7 Mrd. $ in Q1 auf 6,7 Mrd. $ in Q2, also ")


def test_consensus_citations_follow_terminal_punctuation(app_page):
    result = app_page.evaluate(
        """() => {
          const host = document.getElementById("consensusAnswerBody");
          window.App.state.set("currentEvidenceSources", [{
            id: "S1",
            title: "Example source",
            url: "https://example.org/source",
          }], "evidence");
          window.injectMarkdown(
            host,
            'Fact [S1]. Question [S1]? "Quote [S1]."'
          );
          return {
            text: host.textContent,
            previous: Array.from(host.querySelectorAll(".src-ref"))
              .map(ref => ref.previousSibling?.textContent || ""),
          };
        }"""
    )
    assert result["text"].strip() == 'Fact.example.org Question?example.org "Quote."example.org'
    assert result["previous"] == [".", "?", '."']


def test_usage_display_is_stable_and_updates_visible_quota_panel(app_page):
    """Antworten ohne Kontostand behalten den letzten Wert; Ring und Panel
    zeigen das eine Tokenkonto, der Ring ohne Zahl im Inneren."""
    app_page.evaluate(
        """() => {
          window.App.renderUsageDisplay({token_budget: {
            limit: 660000, used: 250800, estimated: 0, reserved: 0, remaining: 409200,
            revision: 3, day: '2099-01-01',
            run_estimates: {compare: 32000, consensus: 55000, deep_think: 150000}}});
          window.App.renderUsageDisplay({});
          window.App.sidebarQuota.setOpen(true);
        }"""
    )
    trigger = app_page.locator("#quotaTrigger")
    expect(trigger).to_have_attribute("aria-label", re.compile(r"^62% of today’s allowance left"))
    assert trigger.evaluate("element => element.textContent.trim()") == ""
    box = app_page.locator("#quotaTrigger .quota-ring").bounding_box()
    assert box is not None and box["width"] <= 20.5
    expect(app_page.locator("#quotaSources .limit-left")).to_have_text("62%")
    # What a run costs stands on the page in Settings, the figures of the
    # account there for admins only.
    expect(app_page.locator("#quotaSources .limits-notes")).to_have_count(0)
    app_page.locator("#quotaDetails").click()
    expect(app_page.locator("#settingsQuotaSources .limits-notes")).to_contain_text("A Compare run uses about")
    expect(app_page.locator("#settingsQuotaSources .admin-only")).to_be_hidden()


def test_empty_app_and_consensus_picker_do_not_scroll_unnecessarily(app_page):
    app_page.set_viewport_size({"width": 390, "height": 844})
    # The empty start screen is Agent's hero (every account has Agent; the
    # suite starts in Compare, whose start is the answer grid).
    app_page.evaluate("() => window.App.runMode.set('agent')")
    app_page.wait_for_function("() => document.body.classList.contains('is-hero')")
    _wait_for_composer_width(app_page)
    # Measured at rest, as for Compare below: for the first frames of the
    # mode change the page is 866px high (22px too many, also locally), and
    # the nightly runner measured just then. Only motion in
    # time settles: the starters' fade runs on their own scroll timeline and
    # never finishes.
    app_page.wait_for_function("() => !document.body.classList.contains('agent-mode-transitioning')"
                               " && !document.body.classList.contains('comparison-layout-changing')"
                               " && !document.body.classList.contains('composer-gliding')")
    app_page.evaluate("""() => Promise.all(document.querySelector('.input-section').getAnimations({subtree: true})
      .filter(a => a.timeline === document.timeline && a.effect.getComputedTiming().iterations !== Infinity)
      .map(a => a.finished.catch(() => null)))""")
    page_metrics = app_page.evaluate(
        """() => ({
          scrollHeight: document.documentElement.scrollHeight,
          clientHeight: document.documentElement.clientHeight,
          scrollWidth: document.documentElement.scrollWidth,
          clientWidth: document.documentElement.clientWidth,
        })"""
    )
    assert page_metrics["scrollHeight"] <= page_metrics["clientHeight"]
    assert page_metrics["scrollWidth"] <= page_metrics["clientWidth"]

    control_metrics = app_page.evaluate(
        """() => {
          const sendSlot = """ + SEND_SLOT_JS + """;
          return [document.getElementById("attachTrigger"), sendSlot()].map(element => {
            const rect = element.getBoundingClientRect();
            return { id: element.id, top: rect.top, height: rect.height, center: rect.top + rect.height / 2 };
          });
        }"""
    )
    centers = [control["center"] for control in control_metrics]
    assert max(centers) - min(centers) <= 1, control_metrics
    # A phone draws (+) and Send 38px, in its 52px pill (composer.css).
    assert all(control["height"] == 38 for control in control_metrics), control_metrics
    assert control_metrics[0]['top'] >= app_page.locator('#questionInput').bounding_box()['y']

    sidebar = app_page.locator(".sidebar")
    expect(sidebar).to_have_attribute("aria-hidden", "true")
    assert sidebar.evaluate("element => element.inert") is True
    app_page.locator(".app-nav-float .sidebar-toggle").click()
    expect(sidebar).not_to_have_attribute("aria-hidden", "true")
    assert sidebar.evaluate("element => element.inert") is False
    # A phone's Chats screen has no cross of its own (the drawer goes with a
    # tap beside it, a swipe or Escape).
    app_page.keyboard.press("Escape")
    expect(sidebar).to_have_attribute("aria-hidden", "true")
    assert sidebar.evaluate("element => element.inert") is True

    # Compare's model picker fits the phone as well; on phones its models
    # stand between (+) and Send, on their line.
    app_page.evaluate("() => window.App.runMode.set('compare')")
    app_page.wait_for_function("() => document.body.classList.contains('direct-comparison-preview')"
                               " && !document.body.classList.contains('comparison-layout-changing')"
                               " && !document.body.classList.contains('composer-gliding')")
    app_page.evaluate("""() => Promise.all(document.querySelector('.input-section').getAnimations({subtree: true})
      .filter(a => a.effect.getComputedTiming().iterations !== Infinity).map(a => a.finished.catch(() => null)))""")
    plus = app_page.locator('#attachTrigger').bounding_box()
    models = app_page.locator('.composer-models').bounding_box()
    assert abs(models['y'] + models['height'] / 2 - (plus['y'] + plus['height'] / 2)) <= 1
    app_page.locator(".consensus-model .model-picker-display").click()
    menu_metrics = app_page.locator(".consensus-model .model-picker-menu").evaluate(
        """element => ({
          scrollWidth: element.scrollWidth,
          clientWidth: element.clientWidth,
          overflowX: getComputedStyle(element).overflowX,
          left: element.getBoundingClientRect().left,
          right: element.getBoundingClientRect().right,
          viewportWidth: document.documentElement.clientWidth,
          documentWidth: document.documentElement.scrollWidth,
        })"""
    )
    assert menu_metrics["scrollWidth"] <= menu_metrics["clientWidth"]
    assert menu_metrics["overflowX"] == "hidden"
    assert menu_metrics["left"] >= 0
    assert menu_metrics["right"] <= menu_metrics["viewportWidth"]
    assert menu_metrics["documentWidth"] <= menu_metrics["viewportWidth"]
    # On a phone the picker is a sheet over its own chip: Escape closes it.
    app_page.keyboard.press("Escape")
    expect(app_page.locator(".consensus-model .model-picker-menu")).to_be_hidden()


def test_send_question_streams_all_models(app_page):
    """Kern-Flow: Frage senden -> alle Modelle streamen (Zwischenzustand
    sichtbar) und rendern die finale Mock-Antwort."""
    _send_question(app_page)
    expect(app_page).to_have_title(f"{QUESTION} | consens.io")

    # Streaming-Zwischenzustand: Anfang der Antwort sichtbar, Ende noch nicht
    # (MOCK_LLM_DELAY_MS drosselt die Deltas auf ~400ms pro Antwort).
    app_page.wait_for_function(
        """() => {
          const el = document.getElementById("openaiResponse");
          const text = el ? el.innerText : "";
          return text.includes("OpenAI mock answer") && !text.includes("330 metres tall");
        }""",
        timeout=15000,
    )

    _wait_for_all_final_answers(app_page)


def test_compare_stays_a_direct_six_answer_comparison(app_page):
    """Compare is a terminal fan-out: no guided workflow or judge."""
    consensus_requests = []
    app_page.on(
        "request",
        lambda request: consensus_requests.append(request.url)
        if request.url.endswith("/consensus")
        else None,
    )
    app_page.set_viewport_size({"width": 1280, "height": 800})
    app_page.locator("#attachTrigger").click()
    app_page.locator('#runModeControl [data-value="compare"]').click()
    expect(app_page.locator("#runModeSelect")).to_have_value("compare")
    expect(app_page.locator("#runModeSetting")).to_have_value("compare")

    _send_question(app_page)
    _wait_for_all_final_answers(app_page)
    app_page.wait_for_timeout(1500)

    expect(app_page.locator("body")).to_have_class(
        re.compile(r"\bdirect-comparison-active\b")
    )
    expect(app_page.locator("#threadAsk")).to_be_visible()
    expect(app_page.locator("#consensusRun")).to_have_count(0)
    expect(app_page.locator("#consensusOutput")).to_be_hidden()
    expect(app_page.locator("#consensusAnswerBody .cx-claim, #consensusAnswerBody .claim-badge")).to_have_count(0)
    expect(app_page.locator("#differencesCards")).to_be_hidden()
    for _, response_id, _ in PROVIDERS.values():
        provider = app_page.locator(f"#{response_id}").get_attribute('data-model')
        expect(app_page.locator(f'.is-direct .answer-reader-body[data-provider="{provider}"]')).to_be_visible()

    layout = app_page.evaluate(
        """() => {
          const input = document.querySelector('.input-section').getBoundingClientRect();
          const responses = document.querySelector('.response-section').getBoundingClientRect();
          return { inputBottom: input.bottom, responsesTop: responses.top };
        }"""
    )
    assert layout["inputBottom"] > layout["responsesTop"]
    assert consensus_requests == []


def test_split_claim_uses_visible_dissent_palette_and_neutral_count(app_page):
    """Split support uses a visible dissent background while the count stays
    neutral. The main mock covers overlap with a contradiction, so this
    distinct renderer fixture supplies a split claim without a difference."""
    app_page.evaluate(
        """() => {
          document.getElementById("consensusAnswerBody").innerHTML =
            "<p>The tower stands 330 metres tall today.</p>";
          window.renderConsensusInsights({
            claims: [{
              anchor: "stands 330 metres tall",
              agree: ["OpenAI", "Gemini"],
              dissent: [{model: "grok", quote: "324 metres"},
                        {model: "claude", quote: "300 metres"}]
            }],
            differences: [],
            models_compared: ["OpenAI", "Gemini", "Grok", "Anthropic"]
          }, 4);
        }"""
    )
    marked = app_page.locator("#consensusAnswerBody .cx-claim").first
    assert "is-split" in (marked.get_attribute("class") or "")
    expect(app_page.locator("#consensusAnswerBody .claim-ratio")).to_have_text("2/4")
    # Die geteilte Passage traegt eine Punktlinie, keine Flaeche (die zeigt
    # sich erst unter dem Zeiger); das Badge bleibt lesbar neutral und folgt
    # seinem Theme-Token, nicht einem RGB-Verhaeltnis.
    tones = app_page.evaluate(
        """() => {
          const color = token => {
            const probe = document.createElement('span');
            probe.style.backgroundColor = `var(${token})`;
            document.body.append(probe);
            const value = getComputedStyle(probe).backgroundColor;
            probe.remove();
            return value;
          };
          const span = document.querySelector("#consensusAnswerBody .cx-claim");
          const badge = document.querySelector("#consensusAnswerBody .claim-badge");
          const style = getComputedStyle(span);
          return {
            mark: style.backgroundColor,
            line: [style.textDecorationLine, style.textDecorationStyle],
            badge: getComputedStyle(badge).color,
            expectedBadge: color('--ink-2'),
          };
        }"""
    )
    assert tones['mark'] in ('transparent', 'rgba(0, 0, 0, 0)')
    assert tones['line'] == ['underline', 'dotted']
    assert tones['badge'] == tones['expectedBadge']


def test_claim_hover_keeps_silent_models_available_on_demand(app_page):
    _show_insight_fixture(app_page)
    app_page.evaluate(
        """() => {
          document.getElementById("consensusAnswerBody").innerHTML =
            "<p>The tower is 330 metres tall.</p>";
          window.renderConsensusInsights({
            claims: [{
              anchor: "The tower is 330 metres tall.",
              agree: ["OpenAI", "Gemini"],
              dissent: []
            }],
            differences: [],
            models_compared: ["OpenAI", "Gemini", "Grok", "Anthropic"]
          }, 4);
        }"""
    )
    badge = app_page.locator("#consensusAnswerBody .claim-badge")
    expect(badge).to_have_text("2/2")
    app_page.locator('#consensusAnswerBody .cx-claim').hover()
    preview = app_page.locator(".insight-preview")
    expect(preview).to_be_visible()
    expect(preview).to_contain_text("Not addressed")
    expect(preview).to_contain_text("Grok")
    expect(preview).to_contain_text("Claude")

    badge.dispatch_event("click")
    # The card keeps the silent models in one quiet line, never as votes.
    not_addressed = app_page.locator("#claimPopover .cx-card-aside")
    expect(not_addressed).to_have_count(1)
    expect(not_addressed.locator(".cx-card-aside-label")).to_have_text("Not addressed")
    expect(not_addressed.locator(".cx-card-aside-names")).to_have_text("Grok, Claude")


def test_repeated_sentence_claim_marks_the_requested_occurrence(app_page):
    app_page.evaluate(
        """() => {
          document.getElementById("consensusAnswerBody").innerHTML =
            '<p><span id="firstCopy"><strong>This remains uncertain.</strong></span>'
            + '<sup class="src-ref">1</sup> '
            + '<span id="secondCopy">This remains uncertain.</span>'
            + '<sup class="src-ref">2</sup></p>';
          window.renderConsensusInsights({
            claims: [{
              anchor: "This remains uncertain.[S2]",
              sentence_id: 2,
              anchor_occurrence: 1,
              agree: ["openai", "gemini"],
              dissent: []
            }],
            differences: [],
            models_compared: ["openai", "gemini"]
          }, 2);
        }"""
    )
    expect(app_page.locator("#firstCopy .cx-claim")).to_have_count(0)
    expect(app_page.locator("#secondCopy .cx-claim")).to_have_count(1)


def test_claim_anchor_with_markdown_syntax_marks_the_rendered_sentence(app_page):
    """Anker sind woertliche Kopien aus dem MARKDOWN-Quelltext ("1. **World
    class:** about 1,300 watts"), markiert und angezeigt wird aber der
    GERENDERTE Text. Ohne Entfernen der Auszeichnung fand der Anker seine
    Stelle nie und landete mitsamt sichtbarer Sternchen in der Fallback-Liste
    "Key claims"."""
    app_page.evaluate(
        """() => {
          document.getElementById("consensusAnswerBody").innerHTML =
            "<ol><li><strong>World class:</strong> about 1,300 to 1,500 watts.</li></ol>";
          window.renderConsensusInsights({
            claims: [{
              anchor: "1. **World class:** about 1,300 to 1,500 watts.",
              agree: [{model: "openai"}, {model: "gemini"}, {model: "grok"}],
              dissent: [{model: "claude", quote: "**about 1,200 watts**"}]
            }],
            differences: [],
            models_compared: ["openai", "gemini", "grok", "claude"]
          }, 4);
        }"""
    )
    # Der Anker haengt jetzt am Satz - die Fallback-Liste bleibt leer. Die
    # Markierung laeuft ueber die <strong>-Grenze und damit ueber mehrere
    # Textknoten, ist also bewusst nicht ein einzelner Span.
    marked = app_page.locator("#consensusAnswerBody .cx-claim")
    assert marked.count() >= 1
    assert "World class" in "".join(marked.all_inner_texts())
    expect(app_page.locator("#consensusClaimsFallback")).to_be_hidden()
    expect(app_page.locator("#consensusAnswerBody .claim-ratio")).to_have_text("3/4")

    # Und wo der Anker doch als Text erscheint, als sicheres Inline-Markdown
    # statt mit sichtbaren Sternchen. dispatch_event ist hier bewusst: Das
    # isolierte Renderer-Fixture haelt den aeusseren Ergebniscontainer hidden.
    app_page.locator("#consensusAnswerBody .claim-badge").dispatch_event("click")
    # The answer's side first, then the dissent's quote.
    sides = app_page.locator("#claimPopover .cx-card-claim")
    claim_text = sides.first
    expect(claim_text).to_be_visible()
    assert "*" not in claim_text.inner_text()
    expect(claim_text.locator("strong")).to_have_text("World class:")
    expect(sides.nth(1)).to_have_text("about 1,200 watts")
    expect(sides.nth(1).locator("strong")).to_have_text("about 1,200 watts")

    # Ein wirklich nicht auffindbarer Anker bleibt als Key-Claims-Fallback
    # sichtbar, rendert die Auszeichnung dort aber ebenfalls korrekt.
    app_page.evaluate(
        """() => {
          window.renderConsensusInsights({
            claims: [{
              anchor: "2. **Unmatched claim:** still readable.",
              agree: [{model: "openai"}],
              dissent: []
            }],
            differences: [],
            models_compared: ["openai"]
          }, 1);
        }"""
    )
    fallback = app_page.locator("#consensusClaimsFallback")
    assert fallback.get_attribute("hidden") is None
    expect(fallback.locator("strong")).to_have_text("Unmatched claim:")
    assert "*" not in fallback.inner_text()


def test_key_claim_fallback_renders_source_tags_as_citations(app_page):
    """Ein Anker ist woertlicher Konsenstext und traegt dessen Quellentags. In
    der Fallback-Liste "Key claims" stand die rohe Klammer "[S2]" mitten im
    Satz, waehrend derselbe Tag im Fliesstext laengst eine hochgestellte
    Fussnote ist."""
    app_page.evaluate(
        """() => {
          window.App.state.set("currentEvidenceSources", [
            { id: "S1", title: "First source", url: "https://example.org/one" },
            { id: "S2", title: "Second source", url: "https://example.net/two" }
          ], "evidence");
          document.getElementById("consensusAnswerBody").innerHTML =
            "<p>Something else entirely.</p>";
          window.renderConsensusInsights({
            claims: [{
              anchor: "The broadcast runs until 22:55.[S2]",
              agree: [{model: "openai"}],
              dissent: []
            }],
            differences: [],
            models_compared: ["openai"]
          }, 1);
        }"""
    )
    fallback = app_page.locator("#consensusClaimsFallback")
    assert fallback.get_attribute("hidden") is None
    assert "[S2]" not in fallback.inner_text()

    # Dieselbe Form wie im Konsenstext: die Quellen-Pille, verlinkt auf die
    # Quelle hinter GENAU dieser Nummer.
    ref = fallback.locator(".src-ref")
    expect(ref).to_have_count(1)
    expect(ref).to_have_attribute("data-source-number", "2")
    expect(ref).to_have_text("example.net")
    assert ref.get_attribute("href") == "https://example.net/two"


def test_two_claims_in_one_paragraph_mark_their_own_sentence(app_page):
    """Mit dem Satz-Index ist der Anker ein GANZER Satz. sentenceBounds dehnte
    ihn trotzdem bis zum naechsten Satzende weiter - der erste Satz verschluckte
    damit den zweiten, beide Claims landeten auf derselben Markierung und im
    Absatz blieb nur ein Badge stehen."""
    app_page.evaluate(
        """() => {
          document.getElementById("consensusAnswerBody").innerHTML =
            "<p>The tower is 330 metres tall. It was finished in 1889.</p>";
          window.renderConsensusInsights({
            claims: [
              {anchor: "The tower is 330 metres tall.",
               agree: [{model: "openai"}, {model: "gemini"}], dissent: []},
              {anchor: "It was finished in 1889.",
               agree: [{model: "openai"}],
               dissent: [{model: "grok", quote: "finished in 1887"}]}
            ],
            differences: [],
            models_compared: ["openai", "gemini", "grok"]
          }, 3);
        }"""
    )
    marked = app_page.locator("#consensusAnswerBody .cx-claim")
    expect(marked).to_have_count(2)
    assert marked.nth(0).inner_text() == "The tower is 330 metres tall."
    assert marked.nth(1).inner_text() == "It was finished in 1889."
    expect(app_page.locator("#consensusAnswerBody .claim-badge")).to_have_count(2)
    expect(app_page.locator("#consensusClaimsFallback")).to_be_hidden()


def test_contradiction_keeps_the_visible_control_on_a_shared_sentence(app_page):
    """Da die Claims jeden pruefbaren Satz abdecken, traegt ein strittiger
    Satz fast immer AUCH ein Claim-Badge. Solange dort das Badge gewann,
    verschwand praktisch jeder Widerspruch aus dem Text: der strittige
    Satz sah aus wie jeder andere und der Klick darauf oeffnete "4 of 6 models
    agree" statt der Widerspruchs-Karte."""
    _show_insight_fixture(app_page)
    app_page.evaluate(
        """() => {
          document.getElementById("consensusAnswerBody").innerHTML =
            "<p>Der Break-even liegt bei 50.000 km. Der Strommix ist entscheidend.</p>";
          window.renderConsensusInsights({
            claims: [
              {anchor: "Der Break-even liegt bei 50.000 km.",
               agree: [{model:"openai"},{model:"gemini"},{model:"mistral"},{model:"claude"}],
               dissent: [{model:"grok", quote:"eher 80.000 km"},{model:"deepseek", quote:"eher 90.000"}]},
              {anchor: "Der Strommix ist entscheidend.",
               agree: [{model:"openai"},{model:"gemini"},{model:"grok"}], dissent: []}
            ],
            differences: [
              {claim: "Break-even-Kilometer", consensus_anchor: "Der Break-even liegt bei 50.000 km.",
               type: "contradiction", severity: "major",
               positions: [
                 {stance:"50.000 km", models:["openai"], quote:"rund 50.000"},
                 {stance:"80.000 km", models:["grok"], quote:"eher 80.000 km"}
               ]}
            ],
            models_compared: ["openai","gemini","mistral","claude","grok","deepseek"]
          }, 6);
        }"""
    )
    # Das isolierte Renderer-Fixture haelt den aeusseren Ergebniscontainer
    # hidden — gemessen wird deshalb der DOM-Zustand, den der Code selbst
    # setzt, nicht die CSS-Sichtbarkeit.
    state = app_page.evaluate(
        """() => {
          const body = document.getElementById("consensusAnswerBody");
          const passage = body.querySelector(".cx-claim.is-major");
          return {
            markerSuppressed: !passage || passage.getAttribute("role") !== "button"
              || passage.getAttribute("tabindex") !== "0",
            badges: Array.from(body.querySelectorAll(".claim-badge"))
              .map(b => b.textContent)
          };
        }"""
    )
    # Auf dem strittigen Satz bleibt die Passage das Steuerelement ...
    assert state["markerSuppressed"] is False, "Widerspruch darf nicht zurueckgedraengt werden"
    # ... und das Claim-Badge tritt dort zurueck. Der unstrittige Satz behaelt
    # seins, es bleibt also bei genau EINEM Steuerelement pro Satz.
    assert state["badges"] == ["3/3"], state["badges"]

    # Und der Klick auf den strittigen Satz haelt dessen Karte fest: der
    # Widerspruch als zwei Seiten, nicht als Zustimmungsquote. Ihre
    # Fusszeile fuehrt zur Widerspruchs-Karte in der Schublade.
    app_page.evaluate(
        """() => document.querySelectorAll("#consensusAnswerBody .cx-claim")[0].click()"""
    )
    popover = app_page.locator("#claimPopover")
    expect(popover).to_be_visible()
    expect(popover.locator(".cx-card-claim")).to_have_text(["50.000 km", "80.000 km"])
    expect(popover.locator(".cx-card-vs")).to_have_count(1)
    expect(popover).not_to_contain_text("support")
    popover.locator('.cx-card-action[data-section="differences"]').click()
    expect(app_page.locator('#modelAnswerReader')).to_be_visible()
    expect(app_page.locator('#answerReaderInspector .diff-card.is-contradiction')).to_contain_text('Break-even-Kilometer')
    expect(popover).to_be_hidden()


def test_emphasis_marker_still_yields_to_the_claim_badge(app_page):
    """Nur Widersprueche gewinnen. Eine blosse Gewichtungs-Differenz ist die
    schwaechere Aussage als die Stuetzungsquote und tritt weiter zurueck."""
    _show_insight_fixture(app_page)
    app_page.evaluate(
        """() => {
          document.getElementById("consensusAnswerBody").innerHTML =
            "<p>Der Strommix ist entscheidend.</p>";
          window.renderConsensusInsights({
            claims: [{anchor: "Der Strommix ist entscheidend.",
                      agree: [{model:"openai"},{model:"gemini"}],
                      dissent: [{model:"grok", quote:"nachrangig"}]}],
            differences: [
              {claim: "Gewichtung des Strommix", consensus_anchor: "Der Strommix ist entscheidend.",
               type: "emphasis",
               positions: [{stance:"zentral", models:["openai"], quote:"zentral"},
                           {stance:"nachrangig", models:["grok"], quote:"nachrangig"}]}
            ],
            models_compared: ["openai","gemini","grok"]
          }, 3);
        }"""
    )
    # Bei verborgenen Quoten bleibt die Passage das zugängliche Claimziel;
    # die schwächere Emphasis darf deren Aktion nicht übernehmen.
    claim_control = app_page.evaluate(
        """() => {
          const passage = document.querySelector("#consensusAnswerBody .cx-claim");
          const active = passage.cxGroup.controls.find(item => !item.suppressed);
          return { role: passage.getAttribute('role'), tabindex: passage.getAttribute('tabindex'),
            claim: active.el.classList.contains('claim-badge'),
            suppressedDifference: passage.cxGroup.controls.some(item => item.isPassage && item.suppressed) };
        }"""
    )
    expect(app_page.locator("#consensusAnswerBody .claim-badge")).to_have_count(1)
    assert claim_control == {'role': 'button', 'tabindex': '0', 'claim': True, 'suppressedDifference': True}

    # Und der Klick auf den Satz oeffnet dann auch das Agreement-Popover,
    # nicht die zurueckgetretene Emphasis-Karte.
    app_page.evaluate(
        """() => document.querySelector("#consensusAnswerBody .cx-claim").click()"""
    )
    expect(app_page.locator("#claimPopover")).to_be_visible()


def test_claim_anchor_with_source_tag_still_marks_its_sentence(app_page):
    """Im Konsens-Markdown steht "...330 metres tall.[S1]", im DOM ist daraus
    ein uebersprungener .src-ref-Chip geworden. Ein Anker mit Tag fand seine
    Stelle deshalb nie - und das traf ausgerechnet die zentralen Faktensaetze,
    an die der Consensus-Prompt die Tags haengt."""
    app_page.evaluate(
        """() => {
          document.getElementById("consensusAnswerBody").innerHTML =
            "<p>The tower is 330 metres tall.<a class=\\"src-ref\\" href=\\"#\\">1</a>"
            + " It was finished in 1889.</p>";
          window.renderConsensusInsights({
            claims: [{
              anchor: "The tower is 330 metres tall.[S1]",
              agree: [{model: "openai"}, {model: "gemini"}],
              dissent: []
            }],
            differences: [],
            models_compared: ["openai", "gemini"]
          }, 2);
        }"""
    )
    marked = app_page.locator("#consensusAnswerBody .cx-claim")
    expect(marked).to_have_count(1)
    assert marked.first.inner_text() == "The tower is 330 metres tall."
    expect(app_page.locator("#consensusClaimsFallback")).to_be_hidden()


def _agent_watch_routes(page, *, watches, active_count=0, active_limit=2, created=None):
    """The Watches page's reads (a Watch runs the Agent):
    the account's Watches, the archive and Telegram, all answered here."""
    import json as _json

    def agent_watches(route):
        if route.request.method == "POST":
            body = route.request.post_data_json
            watch = {"id": "new1", "chat_id": "n" * 32, "turn_id": "", "bookmark_id": "agent_watch_new", "task": body["task"],
                     "goal": body.get("goal") or "", "status": "active", "interval": body["interval"],
                     "run_time": body.get("run_time") or "", "run_weekday": "", "timezone": body.get("timezone") or "",
                     "next_run_at": "2026-01-01T00:00:00+00:00", "created_at": "2026-01-01T00:00:00+00:00",
                     "runs": 0, "last_run": None, "ended": "", "unread": False, "email_enabled": True,
                     "telegram_enabled": True, "image": None}
            if created is not None:
                created.append(body)
            watches.insert(0, watch)
            return route.fulfill(status=201, content_type="application/json", body=_json.dumps({"watch": watch}))
        return route.fulfill(status=200, content_type="application/json", body=_json.dumps({
            "watches": watches, "intervals": ["daily", "weekly"], "active_count": active_count + len(watches),
            "active_limit": active_limit}))

    page.route("**/agent/watches", agent_watches)
    page.route("**/agent/watches?*", agent_watches)
    page.route("**/api/my/watches", lambda route: route.fulfill(
        status=200, content_type="application/json",
        body='{"status":"success","watches":[],"limits":{"plan":"free","active_count":0,"active_limit":1},"archived":true}'))
    page.route("**/api/my/telegram", lambda route: route.fulfill(
        status=200, content_type="application/json",
        body='{"status":"success","telegram":{"configured":false,"connected":false}}'))


def test_the_empty_watches_page_is_the_field_and_it_starts_a_watch_of_its_own(app_page):
    """With no Watch the Watches page is one question
    and one field (no button of its own), which asks for a sentence before
    it sends anything; the started Watch is on the page at once, its first
    look under way in a chat of its own."""
    created = []
    _agent_watch_routes(app_page, watches=[], created=created)
    app_page.click("#viewSwitchWatches")
    expect(app_page.locator(".aw-hero-title")).to_have_text("What should the Agent keep an eye on?")
    expect(app_page.locator("#watchDashNew")).to_be_hidden()
    field = app_page.locator(".aw-hero .wc")
    task = field.locator(".wc-task")
    task.fill("Short")
    task.press("Enter")
    expect(field.locator(".wc-error")).to_have_text("Say in a sentence what the Agent should do.")
    assert created == []

    task.fill("Tell me when registration for IRONMAN Hamburg 2027 opens.")
    field.locator(".wc-goal-add").click()
    app_page.keyboard.type("registration is open")
    field.locator(".wc-when").click()
    field.locator('.wc-segment[data-interval="weekly"]').click()
    expect(field.locator(".wc-time")).to_be_visible()
    task.press("Enter")
    row = app_page.locator('.aw-row[data-watch-id="new1"]')
    expect(row).to_be_visible()
    expect(row.locator(".aw-line")).to_have_text("Its first look is under way.")
    assert created[0]["task"] == "Tell me when registration for IRONMAN Hamburg 2027 opens."
    assert created[0]["goal"] == "registration is open"
    assert created[0]["interval"] == "weekly" and "chat_id" not in created[0]


def test_watch_limit_is_said_in_the_field_before_any_typing(app_page):
    _agent_watch_routes(app_page, watches=[], active_count=2, active_limit=2)
    app_page.click("#viewSwitchWatches")
    app_page.locator(".aw-hero .wc-task").click()
    expect(app_page.locator(".aw-hero .wc-error")).to_have_text("All your Watches are in use. End one first.")


def test_exclude_model_toggles_excluded_class(app_page):
    """Modell ausschliessen: Checkbox aus -> Response-Box bekommt .excluded,
    wieder an -> Klasse verschwindet."""
    _select_all_models(app_page)

    app_page.evaluate("() => document.getElementById('selectGrok').click()")
    app_page.wait_for_function(
        "() => document.getElementById('grokResponse').classList.contains('excluded')",
        timeout=5000,
    )

    app_page.evaluate("() => document.getElementById('selectGrok').click()")
    app_page.wait_for_function(
        "() => !document.getElementById('grokResponse').classList.contains('excluded')",
        timeout=5000,
    )


def test_theme_toggle(app_page):
    """Erscheinungsbild in den Einstellungen: Die Wahl gilt sofort und wird
    gemerkt, „Automatisch“ vergisst sie wieder."""
    initially_dark = app_page.evaluate("() => document.body.classList.contains('dark-mode')")

    # Die Auswahl steht in den Settings; das Zahnrad sitzt in
    # der Sidebar-Fußzeile und braucht die geöffnete Sidebar. Auf Desktop-
    # Breiten (Push-Modus ab 1100px) ist sie standardmäßig schon offen —
    # nur öffnen, wenn sie tatsächlich zu ist.
    app_page.evaluate(
        """() => {
          const sidebar = document.querySelector(".sidebar");
          if (sidebar && sidebar.classList.contains("collapsed")) {
            document.getElementById("toggleSidebarButton").click();
          }
        }"""
    )
    app_page.click("#editSystemPromptBtn")
    app_page.click("#settingsTabDisplay")
    app_page.select_option("#themeSelect", "light" if initially_dark else "dark")
    app_page.wait_for_function(
        "(wasDark) => document.body.classList.contains('dark-mode') !== wasDark",
        arg=initially_dark,
        timeout=5000,
    )
    stored = app_page.evaluate("() => localStorage.getItem('theme')")
    assert stored == ('light' if initially_dark else 'dark')

    app_page.select_option("#themeSelect", "")
    app_page.wait_for_function(
        "(wasDark) => document.body.classList.contains('dark-mode') === wasDark",
        arg=initially_dark,
        timeout=5000,
    )
    # Modal wieder schliessen, damit Folgetests keine ueberdeckte Seite sehen.
    app_page.click("#closeSystemPromptModal")
    expect(app_page.locator("#systemPromptModal")).to_be_hidden()


def test_consensus_presets_apply_full_model_sets_and_gate_thorough(app_page):
    """Daily/Open Models sind vollstaendige Model-Sets; High Quality bleibt fuer Free
    sichtbar, oeffnet mit Pro-Badge aber den Kosten-Hinweis statt eines Kaufdialogs."""
    result = app_page.evaluate(
        """() => {
          window.updateUserTierUI('free', true);
          window.updatePremiumModelsState(false);
          localStorage.setItem("pref_consensus_preset", "balanced");
          window.restoreModelSelections();
          const consensus = document.getElementById("consensusModelDropdown");
          consensus._customModelPicker.displayButton.click();
          const fast = consensus._customModelPicker.menu.querySelector('[data-preset="fast"]');
          // Who answers: one provider mark per model, decorative for screen readers.
          const marks = fast.querySelector('.model-picker-preset-marks');
          const markCount = marks ? marks.querySelectorAll('.model-picker-preset-mark img').length : 0;
          const marksHidden = marks?.getAttribute('aria-hidden') === 'true';
          fast.click();
          const configured = window.CONSENSUS_PRESETS.find(preset => preset.id === "fast");
          const actual = Object.fromEntries(window.App.modelPrefs
            .filter(pref => document.getElementById(pref.checkId).checked)
            .map(pref => [pref.provider, document.getElementById(pref.selectId).value]));

          consensus._customModelPicker.displayButton.click();
          const thorough = consensus._customModelPicker.menu.querySelector('[data-preset="thorough"]');
          const understandableLabel = thorough.textContent.includes('High Quality');
          const hasProBadge = !!thorough.querySelector('.model-picker-pro-badge');
          thorough.click();
          return {
            actual,
            expected: configured.models,
            consensus: consensus.value,
            expectedConsensus: configured.consensus_model,
            storedPreset: localStorage.getItem("pref_consensus_preset"),
            understandableLabel,
            hasProBadge,
            markCount,
            marksHidden,
            proModalOpen: document.getElementById("proFeatureModal").open,
            featureNotice: document.querySelector("#appToasts .toast")?.textContent || "",
          };
        }"""
    )
    assert result["actual"] == result["expected"] == {"anthropic": "claude-haiku-5.5", "openai": "gpt-6-luna"}
    assert result["consensus"] == result["expectedConsensus"]
    assert result["storedPreset"] == "fast"
    assert result["understandableLabel"]
    assert result["hasProBadge"]
    assert result["markCount"] == len(result["expected"])
    assert result["marksHidden"]
    assert result["proModalOpen"] is False
    assert "High Quality mode" in result["featureNotice"]

    app_page.evaluate(
        """() => {
          document.getElementById("keepFreeBtn").click();
          const pref = window.App.modelPrefs[0];
          const select = document.getElementById(pref.selectId);
          const alternative = Array.from(select.options).find(option =>
            !option.disabled && option.value !== select.value
          );
          if (alternative) {
            select.value = alternative.value;
            select.dispatchEvent(new Event("change", { bubbles: true }));
          }
        }"""
    )
    assert app_page.evaluate("() => localStorage.getItem('pref_consensus_preset')") == "custom"
    app_page.evaluate(
        """() => {
          for (const pref of window.App.modelPrefs) {
            localStorage.removeItem("pref_select_" + pref.key);
          }
          localStorage.removeItem("pref_select_consensus");
          localStorage.removeItem("pref_consensus_preset");
          window.updatePremiumModelsState(false, false);
        }"""
    )


def test_attachment_pauses_deepseek_and_restores_previous_selection(app_page):
    """Echte Anhaenge nehmen DeepSeek temporaer aus dem Fan-out; reine
    Bookmark-Metadaten tun das nicht und die Nutzerwahl bleibt erhalten."""
    result = app_page.evaluate(
        """() => {
          const checkbox = document.getElementById("selectDeepSeek");
          window.App.setModelSelectionState("deepseekResponse", true, { persist: true, animate: false });
          window.App.markConsensusPresetCustom();
          const persistedBefore = JSON.stringify(window.App.userSettings.get("compare_models"));

          window.pendingAttachments = [{
            name: "brief.pdf",
            mime: "application/pdf",
            size: 128,
            data: "JVBERi0xLjcK",
          }];
          window.renderAttachmentChips();
          const whileAttached = {
            checked: checkbox.checked,
            disabled: checkbox.disabled,
            notice: document.getElementById("attachmentProviderNotice")?.textContent || "",
            responseExcluded: document.getElementById("deepseekResponse").classList.contains("excluded"),
            pickerText: document.querySelector(
              ".consensus-model .model-picker-display-text"
            )?.textContent || "",
          };

          // /prepare liefert den autoritativen Tier-Status und loest genau
          // diesen Restore aus. Der gespeicherte DeepSeek-Wert darf die
          // Attachment-Sperre dabei nicht ueberschreiben.
          window.updatePremiumModelsState(window.isUserPro === true);
          const afterTierRefresh = {
            checked: checkbox.checked,
            disabled: checkbox.disabled,
            responseExcluded: document.getElementById("deepseekResponse").classList.contains("excluded"),
            includedProgressModels: document.querySelectorAll(
              ".response-section > .response-box:not(.excluded)"
            ).length,
          };

          window.App.attachments.exchange(null);
          window.pendingAttachments = [{
            name: "saved-image.png",
            mime: "image/png",
            size: 64,
            data: null,
            previewOnly: true,
          }];
          window.renderAttachmentChips();
          const withBookmarkPreview = {
            checked: checkbox.checked,
            disabled: checkbox.disabled,
            noticeExists: !!document.getElementById("attachmentProviderNotice"),
          };
          window.App.attachments.exchange(null);
          return {
            persistedBefore,
            persistedAfter: JSON.stringify(window.App.userSettings.get("compare_models")),
            whileAttached,
            afterTierRefresh,
            withBookmarkPreview,
            afterRemoval: {
              checked: checkbox.checked,
              disabled: checkbox.disabled,
              noticeExists: !!document.getElementById("attachmentProviderNotice"),
              responseExcluded: document.getElementById("deepseekResponse").classList.contains("excluded"),
            },
          };
        }"""
    )

    assert result["whileAttached"]["checked"] is False
    assert result["whileAttached"]["disabled"] is True
    assert result["whileAttached"]["notice"] == "DeepSeek paused · No attachment support"
    assert result["whileAttached"]["responseExcluded"] is True
    # Only the manually added DeepSeek pauses. Both Daily models stay.
    assert result["whileAttached"]["pickerText"].startswith("2 models")
    assert result["afterTierRefresh"] == {
        "checked": False,
        "disabled": True,
        "responseExcluded": True,
        "includedProgressModels": 2,
    }
    assert result["withBookmarkPreview"] == {
        "checked": True,
        "disabled": False,
        "noticeExists": False,
    }
    assert result["afterRemoval"] == {
        "checked": True,
        "disabled": False,
        "noticeExists": False,
        "responseExcluded": False,
    }
    assert result["persistedAfter"] == result["persistedBefore"]


def test_attachment_block_survives_the_whole_run(app_page):
    """Beim Senden gibt der Composer die Anhaenge ab — der Ausschluss gehoert
    aber dem LAUF. Jede /ask-Antwort loest einen Tier-Refresh aus; DeepSeek
    darf dabei nicht mitten im Lauf wieder in den Konsens rutschen, sonst
    wartet dieser auf eine Antwort, die nie angefragt wurde ("at least two
    completed model answers")."""
    result = app_page.evaluate(
        """() => {
          const checkbox = document.getElementById("selectDeepSeek");
          const box = document.getElementById("deepseekResponse");
          const snap = () => ({
            checked: checkbox.checked,
            excluded: box.classList.contains("excluded"),
          });
          // Der Nutzer hat DeepSeek irgendwann bewusst eingeschaltet.
          window.App.setModelSelectionState("deepseekResponse", true, { persist: true, animate: false });
          window.App.markConsensusPresetCustom();

          window.pendingAttachments = [{
            name: "screenshot.png",
            mime: "image/png",
            size: 48000,
            data: "iVBORw0KGgo=",
          }];
          window.renderAttachmentChips();

          // Ablauf aus query-send.js: Lauf uebernimmt den Block, Composer gibt
          // die Anhaenge an die Nachricht ab, dann laufen die Modelle.
          window.App.setRunModelBlock("deepseekResponse", true);
          window.App.attachments.detachForMessage();
          const afterDetach = snap();
          window.updatePremiumModelsState(window.isUserPro === true);
          const afterModelAnswer = snap();

          // Konsens-Gate: nur Boxen ohne .excluded muessen eine Antwort haben.
          for (const id of ["openaiResponse", "mistralResponse"]) {
            const answered = document.getElementById(id);
            answered.dataset.responseState = "complete";
            answered.dataset.consensusAnswer = id + " answer";
            answered.querySelector(".collapsible-content").textContent = id + " answer";
          }
          const consensusWaitsForDeepSeek = !box.classList.contains("excluded")
            && box.dataset.responseError !== "true"
            && !(box.dataset.consensusAnswer || "").trim();

          // Naechste Frage ohne Anhaenge: der Block faellt, die gespeicherte
          // Wahl gilt wieder.
          window.App.setRunModelBlock("deepseekResponse", false);
          const nextRunWithoutFiles = snap();
          window.updatePremiumModelsState(window.isUserPro === true);
          const nextRunAfterRefresh = snap();

          window.App.attachments.exchange(null);

          return {
            afterDetach,
            afterModelAnswer,
            consensusWaitsForDeepSeek,
            nextRunWithoutFiles,
            nextRunAfterRefresh,
          };
        }"""
    )

    assert result["afterDetach"] == {"checked": False, "excluded": True}
    assert result["afterModelAnswer"] == {"checked": False, "excluded": True}
    assert result["consensusWaitsForDeepSeek"] is False
    assert result["nextRunWithoutFiles"] == {"checked": True, "excluded": False}
    assert result["nextRunAfterRefresh"] == {"checked": True, "excluded": False}


def test_pdf_drop_uses_full_attachment_whitelist(app_page):
    """Drag-and-drop akzeptiert dieselben Dokumenttypen wie der Dateidialog."""
    dialogs = []

    def dismiss_dialog(dialog):
        dialogs.append(dialog.message)
        dialog.dismiss()

    app_page.on("dialog", dismiss_dialog)
    app_page.evaluate(
        """() => {
          window.updateUserTierUI('pro', true);
          const input = document.querySelector(".chat-input-container");
          const transfer = new DataTransfer();
          transfer.items.add(new File(
            [new Uint8Array([37, 80, 68, 70, 45, 49, 46, 55, 10])],
            "brief.pdf",
            { type: "application/pdf" }
          ));
          input.dispatchEvent(new DragEvent("dragenter", {
            bubbles: true,
            cancelable: true,
            dataTransfer: transfer,
          }));
          window.__attachmentDropOverlayText =
            getComputedStyle(input, "::after").content;
          input.dispatchEvent(new DragEvent("drop", {
            bubbles: true,
            cancelable: true,
            dataTransfer: transfer,
          }));
        }"""
    )
    app_page.wait_for_function(
        "() => window.pendingAttachments?.some(att => att.name === 'brief.pdf')"
    )

    result = app_page.evaluate(
        """() => ({
          attachment: window.pendingAttachments.find(att => att.name === "brief.pdf"),
          chipName: document.querySelector(".attachment-chip-name")?.textContent || "",
          deepSeekChecked: document.getElementById("selectDeepSeek").checked,
          deepSeekDisabled: document.getElementById("selectDeepSeek").disabled,
          dropOverlayText: window.__attachmentDropOverlayText,
        })"""
    )
    assert dialogs == []
    assert result["attachment"]["mime"] == "application/pdf"
    assert result["chipName"] == "brief.pdf"
    assert result["dropOverlayText"] == '"Drop file to attach"'
    assert result["deepSeekChecked"] is False
    assert result["deepSeekDisabled"] is True


def test_attachment_send_hard_blocks_stale_deepseek_selection(app_page):
    """Auch veralteter Checkbox-State darf keinen DeepSeek-Request erzeugen."""
    ask_requests = []
    app_page.on(
        "request",
        lambda request: ask_requests.append(request.url)
        if "/ask_" in request.url else None,
    )
    app_page.evaluate(
        """() => {
          window.updateUserTierUI('pro', true);
          for (const pref of window.App.modelPrefs) {
            window.App.setModelSelectionState(pref, true, {
              persist: false,
              syncCheckbox: true,
              animate: false,
            });
          }
          localStorage.setItem("openrouterKey", "e2e-dummy-key");
          document.getElementById("useOwnKeysSwitch").checked = true;
          window.pendingAttachments = [{
            name: "brief.pdf",
            mime: "application/pdf",
            size: 9,
            data: "JVBERi0xLjcK",
          }];
          window.renderAttachmentChips();

          // Simuliert einen veralteten/extern wieder gesetzten UI-State.
          document.getElementById("selectDeepSeek").checked = true;
          document.getElementById("deepseekResponse").classList.remove("excluded");
        }"""
    )
    app_page.fill("#questionInput", QUESTION)
    app_page.click("#sendButton")
    # All five, then time for a sixth that must not come.
    for _ in range(100):
        if len(ask_requests) >= 5:
            break
        app_page.wait_for_timeout(100)
    app_page.wait_for_timeout(500)

    paths = [url.split("?", 1)[0].rsplit("/", 1)[-1] for url in ask_requests]
    assert sorted(paths) == sorted([
        "ask_openai",
        "ask_mistral",
        "ask_claude",
        "ask_gemini",
        "ask_grok",
    ])
    assert "ask_deepseek" not in paths
    # The next-message picker can restore the preference after completion;
    # the finished run's admitted provider set must still exclude DeepSeek.
    assert app_page.evaluate("() => App.runRegistry.visible().config.providers.every(p => p.provider !== 'DeepSeek')")


def test_tier_upgrade_applies_pro_defaults_but_keeps_explicit_picker_choice(app_page):
    """Im Custom-Modus aendert Free -> Pro nur nicht explizit gewaehlte Defaults.
    Aktive Presets haben absichtlich Vorrang vor diesen Tier-Defaults."""
    result = app_page.evaluate(
        """() => {
          localStorage.setItem("pref_consensus_preset", "custom");
          // Tier defaults may legitimately be identical in live configuration.
          // Supply two explicit catalog entries to exercise the switching rule.
          const pref = window.App.modelPrefs[0];
          const select = document.getElementById(pref.selectId);
          select.add(new Option('Smoke Free default', 'e2e-free-default'));
          select.add(new Option('Smoke Pro default', 'e2e-pro-default'));
          window.FREE_DEFAULT_MODELS = {...window.FREE_DEFAULT_MODELS, [pref.provider]: 'e2e-free-default'};
          window.PRO_DEFAULT_MODELS = {...window.PRO_DEFAULT_MODELS, [pref.provider]: 'e2e-pro-default'};
          const key = "pref_select_" + pref.key;
          localStorage.removeItem(key);

          window.updatePremiumModelsState(false, false);
          const freeValue = select.value;
          window.updatePremiumModelsState(true, true);
          const proValue = select.value;

          select.value = freeValue;
          select.dispatchEvent(new Event("change", { bubbles: true }));
          window.updatePremiumModelsState(false, false);
          window.updatePremiumModelsState(true, true);
          return {
            freeValue,
            proValue,
            expectedFree: window.FREE_DEFAULT_MODELS[pref.provider],
            expectedPro: window.PRO_DEFAULT_MODELS[pref.provider],
            explicitValue: select.value,
            storedValue: localStorage.getItem(key),
          };
        }"""
    )
    assert result['freeValue'] != result['proValue']
    assert result["freeValue"] == result["expectedFree"]
    assert result["proValue"] == result["expectedPro"]
    assert result["explicitValue"] == result["freeValue"]
    assert result["storedValue"] == result["freeValue"]


def test_model_selection_persists_across_reload(app_page):
    """Model-Picker-Persistenz: abgewaehltes Modell bleibt nach Reload
    abgewaehlt (localStorage pref_check_*)."""
    _select_all_models(app_page)

    app_page.locator('#sidebarModelPicker').click()
    app_page.locator('.consensus-model .model-picker-custom-option').click()
    app_page.locator('.consensus-model .model-picker-row-toggle[data-focus-key="toggle:Grok"]').click()
    assert app_page.evaluate("localStorage.getItem('pref_consensus_preset')") == 'custom'
    app_page.wait_for_function(
        "() => localStorage.getItem('pref_check_Grok') === 'false'",
        timeout=5000,
    )

    app_page.reload(wait_until="domcontentloaded")
    app_page.wait_for_function(
        "() => window.App && typeof window.sendQuestion === 'function'",
        timeout=30000,
    )
    app_page.wait_for_function(
        """() => {
          const cb = document.getElementById("selectGrok");
          const box = document.getElementById("grokResponse");
          return cb && !cb.checked && box && box.classList.contains("excluded");
        }""",
        timeout=10000,
    )
