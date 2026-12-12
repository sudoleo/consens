import re
from pathlib import Path

import pytest


ROOT = Path(__file__).resolve().parents[1]
pytestmark = pytest.mark.source_contract


def test_answer_disclosure_is_agent_mode_only():
    """Im Direktvergleich sind die sechs Antworten selbst das Ergebnis.
    Nur Agent Mode darf sie nach dem Consensus hinter dem Disclosure sammeln."""
    template = (ROOT / "templates" / "index.html").read_text(encoding="utf-8")
    script = (ROOT / "static" / "js" / "agent-mode.js").read_text(encoding="utf-8")
    css = (ROOT / "static" / "css" / "components-consensus.css").read_text(encoding="utf-8")
    shell = (ROOT / "static" / "css" / "shell.css").read_text(encoding="utf-8")

    assert 'id="agentModeAnswersToggle"' in template
    assert "Compare answers" in template
    assert '"Hide answers"' in script
    assert '"agent-mode-show-answers"' in script
    assert "answersRow.hidden = false" in script
    assert "showModelAnswers()" in script
    assert "body:not(.is-hero).agent-mode-enabled:not(.agent-mode-show-answers)" in css
    assert "body:not(.is-hero):not(.agent-mode-show-answers)" not in css
    assert "body:not(.is-hero).agent-mode-enabled:not(.agent-mode-show-answers):not(.direct-comparison-active)" in shell
    assert ".agent-mode-answers-row[hidden]" in css


def test_compare_mode_is_a_direct_six_answer_flow():
    query = (ROOT / "static" / "js" / "query-send.js").read_text(encoding="utf-8")
    view = (ROOT / "static" / "js" / "run-view.js").read_text(encoding="utf-8")
    agent = (ROOT / "static" / "js" / "agent-mode.js").read_text(encoding="utf-8")
    core = (ROOT / "static" / "js" / "app-core.js").read_text(encoding="utf-8")
    input_css = (ROOT / "static" / "css" / "components-input.css").read_text(encoding="utf-8")

    # config.agentMode/autoConsensus are the persisted run fields "the
    # consensus pipeline ran"; the browser's own run is Compare.
    assert "      agentMode: false,\n      autoConsensus: false," in query
    assert "runMode.pipeline" not in query
    assert "executeConsensusRun" not in query
    assert '"/consensus"' not in query
    # Die Vergleichsansicht wird an EINER Stelle aufgebaut, damit ein frisch
    # gesendeter und ein aus einem Bookmark geladener Direktvergleich nicht
    # auseinanderlaufen.
    assert 'window.enterDirectComparisonView?.();' in view
    assert 'document.body.classList.add("direct-comparison-active")' in core
    # Die Frage bleibt stehen: der Direktvergleich fuehrt keinen Thread, aber
    # ohne sie steht auf dem Schirm nur noch die Antwort auf etwas, das
    # nirgends mehr geschrieben steht.
    enter_view = core.split("function enterDirectComparisonView()", 1)[1].split("}", 1)[0]
    assert 'setThreadQuestion("")' not in enter_view
    assert 'followup?.reset?.();' in view
    assert "chatSession" not in view
    assert "consensusPipeline" not in view
    # Auto Consensus was only a read-only mirror of the old switch.
    assert 'autoConsensusToggle' not in agent
    assert "pipelineEnabled" not in agent
    assert 'const threadMode = () => runMode() !== "compare" || agentAwaited();' in agent
    assert 'const hiddenInHero = document.body.classList.contains("is-hero")' in core
    assert 'body.is-hero .response-section,' in input_css
    assert 'body.is-hero .consensus-section { display: none; }' in input_css


def test_one_mode_selector_replaces_every_old_switch():
    """Agent / Compare is ONE choice with one owner (run-mode.js), not six
    controls and two storage keys: a composer chip, a (+) menu switch, a
    Settings switch, a Pro-only dropdown, a read-only Auto Consensus mirror
    and a keyboard helper."""
    template = (ROOT / "templates" / "index.html").read_text(encoding="utf-8")
    bundles = (ROOT / "static" / "js" / "bundles.json").read_text(encoding="utf-8")
    # run-mode.js itself reads the legacy key exactly once, to migrate it.
    sources = [*(ROOT / "static" / "js").glob("*.js"), *(ROOT / "static").glob("*.js")]
    scripts = "\n".join(p.read_text(encoding="utf-8") for p in sources if p.name != "run-mode.js")

    assert 'id="runModeSelect"' in template
    assert 'id="runModeSetting"' in template
    for gone in ("agentModeMenuSwitch", "agentModeSwitch", "autoConsensusToggle",
                 "composerAgentToggle", "chatExecutionMode", "chatExecutionControl"):
        assert gone not in template, gone
        assert gone not in scripts, gone
    for gone in (r"\bsetAgentMode\b", r"\bisAgentModeEnabled\b", r"\btoggleAllResponses\b",
                 r'localStorage\.(get|set)Item\("agentMode"'):
        assert not re.search(gone, scripts), gone
    # The head bundle paints the stored mode before first paint.
    assert bundles.index("static/js/run-mode.js") < bundles.index("static/js/app-bootstrap.js")


def test_the_switch_shows_the_setting_not_the_run_on_screen():
    """Der Schalter sagt, was der NAECHSTE Lauf tut. Solange er den
    projizierten Lauf spiegelte, sprang er nach jeder Antwort in die alte
    Stellung zurueck: die Einstellung war umgestellt, zu sehen war davon
    nichts — erst eine neue Sitzung zeigte die Wirkung. Die Body-Klassen beschreiben weiterhin den Lauf auf dem
    Schirm, sonst risse das Umlegen ein fertiges Ergebnis ein."""
    script = (ROOT / "static" / "js" / "agent-mode.js").read_text(encoding="utf-8")
    ui = script.split("function updateAgentModeUI()", 1)[1]

    assert "projectedRunContext.config?.agentMode !== false" in ui
    assert "renderComposerMode();" in ui
    assert 'document.body.classList.toggle("agent-mode-enabled", enabled);' in ui
    # The selector itself renders App.runMode, never the run on screen.
    render = script.split("function renderRunModeControl()", 1)[1].split("\n  }\n", 1)[0]
    assert "const mode = runMode();" in render


def test_direct_comparison_keeps_compact_copy_and_an_accurate_placeholder():
    """Die kompakte Leiste ersetzt den langen Hinweis; der Platzhalter bleibt korrekt."""
    template = (ROOT / "templates" / "index.html").read_text(encoding="utf-8")
    script = (ROOT / "static" / "js" / "agent-mode.js").read_text(encoding="utf-8")
    history = (ROOT / "static" / "js" / "thread-history.js").read_text(encoding="utf-8")

    assert 'id="modeNotice"' not in template
    assert "Follow-up questions need Agent Mode." not in script
    mode = (ROOT / "static" / "js" / "run-mode.js").read_text(encoding="utf-8")
    assert 'description: "Answers side by side."' in mode
    # ... und der Platzhalter verspricht kein Follow-up, das es nicht gibt.
    assert "input.placeholder = DEFAULT_INPUT_PLACEHOLDER;" in history
    assert "Ask a follow-up" not in history
    assert "window.App?.followup?.render?.();" in script


def test_composer_and_its_plus_menu_stay_above_the_answer_boxes():
    """Waehrend des Hero-Slides ist die .input-section selbst ein
    Stacking-Context — der z-index des offenen (+)-Menues bleibt darin
    gefangen. Ohne eigenen z-index gewannen die spaeter im DOM stehenden
    .response-box (will-change/isolation) und ihre Modellnamen lagen fuer die
    Dauer der Umschalt-Animation vor dem Menue."""
    input_css = (ROOT / "static" / "css" / "components-input.css").read_text(encoding="utf-8")

    base = input_css.split(".input-section {", 1)[1].split("}", 1)[0]
    assert "position: relative;" in base
    assert "z-index: 5;" in base
    # Der Direktvergleich ist kein Leerzustand: keine Begruessung ueber dem
    # nach oben gerueckten Composer.
    assert "body.is-hero.agent-mode-enabled:not(.direct-comparison-active) .hero-greeting" in input_css


def test_consensus_jumps_reveal_answers_without_disabling_agent_mode():
    """Claim- und Difference-Buttons teilen denselben Jump-Pfad. Dieser muss
    die Disclosure öffnen, statt die inzwischen unabhängige Agent-Mode-
    Einstellung zu verändern."""
    script = (ROOT / "static" / "js" / "consensus-insights.js").read_text(encoding="utf-8")

    jump = script.split("function jumpToModelAnswer", 1)[1].split(
        "// --- Verdict", 1
    )[0]
    assert "window.App?.agentMode?.showModelAnswers?.();" in jump
    assert "box.getBoundingClientRect()" in jump
    assert "window.requestAnimationFrame" not in jump
    assert "window.setAgentMode" not in jump


def test_consensus_actions_are_explicit_and_hover_preview_has_no_native_duplicate():
    template = (ROOT / "templates" / "index.html").read_text(encoding="utf-8")
    insights = (ROOT / "static" / "js" / "consensus-insights.js").read_text(
        encoding="utf-8"
    )

    assert "Review differences" in template
    assert "Compare answers" in template
    assert 'data-short="Sources">Sources</span>' in template
    assert "badge.title" not in insights
    assert "marker.title" not in insights
    assert "span.title" not in insights


def test_answer_disclosure_is_restored_for_saved_answers():
    """Der Footer haengt an keinem laufenden Lauf: eine gespeicherte Antwort
    zeichnet ihn selbst (consensus-footer.js)."""
    footer = (ROOT / "static" / "js" / "consensus-footer.js").read_text(encoding="utf-8")
    firebase = (ROOT / "static" / "firebase.js").read_text(encoding="utf-8")

    assert "function render()" in footer
    saved = firebase.split("function renderSavedResponses(", 1)[1].split("function loadSingleBookmarkUI(", 1)[0]
    assert "window.App.consensusFooter?.render?.();" in saved
    assert "window.App.consensusFooter?.clear?.();" in saved
    assert "consensusPipeline" not in firebase
