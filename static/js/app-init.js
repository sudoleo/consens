// =====================================================================
// app-init.js
// App initialisation / orchestration. The initApp() bootstrap that is not
// a feature module of its own: theme, usage countdown + input limits,
// response-box UI toggles, sidebar/layout, FAQ, evidence rendering, API-key test and
// all the DOM event wiring that glues the window.* contracts together.
//
// MUST load after the other static/js modules, firebase.js and demo.js
// (static/js/bundles.json, deferred "app" group; only app-dom-events.js
// follows): it aliases window.App.* and many window.* helpers at
// initApp() time and wires the document's event listeners.
//
// The daily allowance is a token account shared by every mode; it lives in
// window.App.tokenBudget (token-budget.js), not in a Jinja value.
// =====================================================================

      (function () {
        const byId = id => document.getElementById(id);

        // localStorage wirft bei gesperrtem Speicher (blockierte Cookies,
        // manche privaten Modi) schon beim Zugriff. Ein Wurf in initApp braeche
        // den Start ab und liesse die App halb verdrahtet stehen. Deshalb geht
        // jeder Zugriff hier ueber diese Helfer - wie in user-settings.js mit
        // einer Seiten-Ablage fuer verweigerte Werte: die Wahl gilt dann
        // wenigstens bis zum naechsten Laden.
        const storageOverlay = new Map();

        function readStored(key) {
          if (storageOverlay.has(key)) return storageOverlay.get(key);
          try { return window.localStorage.getItem(key); } catch (_) { return null; }
        }

        function writeStored(key, value) {
          try {
            if (value === null) window.localStorage.removeItem(key);
            else window.localStorage.setItem(key, value);
            storageOverlay.delete(key);
          } catch (_) {
            storageOverlay.set(key, value);
          }
        }

        function initApp() {
        // Global verfügbar für alle Funktionen
        window.App.state.set("spinnerHTML", `
          <span class="thinking-wrap" role="status" aria-live="polite" aria-busy="true">
            <span class="thinking typing-indicator" data-text="Typing" aria-label="Typing">Typing<span class="typing-dots" aria-hidden="true"><span>.</span><span>.</span><span>.</span></span></span>
          </span>
        `, "runUi");
        window.consensusSpinnerHTML = `
          <span class="thinking-wrap consensus-thinking-wrap" role="status" aria-live="polite" aria-busy="true">
            <span class="consensus-loader" aria-hidden="true"><span></span><span></span><span></span><span></span></span>
            <span class="thinking consensus-thinking">Synthesizing consensus</span>
          </span>
        `;
        // Der Differences-Judge bekommt keinen eigenen Fortschritt: es gibt
        // genau EINE Fortschrittsanzeige, also bleibt hier nichts.
        window.consensusDifferencesSpinnerHTML = "";

        // Geteilte Config + Helfer kommen aus static/js/app-core.js (window.App).
        // Lokale Aliase, damit die bestehenden Aufrufstellen in initApp
        // unverändert bleiben (Übergangsbus, siehe app-core.js).
        const {
          modelPrefs,
          getModelOptionLabel,
          getSelectedModelCount,
          trackAppEvent,
          showPopup
        } = window.App;

        // View classes and answer previews live in static/js/agent-mode.js;
        // the mode choice (Agent / Compare) in static/js/run-mode.js.
        const setAgentModeStatus = window.setAgentModeStatus;
        const updateAgentModeUI = window.updateAgentModeUI;

        // Model-Picker + Modell-Auswahl sind nach static/js/model-picker.js
        // ausgelagert; lokale Aliase für das in initApp verbliebene Wiring
        // (Event-Listener + Init-Aufrufe). restoreModelSelections und
        // syncCustomModelPickers liegen direkt auf window.
        const setModelSelectionState = window.App.setModelSelectionState;
        const openModelPicker = window.App.openModelPicker;
        const collapseExpandedModelPicker = window.App.collapseExpandedModelPicker;
        const initCustomModelPicker = window.App.initCustomModelPicker;

        // Tier-/Pro-UI ist nach static/js/user-tier.js ausgelagert; lokale Aliase
        // für die Aufrufstellen in initApp.
        const updateUserTierUI = window.updateUserTierUI;
        const updatePremiumModelsState = window.updatePremiumModelsState;
        // Brücke: user-tier.js nutzt updateReasoningUI (gehoistete Fn-Decl in initApp).
        window.App.updateReasoningUI = updateReasoningUI;

        function applyTheme(theme) {
          const isDark = theme === "dark";
          if (theme === "dark") {
            document.body.classList.add("dark-mode");
          } else {
            document.body.classList.remove("dark-mode");
          }
          window.App.windowColour?.();
        }

        // Markdown-Rendering + SSE-Streaming-Helfer sind nach
        // static/js/markdown-stream.js ausgelagert (window.injectMarkdown,
        // window.createStreamRenderer, window.streamSSERequest); initApp
        // selbst ruft keinen davon auf.
        const injectMarkdown = window.injectMarkdown;
        const createStreamRenderer = window.createStreamRenderer;
        const streamSSERequest = window.streamSSERequest;

        // Quellen-/Evidence-Handling ist nach static/js/sources.js ausgelagert
        // (window.linkifySourceTags, window.mergeEvidenceSources, window.rewriteSourceTags,
        // window.registerResponseSources, window.prepareResponseSources,
        // window.renderModelResponseWithSources). Alle Aufrufer nutzen bereits window.*,
        // daher keine lokalen Aliase noetig.

        const systemDark = window.matchMedia("(prefers-color-scheme: dark)");
        // "" follows the system; only a choice in the settings is stored.
        const themeChoice = () => ["dark", "light"].find(theme => theme === readStored("theme")) || "";
        const theme = () => themeChoice() || (systemDark.matches ? "dark" : "light");
        // One step, not a smear of different speeds.
        const switchTheme = () => {
          if (window.App.motion?.switchTheme) window.App.motion.switchTheme(() => applyTheme(theme()));
          else applyTheme(theme());
        };
        applyTheme(theme());
        systemDark.addEventListener?.("change", () => { if (!themeChoice()) switchTheme(); });

        const themeSelect = byId("themeSelect");
        window.App.theme = {
          choice: themeChoice,
          choose(value) {
            writeStored("theme", value || null);
            if (themeSelect) themeSelect.value = value;
            // The app gives the system's look back first; the page then hears it.
            if (!value) window.App.windowColour?.();
            switchTheme();
          },
          flip() {
            // Back to what the system shows is back to following it.
            const next = document.body.classList.contains("dark-mode") ? "light" : "dark";
            window.App.theme.choose(next === (systemDark.matches ? "dark" : "light") ? "" : next);
          },
        };
        if (themeSelect) {
          themeSelect.value = themeChoice();
          themeSelect.addEventListener("change", () => window.App.theme.choose(themeSelect.value));
        }

        // Agreement bleibt standardmaessig sichtbar. Wer weniger davon lesen
        // will, waehlt eine von drei Stufen, die fuer Live- und archivierte
        // Consensus-Antworten gemeinsam gilt:
        //   full    — Zahl, Balken und Einordnung
        //   summary — nur die Worte, keine Zahl
        //   off     — gar kein Urteilsbereich, unter der Antwort bleiben nur
        //             die Schubladen (Differences / Answers / Sources)
        // Kontoeinstellung "agreement_display" (user-settings.js, dort auch
        // die Migration des Vorgaenger-Schalters).
        const AGREEMENT_DISPLAY_MODES = ["full", "summary", "off"];
        const agreementDisplaySelect = byId("agreementDisplaySelect");

        function applyAgreementDisplayPreference(mode) {
          document.body.classList.toggle("agreement-score-hidden", mode === "summary");
          document.body.classList.toggle("agreement-verdict-hidden", mode === "off");
          if (agreementDisplaySelect) agreementDisplaySelect.value = mode;
        }

        function restoreAgreementDisplayPreference() {
          applyAgreementDisplayPreference(window.App.userSettings.get("agreement_display") || "full");
        }

        restoreAgreementDisplayPreference();
        window.App.userSettings.onChange("agreement_display", detail => {
          if (detail.source !== "local") restoreAgreementDisplayPreference();
        });
        agreementDisplaySelect?.addEventListener("change", function () {
          const mode = AGREEMENT_DISPLAY_MODES.includes(this.value) ? this.value : "full";
          window.App.userSettings.set("agreement_display", mode);
          applyAgreementDisplayPreference(mode);
          trackAppEvent("app_agreement_score_visibility_changed", {
            mode: mode,
            visible: mode === "full"
          });
        });

        window.addEventListener("pageshow", restoreAgreementDisplayPreference);


        const questionInput = byId("questionInput");
        const defaultQuestionPlaceholder = "Enter your question";
        const lockedQuestionPlaceholder = "Log in to start asking questions for free.";

        function hasVerifiedSession() {
          return Boolean(window.auth?.currentUser?.emailVerified);
        }

        // Angemeldet, aber die E-Mail ist noch nicht bestaetigt: der Nutzer
        // bleibt in der App und sieht den Bestaetigungs-Streifen (#verifyBanner). Tippen darf er
        // dabei — nur der Lauf selbst wartet auf die Bestaetigung, damit die
        // getippte Frage den Klick auf den Verify-Link ueberlebt.
        function hasUnverifiedSession() {
          const user = window.auth?.currentUser;
          return Boolean(user && !user.emailVerified);
        }
        window.hasUnverifiedSession = hasUnverifiedSession;

        // Gaeste tippen auch: erst die Frage, die Anmeldung
        // kommt beim Absenden (composer-invite.js). Nur ein unerreichbarer
        // Login sperrt das Feld, dann koennte kein Konto sie abschicken. Eine
        // gespeicherte Sitzung, die noch wiederhergestellt wird, ist kein Gast
        // (isRestoringSession).
        // Dieselbe Regel wie das erste Bild (app-bootstrap.js App.isGuest).
        function isGuestComposer() {
          if (window.App.isGuest) return window.App.isGuest();
          if (window.auth?.currentUser) return false;
          if (document.documentElement.dataset.authUnavailable === "true") return false;
          const authState = window.__consensioAuthState;
          if (authState?.known) return !authState.uid;
          // The session app-bootstrap.js expects before Firebase answers.
          return !(window.App.expectedSession ? window.App.expectedSession().account : readStored("id_token"));
        }
        window.App.isGuestComposer = isGuestComposer;

        window.userCanAskQuestions = function () {
          return hasVerifiedSession();
        };

        // A stored session Firebase has not answered for yet: an account on
        // its way back, which takes a second or two (longer in the iPhone app).
        function isRestoringSession() {
          if (window.auth?.currentUser || window.__consensioAuthState?.known) return false;
          if (document.documentElement.dataset.authUnavailable === "true") return false;
          return Boolean(window.App.expectedSession ? window.App.expectedSession().account : readStored("id_token"));
        }

        // Wer tippen darf, ist nicht dasselbe wie wer starten darf. Eine
        // Sitzung, die noch wiederhergestellt wird, tippt schon: ein
        // gesperrtes Feld verliert den Tipp der ersten Sekunden, in der
        // iPhone-App klappt es dann ohne Fokus und ohne Tastatur auf
        // (composer-collapse.js). Abschicken wartet weiter auf das Konto.
        window.userCanTypeQuestions = function () {
          return hasVerifiedSession() || hasUnverifiedSession() || isGuestComposer() || isRestoringSession();
        };

        const unverifiedQuestionPlaceholder =
          "Type your question — confirm your email to run it";

        // Landing field -> /app?focus=1: arrive with the caret in the composer.
        // The parameter goes again at once, so a reload or bookmark is plain.
        // The field only takes the caret once the account may type into it
        // (updateQuestionInputAccess below); a guest may, and signs in when
        // the question is sent.
        let pendingComposerFocus = false;
        let arrived = false;
        try {
          const url = new URL(window.location.href);
          if (url.searchParams.get('focus') === '1') {
            pendingComposerFocus = true;
            url.searchParams.delete('focus');
            window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
          }
        } catch (e) { /* a missing History API only costs the caret */ }
        // A question from /app#q= (app-bootstrap.js) waits with the caret at
        // its end, ready to be changed or sent.
        if (window.App.questionLink?.filled) pendingComposerFocus = true;

        window.updateQuestionInputAccess = function () {
          const canAsk = window.userCanAskQuestions();
          const canType = window.userCanTypeQuestions();
          const guest = isGuestComposer();
          const unverified = hasUnverifiedSession();
          document.body.classList.toggle("is-guest", guest);
          const postDemoLoginPrompt = byId("postDemoLoginPrompt");

          // A stored session still being restored keeps the words the field
          // was painted with (app-bootstrap.js); "Sign in" in between only
          // flickered past before the account arrived.
          const restoring = isRestoringSession();
          if (questionInput) {
            questionInput.disabled = !canType;
            if (!restoring) {
              questionInput.placeholder = canAsk
                ? defaultQuestionPlaceholder
                : unverified
                  ? unverifiedQuestionPlaceholder
                  : guest
                    ? window.App.askPlaceholder()
                    : lockedQuestionPlaceholder;
            }
            questionInput.setAttribute("aria-disabled", String(!canType));
            if (pendingComposerFocus && canType) {
              pendingComposerFocus = false;
              if (!window.App.nativeChat?.focus()) questionInput.focus({ preventScroll: true });
              const end = questionInput.value.length;
              questionInput.setSelectionRange(end, end);
              if (window.App.questionLink?.filled) window.App.questionLink.showStart(questionInput);
            } else if (pendingComposerFocus && window.__consensioAuthState?.known) {
              pendingComposerFocus = false;
            } else if (canType && !arrived) {
              // At a computer the caret waits in the field (composer-keys.js).
              arrived = true;
              window.App.composerKeys?.arrive();
            }
          }

          const canStartRun = syncSendAccess(canAsk, guest, unverified);
          if (canAsk && postDemoLoginPrompt && !postDemoLoginPrompt.hidden) {
            postDemoLoginPrompt.hidden = true;
            postDemoLoginPrompt.classList.remove("is-visible");
          }
          // Agent owns the follow-up and running hints, after the default.
          window.App.agentChat?.syncComposer?.();
          // A question sent as a guest goes out once the new session can run it.
          window.App.composerInvite?.afterAccessUpdate?.(canStartRun);
          window.App.earlySend?.ready(canStartRun);

          return canStartRun;
        };

        // Typing affects Send, never the session, the Agent's cards or the
        // follow-up placeholder. Keep the decision synchronous for Enter.
        questionInput?.addEventListener("input", () => {
          if (window.isRunActive?.()) window.App.syncSendButtonRunning?.();
          else syncSendAccess(window.userCanAskQuestions(), isGuestComposer(), hasUnverifiedSession());
        });
        // A file alone can be sent, and one the models cannot take blocks it.
        window.addEventListener("consensio:attachments-change", () => {
          window.updateQuestionInputAccess();
          if (window.isRunActive?.()) {
            window.App.syncSendButtonRunning?.();
            window.App.nativeChat?.sync();
          }
        });

        function sendAccess(text, canAsk, guest) {
          const agent = window.App.agentChat?.isSelected?.();
          const agentBlocker = agent ? window.App.agentChat.sendBlocker() : null;
          const hasMinimumModels = agent
            ? !agentBlocker
            : (window.App.getSelectedModelCount?.() || 0) >= 2;
          // Files alone are a message too: they go out under their names.
          const written = Boolean(String(window.App.quote?.compose?.(text) ?? text).trim())
            || Boolean(window.App.attachments?.messageText?.());
          // The app's arrow is dark only when it sends; a page answers the press.
          const hasMessage = written || (!agent && !window.App.native);
          // A stored Agent choice waits for the account's Agent access instead
          // of sending as Compare in the moment before it arrives.
          const mode = window.App.agentChat?.modeState?.();
          const modePending = window.App.runMode?.preference?.() === "agent" && !mode?.family && mode?.pending === true;
          const canStartRun = canAsk && hasMinimumModels && hasMessage && !modePending;
          // A guest's Send asks for the sign-in (composer-invite.js), so it
          // works as soon as there is something to send.
          const guestCanSend = guest && Boolean(text.trim());
          // Only the start of the app stands in the way: Send takes the press
          // and keeps it until it can go out (early-send.js). An account that
          // could not be reached is said under the field and asked again.
          const check = window.App.agentAccessCheck;
          const unreachable = check?.failed === true && check.uid === window.auth?.currentUser?.uid;
          const loading = canAsk && written && ((modePending && !unreachable) || agentBlocker?.loading === true);
          return { agent, agentBlocker, hasMinimumModels, hasMessage, canStartRun, loading,
            enabled: canStartRun || guestCanSend || loading };
        }
        window.App.sendLoading = () => sendAccess(questionInput?.value || "", window.userCanAskQuestions(), false).loading;

        // The iPhone app asks before the first letter arrives (native-chat.js).
        window.App.canSend = text => sendAccess(text, window.userCanAskQuestions(), isGuestComposer()).enabled;

        function syncSendAccess(canAsk, guest, unverified) {
          const { agent, agentBlocker, hasMinimumModels, hasMessage, canStartRun, loading, enabled } =
            sendAccess(questionInput?.value || "", canAsk, guest);
          const sendButton = byId("sendButton");
          // While a response runs, the button is query-send.js's (Stop, or Send into it).
          if (sendButton && !sendButton.classList.contains("is-cancel-action") && !window.isRunActive?.()) {
            const waiting = window.App.earlySend?.waiting?.() === true || window.App.sendWaits?.() === true;
            const disabled = !enabled || waiting;
            if (sendButton.disabled !== disabled) sendButton.disabled = disabled;
            const title = !canAsk
              ? unverified
                ? "Confirm your email address to send your question"
                : guest
                  ? "Log in to send your question. It’s free."
                  : "Log in to ask questions or use your own API keys"
              : waiting
                ? "Will be sent when ready"
              : loading
                ? "Send message"
              : agent
                ? agentBlocker?.message || (hasMessage ? "Send message" : "Write a message to send")
              : hasMinimumModels
                ? "Send question"
                : "Select at least two models to compare";
            const label = window.App.t(title);
            if (sendButton.title !== label) sendButton.title = label;
            if (sendButton.getAttribute("aria-label") !== label) sendButton.setAttribute("aria-label", label);
            if (sendButton.getAttribute("aria-disabled") !== String(disabled)) sendButton.setAttribute("aria-disabled", String(disabled));
          }

          return canStartRun;
        }

        // The first call follows the draft's restore below.
        // Login unreachable (auth-bootstrap.js): no session is coming, so the
        // field stops waiting for one and says why it is locked.
        window.addEventListener("consensio:auth-unavailable", () => window.updateQuestionInputAccess());

        window.App.restoreQuestionDraft();
        // Only now, with the draft back in the field: after the sign-in's
        // reload the account's status can be in before this start, and a
        // question sent as a guest goes out only when the field holds it
        // again (composer-invite.js). Called earlier, the empty field would
        // use up its one try.
        window.updateQuestionInputAccess();

        function isCompactControlLayout() {
          return window.matchMedia("(max-width: 900px)").matches;
        }

        // A thin forward to the one notice line (App.toast, notices.js).
        function showMobileInfoPopup(message) {
          if (!message || !isCompactControlLayout()) return;
          window.App.toast?.({ message });
        }
        window.showMobileInfoPopup = showMobileInfoPopup;

        // Der Reasoning-Schalter (#reasoningToggle) tauscht weder
        // Antwortmodelle noch die Consensus-Engine: dieselben gewaehlten
        // Modelle denken nur laenger. Diese Funktion haelt deshalb nur die
        // Modell-Ueberschriften und den Composer synchron.
        function updateReasoningUI() {
          document.querySelectorAll(".model-picker-wrapper").forEach(el => {
            el.style.display = "inline-flex";
          });

          const selectedModelLabel = (selectId) => {
            const select = byId(selectId);
            return getModelOptionLabel(select?.options[select.selectedIndex]) || select?.value || "";
          };
          // Picker and Reasoning controls configure the next run. Headings in
          // the selected result keep the model labels frozen at that run's
          // start, even when those controls change while it is in background.
          const visibleRun = window.App.runRegistry?.visible?.();
          const runLabels = visibleRun
            ? Object.fromEntries(
              (visibleRun.config?.providers || []).map(provider => [
                provider.provider,
                provider.modelLabel || provider.modelId || provider.provider
              ])
            )
            : {};

          const setModelText = (id, txt) => {
            const el = byId(id);
            if (el) {
              el.textContent = txt;
              el.title = `Choose model: ${txt}`;
            }
          };
          (window.App.modelPrefs || []).forEach(pref => {
            const text = runLabels[pref.key] || selectedModelLabel(pref.selectId);
            setModelText(pref.textId, text);
          });

          if (typeof window.updateAgentModeUI === "function") {
            window.updateAgentModeUI();
          }
        }

        // Reasoning-Schalter: fuer alle Stufen frei, kein Pro-Gate.
        byId("reasoningToggle").addEventListener("change", function () {
          updateReasoningUI();
          trackAppEvent("app_reasoning_changed", { enabled: this.checked });
        });

        updateReasoningUI();

        // Datei-Anhaenge sind nach static/js/attachments.js ausgelagert
        // (window.pendingAttachments, window.renderAttachmentChips,
        // window.getAttachmentsPayload, window.showBookmarkAttachments).
        // Alle Aufrufer nutzen window.*.

        // Diese Funktion prüft den Status sofort beim Laden
        async function checkUserStatusOnLoad(user) {
          if (!user) return;

          try {
            const token = await user.getIdToken();

            const response = await fetch("/user_status", {
              method: "GET",
              headers: {
                "Authorization": "Bearer " + token,
                "Content-Type": "application/json"
              }
            });

            if (response.ok) {
              const data = await response.json();

              // 1. UI sofort umschalten (Badge an, Modelle frei)
              updateUserTierUI(data.tier ?? data.is_pro, true);

              // 2. Das Tokenkonto des Tages steht schon in /user_status.
              window.App.tokenBudget?.apply?.(data.token_budget, {
                uid: user.uid, authoritative: true
              });
            }
          } catch (error) {
            console.error("Fehler beim Laden des User-Status:", error);
          }
        }

        // Muss zum Push/Overlay-Umschaltpunkt in layout.css (1099px) passen.
        const SIDEBAR_OVERLAY_BREAKPOINT = 1099;
        const SIDEBAR_COLLAPSED_STORAGE_KEY = "sidebar_collapsed";

        function usesOverlaySidebar() {
          return window.matchMedia(`(max-width: ${SIDEBAR_OVERLAY_BREAKPOINT}px)`).matches;
        }

        // Neben dem Inhalt (ab 1100px): die eigene Wahl, sonst
        // fuer Gaeste eingeklappt (der erste Besuch beginnt bei der
        // Frage, nicht bei einer leeren Chatliste) und fuer Konten offen.
        // Dieselbe Regel malt app-bootstrap.js in den ersten Frame.
        function prefersCollapsedSidebar() {
          const stored = readStored(SIDEBAR_COLLAPSED_STORAGE_KEY);
          if (stored !== null) return stored === "true";
          if (window.auth?.currentUser) return false;
          const authState = window.__consensioAuthState;
          if (authState?.known) return !authState.uid;
          return !(window.App.expectedSession ? window.App.expectedSession().account : readStored("id_token"));
        }

        // Ohne Gleiten: Start und Anmeldung sind keine Geste des Lesers, die
        // Spalte soll nicht vor ihm zur Seite rutschen.
        function setSidebarCollapsedInstantly(sidebar, collapsed) {
          if (sidebar.classList.contains("collapsed") === collapsed) return;
          document.body.classList.add("is-sidebar-settling");
          sidebar.classList.toggle("collapsed", collapsed);
          window.App.pageState?.sync();
          void sidebar.offsetWidth;
          document.body.classList.remove("is-sidebar-settling");
        }

        // The fixed phone composer's height, as room at the column's end
        // (shell.css --thread-composer-height). Written on the column, which
        // alone reads it: on <html> every change restyled the whole page.
        // While the composer opens, closes or glides, its height changes each
        // frame; the room follows once, with the height it ends at. Leaving the
        // start screen that is known before the glide (app-core.js): the big
        // start field's room made the page too long, and it rode up and fell back.
        const threadComposer = document.querySelector(".input-section");
        const threadColumn = threadComposer?.closest(".container") || null;
        const MOVING_COMPOSER = ["composer-animating", "composer-gliding"];
        // The same height as the page's scroll-padding, at every width: a
        // link or mark reached with Tab scrolls into view above the composer
        // (sticky on a desktop, fixed on a phone) instead of behind it (WCAG
        // 2.4.11). A plain property of <html>, not a custom
        // one, so its change restyles nothing below.
        // Not while the composer itself has the focus: it can never come out of
        // its own reserve, and the page jumped away under the reader (Shift+Esc,
        // Tab, the palette closing).
        let focusReserve = 0;
        function syncFocusReserve(height, focused = document.activeElement) {
          focusReserve = height;
          const root = document.documentElement;
          const value = height > 0 && !threadComposer?.contains(focused) && !document.body.classList.contains("is-hero") ? `${height}px` : "";
          if (root.style.scrollPaddingBottom !== value) root.style.scrollPaddingBottom = value;
        }
        function syncThreadComposerReserve() {
          if (!threadComposer) return;
          if (MOVING_COMPOSER.some(name => document.body.classList.contains(name))) {
            if (!usesOverlaySidebar()) threadColumn?.style.removeProperty("--thread-composer-height");
            return;
          }
          reserveForComposer(threadComposer.getBoundingClientRect().height);
        }
        function reserveForComposer(height) {
          const composerHeight = Math.ceil(height);
          syncFocusReserve(composerHeight);
          if (!threadColumn || !usesOverlaySidebar()) {
            threadColumn?.style.removeProperty("--thread-composer-height");
            return;
          }

          const value = `${composerHeight}px`;
          const previous = threadColumn.style.getPropertyValue("--thread-composer-height");
          if (composerHeight > 0 && previous !== value) {
            const target = previous ? window.App.composerKeyboard?.resizeTarget?.(composerHeight - parseFloat(previous)) : null;
            threadColumn.style.setProperty("--thread-composer-height", value);
            if (Number.isFinite(target)) window.scrollTo(0, target);
          }
        }

        window.App.reserveForComposer = reserveForComposer;
        threadComposer?.addEventListener("focusin", event => syncFocusReserve(focusReserve, event.target));
        threadComposer?.addEventListener("focusout", event => syncFocusReserve(focusReserve, event.relatedTarget));

        if (threadComposer && typeof ResizeObserver === "function") {
          // The column and its scroll reserve are themselves observed.
          // Writing their padding during delivery triggers a resize loop
          // when WebKit opens the keyboard over a short conversation.
          const threadComposerObserver = new ResizeObserver(() => requestAnimationFrame(syncThreadComposerReserve));
          threadComposerObserver.observe(threadComposer);
        }
        // The end of a move: its final height (the observer kept quiet).
        // The start page has no composer over the text: no reserve there.
        let composerWasMoving = false;
        let wasHero = document.body.classList.contains("is-hero");
        new MutationObserver(() => {
          if (!window.document?.body) return;
          const moving = MOVING_COMPOSER.some(name => document.body.classList.contains(name));
          const hero = document.body.classList.contains("is-hero");
          if ((composerWasMoving && !moving) || hero !== wasHero) requestAnimationFrame(syncThreadComposerReserve);
          composerWasMoving = moving;
          wasHero = hero;
        }).observe(document.body, { attributes: true, attributeFilter: ["class"] });
        requestAnimationFrame(syncThreadComposerReserve);

        // On a phone or tablet the open sidebar is a drawer over the page:
        // the page behind is inert while it is open, focus
        // goes into it and comes back to the menu button when it closes, and
        // Escape closes it. What lives on <body> for the drawer (a chat's row
        // menu, the notice line, dialogs) stays usable.
        const DRAWER_BACKDROP = [".container", ".app-mobile-header", ".app-nav-float", ".app-top-actions",
          "#viewSwitch", "#mobileConversationActions", ".app-bottom-edge"];
        let drawerOpen = false;
        // A swipe is no click: Safari drew the keyboard's ring around what
        // got the focus with it, and brought out the close button that only a
        // keyboard sees (shell.css).
        let byFinger = false;
        const drawerFocus = finger => (finger ? { preventScroll: true, focusVisible: false } : { preventScroll: true });
        function syncDrawerFocus(sidebar, open, finger) {
          if (open === drawerOpen) return;
          drawerOpen = open;
          DRAWER_BACKDROP.forEach(function (selector) {
            document.querySelectorAll(selector).forEach(function (element) {
              // What the phone layout moved into the drawer (the Chat |
              // Watches switch) belongs to it, not to the page behind.
              if (element.contains(sidebar) || sidebar.contains(element)) return;
              element.inert = open;
            });
          });
          const active = document.activeElement;
          if (open) {
            const target = sidebar.querySelector("#nativeHistoryHeader:has(#newRunButton) h2")
              || sidebar.querySelector("#sidebarToggleInner") || sidebar.querySelector("button:not([disabled])");
            if (target && !sidebar.contains(active)) target.focus(drawerFocus(finger));
          } else if (!active || active === document.body || sidebar.contains(active)) {
            // The menu button was inert a moment ago; now it takes focus back.
            byId("toggleSidebarButton")?.focus(drawerFocus(finger));
          }
        }
        // `inert` styles every row of the list and the whole chat behind it
        // anew, and focus() waits for that. In the iPhone app the drawer covers
        // the screen and slides off the main thread: there both follow the
        // slide's first frame instead of holding it back. Watches and Profile
        // come without a slide and take the focus themselves. Whoever closes
        // the drawer to focus what is behind it ("New chat") cannot wait:
        // `slides` says that nothing but the slide follows.
        let reachLater = 0;
        function reachOnlyFront(sidebar, slides) {
          const finger = byFinger;
          const settle = () => {
            reachLater = 0;
            const open = usesOverlaySidebar()
              ? sidebar.classList.contains("active")
              : !sidebar.classList.contains("collapsed");
            if (!open && sidebar.contains(document.activeElement)) {
              byId("toggleSidebarButton")?.focus();
            }
            sidebar.inert = !open;
            if (open) {
              sidebar.removeAttribute("aria-hidden");
            } else {
              sidebar.setAttribute("aria-hidden", "true");
            }
            syncDrawerFocus(sidebar, open && usesOverlaySidebar(), finger);
          };
          clearTimeout(reachLater);
          const waits = slides && document.documentElement.classList.contains("native-tabs-ready") && usesOverlaySidebar()
            && !document.hidden && !["watches", "profile"].includes(sidebar.dataset.goesTo);
          if (!waits) { settle(); return; }
          const mine = reachLater = setTimeout(settle, 100);
          requestAnimationFrame(() => {
            if (mine !== reachLater) return;
            clearTimeout(mine);
            reachLater = setTimeout(settle, 0);
          });
        }
        // Capture: a menu or dialog open above the drawer takes its Escape
        // first (they stop it); only a plain Escape closes the drawer. The
        // rename field and the chat search handle their own Escape (the
        // search clears and closes itself; the next Escape closes the drawer).
        window.addEventListener("keydown", function (event) {
          if (event.key !== "Escape" || event.isComposing || !drawerOpen) return;
          if (document.querySelector("dialog[open]")) return;
          if (window.App?.popover?.anyOpen?.()) return;
          const sidebar = document.querySelector(".sidebar");
          if (!sidebar?.classList.contains("active")) return;
          if (event.target?.closest?.(".bookmark-rename-input, #chatSearch")) return;
          const hadFocus = sidebar.contains(document.activeElement);
          closeOverlaySidebar();
          if (hadFocus || document.activeElement === document.body) {
            byId("toggleSidebarButton")?.focus({ preventScroll: true });
          }
        }, true);

        function closeOverlaySidebar({ slides = false } = {}) {
          const sidebar = document.querySelector(".sidebar");
          if (!sidebar || !usesOverlaySidebar()) return;
          sidebar.classList.remove("active");
          sidebar.classList.add("collapsed");
          updateToggleButton({ slides });
        }

        document.addEventListener("click", function (event) {
          const sidebar = document.querySelector(".sidebar");
          if (!sidebar || !usesOverlaySidebar() || !sidebar.classList.contains("active")) return;
          // A click in a dialog (Settings opened from the sidebar, its
          // backdrop) belongs to the dialog, not to the page behind it. The
          // sidebar stays, so closing the dialog can hand focus back to the
          // gear inside it. A chat's row menu and its "Undo" line belong to
          // the list too.
          if (event.target.closest("dialog, .bookmark-menu, .toast-region")) return;

          // The way of the click, not where its target is now: a row can leave
          // the list with its own click ("Show all").
          if (!event.composedPath().includes(sidebar) && !event.target.closest(".sidebar-toggle")) {
            closeOverlaySidebar();
          }
        });

        // The phone menu follows the finger: a swipe to the
        // left takes it along, the dim fades with it, and it closes once it
        // is a third of the way out or was flicked; let go earlier or flicked
        // back, it settles back. Up and down stay the list's own scroll (shell.css
        // gives the open menu touch-action: pan-y). From the menu or the
        // dimmed page; focus goes back to the menu button as on every close.
        // On a phone (up to 640px) the same finger opens it: from the left
        // edge (the app shell keeps that edge free of the back swipe), or
        // in the thread with a clearly sideways drag to the right. Up and
        // down stay the page's scroll, and what scrolls sideways itself (a
        // wide table, a code block) keeps its drag. The page lets the
        // sideways move through (shell.css: touch-action pan-y).
        (function bindDrawerSwipe() {
          const sidebar = document.querySelector(".sidebar");
          if (!sidebar || typeof window.PointerEvent !== "function") return;
          const SLOP = 10;
          const EDGE = 24;
          const phone = window.matchMedia?.("(max-width: 640px)");
          let drag = null;

          // Pointer samples can arrive faster than the screen paints. Keep
          // velocity and the release decision current for every sample, but
          // write the drawer and its scrim together just once per frame.
          function paint(swipe) {
            swipe.frame = 0;
            if (swipe !== drag) return;
            // Only interrupt a running transition when its replacement
            // position is ready. A release before this frame has no writes.
            if (!swipe.painted) {
              sidebar.classList.add("is-dragging");
              swipe.painted = true;
            }
            const x = swipe.position - swipe.width;
            swipe.shown = swipe.position;
            sidebar.style.transform = "translateX(" + x + "px)";
            if (!swipe.history) document.body.style.setProperty("--drawer-progress", String(swipe.position / swipe.width));
          }
          function stopFollowing(swipe) {
            if (swipe.frame) window.cancelAnimationFrame(swipe.frame);
            if (!swipe.painted) return;
            // Keep this and the final class change in the same style pass.
            // A read in between sends both layers back toward the old state.
            sidebar.classList.remove("is-dragging");
            sidebar.style.removeProperty("transform");
            if (!swipe.history) document.body.style.removeProperty("--drawer-progress");
          }
          const clearing = {};
          function coast(swipe, opens, speed) {
            if (!swipe.painted) return;
            // A sample may still be waiting for paint. The transition starts
            // at the last visible edge, not the last reported touch.
            const left = opens ? swipe.width - swipe.shown : swipe.shown + 2; // layout.css parks it just past the edge.
            if (left < 1) return;
            const { duration, easing } = window.App.motion.carry(left, swipe.width, speed,
              swipe.history ? "page" : "sheet-out");
            const key = opens ? "--history-open" : "--history-close";
            // The browser drawer shares its timing with the dim on body::after.
            const owner = swipe.history ? sidebar : document.body;
            owner.style.setProperty(key, `${duration}ms ${easing}`);
            // CSS captures the timing when the transition starts. A tap in
            // the other direction already has its own timing in that frame.
            if (clearing[key]) cancelAnimationFrame(clearing[key]);
            clearing[key] = requestAnimationFrame(() => {
              clearing[key] = requestAnimationFrame(() => {
                owner.style.removeProperty(key);
                delete clearing[key];
              });
            });
          }
          // A finger that moved makes no tap; should a browser still send the
          // click of this gesture, it lands nowhere. The next real tap counts.
          function swallowNextClick() {
            // Only the browser's own click belongs to the gesture. The app's tab
            // bar opens its views with a click from script and sends no pointerdown.
            const swallow = event => {
              if (!event.isTrusted) return;
              event.preventDefault();
              event.stopPropagation();
              forget();
            };
            window.addEventListener("click", swallow, true);
            const forget = () => {
              window.removeEventListener("click", swallow, true);
              window.removeEventListener("pointerdown", forget, true);
            };
            window.addEventListener("pointerdown", forget, true);
            setTimeout(forget, 80);
          }
          function snapped() {
            try { window.App.haptic?.("light"); } catch (_) { /* the bridge is optional */ }
          }
          // What scrolls sideways under the finger keeps the drag.
          function scrollsSideways(node) {
            for (let element = node; element && element !== document.body; element = element.parentElement) {
              if (element.scrollWidth <= element.clientWidth + 1) continue;
              const overflow = getComputedStyle(element).overflowX;
              if (overflow === "auto" || overflow === "scroll") return true;
            }
            return false;
          }
          // How a finger on the closed menu's page may open it: "edge", "thread" or not at all.
          function opensFrom(event) {
            if (!phone?.matches || !usesOverlaySidebar() || sidebar.classList.contains("active")) return "";
            if (document.querySelector("dialog[open]") || window.App?.popover?.anyOpen?.()) return "";
            // There it leads back to all projects, and from a chat of a project to that one (projects-page.js).
            if (document.body.classList.contains("is-project-view") || window.App.projectsPage?.leadsHome()) return "";
            const target = event.target;
            if (!(target instanceof Element) || sidebar.contains(target)) return "";
            if (target.closest("input, textarea, select, [contenteditable='true'], .bookmark-menu, [data-popover]")) return "";
            if (event.clientX <= EDGE) return "edge";
            // The page itself (the start screen's empty ground), the thread or the Watches page.
            if (target !== document.body && !target.closest(".container, .watch-page")) return "";
            if (target.closest("pre, table, [data-own-swipe]")) return "";
            // A selection being made or changed keeps its finger.
            if (document.getSelection && !document.getSelection().isCollapsed) return "";
            return "thread";
          }
          function openOverlaySidebar() {
            sidebar.classList.add("active");
            sidebar.classList.remove("collapsed");
            updateToggleButton({ slides: true });
          }
          document.addEventListener("pointerdown", function (event) {
            // A second finger leaves the first one's swipe alone: dropping it
            // here left the menu stuck half way, with no finger to end it.
            // A new first finger ends a swipe whose end was lost.
            if (!event.isPrimary) return;
            if (drag?.moving) stopFollowing(drag);
            drag = null;
            if (event.pointerType !== "touch" || !usesOverlaySidebar()) return;
            // The app's History is full width: no scrim follows it.
            const history = phone?.matches && document.documentElement.classList.contains("native-tabs-ready");
            const start = { id: event.pointerId, x: event.clientX, y: event.clientY,
              target: event.target, moving: false, frame: 0, history,
              pace: window.App.motion.finger() };
            start.pace.add(event.clientX, event.timeStamp);
            if (!sidebar.classList.contains("active")) {
              const from = opensFrom(event);
              if (from) drag = { ...start, opening: from };
              return;
            }
            const onDim = event.target === document.body;
            if (!onDim && !sidebar.contains(event.target)) return;
            // A field keeps its own drag (selecting text), a chat being renamed too.
            if (event.target.closest?.("input, textarea, select, [contenteditable='true'], .bookmark.is-renaming")) return;
            // In the iPhone app a chat's row has its own actions under this finger.
            if (window.App.nativeListSwipe?.takes(event.target)) return;
            drag = { ...start, opening: "", onDim };
          }, true);
          document.addEventListener("pointermove", function (event) {
            if (!drag || event.pointerId !== drag.id) return;
            const dx = event.clientX - drag.x;
            const dy = event.clientY - drag.y;
            if (!drag.moving) {
              if (Math.abs(dx) < SLOP && Math.abs(dy) < SLOP) return;
              if (drag.opening) {
                // Up and down, or to the left: the page's own. From the
                // thread only a clearly sideways move opens; until it is
                // clear, the finger is only watched.
                if (dx < SLOP || Math.abs(dy) > Math.abs(dx)) { drag = null; return; }
                if (drag.opening === "thread" && (dx < 2 * SLOP || dx < 2 * Math.abs(dy))) return;
              } else if (dx > -SLOP || Math.abs(dy) > Math.abs(dx)) {
                // Up, down or to the right: not a close.
                drag = null;
                return;
              }
              // A tap or vertical scroll needs no layout read. Only a
              // horizontal gesture needs the drawer and scrollable widths.
              if (drag.opening === "thread" && scrollsSideways(drag.target)) { drag = null; return; }
              // A new swipe may catch a menu that is still in motion.
              // Pick it up at its visible edge. Keep movement beyond the
              // threshold even if a busy frame delivered only one sample.
              const bounds = sidebar.getBoundingClientRect();
              drag.width = bounds.width || 1;
              drag.follow = !window.App.motion?.reduced?.();
              // Reduced motion fades in place, even a closed panel has
              // its full width on screen.
              drag.origin = drag.follow ? Math.max(0, Math.min(drag.width, bounds.right))
                : drag.opening ? 0 : drag.width;
              drag.moving = true;
              drag.start = drag.opening === "thread" ? 2 * SLOP : drag.opening ? SLOP : -SLOP;
              try { sidebar.setPointerCapture(drag.id); } catch (_) { /* captured by the browser */ }
            }
            drag.pace.add(event.clientX, event.timeStamp);
            const position = Math.max(0, Math.min(drag.width, drag.origin + dx - drag.start));
            if (position === drag.position) return;
            drag.position = position;
            if (!drag.follow || drag.frame) return;
            const swipe = drag;
            swipe.frame = window.requestAnimationFrame(() => paint(swipe));
          }, { capture: true, passive: true });
          function release(event) {
            if (!drag || event.pointerId !== drag.id) return;
            const ended = drag;
            drag = null;
            if (!ended.moving) {
              // A tap on the dim closes here: WebKit on the iPhone sends no
              // click for a tap on <body> (nothing there is clickable), so
              // the document's click handler never heard it.
              if (ended.onDim && event.type === "pointerup") {
                swallowNextClick();
                closeOverlaySidebar();
              }
              return;
            }
            const travelled = ended.opening ? ended.position / ended.width : 1 - ended.position / ended.width;
            const lifted = event.type === "pointerup";
            const speed = lifted ? ended.pace.speed(event.timeStamp) : 0;
            const onward = ended.opening ? speed : -speed;
            // Flicked back it goes back, however far it was.
            const change = lifted && (onward > 0.5 ? travelled > 0.05 : onward > -0.5 && travelled > 1 / 3);
            const opens = change ? Boolean(ended.opening) : !ended.opening;
            coast(ended, opens, opens ? speed : -speed);
            stopFollowing(ended);
            swallowNextClick();
            if (!change) return;
            byFinger = true;
            if (ended.opening) openOverlaySidebar();
            else closeOverlaySidebar({ slides: true });
            byFinger = false;
            snapped();
          }
          document.addEventListener("pointerup", release, true);
          document.addEventListener("pointercancel", release, true);
        })();

        // Mapping: Response-Box → zugehörige Sidebar-Checkbox
        function getCheckboxForResponse(responseId) {
          const pref = (window.App.modelPrefs || [])
            .find(item => item.responseId === responseId);
          return pref ? byId(pref.checkId) : null;
        }

        // Settings- und Help-Controls werden ausschliesslich von app-ui.js
        // gebunden, Feedback von feedback-dialog.js. Zwei Binder fuehrten
        // jeden Klick und globale Backdrop-Listener doppelt aus.

        // Toggle FAQ items with icons. The question becomes a real button
        // inside its heading (APG accordion), so the keyboard reaches it.
        // Most answers are a single paragraph; richer answers (such as model
        // insights) use the same direct-child contract via .faq-answer.
        document.querySelectorAll('.faq-item h3').forEach((heading, index) => {
          const answer = heading.nextElementSibling;
          const question = document.createElement('button');
          question.type = 'button';
          question.className = 'faq-question';
          question.setAttribute('aria-expanded', 'false');
          if (answer) {
            if (!answer.id) answer.id = `faqAnswer${index + 1}`;
            question.setAttribute('aria-controls', answer.id);
          }
          question.append(...heading.childNodes);
          heading.append(question);
          question.querySelector('.faq-toggle-icon')?.setAttribute('aria-hidden', 'true');
          question.addEventListener('click', () => {
            if (!answer) return;
            const shouldOpen = question.getAttribute('aria-expanded') !== 'true';
            const show = visible => { answer.style.display = visible ? 'block' : 'none'; };
            if (window.App.disclosure?.panel) window.App.disclosure.panel(answer, shouldOpen, show);
            else show(shouldOpen);
            question.setAttribute('aria-expanded', String(shouldOpen));
          });
        });

        document.querySelectorAll('.faq-item > p, .faq-item > .faq-answer').forEach((answer) => {
          answer.style.display = 'none';
        });

        const APP_LIMITS = window.APP_LIMITS || {};
        function validateInputText() {
          const agent = window.App?.runMode?.effective?.() === "agent";
          const draft = byId("questionInput").value;
          const text = agent ? draft : draft.trim();
          const message = window.App.quote?.compose?.(text) ?? text;
          // Agent counts characters, as its server does: a pasted answer to
          // check easily passes the word limit, and the token account (not
          // the word count) meters what a message costs.
          if (agent) {
            const maxChars = Number(APP_LIMITS.consensus_max_question_chars || 8000);
            // Python counts code points, including indentation and trailing whitespace.
            const length = [...String(message)].length;
            // Said under the field it is about, not in a browser window;
            // typing again takes it away.
            if (length > maxChars) {
              window.App.composerNotice.show(`Your message is longer than ${window.App.format.number(maxChars)} characters `
                + `(it has ${window.App.format.number(length)}). `
                + "Shorten it, or paste only the part you want checked.");
              return false;
            }
            return true;
          }
          const wordCount = message.split(/\s+/).filter(word => word.length > 0).length;
          // Das Wortlimit hat pro Stufe einen eigenen Admin-Wert und haengt
          // nicht vom Reasoning-Schalter ab (wie serverseitig get_word_limit).
          const tier = window.userTier || "free";
          const maxWordsRaw = APP_LIMITS[`${tier}_max_words`];
          const maxWords = Number(maxWordsRaw || 0);

          if (wordCount > maxWords) {
            window.App.composerNotice.show(`The query is above the limit of ${maxWords} words (you entered ${wordCount}).`);
            return false;
          }
          return true;
        }
        // Von query-send.js (window.sendQuestion) genutzt: der Senden-Klick
        // (app-dom-events.js) und Enter pruefen dort genau einmal. Ein
        // eigener Klick-Listener hier zeigte jede Absage doppelt.
        window.validateInputText = validateInputText;

        // Event-Listener für Eingabefelder und Buttons
        // Mit Tastatur sendet Enter, Shift+Enter macht einen Absatz; auf einem
        // Touch-Geraet bleibt Enter die Absatz-Taste, und ein Enter, das ein
        // Wort einer Eingabemethode bestaetigt, gehoert dem Wort
        // (App.enterSends, app-core.js).
        byId("questionInput").addEventListener("keydown", function (event) {
          if (event.key === "Enter" && !event.shiftKey) {
            if (!window.App.enterSends(event)) {
              return;
            }
            if (window.isRunActive && window.isRunActive()) {
              event.preventDefault();
              // The words go into the running response or its queue
              // (agent-chat.js steer); with Ctrl or Cmd they break off
              // what runs ("Send now").
              window.App.agentChat?.steer?.({ now: event.ctrlKey || event.metaKey });
              return;
            }
            if (window.isQueryRequestRunning && window.isQueryRequestRunning()) {
              event.preventDefault();
              return;
            }
            if (byId("sendButton").disabled) {
              event.preventDefault();
              return;
            }
            event.preventDefault();
            window.sendQuestion();
          }
        });

        // Es gibt genau EINEN sichtbaren Sidebar-Toggle: der schwebende
        // (.app-nav-float) bei geschlossener Sidebar, der im Sidebar-Kopf bei
        // offener. Beide teilen sich diesen Handler.
        document.querySelectorAll(".sidebar-toggle").forEach(function (button) {
          button.addEventListener("click", handleSidebarToggle);
        });

        function handleSidebarToggle() {
          const sidebar = document.querySelector(".sidebar");
          if (!sidebar) return;

          if (usesOverlaySidebar()) {
            const shouldOpen = !sidebar.classList.contains("active");
            sidebar.classList.toggle("active", shouldOpen);
            sidebar.classList.toggle("collapsed", !shouldOpen);
          } else {
            // Rewrapping the paragraphs above the reader can move the
            // current line by several screens as the column changes width.
            window.App.chatScroll?.holdLine?.();
            sidebar.classList.toggle("collapsed");
            sidebar.classList.remove("active");
            writeStored(
              SIDEBAR_COLLAPSED_STORAGE_KEY,
              String(sidebar.classList.contains("collapsed"))
            );
          }
          updateToggleButton({ slides: true });
        }

        // "New comparison" detaches the main view from the selected run. Any
        // background run keeps its private context and remains reachable from
        // the sidebar; only logout tears down the complete registry.
        byId("newRunButton")?.addEventListener("click", function () {
          if (byId("watchDashboard")?.hidden === false) {
            byId("viewSwitchConsensus")?.click();
          }
          const input = byId("questionInput");
          const enterHero = () => {
            // Clearing the chat can replace the model row and restore a
            // different draft. The glide starts before either changes size.
            window.clearResponseBoxes?.({ silent: true, keepInput: true });
            window.clearPreparedBookmarkShareResult?.();
            window.App.state.set("currentEvidenceSources", [], "evidence");
            window.App.state.set("consensusCitationMeta", null, "consensus");
            if (input) input.disabled = false;
            document.body.classList.add("is-hero");
            window.syncHeroResponseAccess?.();
          };
          // A project is already sliding in with its field. Focusing the
          // hidden chat here would also summon the keyboard on a touch device.
          const unasked = window.App.projectPage?.laying?.();
          if (!unasked && window.App?.glideComposer) window.App.glideComposer(enterHero);
          else enterHero();
          window.App?.setAppTitle?.();
          window.App?.setThreadQuestion?.("");

          if (usesOverlaySidebar()) {
            if (!unasked) closeOverlaySidebar();
          } else if (input?.value) {
            // A caret beyond the visible lines makes Chromium try to scroll
            // while the field is moving. Fit a restored draft before focus.
            window.App.resizeQuestionInput?.();
          }
          if (!unasked || !window.matchMedia("(pointer: coarse)").matches) input?.focus({ preventScroll: true });
          if (!unasked) trackAppEvent("app_new_comparison");
        });

        // Fenstergröße prüfen – im Overlay-Modus (<=1099px) Sidebar einklappen.
        // Nur ein Wechsel zwischen Overlay und Push setzt die Sidebar zurück:
        // Resizes innerhalb eines Modus (Handy-Tastatur mit
        // interactive-widget=resizes-content, einklappende Browserleiste)
        // schlossen sonst die offene Sidebar, während man in ihrer Suche tippt.
        let sidebarOverlayMode = null;
        function checkWindowSize() {
          const overlay = usesOverlaySidebar();
          if (overlay === sidebarOverlayMode && typeof ResizeObserver === "function") return;
          syncThreadComposerReserve();
          const sidebar = document.querySelector(".sidebar");
          if (!sidebar || overlay === sidebarOverlayMode) return;
          sidebarOverlayMode = overlay;

          if (overlay) {
            sidebar.classList.add("collapsed");
            sidebar.classList.remove("active");
          } else {
            setSidebarCollapsedInstantly(sidebar, prefersCollapsedSidebar());
            sidebar.classList.remove("active");
          }
          updateToggleButton();
        }
        window.addEventListener("resize", checkWindowSize);
        checkWindowSize(); // Initial

        // Anmelden oeffnet, Abmelden schliesst die Sidebar - nur ohne eigene
        // Wahl und nur neben dem Inhalt; das Overlay bleibt zu.
        window.addEventListener("consensio:auth-state", function () {
          const sidebar = document.querySelector(".sidebar");
          if (!sidebar || usesOverlaySidebar()) return;
          setSidebarCollapsedInstantly(sidebar, prefersCollapsedSidebar());
          updateToggleButton();
        });

        // Fixed navigation should make room while a result is being read.
        // A little accumulated travel prevents
        // touchpad jitter from flickering the controls on and off.
        function initReadingChrome() {
          const body = document.body;
          const consensusOutput = byId("consensusOutput");
          const watchPage = byId("watchDashboard");
          const topRevealDistance = 64;
          const directionTravel = 14;
          const mainState = { lastY: window.scrollY, direction: 0, travel: 0, frame: 0 };
          const watchState = { lastY: watchIsOpen() ? watchPage.scrollTop : 0, direction: 0, travel: 0, frame: 0 };

          function watchIsOpen() {
            return Boolean(watchPage && !watchPage.hidden);
          }

          function consensusIsReadable() {
            return Boolean(
              !watchIsOpen()
              && consensusOutput
              && !consensusOutput.classList.contains("is-hidden")
              // Agent chats hide the Consensus output with CSS while an older
              // answer may still sit in it; hidden text is not being read.
              && !document.body.classList.contains("single-agent-active")
              && byId("consensusAnswerBody")?.textContent?.trim()
              && consensusOutput.getClientRects().length > 0
            );
          }

          // The Watch page scrolls the window as well (components-watch.css).
          function canAutoHide(source) {
            return source === watchPage ? watchIsOpen() : watchIsOpen() || consensusIsReadable();
          }

          function setChromeHidden(hidden) {
            body.classList.toggle("is-reading-chrome-hidden", Boolean(hidden));
          }

          function resetState(state, y) {
            state.lastY = y;
            state.direction = 0;
            state.travel = 0;
          }

          function readScrollY(source) {
            return source === watchPage ? source.scrollTop : window.scrollY;
          }

          function handleScroll(source, state) {
            if (state.frame) return;
            state.frame = requestAnimationFrame(() => {
              state.frame = 0;
              const y = readScrollY(source);
              const delta = y - state.lastY;
              state.lastY = y;

              // Keeping a word in place during reflow is not a scroll
              // gesture. It must not slide the navigation away.
              if (source === window && body.classList.contains("chat-scroll-holding")) {
                resetState(state, y);
                return;
              }
              if (!canAutoHide(source) || y <= topRevealDistance) {
                state.direction = 0;
                state.travel = 0;
                setChromeHidden(false);
                return;
              }
              if (Math.abs(delta) < 0.5) return;

              const nextDirection = delta > 0 ? 1 : -1;
              if (nextDirection !== state.direction) {
                state.direction = nextDirection;
                state.travel = 0;
              }
              state.travel += Math.abs(delta);
              if (state.travel < directionTravel) return;

              setChromeHidden(nextDirection > 0);
              state.travel = 0;
            });
          }

          function revealAndResync() {
            setChromeHidden(false);
            resetState(mainState, window.scrollY);
            resetState(watchState, watchIsOpen() ? watchPage.scrollTop : 0);
          }

          window.addEventListener("scroll", () => handleScroll(window, mainState), { passive: true });
          watchPage?.addEventListener("scroll", () => handleScroll(watchPage, watchState), { passive: true });

          // Hidden controls never trap keyboard users: starting keyboard
          // navigation reveals them before focus advances.
          document.addEventListener("keydown", event => {
            if (!body.classList.contains("is-reading-chrome-hidden")) return;
            if (["Tab", "Home", "PageUp", "ArrowUp"].includes(event.key)) {
              revealAndResync();
            }
          }, true);
          document.querySelector(".app-nav-float")?.addEventListener("focusin", revealAndResync);
          document.querySelector(".app-mobile-header")?.addEventListener("focusin", revealAndResync);
          byId("viewSwitch")?.addEventListener("focusin", revealAndResync);

          // Opening/closing Watches, clearing a result, or returning to the
          // hero can happen without a scroll event. Keep the chrome state in
          // sync with those view transitions as well.
          // Only a change of what is read starts anew: any other class of the
          // body that changes while a scroll waits for its frame swallowed it.
          let reading = "";
          const syncEligibility = () => {
            // While the chat owns the header its classes change on every
            // send. Reading a hidden Watch list would force WebKit to lay
            // out the whole thread in the middle of those edits.
            const watchOpen = watchIsOpen();
            const now = watchOpen ? "watches" : consensusIsReadable() ? "answer" : "";
            if (!now) setChromeHidden(false);
            if (now === reading) return;
            reading = now;
            if (!now) return;
            resetState(mainState, window.scrollY);
            resetState(watchState, watchOpen ? watchPage.scrollTop : 0);
          };
          const observer = new MutationObserver(syncEligibility);
          observer.observe(body, { attributes: true, attributeFilter: ["class"] });
          if (consensusOutput) {
            observer.observe(consensusOutput, { attributes: true, attributeFilter: ["class"] });
          }
          if (watchPage) {
            observer.observe(watchPage, { attributes: true, attributeFilter: ["hidden"] });
          }
        }

        initReadingChrome();

        function updateToggleButton({ slides = false } = {}) {
          const sidebar = document.querySelector(".sidebar");
          if (!sidebar) return;
          // The page beside it reads its state in this same task.
          window.App.pageState?.sync();
          const isOpen = usesOverlaySidebar()
            ? sidebar.classList.contains("active")
            : !sidebar.classList.contains("collapsed");
          reachOnlyFront(sidebar, slides);
          document.querySelectorAll(".sidebar-toggle").forEach(function (toggleButton) {
            toggleButton.setAttribute("aria-expanded", String(isOpen));
            toggleButton.setAttribute("aria-label", isOpen ? "Collapse sidebar" : "Open sidebar");
            toggleButton.title = isOpen ? "Collapse sidebar" : "Open sidebar";
          });
          const newText = sidebar.classList.contains("collapsed") ? "►" : "◄";
          const arrow = document.querySelector(".sidebar-toggle .arrow");
          if (arrow) {
            arrow.textContent = newText;
          }
        }

        // Quellenverzeichnis unter der Antwort. Die hochgestellten Zahlen im
        // Konsenstext zeigen hierher, deshalb ist die Reihenfolge dieser Liste
        // der Vertrag: Die explizite Quellen-ID bleibt auch bei Lücken erhalten.
        // Das Panel selbst bleibt zu, bis der
        // Quellen-Chip in der Fusszeile es oeffnet.
        function renderEvidenceSources(sources) {
          const panel = byId("consensusSourcesPanel");
          const listEl = byId("consensusSourcesList");
          if (!panel || !listEl) return;

          listEl.innerHTML = "";

          if (!sources || !sources.length) {
            panel.hidden = true;
            window.App?.consensusFooter?.render?.();
            return;
          }

          const hasExplicitIds = sources.some(src => /^S[1-9]\d*$/i.test(String(src.id || '')));
          sources.forEach((src, idx) => {
            const explicitId = String(src.id || '').match(/^S([1-9]\d*)$/i);
            const number = explicitId ? Number(explicitId[1]) : hasExplicitIds ? null : idx + 1;
            const li = document.createElement("li");
            li.className = "consensus-source-item";
            if (number !== null) { li.dataset.sourceId = 'S' + number; li.value = number; }

            const index = document.createElement("span");
            index.className = "consensus-source-index";
            index.textContent = number === null ? '—' : String(number);
            li.appendChild(index);

            const body = document.createElement("div");
            body.className = "consensus-source-body";

            const url = String(src.url || "");
            let safeHref = "";
            let host = "";
            try {
              const parsed = new URL(url);
              if (["http:", "https:"].includes(parsed.protocol)) {
                safeHref = parsed.href;
                host = parsed.hostname.replace(/^www\./, "");
              }
            } catch (e) {
              // Ohne gueltige URL bleibt der Titel als reiner Text stehen.
            }

            const title = safeHref ? document.createElement("a") : document.createElement("span");
            title.className = "consensus-source-title";
            title.textContent = src.title || url || "Source " + number;
            if (safeHref) {
              title.href = safeHref;
              title.target = "_blank";
              title.rel = "noopener noreferrer";
            }
            body.appendChild(title);

            if (host) {
              const meta = document.createElement("span");
              meta.className = "consensus-source-host";
              meta.textContent = host;
              body.appendChild(meta);
            }

            if (src.snippet || src.text) {
              const snippet = document.createElement("div");
              snippet.className = "consensus-source-snippet";
              snippet.textContent = src.snippet || src.text;
              body.appendChild(snippet);
            }

            li.appendChild(body);
            listEl.appendChild(li);
          });

          // Sichtbar wird das Panel erst ueber den Chip; hier zaehlt nur, dass
          // es Inhalt hat, damit der Chip erscheinen kann.
          window.App?.consensusFooter?.render?.();
        }

        window.renderEvidenceSources = renderEvidenceSources;


        // Models remains one compact sidebar row. Its detailed controls open
        // on the composer's existing run picker instead of expanding the
        // navigation into a six-row settings panel.
        document.querySelectorAll("#sidebarModelPicker, #composerModelPicker, #composerReviewers").forEach(trigger => {
          trigger.addEventListener("click", function (event) {
            event.preventDefault();
            event.stopPropagation();
            if (!window.auth?.currentUser) {
              window.App.askToLogIn("Log in to choose your models.", { trigger, source: "models" });
              return;
            }
            // A second click closes: the menu left as this click took the
            // focus from it (model-picker.js focusout).
            if (window.App.popover?.recentTrigger?.(400) === trigger) return;
            // Eine Folgefrage ist der Default, und die Modelle duerfen dabei
            // jederzeit gewechselt werden (der naechste Lauf nutzt die neue Auswahl).
            const consensusSelect = byId("consensusModelDropdown");
            if (!consensusSelect) return;
            // It names the user's own plan then: the way to another model.
            if (trigger.classList.contains("own-plan")) {
              window.App.openModelPicker(byId("agentModelDropdown"), { anchor: trigger });
              return;
            }

            // The composer's own controls are the menu's anchor: it comes out
            // of the control that was clicked, not out of the chip.
            const anchor = trigger.id === "sidebarModelPicker" ? null : trigger;
            const openPicker = () => {
              if (anchor?.id === "composerReviewers" && window.App.planChecker?.view?.()) {
                window.App.openModelPicker(byId("agentModelDropdown"), { level: "checker", anchor });
                return;
              }
              window.App.openModelPicker(consensusSelect, { anchor });
              consensusSelect._customModelPicker?.displayButton?.focus({ preventScroll: true });
            };

            const source = trigger.id === "sidebarModelPicker" ? "sidebar"
              : trigger.id === "composerReviewers" ? "composer_reviewers" : "composer_toolbar";
            if (source === "sidebar" && usesOverlaySidebar()) {
              closeOverlaySidebar();
              window.setTimeout(openPicker, 180);
            } else {
              openPicker();
            }
            trackAppEvent("app_model_picker_opened", { source });
          });
        });

        // Exclude/Include einer Antwort-Box
        // ➜ steuert auch die Checkboxen in #modelSelectionArea mit
        window.toggleExclude = function (responseId) {
          const box = byId(responseId);
          if (!box) return;

          const checkbox = getCheckboxForResponse(responseId);

          // Fallback: falls aus irgendeinem Grund keine Checkbox gefunden wird,
          // nur .excluded toggeln.
          if (!checkbox) {
            if (!box.classList.contains("excluded")) {
              showPopup("You have excluded this answer. It is minimized, and its model is left out of your next run.");
            }
            box.classList.toggle("excluded");
            return;
          }

          const currentlyChecked = checkbox.checked;
          const willBeChecked = !currentlyChecked;

          if (currentlyChecked && !box.classList.contains("excluded")) {
            showPopup("You have excluded this answer. It is minimized, and its model is left out of your next run.");
          }

          checkbox.checked = willBeChecked;

          window.toggleModel(responseId, willBeChecked);
        };

        // --- MODEL PREFERENCES WIEDERHERSTELLUNG ---
        // setPickerToValue, applyTierDefaultModels, getModelPrefByResponseId,
        // animateResponseReorder, setModelSelectionState und restoreModelSelections
        // sind nach static/js/model-picker.js ausgelagert. Aliase siehe oben.

        // 1. Initialer Aufruf beim Laden der Seite
        window.restoreModelSelections();
        updateAgentModeUI();

        window.addEventListener("pageshow", function () {
          window.restoreModelSelections();
          updateAgentModeUI();
        });

        // 2. Event Listener zum Speichern hinzufügen
        modelPrefs.forEach(pref => {
          const checkbox = byId(pref.checkId);
          const select = byId(pref.selectId);
          const labelText = byId(pref.textId);

          if (checkbox) {
            checkbox.addEventListener("change", function () {
              setModelSelectionState(pref, this.checked, { persist: true, syncCheckbox: false });
            });
          }

          if (select) {
            select.addEventListener("change", function () {
              // Speichert die Wahl dieser Familie (beim Verlassen eines
              // Presets die ganze Aufstellung).
              window.App.markConsensusPresetCustom({ family: pref });
              const selectedLabel = getModelOptionLabel(this.options[this.selectedIndex]) || this.value;
              if (labelText) {
                labelText.textContent = selectedLabel;
                labelText.title = `Choose model: ${selectedLabel}`;
              }
              trackAppEvent("app_model_picker_changed", {
                provider: pref.key,
                model: selectedLabel
              });
              updateAgentModeUI();
              if (window.App.runRegistry?.visible?.()) {
                window.App.runRegistry.renderVisible();
              }
              window.App.attachments?.refreshCompatibility?.();
            });
          }
        });



        const searchFailure = byId("bookmarkSearchFailure");
        // A search without a match says so in one quiet line; an empty list
        // of a new account stays empty on purpose. A chat found by its words
        // (chat-search.js) shows them under its name.
        const metadataLoads = new Set();
        window.filterBookmarks = function (query, { pending = false } = {}) {
          const shown = String(query || "").trim();
          const q = shown.toLowerCase();
          const container = byId("bookmarksContainer");
          let matches = 0;
          // The name and the question it was asked as: a generated name
          // rarely has the words a person remembers. And its project's name
          // (chat-projects.js, connect-folders.js): it finds all of its chats.
          const metas = q && new Map((window.bookmarksData || []).map(meta => [meta?.id, meta]));
          const projectOf = q && window.App.chatList?.projectLookup?.(metas);
          const matchesQuery = row => {
            const title = row.querySelector("p")?.textContent || "";
            if (title.toLowerCase().includes(q)) return true;
            const question = metas.get(row.dataset.id)?.query || "";
            if (String(question).toLowerCase().includes(q)) return true;
            const project = projectOf?.(row);
            const name = project ? window.App.chatProjects?.nameOf(project) : window.App.connectFolders?.of(row.dataset.id)?.name;
            return Boolean(name?.toLowerCase().includes(q));
          };
          const texts = window.App.chatSearch;
          const hits = q ? texts?.hits() : null;
          container?.querySelectorAll(".bookmark").forEach(el => {
            const named = !q || matchesQuery(el);
            const hit = named ? null : hits?.get(el.dataset.id);
            texts?.show(el, hit);
            const match = named || Boolean(hit);
            const display = match ? "" : "none";
            if (el.style.display !== display) el.style.display = display;
            if (match && !el.classList.contains("is-undo-pending")) matches += 1;
          });
          // The settled chats an inbox finds too (inbox.js); chat-list.js draws them.
          if (q) matches += window.App.inbox?.earlier(shown).length || 0;
          // A title match does not mean the messages were searched.
          const failed = q && texts?.failed();
          if (searchFailure) searchFailure.hidden = !failed;
          let empty = byId("bookmarksSearchEmpty");
          if (q && !failed && !matches && container && !pending && !metadataLoads.size && !texts?.asking()
              && !container.querySelector("#bookmarksLoadMore[data-retry], .bookmarks-load-error, .bookmarks-skeleton")) {
            if (!empty) {
              empty = document.createElement("p");
              empty.id = "bookmarksSearchEmpty";
              empty.className = "bookmarks-search-empty";
              empty.setAttribute("role", "status");
            }
            empty.textContent = `No chats match “${shown}”`;
            if (empty.parentElement !== container) container.prepend(empty);
            if (empty.hidden) empty.hidden = false;
          } else if (empty && !empty.hidden) {
            empty.hidden = true;
          }
          // A computer that could not search its own chats (connect-search.js):
          // one line under what was found, never in place of it.
          const left = q ? texts?.note?.() || "" : "";
          let note = byId("bookmarksSearchNote");
          if (left && container) {
            if (!note) {
              note = document.createElement("p");
              note.id = "bookmarksSearchNote";
              note.className = "bookmarks-search-empty";
              note.dataset.i18nSkip = "";
              container.append(note);
            }
            if (note.textContent !== left) note.textContent = left;
          }
          if (note && note.hidden === Boolean(left)) note.hidden = !left;
          // A search looks through every project (chat-list.js); a term that
          // hid no row wrote nothing to notice.
          window.App.chatList?.sync?.();
        };

        const bookmarkSearchHead = document.querySelector(".sidebar-head");
        const bookmarkSearchTrigger = byId("bookmarkSearchTrigger");
        const bookmarkSearchInput = byId("chatSearch");
        const bookmarkSearchBox = bookmarkSearchInput?.closest(".sidebar-search-box");

        function setBookmarkSearchOpen(isOpen, { focus = false, clear = false } = {}) {
          if (!bookmarkSearchHead || !bookmarkSearchTrigger || !bookmarkSearchInput) return;
          if (clear) {
            bookmarkSearchInput.value = "";
            window.App.chatSearch?.look("");
            window.filterBookmarks("");
          }
          bookmarkSearchHead.classList.toggle("is-searching", isOpen);
          bookmarkSearchTrigger.setAttribute("aria-expanded", String(isOpen));
          if (isOpen && focus) requestAnimationFrame(() => bookmarkSearchInput.focus());
        }

        bookmarkSearchTrigger?.addEventListener("click", function (event) {
          event.stopPropagation();
          setBookmarkSearchOpen(true, { focus: true });
        });

        // A slow page of metadata must not hold back matches already in
        // the drawer, or announce an empty result before the page arrives.
        bookmarkSearchInput?.addEventListener("input", async function () {
          window.App.chatSearch?.look(this.value);
          if (!this.value.trim()) {
            window.filterBookmarks("");
            return;
          }
          const loading = window.loadAllBookmarkMetadata?.();
          if (!loading) {
            window.filterBookmarks(this.value, { pending: metadataLoads.size > 0 });
            return;
          }
          // Keystrokes during the same load share its final filter pass.
          if (metadataLoads.has(loading)) {
            window.filterBookmarks(this.value, { pending: true });
            return;
          }
          metadataLoads.add(loading);
          if (metadataLoads.size === 1) this.setAttribute("aria-busy", "true");
          window.filterBookmarks(this.value, { pending: true });
          try {
            await loading;
          } finally {
            metadataLoads.delete(loading);
            if (!metadataLoads.size) this.removeAttribute("aria-busy");
            window.filterBookmarks(this.value, { pending: metadataLoads.size > 0 });
          }
        });

        function retrySearch() {
          bookmarkSearchInput.focus({ preventScroll: true });
          bookmarkSearchInput.dispatchEvent(new Event("input"));
        }
        searchFailure?.querySelector("button").addEventListener("click", retrySearch);
        bookmarkSearchInput?.addEventListener("keydown", function (event) {
          if (event.isComposing) return;
          if (event.key === "Enter" && searchFailure && !searchFailure.hidden) {
            event.preventDefault();
            retrySearch();
            return;
          }
          if (event.key === "ArrowDown" && !event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
            const first = Array.from(document.querySelectorAll('#bookmarksContainer .bookmark > p[role="button"]'))
              .find(title => title.getClientRects().length);
            if (first) {
              event.preventDefault();
              first.focus();
            }
            return;
          }
          if (event.key !== "Escape") return;
          event.preventDefault();
          setBookmarkSearchOpen(false, { clear: true });
          bookmarkSearchTrigger?.focus();
        });

        // On a phone the field stands on top of the drawer (shell.css): a tap
        // in it starts the search in the same screen, and only Cancel (or the
        // drawer closing with nothing typed) ends it, as on an iPhone. A tap
        // on Cancel does not focus it there, so the field's focusout must not
        // take Cancel away under the finger.
        const searchOnPhone = window.matchMedia("(max-width: 640px)");
        bookmarkSearchInput?.addEventListener("focus", function () {
          if (searchOnPhone.matches && !bookmarkSearchHead?.classList.contains("is-searching")) setBookmarkSearchOpen(true);
        });
        byId("chatSearchCancel")?.addEventListener("click", function (event) {
          event.stopPropagation();
          setBookmarkSearchOpen(false, { clear: true });
          bookmarkSearchInput?.blur();
        });
        const searchSidebar = document.querySelector(".sidebar");
        if (searchSidebar) {
          new MutationObserver(() => {
            if (searchOnPhone.matches && !searchSidebar.classList.contains("active")
              && bookmarkSearchHead?.classList.contains("is-searching") && !bookmarkSearchInput?.value.trim()) {
              setBookmarkSearchOpen(false);
            }
          }).observe(searchSidebar, { attributes: true, attributeFilter: ["class"] });
        }

        // The field lies over the head's row: left empty, it gives the row
        // back as soon as the focus is anywhere else, the panel glyph
        // beside it included.
        bookmarkSearchBox?.addEventListener("focusout", function () {
          if (searchOnPhone.matches) return;
          setTimeout(() => {
            if (!bookmarkSearchBox.contains(document.activeElement) && !bookmarkSearchInput?.value.trim()) {
              setBookmarkSearchOpen(false);
            }
          }, 0);
        });

        // Custom-Model-Picker (eigene Listbox ueber den nativen <select>) ist
        // nach static/js/model-picker.js ausgelagert: getModelPickerState,
        // syncCustomModelPicker, renderCustomModelPicker, openModelPicker,
        // collapseExpandedModelPicker, initCustomModelPicker (+ modul-privater
        // expandedModelPicker-State). Aliase siehe oben.

        modelPrefs.forEach(pref => {
          const labelText = byId(pref.textId);
          const select = byId(pref.selectId);
          if (!labelText || !select) return;

          labelText.classList.add("model-name-trigger");
          labelText.setAttribute("role", "button");
          labelText.setAttribute("tabindex", "0");
          labelText.setAttribute("aria-haspopup", "listbox");
          labelText.setAttribute("aria-controls", pref.selectId);
          labelText.title = `Choose model: ${labelText.textContent}`;

          labelText.addEventListener("click", function (event) {
            event.stopPropagation();
            openModelPicker(select);
          });

          labelText.addEventListener("keydown", function (event) {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              openModelPicker(select);
            }
          });

          select.addEventListener("change", function () {
            collapseExpandedModelPicker(select);
          });

          select.addEventListener("keydown", function (event) {
            if (event.key === "Escape") {
              collapseExpandedModelPicker(select);
              labelText.focus({ preventScroll: true });
            }
          });

          initCustomModelPicker(select, { externalTrigger: labelText });
        });

        initCustomModelPicker(byId("consensusModelDropdown"), { presets: true });



        // Query-Send (window.sendQuestion, Cancel, Query-Run-State und die
        // Query-Helfer isDemoQuery/getActiveMode) ist nach
        // static/js/query-send.js ausgelagert. Der Enter-Listener oben fragt
        // window.isQueryRequestRunning() statt das private Flag zu lesen.

        // Modelle (Checkboxen) ein-/ausschalten
        window.toggleModel = function (responseId, isChecked) {
          setModelSelectionState(responseId, isChecked, { persist: true, syncCheckbox: true });
        };
        (window.App.modelPrefs || []).forEach(pref => {
          byId(pref.checkId)?.addEventListener("change", function () {
            toggleModel(pref.responseId, this.checked);
          });
        });

        // Modell-Dropdowns aktualisieren die angezeigten Namen und Tooltips
        function syncVisibleModelName(select, textId) {
          const el = byId(textId);
          if (!el || !select) return;
          const label = getModelOptionLabel(select.options[select.selectedIndex]) || select.value;
          el.textContent = label;
          el.title = `Choose model: ${label}`;
        }

        (window.App.modelPrefs || []).forEach(pref => {
          byId(pref.selectId)?.addEventListener("change", function () {
            syncVisibleModelName(this, pref.textId);
          });
        });

        // collapse model dropdown after selection to avoid lingering focus
        document.querySelectorAll('.model-picker').forEach(function (sel) {
          sel.addEventListener('change', function () {
            this.blur();
          });
        });

        // Erneut API Keys in Felder schreiben (falls benötigt)
        ["openrouterKey"].forEach(function (key) {
          const stored = readStored(key);
          if (stored) {
            byId(key).value = stored;
          }
        });

        // Globale Variable, um die letzte verarbeitete Frage zu speichern;
        // query-send.js (window.sendQuestion) und run-view.js schreiben sie.
        window.App.state.set("lastQuestion", "", "run");

        // Inline-Status statt Browser-alert() fuer den API-Key-Test.
        function setApiKeysStatus(message, tone) {
          const el = byId("apiKeysStatus");
          if (!el) return;
          if (!message) {
            el.hidden = true;
            el.textContent = "";
            el.classList.remove("is-error", "is-success");
            return;
          }
          el.hidden = false;
          el.textContent = message;
          el.classList.toggle("is-error", tone === "error");
          el.classList.toggle("is-success", tone === "success");
        }

        // The verdict beside the key's label: a check in the
        // agreement colour for a valid key, a cross in the dispute colour for
        // one OpenRouter refused, nothing while unknown. Never a star.
        function showKeyVerdict(valid) {
          const feedback = byId("openrouterFeedback");
          if (!feedback) return;
          feedback.classList.toggle("is-valid", valid === true);
          feedback.classList.toggle("is-invalid", valid === false);
          if (valid === null || valid === undefined) {
            feedback.replaceChildren();
            feedback.removeAttribute("role");
            feedback.removeAttribute("aria-label");
            return;
          }
          const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
          svg.setAttribute("viewBox", "0 0 16 16");
          svg.setAttribute("aria-hidden", "true");
          const path = document.createElementNS(svg.namespaceURI, "path");
          path.setAttribute("d", valid ? "M3.5 8.5l3 3 6-7" : "M4.5 4.5l7 7M11.5 4.5l-7 7");
          svg.append(path);
          feedback.replaceChildren(svg);
          feedback.setAttribute("role", "img");
          feedback.setAttribute("aria-label", valid ? "Key verified" : "Key not accepted");
        }

        // Testet die API Keys und aktualisiert das Feedback
        window.testAllKeys = async function () {
          trackAppEvent("app_api_keys_test_started");
          setApiKeysStatus("");
          const currentUser = window.auth?.currentUser;
          if (!currentUser || !currentUser.emailVerified) {
            setApiKeysStatus("Log in with a confirmed account to save or test your own API key.", "error");
            trackAppEvent("app_api_keys_test_result", { status: "auth_required" });
            return;
          }

          const openrouterKey = byId("openrouterKey").value;
          if (!openrouterKey.trim()) {
            setApiKeysStatus("Enter an OpenRouter API key to test it.", "error");
            trackAppEvent("app_api_keys_test_result", { status: "no_keys" });
            return;
          }

          let idToken = "";
          try {
            idToken = await currentUser.getIdToken();
          } catch (error) {
            setApiKeysStatus("Your session couldn’t be verified. Log in again.", "error");
            trackAppEvent("app_api_keys_test_result", { status: "auth_error" });
            return;
          }

          writeStored("openrouterKey", openrouterKey);
          if (typeof window.updateQuestionInputAccess === "function") {
            window.updateQuestionInputAccess();
          }
          const spinner = byId("apiSpinner");
          spinner.style.display = "inline-block";
          try {
            const response = await fetch("/check_keys", {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "Authorization": "Bearer " + idToken
              },
              body: JSON.stringify({
                id_token: idToken,
                openrouter_key: openrouterKey
              })
            });
            const data = await window.App.readJson(response);
            if (!response.ok) throw window.App.httpError(response, data);
            if (!data || !data.results) throw Object.assign(new Error(""), { unreadable: true });
            const valid = data.results["OpenRouter"] === "valid";
            showKeyVerdict(valid);
            trackAppEvent("app_api_keys_test_result", { status: "success", valid_count: valid ? 1 : 0 });
            setApiKeysStatus(
              valid ? "Key saved and verified." : "Key saved, but OpenRouter didn’t accept it. Check the key and try again.",
              valid ? "success" : "error"
            );
          } catch (error) {
            console.error("Error while testing API keys:", error);
            trackAppEvent("app_api_keys_test_result", { status: "error" });
            showKeyVerdict(null);
            setApiKeysStatus("The key couldn’t be tested. " + window.App.userError(error, { fallback: "Try again." }), "error");
          } finally {
            spinner.style.display = "none";
          }
        };

        window.clearResponseBoxes = function (options = {}) {
          window.App.answerReader?.reset?.();
          if (!options.silent) trackAppEvent("app_responses_cleared");
          if (options.keepRunSelection !== true) {
            window.App.runRegistry?.clearVisible?.();
          }
          document.body.classList.remove("direct-comparison-active");
          // Hiding the panel leaves both the rendered answer and its source in the page.
          const answer = byId("agentAnswerBody");
          if (answer) {
            answer.replaceChildren();
            delete answer.dataset.markdown;
            window.App.taskChecks?.scope(answer);
          }
          const boxIds = (window.App.modelPrefs || []).map(pref => pref.responseId);

          // Eine gespeicherte Consensus-Antwort samt Verlauf verlaesst den Schirm.
          window.hideConsensusOutput?.();
          window.App.consensusFooter?.clear?.();
          window.App.followup?.reset?.();
          window.App.followup?.clearHistory?.();
          window.App.bookmarkSession?.reset?.();

          boxIds.forEach(id => {
            const box = byId(id);
            if (box) {
              delete box.dataset.consensusAnswer;
              delete box.dataset.consensusSources;
              const contentEl = box.querySelector(".collapsible-content");
              if (contentEl) {
                contentEl.innerHTML = "";
              }
            }
          });

          const consensusBox = byId("consensusResponse");
          if (consensusBox) {
            const mainElement = window.App.consensusBodyEl(consensusBox);
            if (mainElement) {
              mainElement.innerHTML = "";
            }

            const diffElement = consensusBox.querySelector(".consensus-differences p");
            if (diffElement) {
              diffElement.innerHTML = "";
            }
            if (window.resetCredibilityFrame) {
              window.resetCredibilityFrame(consensusBox.querySelector(".consensus-differences"));
            }
          }

          const inputBox = byId("questionInput");
          if (inputBox && !options.keepInput) {
            inputBox.value = "";
            inputBox.dispatchEvent(new Event("input", { bubbles: true }));
            window.syncDemoChipState?.();
          }
          window.App.setAppTitle();
          window.App.setThreadQuestion?.("");
          window.App.state.set("lastQuestion", "", "run");
          window.App.state.set("currentEvidenceSources", [], "evidence");
          window.App.state.set("consensusCitationMeta", null, "consensus");
          window.clearPreparedBookmarkShareResult?.();

          setAgentModeStatus("idle");
          window.App.syncSendButtonRunning?.();
        }

        let countdownUtcDay = null;
        let usageRefreshUtcDay = null;
        let usageRefreshTargetUtcDay = null;
        let usageRefreshInFlight = null;
        let usageRefreshRetryAt = 0;
        const usageRefreshRetryMs = Math.max(
          25,
          Number(window.USAGE_REFRESH_RETRY_MS) || 5000
        );

        function utcDayKey(date) {
          return `${date.getUTCFullYear()}-${date.getUTCMonth()}-${date.getUTCDate()}`;
        }

        function maybeRefreshUsageForUtcDay(currentUtcDay, nowMs) {
          if (usageRefreshTargetUtcDay !== currentUtcDay
              || usageRefreshUtcDay === currentUtcDay
              || usageRefreshInFlight
              || nowMs < usageRefreshRetryAt) return;
          usageRefreshRetryAt = nowMs + usageRefreshRetryMs;
          const attempt = Promise.resolve().then(() => window.refreshUsageData?.());
          usageRefreshInFlight = attempt;
          attempt.then(refreshed => {
            if (refreshed === true && usageRefreshTargetUtcDay === currentUtcDay) {
              usageRefreshUtcDay = currentUtcDay;
            }
          }).catch(() => {
            // Keep the target pending; the countdown tick retries with backoff.
          }).finally(() => {
            if (usageRefreshInFlight === attempt) usageRefreshInFlight = null;
          });
        }

        function updateCountdown() {
          const now = new Date();
          const currentUtcDay = utcDayKey(now);
          if (countdownUtcDay === null) {
            countdownUtcDay = currentUtcDay;
          } else if (currentUtcDay !== countdownUtcDay) {
            countdownUtcDay = currentUtcDay;
            usageRefreshTargetUtcDay = currentUtcDay;
            usageRefreshRetryAt = 0;
          }
          // Mark the day complete only after the authoritative request
          // succeeds. A transient false/rejection remains retryable, so a stale
          // zero cannot block this tab for the rest of the UTC day.
          maybeRefreshUsageForUtcDay(currentUtcDay, now.getTime());

          const resetTime = new Date(Date.UTC(
            now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1
          ));
          const diff = Math.max(0, resetTime - now);

          // Stunden und Minuten bis zum Reset. Der Zaehler ist unsichtbar
          // (#usageOptions) und weckt ueber den MutationObserver in
          // sidebar-quota.js das Kontingent-Panel, dessen "in 3 h 12 min"
          // er damit frisch haelt. Jede Sekunde neu geschrieben, zog er das
          // Panel auch beim Scrollen und Streamen jede Sekunde nach; einmal
          // pro Minute reicht dem Panel.
          const totalMinutes = Math.floor(diff / (1000 * 60));
          const formattedHours = Math.floor(totalMinutes / 60).toString().padStart(2, "0");
          const formattedMinutes = (totalMinutes % 60).toString().padStart(2, "0");
          const text = "Resets in: " + formattedHours + ":" + formattedMinutes;

          const countdown = byId('countdownDisplay');
          if (countdown && countdown.textContent !== window.App.t(text)) countdown.textContent = text;
        }

        // Countdown sofort starten und jede Sekunde aktualisieren - nur bei
        // sichtbarem Tab. Ein versteckter Tab tickt nicht; beim Zurueckkehren
        // rechnet der erste Tick sofort nach (auch einen UTC-Tageswechsel).
        let countdownTimer = null;
        function syncCountdownTimer() {
          if (document.hidden) {
            clearInterval(countdownTimer);
            countdownTimer = null;
            return;
          }
          updateCountdown();
          if (countdownTimer === null) countdownTimer = setInterval(updateCountdown, 1000);
        }
        document.addEventListener("visibilitychange", syncCountdownTimer);
        syncCountdownTimer();

        // Demo-Chip automatisch beim ersten echten Besuch (wenn noch nie benutzt)
        if (!readStored("marketingPopupShown") || !readStored("demoChipDismissed")) {
          createStartDemoChip();
        }

        // Consensus-Actions (Copy/Citation/Share controls) sind nach
        // static/js/consensus-actions.js ausgelagert.

        // Share-Dialog (oeffentliche Links) ist nach static/js/share-dialog.js
        // ausgelagert. Export: window.openShareDialog.

        // Initialer Aufruf: Alles sperren (Standard)
        updatePremiumModelsState(false);

        window.App.state.set("userTier", "free", "userTier");
        window.App.state.set("isUserPro", false, "userTier");
        window.App.state.set("isUserPlus", false, "userTier");

        // The one tooltip of the app (tooltip.js): title and data-tooltip, for
        // the pointer, the keyboard and a tap on a mark.
        window.App.tooltip?.init?.();

        }

        if (document.readyState === "loading") {
          document.addEventListener("DOMContentLoaded", initApp);
        } else {
          initApp();
        }
      })();
