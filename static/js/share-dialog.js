// =====================================================================
// share-dialog.js
// Oeffentliche Share-Links: Bestaetigen, Erfolg, Liste/Revoke. In eigene
// IIFE gekapselt.
// Export: window.App.sharedModal {open, answer, request, close}. Kommt erst, wenn
// jemand teilt (later.js); die Wege dorthin stehen in answer-share.js.
// Abhaengigkeiten: window.auth (firebase), window.lastShareResultId,
// window.App.showPopup, window.App.trackAppEvent.
// =====================================================================

(function () {
  let sharedModalEpoch = 0;
  let sharedModalMode = null;
  const activeShareControllers = new Set();

  function invalidateSharedModalRequests() {
    sharedModalEpoch += 1;
    activeShareControllers.forEach(controller => controller.abort());
    activeShareControllers.clear();
    return sharedModalEpoch;
  }

  function beginShareView() {
    sharedModalMode = "share";
    return invalidateSharedModalRequests();
  }

  function shareViewIsCurrent(epoch) {
    const { modal } = shareDialogEls();
    return epoch === sharedModalEpoch
      && sharedModalMode === "share"
      && dialogIsOpen(modal);
  }

  // #shareModal is a native <dialog> opened through App.modalDialog: focus
  // goes in and back, Tab stays inside, Escape closes this layer only (the
  // Watches page beneath keeps what is typed there), and it
  // fades in and out like every dialog (overlays.css).
  function dialogIsOpen(modal) {
    return Boolean(modal?.open || modal?.hasAttribute?.("open"));
  }

  function settleSharedModalClose() {
    invalidateSharedModalRequests();
    sharedModalMode = null;
    closeLinkMenu();
  }

  const onPhone = () => Boolean(window.App?.popover?.phone?.());

  function bindSharedModal(modal) {
    if (!modal || modal.dataset.sharedModalBound === "true") return;
    modal.dataset.sharedModalBound = "true";
    window.App?.modalDialog?.bind(modal, { onClose: settleSharedModalClose });
  }

  function staleShareRequest() {
    const error = new Error("This view is no longer active.");
    error.stale = true;
    return error;
  }

  function currentAuthSnapshot() {
    const user = window.auth?.currentUser;
    if (!user) throw new Error("Not logged in");
    return {
      user,
      uid: user.uid,
      generation: window.__consensioAuthState?.generation
    };
  }

  function authSnapshotIsCurrent(snapshot) {
    const current = window.auth?.currentUser;
    const currentGeneration = window.__consensioAuthState?.generation;
    return current === snapshot.user
      && current?.uid === snapshot.uid
      && (snapshot.generation == null || currentGeneration === snapshot.generation);
  }

  function shareDialogEls() {
    return {
      modal: document.getElementById("shareModal"),
      body: document.getElementById("shareModalBody"),
      title: document.getElementById("shareModalTitle")
    };
  }

  function setSharedModalOpen(isOpen, mode) {
    const { modal, body, title } = shareDialogEls();
    if (!modal) return;
    bindSharedModal(modal);
    if (isOpen) {
      // Every explicit open is a new user intent, including a second Share
      // open while the dialog is already visible.
      invalidateSharedModalRequests();
      sharedModalMode = mode || null;
      if (!dialogIsOpen(modal)) {
        if (window.App?.modalDialog) window.App.modalDialog.open(modal, { focus: onPhone() ? title : null });
        else modal.setAttribute("open", "");
      }
      requestAnimationFrame(() => {
        if (body) body.scrollTop = 0;
      });
      return;
    }
    if (dialogIsOpen(modal)) {
      if (window.App?.modalDialog) window.App.modalDialog.close(modal);
      else modal.removeAttribute("open");
    }
    // close() settled it already (onClose); a dialog that was not open, or
    // an engine without the helper, still ends every request of the view.
    settleSharedModalClose();
  }

  function closeShareDialog() {
    setSharedModalOpen(false);
  }

  // `options.prepare(viewEpoch)` names the answer to share when it is not the
  // one Share targets by default (lastShareResultId or the opened chat
  // entry): a Promise of its pending result ID that rejects with the reason
  // it can't be shared. `options.title`: its question, the title of the
  // link in the system share sheet (else the question on screen).
  // `options.preview()`: for an answer consens has no copy of
  // (plan-share.js) what goes out, shown in place of the general words.
  // Such an answer is prepared with the click and not before it.
  function openShareDialog(view, options = {}) {
    const { modal } = shareDialogEls();
    if (!modal) return;
    if (!window.auth?.currentUser) {
      window.App.askToLogIn("Log in to share this answer.", { source: "share", trigger: options.trigger });
      return;
    }
    // A saved Agent chat opened from the sidebar has the same answer and
    // privacy preview as its pill. A Consensus bookmark has no such turn.
    const context = window.currentBookmarkShareResultContext;
    if (view !== "list" && !options.prepare && context?.turnId) {
      const pill = document.getElementById("agentAnswerBody")?._sharePill;
      if (pill?._turnId === context.turnId && pill._chatId === context.chatId) return pill.click();
    }
    // On a phone the list is a page of its own, Share a sheet (modal-dialog.js).
    if (!dialogIsOpen(modal)) modal.dataset.presentation = view === "list" ? "page" : "sheet";
    setSharedModalOpen(true, "share");
    if (view === "list") {
      renderShareListView();
    } else {
      renderShareConfirmView(options.prepare, options.title, options.preview, options.pictures);
    }
  }

  async function shareApiRequest(method, path, body, viewEpoch) {
    const authSnapshot = currentAuthSnapshot();
    const controller = new AbortController();
    activeShareControllers.add(controller);
    try {
      const idToken = await authSnapshot.user.getIdToken();
      if (!authSnapshotIsCurrent(authSnapshot) || !shareViewIsCurrent(viewEpoch)) {
        throw staleShareRequest();
      }
      const response = await fetch(path, {
        method,
        headers: {
          "Content-Type": "application/json",
          "Authorization": "Bearer " + idToken
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: controller.signal
      });
      if (!authSnapshotIsCurrent(authSnapshot) || !shareViewIsCurrent(viewEpoch)) {
        throw staleShareRequest();
      }
      const data = await window.App.readJson(response).catch(() => ({}));
      if (!authSnapshotIsCurrent(authSnapshot) || !shareViewIsCurrent(viewEpoch)) {
        throw staleShareRequest();
      }
      if (!response.ok) throw window.App.httpError(response, data);
      return data;
    } catch (error) {
      if (error?.name === "AbortError") throw staleShareRequest();
      throw error;
    } finally {
      activeShareControllers.delete(controller);
    }
  }

  // `button`: the Copy that was pressed says "Copied" itself for a moment
  // (and the phone answers with a tap) instead of a notice elsewhere.
  function copyShareUrl(url, button = null) {
    const done = () => {
      if (!button?.isConnected) {
        window.App.showPopup("Link copied to clipboard.");
        return;
      }
      window.App.haptic?.("success");
      const label = button.dataset.label || button.textContent;
      button.dataset.label = label;
      button.textContent = "Copied";
      clearTimeout(button._copiedTimer);
      button._copiedTimer = setTimeout(() => { button.textContent = label; }, 1800);
    };
    if (!navigator.clipboard) {
      const ta = document.createElement("textarea");
      ta.value = url;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
      done();
      return;
    }
    navigator.clipboard.writeText(url).then(done).catch(() => {
      window.App.toast?.({ message: "Copy to clipboard failed.", tone: "error" });
    });
  }

  // A refusal that another try can change: the network, a busy or failing
  // server. A 4xx names a reason that stays (an unfinished answer, a chat
  // with Google data), so the dialog offers no button that cannot work.
  function retryable(error) {
    if (error?.retryable === false) return false;
    // The day's shares are used up (429 like a throttle): tomorrow, not now.
    if (error?.code === "quota_exceeded") return false;
    // The person can deselect a picture before trying again.
    if (error?.code === "invalid_pictures") return true;
    const status = Number(error?.status) || 0;
    return !status || status === 408 || status === 429 || status >= 500;
  }

  // The question of the answer being shared: the title of the link in the
  // system share sheet and, on a phone, the sheet's preview line.
  function sharedQuestion(linkTitle) {
    return String(linkTitle || document.getElementById("threadAskText")?.dataset.question || "").trim();
  }

  // On a phone the sheet opens with what it shares (components-modals.css
  // shows it there only).
  function previewLine(text) {
    if (!text) return null;
    const line = document.createElement("p");
    line.className = "share-preview";
    line.setAttribute("data-i18n-skip", "");
    line.textContent = text;
    return line;
  }

  function renderShareConfirmView(prepare, linkTitle, own, pictures) {
    const owner = currentAuthSnapshot();
    const viewEpoch = beginShareView();
    const { body, title } = shareDialogEls();
    if (!body) return;
    title.textContent = "Share this answer publicly";
    const words = own ? "" : `
      <p>This creates a <strong>public, read-only page</strong> with the question,
      the answer, what the reviewers noted and its sources.</p>
      <ul class="share-modal-notes">
        <li>Anyone with the link can view it, without an account.</li>
        <li>The page contains no account data and is not linked to you publicly.</li>
        <li>It is a snapshot: later answers will not change it.</li>
        <li>You can revoke the link at any time under "Shared links".</li>
      </ul>`;
    body.innerHTML = `${words}
      <div class="share-modal-actions">
        <p id="shareDialogError" class="share-modal-error" role="alert" hidden></p>
        <button type="button" id="shareConfirmBtn" class="share-primary-btn">Create public link</button>
        <button type="button" id="shareCancelBtn" class="share-secondary-btn">Cancel</button>
        <button type="button" id="shareListLink" class="share-link-btn">Shared links</button>
      </div>
    `;
    const preview = own ? own() : previewLine(sharedQuestion(linkTitle));
    if (preview) body.prepend(preview);
    document.getElementById("shareCancelBtn").addEventListener("click", closeShareDialog);
    document.getElementById("shareListLink").addEventListener("click", showShareList);
    const confirmBtn = document.getElementById("shareConfirmBtn");
    const errorLine = document.getElementById("shareDialogError");
    // The server's own sentence, in the dialog it belongs to (never a toast
    // that is gone before it is read, never "unavailable" on a dead button).
    function showError(error, fallback) {
      const message = error ? window.App.userError(error, { fallback }) : "";
      errorLine.textContent = message;
      errorLine.hidden = !message;
      confirmBtn.hidden = Boolean(message) && !retryable(error);
      confirmBtn.disabled = false;
      confirmBtn.textContent = message ? "Try again" : "Create public link";
    }
    // The pending result this dialog publishes: the named answer, the run on
    // screen, or the opened chat entry (prepared on the server, firebase.js).
    let pendingId = prepare ? "" : window.lastShareResultId || "";
    async function resolveResultId() {
      if (pendingId) return pendingId;
      if (prepare) {
        pendingId = await prepare(viewEpoch);
        return pendingId;
      }
      const resultId = await window.resolveCurrentShareResultId?.();
      if (resultId) return (pendingId = resultId);
      // The refusal itself (its status says whether a retry can help), else
      // its sentence (firebase.js requestBookmarkShareResult).
      const error = window.currentBookmarkShareResultContext?.error;
      throw error || new Error(window.currentBookmarkShareResultError
        || "This chat couldn’t be prepared for sharing. Try again.");
    }
    async function prepareLink() {
      confirmBtn.disabled = true;
      confirmBtn.textContent = "Preparing link…";
      try {
        await resolveResultId();
        if (!confirmBtn.isConnected || !shareViewIsCurrent(viewEpoch)) return;
        showError(null);
      } catch (error) {
        if (error?.stale || !confirmBtn.isConnected || !shareViewIsCurrent(viewEpoch)) return;
        showError(error, "This answer couldn’t be prepared for sharing. Try again.");
      }
    }
    if (own) {
      confirmBtn.disabled = false;
    } else if (prepare || (!pendingId && window.currentBookmarkShareResultContext)) {
      prepareLink();
    } else if (!pendingId) {
      confirmBtn.disabled = true;
      // Nothing on screen to publish (the browser runs no Consensus; a saved
      // answer prepares itself above).
      confirmBtn.textContent = "Nothing to share yet";
    }
    const current = () => authSnapshotIsCurrent(owner) && shareViewIsCurrent(viewEpoch);
    let picker;
    if (pictures && window.App.sharePictures) {
      const controller = new AbortController();
      activeShareControllers.add(controller);
      const { answerBody } = pictures;
      const turnId = answerBody?._sharePill?._turnId;
      picker = window.App.sharePictures({ ...pictures, signal: controller.signal, before: confirmBtn.parentNode, confirm: confirmBtn,
        current: () => current() && answerBody?._sharePill?._turnId === turnId });
    }
    // A prepared answer lives a day on the server (PENDING_TTL_HOURS): an
    // older one in a tab left open answers 404 and is prepared again once,
    // keeping its link (share_snapshots.py).
    function renewable() {
      if (prepare) return Boolean(prepare.forget?.());
      return Boolean(window.forgetPreparedShareResult?.());
    }
    async function publish(renew, selected) {
      if (!current()) throw staleShareRequest();
      try {
        return await shareApiRequest("POST", "/api/share", { result_id: pendingId, ...(selected.length ? { pictures: selected } : {}) }, viewEpoch);
      } catch (error) {
        if (!current() || !renew || Number(error?.status) !== 404 || !renewable()) throw error;
        pendingId = "";
        await resolveResultId();
        return publish(false, selected);
      }
    }
    confirmBtn.addEventListener("click", async function () {
      if (!current()) return;
      if (!pendingId && !own) {
        prepareLink();
        return;
      }
      this.disabled = true;
      this.textContent = "Creating link…";
      errorLine.hidden = true;
      try {
        if (picker) picker.field.disabled = true;
        const selected = picker ? await picker.selected() : [];
        if (!current()) return;
        await resolveResultId();
        const data = await publish(true, selected);
        if (!shareViewIsCurrent(viewEpoch)) return;
        window.App.trackAppEvent("app_share_created", { reused: data.created === false });
        renderShareSuccessView(data.url, linkTitle);
      } catch (err) {
        if (err?.stale || !current()) return;
        if (picker) picker.field.disabled = false;
        showError(err, "The link couldn’t be created. Try again.");
      }
    });
  }

  // The system's share sheet (WhatsApp, Mail, Notes on a phone), where the
  // browser has one for a link.
  function systemShareable(url) {
    if (typeof navigator.share !== "function") return false;
    try { return navigator.canShare ? navigator.canShare({ url }) : true; } catch (_) { return false; }
  }

  function renderShareSuccessView(url, linkTitle) {
    beginShareView();
    const { body, title } = shareDialogEls();
    if (!body) return;
    title.textContent = "Public link created";
    // With a share sheet it is the first way out, "Copy link" beside it;
    // the page and the lists are plain links under them. In the app it is
    // the iPhone's own sheet (native-bridge.js), asked by its capability.
    const native = Boolean(window.App.native?.can?.("share"));
    const system = native || systemShareable(url);
    const phone = Boolean(window.App.popover?.phone?.());
    body.innerHTML = system ? `
      <p class="share-public-at">Your answer is now public at:</p>
      <div class="share-url-row">
        <input type="text" id="shareUrlInput" readonly>
      </div>
      <div class="share-url-actions">
        <button type="button" id="shareSystemBtn" class="share-primary-btn">${phone ? "Share link" : "Share…"}</button>
        <button type="button" id="shareCopyUrlBtn" class="share-secondary-btn">Copy link</button>
      </div>
      <div class="share-modal-actions is-links">
        <a id="shareOpenLink" target="_blank" rel="noopener" class="share-link-btn">Open page</a>
        <button type="button" id="shareListLink" class="share-link-btn">Shared links</button>
      </div>
    ` : `
      <p>Your answer is now public at:</p>
      <div class="share-url-row">
        <input type="text" id="shareUrlInput" readonly>
        <button type="button" id="shareCopyUrlBtn" class="share-primary-btn">${phone ? "Copy link" : "Copy"}</button>
      </div>
      <div class="share-modal-actions">
        <a id="shareOpenLink" target="_blank" rel="noopener" class="share-secondary-btn">Open page</a>
        <button type="button" id="shareListLink" class="share-link-btn">Shared links</button>
      </div>
    `;
    const preview = previewLine(sharedQuestion(linkTitle));
    if (preview) body.prepend(preview);
    const input = document.getElementById("shareUrlInput");
    input.value = url;
    input.addEventListener("focus", () => input.select());
    document.getElementById("shareOpenLink").href = url;
    const copy = document.getElementById("shareCopyUrlBtn");
    copy.addEventListener("click", () => copyShareUrl(url, system || phone ? copy : null));
    if (system) {
      const question = sharedQuestion(linkTitle);
      document.getElementById("shareSystemBtn").addEventListener("click", async () => {
        if (native) {
          if (await window.App.share(question ? { title: question, url } : { url })) {
            window.App.trackAppEvent?.("app_share_sheet", {});
          }
          return;
        }
        try {
          await navigator.share(question ? { title: question, url } : { url });
          window.App.trackAppEvent?.("app_share_sheet", {});
        } catch (error) {
          // Closing the sheet is no failure; a refused one still leaves
          // the link on the clipboard.
          if (error?.name !== "AbortError") copyShareUrl(url);
        }
      });
    }
    document.getElementById("shareListLink").addEventListener("click", showShareList);
  }

  // On a phone the list is a page, not a next step of the Share sheet. The
  // dialog stays open between the two: its surface goes on from where the
  // sheet stands up to the top edge, under words that are the list's already.
  function showShareList() {
    const { modal, title } = shareDialogEls();
    const surface = modal?.querySelector(".share-modal-content");
    if (!onPhone() || !surface || modal.dataset.presentation === "page") {
      renderShareListView();
      return;
    }
    const { top } = surface.getBoundingClientRect();
    const corners = getComputedStyle(surface).borderRadius;
    modal.dataset.presentation = "page";
    openShareDialog("list");
    title.focus({ preventScroll: true });
    // Its own transition brings it up (overlays.css), so a tap on the cross
    // in the meantime turns it round where it is.
    surface.style.setProperty("transition", "none");
    surface.style.setProperty("translate", `0 ${top}px`);
    void surface.offsetHeight;
    surface.style.removeProperty("transition");
    surface.style.removeProperty("translate");
    const motion = window.App.motion;
    if (!motion || motion.reduced() || typeof surface.animate !== "function") return;
    const easing = motion.ease("out");
    surface.animate({ borderRadius: [corners, "0px"] }, { duration: motion.ms("sheet"), easing });
    for (const part of surface.children) part.animate({ opacity: [0, 1] }, { duration: motion.ms("state"), easing });
  }

  // ---- On a phone: a link's actions in a sheet ---------------------------
  // The archive's language (chat-archive.js): the row's "···", or a long
  // press on it, opens Copy link, Open page and Stop sharing as a sheet. Only
  // a phone draws the "···"; a larger screen keeps the row's buttons.
  const LINK_ICONS = {
    more: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false"><circle cx="5.5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="18.5" cy="12" r="1.6"/></svg>',
    copy: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><rect x="8.5" y="8.5" width="11" height="11" rx="2.2"/><path d="M15.5 8.5V6.7a2.2 2.2 0 0 0-2.2-2.2H6.7a2.2 2.2 0 0 0-2.2 2.2v6.6a2.2 2.2 0 0 0 2.2 2.2h1.8"/></svg>',
    open: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M13.5 4.5h6v6M19.5 4.5 11 13M17 14v3.8a1.7 1.7 0 0 1-1.7 1.7H6.2a1.7 1.7 0 0 1-1.7-1.7V8.7A1.7 1.7 0 0 1 6.2 7H10"/></svg>',
    stop: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M10 14.5 8.6 15.9a3.3 3.3 0 0 1-4.6-4.6L5.6 9.8M14 9.5l1.4-1.4a3.3 3.3 0 0 1 4.6 4.6l-1.6 1.5M4.5 4.5l15 15"/></svg>',
  };
  let linkMenu = null;

  function closeLinkMenu({ focus = false } = {}) {
    if (!linkMenu) return;
    const { menu, button, row } = linkMenu;
    linkMenu = null;
    button.setAttribute("aria-expanded", "false");
    row.classList.remove("has-menu");
    if (window.App.popover) {
      window.App.popover.leave(menu, () => {
        window.App.popover.unregister(menu);
        menu.remove();
      });
    } else menu.remove();
    if (focus && button.isConnected) button.focus({ preventScroll: true });
  }

  function linkMenuItem(tag, action, label, icon) {
    const item = document.createElement(tag);
    item.className = `bookmark-menu-item${action === "revoke" ? " is-destructive" : ""}`;
    item.setAttribute("role", "menuitem");
    item.tabIndex = -1;
    item.dataset.action = action;
    item.innerHTML = icon;
    const text = document.createElement("span");
    text.textContent = label;
    item.append(text);
    return item;
  }

  function toggleLinkMenu(row) {
    const link = row._link;
    if (!link) return;
    if (linkMenu?.row === row) { closeLinkMenu(); return; }
    closeLinkMenu();
    const { modal } = shareDialogEls();
    const menu = document.createElement("div");
    menu.className = "bookmark-menu share-list-menu";
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", link.more.getAttribute("aria-label") || window.App.t("Link options"));
    const copy = linkMenuItem("button", "copy", link.private ? "Copy private link" : "Copy link", LINK_ICONS.copy);
    copy.type = "button";
    // The page opens as every link does (the app's own way out), not
    // through window.open.
    const open = linkMenuItem("a", "open", "Open page", LINK_ICONS.open);
    open.href = link.url;
    open.target = "_blank";
    open.rel = "noopener";
    const stop = linkMenuItem("button", "revoke", "Stop sharing", LINK_ICONS.stop);
    stop.type = "button";
    menu.append(copy, open, stop);
    menu.addEventListener("click", event => {
      const item = event.target.closest(".bookmark-menu-item");
      if (!item) return;
      event.stopPropagation();
      closeLinkMenu();
      if (item.dataset.action === "copy") copyShareUrl(link.url);
      else if (item.dataset.action === "revoke") link.revoke({ phone: true });
    });
    window.App.popover?.register(menu, { close: options => closeLinkMenu(options) });
    window.App.popover?.opened(menu, { trigger: link.more });
    modal.append(menu);
    link.more.setAttribute("aria-expanded", "true");
    row.classList.add("has-menu");
    linkMenu = { menu, button: link.more, row };
    window.App.popover?.menuKeys?.(menu, {
      items: () => [...menu.querySelectorAll(".bookmark-menu-item")],
      close: options => closeLinkMenu(options),
      opener: link.more,
    });
    menu.tabIndex = -1;
    menu.focus({ preventScroll: true });
  }

  // A long press on a row opens its sheet, with a light tick; the click the
  // finger leaves when it lifts lands nowhere (it would open the page).
  function bindLinkLongPress(list) {
    let press = null;
    const end = () => { if (press) clearTimeout(press.timer); press = null; };
    list.addEventListener("pointerdown", event => {
      end();
      if (event.pointerType !== "touch" || !event.isPrimary || !onPhone()) return;
      const row = event.target.closest("li");
      if (!row?._link || row._link.more.disabled || event.target.closest(".share-list-actions")) return;
      const started = { id: event.pointerId, x: event.clientX, y: event.clientY, fired: false };
      started.timer = setTimeout(() => {
        started.fired = true;
        try { window.App.haptic?.("light"); } catch (_) { /* the bridge is optional */ }
        toggleLinkMenu(row);
      }, 450);
      press = started;
    });
    list.addEventListener("pointermove", event => {
      if (press && !press.fired && event.pointerId === press.id
        && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 8) end();
    });
    ["pointerup", "pointercancel"].forEach(type => list.addEventListener(type, event => {
      if (!press || event.pointerId !== press.id) return;
      if (press.fired && type === "pointerup") {
        const swallow = click => { click.preventDefault(); click.stopPropagation(); };
        window.addEventListener("click", swallow, { capture: true, once: true });
        setTimeout(() => window.removeEventListener("click", swallow, true), 400);
      }
      end();
    }));
    list.addEventListener("contextmenu", event => {
      if (onPhone() && event.target.closest("li")) event.preventDefault();
    });
  }

  function renderShareListView() {
    const viewEpoch = beginShareView();
    const { body, title } = shareDialogEls();
    if (!body) return;
    closeLinkMenu();
    title.textContent = "Shared links";
    const list = document.createElement("ul");
    list.className = "share-list";
    bindLinkLongPress(list);
    const note = document.createElement("p");
    note.setAttribute("role", "status");
    const more = document.createElement("button");
    more.type = "button";
    more.className = "share-secondary-btn share-list-load";
    more.hidden = true;
    body.replaceChildren(list, note, more);

    let cursor = "";
    let loading = false;
    const listed = new Set();
    function message(text, name = "") {
      note.className = name;
      note.hidden = !text;
      note.textContent = text;
    }
    function empty() {
      // The server paginates all shares, including those already revoked.
      if (!list.childElementCount && more.hidden && !loading) {
        message("You have no active shared links.", "share-list-empty");
      }
    }
    function removed(restore, neighbor) {
      empty();
      if (restore) (neighbor?.querySelector(".share-list-question") || (more.hidden ? title : more)).focus();
    }
    async function load() {
      if (loading || !shareViewIsCurrent(viewEpoch)) return;
      loading = true;
      more.setAttribute("aria-busy", "true");
      if (more.hidden) message("Loading…", "share-list-loading");
      else { more.textContent = "Loading…"; message(""); }
      try {
        const path = "/api/my/shares" + (cursor ? "?cursor=" + encodeURIComponent(cursor) : "");
        const data = await shareApiRequest("GET", path, undefined, viewEpoch);
        if (!shareViewIsCurrent(viewEpoch)) return;
        const next = data.has_more ? data.next_cursor : "";
        if (!Array.isArray(data.shares) || (data.has_more && (typeof next !== "string" || !next || next === cursor))) {
          throw new Error("Invalid share page");
        }
        const start = list.childElementCount;
        const shares = data.shares.filter(share => {
          if (share.status !== "active" || listed.has(share.share_id)) return false;
          listed.add(share.share_id);
          return true;
        });
        appendShares(list, shares, data.site_url, viewEpoch, removed);
        const focused = document.activeElement === more;
        cursor = next;
        message(!shares.length && cursor ? "No active links on this page. You can load older links." : "");
        more.hidden = !cursor;
        more.textContent = "Load more";
        if (focused && (shares.length || !cursor)) {
          (list.children[start]?.querySelector(".share-list-question") || title).focus();
        }
      } catch (err) {
        if (err?.stale || !shareViewIsCurrent(viewEpoch)) return;
        message("Your shared links couldn’t be loaded. " + window.App.userError(err, { fallback: "Try again." }));
        more.textContent = "Try again";
        more.hidden = false;
      } finally {
        loading = false;
        more.removeAttribute("aria-busy");
        empty();
      }
    }
    more.addEventListener("click", load);
    load();
  }

  function appendShares(list, shares, siteUrl, viewEpoch, removed) {
    shares.forEach(share => {
      const item = document.createElement("li");
      const url = (siteUrl || "") + share.path;
      const isPrivate = share.visibility === "private";

      const question = document.createElement("a");
      question.className = "share-list-question";
      // The question as asked; only the words around it are the page's.
      question.setAttribute("data-i18n-skip", "");
      const asked = share.question || window.App.t("(untitled)");
      const title = document.createElement("span");
      title.className = "share-list-title";
      title.textContent = isPrivate ? window.App.t("Private · {question}", { question: asked }) : asked;
      question.append(title);
      // The day it was shared, under the title on a phone (components-modals.css).
      const when = share.created_at ? window.App.format?.date?.(share.created_at) : "";
      if (when) {
        const line = document.createElement("span");
        line.className = "share-list-when";
        line.textContent = window.App.t("Shared {date}", { date: when });
        question.append(line);
      }
      question.href = url;
      question.target = "_blank";
      question.rel = "noopener";

      const actions = document.createElement("div");
      actions.className = "share-list-actions";

      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "share-secondary-btn";
      copyBtn.textContent = isPrivate ? "Copy private link" : "Copy link";
      copyBtn.addEventListener("click", () => copyShareUrl(url));

      const revokeBtn = document.createElement("button");
      revokeBtn.type = "button";
      revokeBtn.className = "share-danger-btn";
      revokeBtn.textContent = "Revoke";

      const more = document.createElement("button");
      more.type = "button";
      more.className = "share-list-more";
      more.setAttribute("aria-haspopup", "menu");
      more.setAttribute("aria-expanded", "false");
      more.setAttribute("aria-label", window.App.t("Link options: {title}", { title: asked }));
      more.setAttribute("data-i18n-skip", "");
      more.innerHTML = LINK_ICONS.more;
      more.addEventListener("click", () => toggleLinkMenu(item));

      let revokeError;
      // `phone`: asked from the row's sheet, in the sheet's words.
      const revoke = async ({ phone = false } = {}) => {
        const confirmed = await window.App.confirm(phone ? {
          title: isPrivate ? "Stop sharing this private page?" : "Stop sharing this link?",
          body: isPrivate ? "It will no longer be available to you." : "Visitors will no longer be able to open it.",
          confirmLabel: "Stop sharing",
          danger: true,
        } : {
          title: isPrivate ? "Revoke this private page?" : "Revoke this public link?",
          body: isPrivate
            ? "It will no longer be available to you."
            : "Visitors will no longer be able to open it.",
          confirmLabel: "Revoke",
          danger: true,
        });
        if (!confirmed || !shareViewIsCurrent(viewEpoch)) return;
        revokeError?.dismiss?.();
        revokeBtn.disabled = true;
        more.disabled = true;
        try {
          await shareApiRequest("DELETE", "/api/share/" + encodeURIComponent(share.share_id), undefined, viewEpoch);
          if (!shareViewIsCurrent(viewEpoch)) return;
          window.App.trackAppEvent("app_share_revoked", {});
          window.App.showPopup("Share link revoked.");
          const neighbor = item.nextElementSibling || item.previousElementSibling;
          const restore = item.contains(document.activeElement) || document.activeElement === document.body;
          item.remove();
          removed(restore, neighbor);
        } catch (err) {
          if (err?.stale) return;
          revokeBtn.disabled = false;
          more.disabled = false;
          revokeError = window.App.toast?.({ message: window.App.userError(err, { fallback: "The link couldn’t be revoked. Try again." }), tone: "error" });
        }
      };
      revokeBtn.addEventListener("click", () => revoke());
      item._link = { url, private: isPrivate, more, revoke };

      actions.appendChild(copyBtn);
      actions.appendChild(revokeBtn);
      actions.appendChild(more);
      item.appendChild(question);
      item.appendChild(actions);
      list.appendChild(item);
    });
  }

  // ------------------------------------------------------------------
  // Sharing an Agent answer. The server builds the
  // snapshot from the saved turn (POST /agent/chats/{chat}/turns/{turn}/
  // share-result) under an ID that stays the same for that answer, so a
  // second Share finds the first link. Every finished answer of a chat has
  // its pill, also one higher up in the history.
  // ------------------------------------------------------------------
  const TURN_ID = /^[0-9a-f]{32}$/;
  const preparedAnswers = new Map();

  function prepareAgentAnswer(chatId, turnId) {
    const key = () => `${window.auth?.currentUser?.uid || ""}:${chatId}:${turnId}`;
    const prepare = async viewEpoch => {
      if (!TURN_ID.test(chatId || "") || !TURN_ID.test(turnId || "")) {
        // Asking again names the same missing turn (Share from the chat list
        // while its run goes on): no Try again for it.
        throw Object.assign(new Error("This answer isn’t finished yet. Share it once it is."), { retryable: false });
      }
      if (preparedAnswers.has(key())) return preparedAnswers.get(key());
      const path = `/agent/chats/${encodeURIComponent(chatId)}/turns/${encodeURIComponent(turnId)}/share-result`;
      const data = await shareApiRequest("POST", path, undefined, viewEpoch);
      if (!data?.result_id) throw new Error("This answer couldn’t be prepared for sharing. Try again.");
      preparedAnswers.set(key(), data.result_id);
      return data.result_id;
    };
    // Its prepared ID expired on the server: the next call asks again.
    prepare.forget = () => preparedAnswers.delete(key());
    return prepare;
  }

  // `turn`: an answer from the user's own computer, shown before it goes out.
  function shareAgentAnswer({ chatId, turnId, trigger, question, turn, answerBody, user } = {}) {
    if (user && user !== window.auth?.currentUser) return;
    if (!answerBody && turnId) {
      const newest = document.getElementById("agentAnswerBody");
      const pill = newest?._sharePill;
      if (pill?._turnId === turnId && pill._chatId === chatId) return pill.click();
    }
    if (answerBody && answerBody._sharePill?._turnId !== turnId) return;
    if (turn) { window.App.planShare.open(turn, { trigger, chatId, answerBody }); return; }
    openShareDialog("confirm", { trigger, prepare: prepareAgentAnswer(chatId, turnId), title: question,
      pictures: answerBody && { answerBody, expected: answerBody._sharePill._madeCount } });
  }

  window.App.sharedModal = { open: openShareDialog, answer: shareAgentAnswer, request: shareApiRequest, close: closeShareDialog };

  (function initShareModal() {
    const modal = document.getElementById("shareModal");
    if (!modal) return;
    bindSharedModal(modal);
    const closeBtn = document.getElementById("closeShareModal");
    if (closeBtn) closeBtn.addEventListener("click", closeShareDialog);
  })();
})();
