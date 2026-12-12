import re
from pathlib import Path

from tests.frontend_order import position


ROOT = Path(__file__).resolve().parents[1]


def read(path: str) -> str:
    return (ROOT / path).read_text(encoding="utf-8")


def test_sidebar_navigation_is_self_contained_and_guest_login_is_top_only():
    template = read("templates/index.html")
    landing = read("templates/landing.html")
    app_init = read("static/js/app-init.js")
    model_picker = read("static/js/model-picker.js")
    shell = read("static/css/shell.css")
    input_css = read("static/css/components-input.css")

    assert 'id="sidebarRail"' not in template
    assert "sidebar-rail-btn" not in template
    assert "sidebar-rail-btn" not in app_init
    # The list has no visible heading of its own; its groups carry it.
    assert '<h2 class="visually-hidden">Chats</h2>' in template
    assert 'id="sidebarModelPicker"' in template
    assert '<strong>Models</strong>' in template
    assert '<span>Leaderboard</span>' not in template
    assert 'id="modelInsights"' not in template
    assert 'class="faq-answer faq-model-insights"' not in template
    assert 'id="leaderboardContent"' not in template
    # The Model Pulse is an archive (no judge's pick in the
    # one mode): the landing page links it neither from the hero nor from a
    # live strip; /model-pulse and the footer keep it.
    assert 'class="lp-hero-pulse"' not in landing
    assert "lp-live-pulse" not in landing
    assert 'data-umami-event="landing_open_model_pulse"' not in landing
    assert ".faq-item > p, .faq-item > .faq-answer" in app_init
    assert 'id="authTopActions"' in template
    assert 'id="loginContainer" class="login-text" hidden></div>' in template
    assert 'class="sidebar-head"' in template
    assert 'class="sidebar-section bookmarks-section is-locked"' in template
    assert 'id="bookmarkSearchTrigger"' in template
    assert 'aria-label="Search chats"' in template
    assert 'aria-disabled="true" disabled' in template
    assert ".sidebar-head.is-searching .sidebar-search-box" in shell
    assert ".sidebar-head:hover .sidebar-search-box" not in shell
    # The row under the open field is out of the tab order, and so is the
    # field while it is not shown.
    assert ".sidebar-head.is-searching > :is(.sidebar-new-run, .sidebar-search-trigger)" in shell
    assert "setBookmarkSearchOpen(true, { focus: true })" in app_init
    assert 'event.key !== "Escape"' in app_init
    assert ".models-section {\n  margin-bottom: 8px;\n}" in shell
    search_rule = shell.split("\n.sidebar-search-box {\n", 1)[1].split("}", 1)[0]
    # Up to the panel glyph, which stays to close the sidebar while searching.
    assert "inset: 0 var(--head-tools) 0 0" in search_rule
    assert "visibility: hidden" in search_rule
    # The field's words start where New chat's word stood.
    assert "padding: 7px 10px 7px 38px" in shell
    assert "grid-template-columns: 18px minmax(0, 1fr)" in shell
    # A guest has no chats to search; body.is-guest is there before the first paint.
    assert "body.is-guest .sidebar-search-trigger,\nbody.is-guest .sidebar-search-box {\n  display: none;" in shell
    assert 'id="sidebarModelCount"' in template
    assert 'class="model-selection-check"' not in template
    assert 'id="modelSelectionArea" hidden' in template
    # The sidebar opens it at the chip, the composer's own controls as its anchor.
    assert "window.App.openModelPicker(consensusSelect, { anchor })" in app_init
    # Die Modellwahl kennt keinen Follow-up-Choice-State, der sie sperren
    # koennte: eine Folgefrage ist der Default, kein Zwischenschritt.
    assert "isAwaitingChoice" not in app_init
    assert "before changing models" not in app_init
    assert "function syncSidebarModelCount()" in model_picker
    # The solid button look is opt-in (`.btn`), so sidebar controls start
    # neutral instead of needing an entry in an exception chain.
    assert "button:not(" not in input_css
    # One rule for the filled button and the older primaries.
    assert ".button,\n.btn," in input_css


def test_public_navigation_is_compact_and_learning_links_live_in_footer():
    nav = read("templates/partials/public_nav.html")
    footer = read("templates/partials/public_footer.html")
    assert ">Models</a>" not in nav
    assert ">About</a>" not in nav
    assert 'href="/ai-model-comparison">Model guide</a>' in footer
    assert 'href="/model-pulse">Model pulse</a>' in footer
    assert 'href="/about">About</a>' in footer
    # One CTA in the bar on every public page; the share
    # page keeps its own, contextual one in the content.
    assert ">Open app</a>" in nav and "public_nav_cta_label" not in nav
    assert "public_nav_cta" not in read("templates/share.html")
    assert '<a href="/app" class="button-primary">Ask your own question</a>' in read("templates/share.html")


def test_demo_and_dedicated_model_pulse_match_the_product_contract():
    demo = read("static/demo.js")
    misc_css = read("static/css/components-misc.css")
    leaderboard = read("static/js/model-pulse.js")
    pulse_page = read("templates/model-pulse.html")
    # The demo plays the Agent's one mode: the reviewers' notes,
    # no agreement score.
    assert 'mode: "audit"' in demo and "score:" not in demo
    # Zwei Beschriftungen, eine sichtbar: in der Knopfzeile des Composers ist
    # auf dem Handy kein Platz fuer den ganzen Satz, sonst faellt der
    # Senden-Knopf in eine zweite Zeile.
    # The chip stands in the template, before Send, so the first frame
    # already decides between the two (app-bootstrap.js).
    template = read("templates/index.html")
    assert '<span class="demo-chip-label demo-chip-label-full">Try the demo</span>' in template
    assert '<span class="demo-chip-label demo-chip-label-short">Demo</span>' in template
    # Its name is the words it shows (WCAG 2.5.3, tests/e2e/test_a11y_axe.py).
    assert 'class="demo-chip demo-action send-glow" hidden>' in template
    assert template.index('class="demo-chip demo-action') < template.index('id="sendButton"')
    assert 'container?.querySelector(".demo-chip")' in demo
    # The demo takes the send slot while it is offered (one filled control),
    # and leaves the flow entirely once the guest types: it fades out where it
    # stood while Send fades in.
    assert "> .demo-chip:not([hidden], .is-leaving)) > #sendButton[data-icon=\"send\"]" in misc_css
    assert ".chat-input-container.has-question-input .demo-chip:not(.is-leaving)" in misc_css
    assert ".demo-chip.is-leaving {" in misc_css
    assert "retireDemoChip(btn, storage)" in demo
    narrow_rule = misc_css.split("@media (max-width: 640px) {", 1)[1]
    assert ".demo-chip-label-full" in narrow_rule
    assert ".demo-chip-label-short" in narrow_rule
    # Die Demo zeigt alle drei Arten einer Pruefer-Anmerkung: falsch (rot),
    # zweifelhaft (gelb) und unvollstaendig (grau). Genau daran haengt, dass
    # die Demo das Produkt zeigt und nicht nur eine Randnotiz.
    for kind in ("wrong", "doubtful", "incomplete"):
        assert f'kind: "{kind}"' in demo
    assert "rows.forEach" in leaderboard
    assert "/api/model-pulse?" in leaderboard
    for name in ('name="period"', 'name="mode"', 'name="with"', 'name="sort"'):
        assert name in pulse_page
    assert 'id="modelPulse"' in pulse_page
    assert "fair share" in pulse_page.lower()
    assert "not a popularity vote" in pulse_page.lower()
    assert 'href="/benchmark"' in pulse_page


def test_model_pulse_inverts_all_monochrome_provider_logos_in_dark_mode():
    pulse_css = read("static/css/model-pulse.css")
    pulse_page = read("templates/model-pulse.html")

    for asset in ("chatgpt", "grok", "kimi", "meta.svg", "zai", "qwen", "xiaomi"):
        assert (
            f'.dark-mode .pulse-board .lp-model-pulse-icon img[src*="{asset}"]'
            in pulse_css
        )
    assert "asset_url('/static/css/model-pulse.css')" in pulse_page


def test_meta_muse_is_present_across_public_provider_surfaces():
    landing = read("templates/landing.html")
    about = read("templates/about.html")
    comparison = read("templates/ai-model-comparison.html")
    engine = read("templates/consensus-engine.html")
    app = read("templates/index.html")
    share = read("templates/share.html")

    for page in (landing, about, comparison):
        assert "meta.svg" in page
        assert "Muse" in page
    assert "GLM, Meta Muse, Qwen, and MiMo" in engine
    assert "Meta Muse" in app
    assert "'GLM', 'Meta'" in share


def test_qwen_is_present_across_public_provider_surfaces():
    for page in ("landing", "about", "ai-model-comparison"):
        text = read(f"templates/{page}.html")
        assert "qwen.svg" in text and "Qwen" in text, page
    assert "Alibaba Qwen" in read("templates/index.html")
    assert "Alibaba/Qwen" in read("templates/privacy.html")
    assert "Alibaba/Qwen" in read("templates/terms.html")
    assert "'Meta', 'Qwen'" in read("templates/share.html")


def test_mimo_is_present_across_public_provider_surfaces():
    for page in ("landing", "about", "ai-model-comparison"):
        text = read(f"templates/{page}.html")
        assert "xiaomi.svg" in text and "MiMo" in text, page
    assert "Xiaomi MiMo" in read("templates/index.html")
    assert "Xiaomi/MiMo" in read("templates/privacy.html")
    assert "Xiaomi/MiMo" in read("templates/terms.html")
    assert "'Qwen', 'Xiaomi'" in read("templates/share.html")
    for css in ("landing", "model-pulse", "public-pages"):
        assert 'img[src*="xiaomi"]' in read(f"static/css/{css}.css"), css


def test_kimi_and_glm_are_present_across_public_provider_surfaces():
    landing = read("templates/landing.html")
    about = read("templates/about.html")
    comparison = read("templates/ai-model-comparison.html")
    engine = read("templates/consensus-engine.html")
    app = read("templates/index.html")
    share = read("templates/share.html")

    for page in (landing, about, comparison):
        assert "kimi.svg" in page
        assert "zai.svg" in page
        assert "Kimi" in page
        assert "GLM" in page
    assert "Kimi, GLM," in engine
    assert "Moonshot AI/Kimi" in app
    assert "Z.ai/GLM" in app
    assert "'Kimi', 'GLM'" in share


def test_consensus_run_requires_two_selected_models_before_starting():
    app_init = read("static/js/app-init.js")
    query_send = read("static/js/query-send.js")
    model_picker = read("static/js/model-picker.js")

    assert "window.App.agentChat?.isSelected?.()" in app_init
    assert "window.App.agentChat.sendBlocker()" in app_init
    assert "if (!hasValidComparisonSelection())" in read("static/js/agent-chat.js")
    assert ": (window.App.getSelectedModelCount?.() || 0) >= 2" in app_init
    assert "const disabled = !canStartRun && !guestCanSend;" in app_init
    assert "if (changed) sendButton.disabled = disabled;" in app_init
    assert "if (selectedCount < 2)" in query_send
    assert 'reason: "minimum_models"' in query_send
    assert "choose at least 2" in model_picker


def test_cross_check_greeting_speaks_in_the_app_and_is_absent_from_the_landing_mock():
    """Die Begruessung lebt nur in der App.

    Sie spricht in der Stimme der Landing-H1 (halbfett, eng gesetzt).

    Die Landing-Szene 01 zeigt sie nicht: das Feld tippt sich
    eine echte Frage selbst hinein und sagt damit dasselbe, ohne eine Zeile
    Text dafuer auszugeben. Der Test haelt beide Haelften fest - die
    gesetzte Schrift in der App, und dass das Mock die Zeile nicht wieder einsammelt.
    """
    app_css = read("static/css/components-input.css")
    landing_css = read("static/css/landing.css")
    landing_html = read("templates/landing.html")

    app_rule = app_css.split(".hero-greeting {", 1)[1].split("}", 1)[0]
    assert "font-weight: var(--font-weight-semibold)" in app_rule
    assert "letter-spacing: -0.025em" in app_rule

    assert "lp-app-greeting" not in landing_html
    assert ".lp-app-greeting {" not in landing_css


def test_demo_never_writes_product_usage_signals():
    demo = read("static/demo.js")

    assert "recordModelVote" not in demo
    assert "saveBookmarkConsensus" not in demo
    assert 'fetch("/consensus"' not in demo


def test_mobile_brand_and_desktop_input_centering_contract():
    layout = read("static/css/layout.css")
    shell = read("static/css/shell.css")

    assert "--app-container-width: 704px" in layout
    # The column is the answer's reading measure: its text and tables take
    # their width from the same length, never from the font (ch).
    assert ".consensus-answer-body :is(p, li, blockquote, h1, h2, h3, h4, h5, h6) { max-width: var(--app-container-width, 66ch); }" in shell
    assert ".consensus-answer-body :is(.markdown-table-wrap, .stream-table-pending) { max-width: var(--app-container-width, 66ch); }" in shell
    assert "calc(100% - var(--app-sidebar-offset) - 48px)" in layout
    assert "left: calc(var(--app-sidebar-offset) / 2)" in layout
    assert "translateX(130px)" not in layout
    assert "@media (max-width: 1099px)" in layout
    assert "brand-float" not in layout


def test_fixed_navigation_yields_while_consensus_or_watch_content_is_read():
    app_init = read("static/js/app-init.js")
    layout = read("static/css/layout.css")
    watch_css = read("static/css/components-watch.css")

    assert "function initReadingChrome()" in app_init
    assert 'window.addEventListener("scroll", () => handleScroll(window, mainState)' in app_init
    assert 'watchPage?.addEventListener("scroll", () => handleScroll(watchPage, watchState)' in app_init
    assert 'body.classList.toggle("is-reading-chrome-hidden"' in app_init
    assert '["Tab", "Home", "PageUp", "ArrowUp"]' in app_init
    assert "body.is-reading-chrome-hidden .app-nav-float" in layout
    assert "body.is-reading-chrome-hidden .view-switch" in layout
    assert "prefers-reduced-motion: reduce" in layout
    assert "transition: transform var(--dur-state) var(--ease-standard)" in watch_css


def test_disclaimer_stays_attached_below_the_moving_input_section():
    template = read("templates/index.html")
    input_css = read("static/css/components-input.css")

    input_start = template.index('<div class="input-section">')
    footer = template.index('<footer class="app-footer">')
    consensus = template.index('<div class="consensus-section">')

    assert input_start < footer < consensus
    assert template.count('<footer class="app-footer">') == 1
    assert "body.is-hero .app-footer" not in input_css


def test_light_input_is_white_and_account_popup_uses_opaque_surfaces():
    input_css = read("static/css/components-input.css")
    layout = read("static/css/layout.css")
    firebase = read("static/firebase.js")

    assert "body:not(.dark-mode) .chat-input-container" in input_css
    assert "background: #fff" in input_css
    assert ".email-popup" in layout
    assert "background: #fff" in layout
    assert ".dark-mode .email-popup" in layout
    assert "background: #1c1c1c" in layout
    assert 'class="email-popup" role="menu" hidden' in firebase
    assert "emailPopup.hidden = !isOpen" in firebase


def test_account_menu_is_keyboard_operable():
    firebase = read("static/firebase.js")

    assert '<button type="button" id="emailIcon" class="email-icon" aria-haspopup="menu"' in firebase
    for item in ("sharedLinksButton", "archivedChatsButton", "watchedLinksButton", "logoutButton"):
        assert f'<button type="button" id="{item}" class="top-bar-about" role="menuitem"' in firebase
    # The one way to the landing page for someone signed in: the app shows no
    # brand to click, and opening consens.io itself leads back into the app.
    # "?home" asks for the page whatever the browser says about the click
    # (tests/test_landing_entry.py).
    assert '<a id="websiteLink" class="top-bar-about" role="menuitem" tabindex="-1" href="/?home"' in firebase
    assert firebase.index('id="watchedLinksButton"') < firebase.index('id="websiteLink"') < firebase.index('id="logoutButton"')
    assert '${user.email}</span>' not in firebase
    assert 'querySelector(".user-email-address").textContent = user.email' in firebase
    assert 'e.key === "Escape"' in firebase
    assert 'focus: "opener"' in firebase


def test_chat_textarea_does_not_keep_the_generic_inset_frame():
    input_css = read("static/css/components-input.css")
    chat_rule = input_css.split(".chat-input-container .input-field {", 1)[1].split("}", 1)[0]

    assert "border: none;" in chat_rule
    assert "box-shadow: none;" in chat_rule


def test_chat_textarea_grows_until_responsive_height_limit():
    template = read("templates/index.html")
    input_css = read("static/css/components-input.css")
    invite = read("static/js/composer-invite.js")

    assert 'id="questionInput" rows="1"' in template
    assert "resize: none;" in input_css
    assert "overflow-y: hidden;" in input_css
    assert "max-height: calc(9lh + 12px);" in input_css
    assert "@media (max-width: 1099px)" in input_css
    assert "max-height: calc(7lh + 12px);" in input_css
    # Measuring the first edit must work before the Firebase module can run.
    trigger = "App.resizeQuestionInput = App.initComposerAutosize(input)"
    assert invite.index(trigger) < invite.index("App.composerReady")
    assert position("composer-autosize.js") < position("composer-invite.js") < position("firebase.js")


def test_hero_greeting_requires_agent_mode_and_available_space():
    template = read("templates/index.html")
    input_css = read("static/css/components-input.css")

    assert "<span>Get a second opinion.</span> <span>And a third.</span>" in template
    # Der sichtbare Direktvergleich ist ausgenommen: dort steht der Composer
    # oben, die Begruessung schwebte darueber hinaus in die Kopfzeile.
    assert (
        "body.is-hero.agent-mode-enabled:not(.direct-comparison-active) .hero-greeting"
        in input_css
    )
    assert "@media (min-width: 680px) and (min-height: 620px)" in input_css
    # The start screen alone never shows it; a rule for every hero only
    # paces its fade back in.
    for rule in re.findall(r"body\.is-hero \.hero-greeting\s*\{([^}]*)\}", input_css):
        assert [line.split(":")[0].strip() for line in rule.split(";") if line.strip()] == ["transition"], rule
    assert "body.is-hero:not(.agent-mode-enabled) .hero-greeting" not in input_css


def test_settings_are_grouped_without_changing_control_ids():
    template = read("templates/index.html")

    for category in (
        "Agent",
        "Memory",
        "Connections",
        "Display",
        "Account",
    ):
        assert f">{category}<" in template

    for control_id in (
        "mobileModeToggle",
        "runModeSetting",
        "useOwnKeysSwitch",
        "apiSettingsArea",
        "systemPromptInput",
        "accountSettingsSection",
    ):
        assert f'id="{control_id}"' in template

    assert template.count('class="settings-group"') >= 4


def test_every_settings_category_is_a_tab_panel_with_a_nav_item():
    """Sechs Kategorien untereinander waren beim Oeffnen eine Wand. Genau ein
    Panel ist sichtbar, die Leiste links ist das Inhaltsverzeichnis."""
    template = read("templates/index.html")

    panels = (
        "agentSettingsSection",
        "memorySettingsSection",
        "connectionsSettingsSection",
        "displaySettingsSection",
        "accountSettingsSection",
    )
    for panel_id in panels:
        assert f'id="{panel_id}"' in template
        assert f'data-settings-tab="{panel_id}"' in template
        assert f'aria-controls="{panel_id}"' in template

    assert template.count('role="tabpanel"') >= len(panels)
    assert 'role="tablist"' in template

    # Der Account-Reiter startet versteckt; firebase.js gibt ihn frei. Das
    # Panel selbst traegt kein u-display-none — sonst kaempften der
    # Tab-Controller und der Auth-Code um dieselbe Sichtbarkeit.
    account = template.index('id="settingsTabAccount"')
    assert " hidden>" in template[account:template.index(">", account) + 1]
    assert ">Account<" in template[account:template.index("</button>", account)]
    assert 'id="accountSettingsSection" class="settings-category u-display-none"' not in template


def test_settings_tabs_read_as_navigation_not_as_buttons():
    """Die Reiter rendern als Navigation, nicht als gefuellte Aktionsknoepfe.

    Der Button-Stil ist opt-in (`.btn`): eine globale `button:not(...)`-Kette
    darf es nicht geben, und die Reiter tragen `.btn` nicht.
    """
    input_css = read("static/css/components-input.css")
    modals_css = read("static/css/components-modals.css")

    assert "button:not(" not in input_css
    assert 'class="btn settings-nav-item' not in read("templates/index.html")

    nav_item = modals_css[modals_css.index(".settings-nav-item {"):]
    nav_item = nav_item[:nav_item.index(".settings-body {")]
    assert "background: transparent;" in nav_item
    assert "border: 0;" in nav_item
    assert "box-shadow: none;" in nav_item

    # Die Tints sind die Ink-Waschungen --hover/--selected (foundation.css):
    # im Dark Mode ist `--raise` exakt der Modalhintergrund, ein Hover darauf
    # waere unsichtbar.
    assert "background: var(--hover);" in nav_item
    assert "background: var(--selected);" in nav_item
    assert "var(--raise)" not in nav_item


def test_settings_visibility_is_owned_by_the_tab_controller():
    firebase = read("static/firebase.js")
    app_ui = read("static/app-ui.js")

    # Ein inline gesetztes display haette den Controller uebersteuert.
    assert 'getElementById("accountSettingsSection")' not in firebase
    assert 'setTabAvailable?.("accountSettingsSection", true)' in firebase
    assert 'setTabAvailable?.("accountSettingsSection", false)' in firebase

    assert "window.App.settingsTabs = settingsTabs;" in app_ui
    # Beim Oeffnen immer der erste Reiter: Einstellungen findet man ueber einen
    # festen Ort, nicht ueber den zuletzt benutzten.
    assert "settingsTabs.reset();" in app_ui


def test_the_agent_is_the_first_settings_category_and_memory_the_second():
    """Die Reihenfolge ist die Aussage: zuerst, wie der Agent arbeitet (Max:
    Einstellungen auf den Agenten ausgerichtet), dann was er ueber dich weiss,
    Konto zuletzt. Was nur Compare betrifft, steht unter seinem eigenen Titel."""
    template = read("templates/index.html")

    # Ueber die Heading-IDs, nicht ueber die Beschriftung: ">Agent<" steht
    # auch anderswo im Template, lange vor den Einstellungen.
    positions = {
        heading: template.index(f'id="{heading}"')
        for heading in (
            "settingsAgentTitle",
            "settingsMemoryTitle",
            "settingsConnectionsTitle",
            "settingsDisplayTitle",
            "settingsAccountTitle",
        )
    }
    assert list(positions) == sorted(positions, key=positions.get)
    for retired in ("behaviorSettingsSection", "runsSettingsSection", "settingsTabRuns", "settingsTabBehavior"):
        assert retired not in template, retired

    body = template.index('class="settings-body"')
    assert template.index('id="agentSettingsSection"') > body
    agent_tab = template.index('id="settingsTabAgent"')
    assert "hidden>Agent<" not in template[agent_tab:agent_tab + 300]

    # The Agent carries no Beta label (Max).
    settings = template[template.index('class="settings-layout"'):template.index('id="helpModal"')]
    assert "Beta" not in settings
    agent_panel = settings[settings.index('id="agentSettingsSection"'):settings.index('id="memorySettingsSection"')]
    for control_id in ("runModeSetting", "reviewersSetting", "findingsToAgentSwitch", "detailedProgressSwitch",
                       "agentWorkspaceSettings"):
        assert f'id="{control_id}"' in agent_panel
    # Compare's own instruction under its title, after the Agent's rows.
    compare = agent_panel.index('<h4 class="settings-group-title">Compare</h4>')
    assert agent_panel.index('id="systemPromptInput"') > compare > agent_panel.index('id="agentWorkspaceSettings"')
    assert "the Agent doesn’t use them." in agent_panel
    # Connections: GitHub for the Agent, the own key for Compare.
    connections = settings[settings.index('id="connectionsSettingsSection"'):settings.index('id="displaySettingsSection"')]
    assert connections.index('id="agentGithubSettings"') < connections.index('id="useOwnKeysSwitch"')
    assert "the Agent always uses your included allowance" in connections

    for control_id in (
        "memoryEnabledSwitch",
        "memoryAutoSwitch",
        "memoryStatus",
        "memoryItemsList",
        "memoryItemAddForm",
        "memorySearch",
        "memoryChanges",
        "memoryNoteCard",
        "memoryImportButton",
        "memoryConnectButton",
        "clearMemoryItemsBtn",
    ):
        assert f'id="{control_id}"' in template
    # The form of the old profile is gone: four short fields, the note box and
    # the review line under the list (Settings › Memory as one profile).
    for retired in ("memoryRoleInput", "memoryFocusInput", "memoryStyleInput", "memoryConstraintsInput",
                    "memoryNotesInput", "saveMemoryBtn", "clearMemoryBtn", "memoryReviewLine"):
        assert retired not in template, retired

    # Die Erklaerung gehoert in die UI, nicht nur in die Doku: ohne sie ist ein
    # unsichtbarer Vorspann vor jeder Frage genau der Vertrauensbruch, den das
    # Produkt sonst vermeidet. Sie steht aber ZUGEKLAPPT unter dem Panel.
    memory_panel = template[
        template.index('id="memorySettingsSection"') : template.index(
            'id="connectionsSettingsSection"'
        )
    ]
    note = re.search(r'<details class="settings-note"[^>]*>', memory_panel)
    assert note and " open" not in note.group(0), note
    assert "<summary>How it works</summary>" in memory_panel
    assert "never <strong>what</strong> is true" in memory_panel
    assert "Nothing is collected" in memory_panel
    # Connected apps only read; nothing claims Remember or Correct change a note.
    assert "they can never change it" in memory_panel
    assert "changes a passage only" not in memory_panel

    # One profile, filled by script: groups of memories, one place to type a
    # new one, the old note read-only (no field to type into it).
    assert '<div id="memoryItemsList" class="memory-groups"' in memory_panel
    assert memory_panel.count("<textarea") == 1 and 'id="memoryItemInput" rows="1" maxlength="300"' in memory_panel
    assert '<details id="memoryChanges"' in memory_panel
    # The sheets for import and connecting an app sit outside Settings, as
    # their own dialogs above it.
    assert 'id="memoryImportDialog"' not in memory_panel and 'id="memoryImportDialog"' in template
    assert 'id="memoryConnectDialog"' not in memory_panel and 'id="memoryConnectDialog"' in template


def test_the_memory_profile_is_only_fetched_when_the_settings_open():
    """`consensio:auth-state` feuert bei JEDEM Seitenaufruf eines eingeloggten
    Kontos. Wird dort geladen, haengt an jedem Aufruf ein Firestore-Read fuer
    ein Panel, das die meisten Nutzer nie oeffnen -- genau der Read, den der
    Modal-Oeffner bewusst aufschiebt. Das Ereignis verwirft nur den Stand."""
    memory = read("static/js/user-memory.js")

    listener = memory.split('window.addEventListener("consensio:auth-state"', 1)[1]
    listener = listener.split("\n    });", 1)[0]
    # Geladen wird nur bei offenem Fenster oder beim Logout (dann ohne Netz).
    assert "if (settingsModalIsOpen() || !uid) {" in listener
    assert "state.saved = null;" in listener
    # Der einzige Auslöser fuer einen Read im Normalfall. Jedes Oeffnen liest
    # frisch (ein anderer Tab oder der Hinweis unter einer
    # Antwort kann Schalter und Revision geaendert haben); ein Entwurf bleibt.
    assert ('getElementById("editSystemPromptBtn")?.addEventListener("click", '
            '() => load(true, { keepDraft: true, quiet: true }))') in memory
    assert "if (state.loaded && state.uid === user.uid && !force) {" in memory


def test_memory_selection_has_explicit_add_and_correct_flows():
    memory_edit = read("static/js/memory-edit.js")
    index = read("templates/index.html")

    assert 'data-memory-intent="add"' in memory_edit
    assert 'data-memory-intent="correct"' in memory_edit
    assert "Remember this" in memory_edit
    assert "Correct memory" in memory_edit
    assert "updates the one memory it clearly extends or contradicts" in memory_edit
    assert "updates or deletes the one memory this is about" in memory_edit
    # The request carries the dialog's intent, frozen at submit time so a
    # later dialog cannot change what an in-flight request claims.
    assert "const intent = state.intent;" in memory_edit
    assert "        intent\n      }, binding);" in memory_edit
    assert 'state.intent === "add" ? state.selection.text.slice(0, 500) : ""' in memory_edit
    assert "Firma" not in memory_edit
    assert "For example: I live in Hanover." in memory_edit
    # Kein Composer-Shortcut ("Save to Memory instead of asking"):
    # Memory-Aktionen brauchen eine markierte Aussage, sonst nichts.
    assert "rememberDraftButton" not in memory_edit
    assert "rememberDraftButton" not in index
    assert "memory-draft-action" not in index
    assert "memory-draft-action" not in read("static/css/components-memory-edit.css")


def test_selecting_answer_text_offers_asking_about_it():
    """ChatGPTs "Ask ChatGPT": der markierte Abschnitt wandert als Zitat in den
    Composer, die naechste Frage geht MIT ihm raus. Zitiert wird nur, was eine
    Antwort gesagt hat -- die eigene Frage zu zitieren waere ein Kreis."""
    memory_edit = read("static/js/memory-edit.js")
    quote = read("static/js/composer-quote.js")
    query = read("static/js/query-send.js")
    index = read("templates/index.html")

    assert 'data-selection-action="ask"' in memory_edit
    assert "Ask about this" in memory_edit
    assert 'selection?.kind === "consensus" || selection?.kind === "model_answer"' in memory_edit
    assert "window.App.quote.set(state.selection.text)" in memory_edit
    # Ohne Konto bleiben die Memory-Aktionen weg, das Zitieren nicht.
    assert "if (!askable && !rememberable) return hideMenu();" in memory_edit

    assert 'id="composerQuote"' in index
    assert position("composer-quote.js") >= 0

    # Das Zitat ist beim Senden Teil der Frage -- genau ein Text fuer Thread,
    # Bookmark, Chat-Kontext und die Modelle. Die getippte Frage steht
    # vorn: Thread-Kopf, Seitentitel und Bookmark-Name zeigen den Anfang
    # dieser Zeichenkette als reinen Text.
    assert "`${typed}${FORMAT.typedMarker}${state.text}${FORMAT.close}`" in quote
    assert 'typedMarker: "\\n\\nQuoted from the previous answer:\\n\\u201c"' in quote
    assert "> ${" not in quote
    assert "window.App.quote?.compose?.(draftQuestion) ?? draftQuestion" in query
    # Ein geplatzter Lauf gibt Entwurf UND Zitat unveraendert zurueck.
    assert "metadata: { draftQuestion, quotedContext }" in query
    assert "input.value = context.metadata.draftQuestion" in query
    assert "window.App.quote?.set?.(context.metadata.quotedContext)" in query


def test_logout_clears_the_loaded_run_and_aborts_active_streams():
    firebase = read("static/firebase.js")
    app_init = read("static/js/app-init.js")

    assert "function resetLoadedRunAfterLogout({ keepInput = false } = {})" in firebase
    assert "const keepInput = !previousAuthUid && !authState.known;" in firebase
    assert 'window.App?.runRegistry?.clearAll?.("logout");' in firebase
    assert "window.clearResponseBoxes?.({ silent: true, keepInput });" in firebase
    assert "if (inputBox && !options.keepInput)" in app_init
    assert "window.App?.watch?.resetAfterLogout?.();" in firebase
    assert "await signOut(auth);" in firebase
    logout = firebase.split("async function performLogout()", 1)[1].split(
        "function openLogoutConfirm", 1
    )[0]
    assert logout.index('cancelAll?.("logout")') < logout.index("await signOut(auth)")
    assert "function clearAuthenticatedUiState()" in firebase
    assert '["watchUsageDisplay", "countdownDisplay"]' in firebase
    # The token account belongs to the account: logout forgets it.
    assert "window.App.tokenBudget?.clear?.();" in firebase
    assert "window.App?.sidebarQuota?.setOpen?.(false);" in firebase
    assert "window.App?.sharedModal?.close?.();" in firebase
    assert "function clearLegacyProviderKeys()" in firebase
    assert "clearLegacyProviderKeys();" in firebase
    assert "function clearLocalProviderKeys()" in firebase
    for key in (
        "openrouterKey",
        "openaiKey",
        "mistralKey",
        "anthropicKey",
        "geminiKey",
        "deepseekKey",
        "grokKey",
    ):
        assert f'"{key}"' in firebase
    assert "if (previousAuthUid) clearLocalProviderKeys();" in firebase
    assert "function isCurrentAuthenticatedUser(uid, generation)" in firebase
    assert "setBookmarksAccess(false);" in firebase
    assert 'searchHead?.classList.remove("is-searching");' in firebase
    assert 'document.body.classList.add("is-hero")' in firebase
    assert "window.clearResponseBoxes = function (options = {})" in app_init
    assert 'window.App.state.set("consensusCitationMeta", null, "consensus")' in app_init


def test_watch_rows_have_no_left_rail():
    """A Watch row is frameless: its state is the words and one dot, never a
    coloured rail down its edge."""
    watch = read("static/css/components-watch.css")
    row_rule = watch.split(".aw-row {", 1)[1].split("}", 1)[0]
    card_rule = watch.split(".aw-card {", 1)[1].split("}", 1)[0]
    capacity_rule = watch.split(".wd-capacity {", 1)[1].split("}", 1)[0]

    assert "border-left" not in row_rule
    assert "border-left" not in card_rule
    assert "background" not in capacity_rule
    assert ".watch-dash-stat" not in read("static/css/shell.css")


def test_watch_requests_cannot_repopulate_account_state_after_logout():
    watch = read("static/js/watch.js")
    owner = read("static/js/watch-state.js")

    assert "sessionEpoch: 0" in owner
    assert "requestEpoch !== watchState.sessionEpoch" in watch
    assert "window.auth?.currentUser?.uid !== userUid" in watch
    assert "watchState.resetSession();" in watch
    assert "values.sessionEpoch += 1;" in owner
    assert "values.telegram = null;" in owner
    assert "values.limits = null;" in owner
