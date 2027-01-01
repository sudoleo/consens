// The mobile header owns the same action nodes as the desktop footer. Keeping
// the nodes preserves their handlers and the Cite menu's anchor.
// Load after consensus-actions.js has created the controls.
(function () {
  const header = document.getElementById('mobileConversationActions');
  const sidebarViews = document.getElementById('mobileSidebarViews');
  const desktopViews = document.getElementById('desktopSidebarViews');
  const sidebar = sidebarViews?.closest('.sidebar');
  const actions = document.getElementById('consensusFooterActions');
  const views = document.getElementById('viewSwitch');
  if (!header || !sidebarViews || !actions || !views) return;

  const media = window.matchMedia('(max-width: 1099px)');
  const footer = document.getElementById('runProvenance');
  const output = document.getElementById('consensusOutput');
  const watch = document.getElementById('watchDashboard');
  const pages = [watch, ...['tasksPage', 'usagePage', 'chatsPage', 'projectsPage', 'projectPage'].map(id => document.getElementById(id))].filter(Boolean);
  const drawerFoot = document.querySelector('.sidebar-footer-row');
  const historyHeader = document.getElementById('nativeHistoryHeader');
  const newChat = document.getElementById('newRunButton');
  const listRows = [document.querySelector('.sidebar-tasks'), ...['sidebarProjects', 'sidebarPins'].map(id => document.getElementById(id))].filter(Boolean);
  const listPort = sidebar?.querySelector('.sidebar-content');
  const homes = new Map();
  [actions, views, sidebarViews, newChat, ...listRows].filter(Boolean).forEach(node => {
    const marker = document.createComment(`desktop:${node.id || node.className}`);
    node.before(marker);
    homes.set(node, marker);
  });

  function place(node, parent) {
    if (node.parentElement === parent) return false;
    if (parent === homes.get(node).parentElement) homes.get(node).after(node);
    else parent.append(node);
    return true;
  }

  let actionToggle;
  function sync() {
    placeDrawerActions();
    const mobile = media.matches;
    const focused = document.activeElement;
    const focusedView = views.contains(focused);
    const focusedAction = actions.contains(focused);
    // Only show controls for the visible, finished answer. The footer remains
    // the source of readiness while the buttons are temporarily outside it.
    const hide = mobile && (document.body.classList.contains('is-hero')
      || !footer || footer.hidden || !output || output.hidden
      || output.classList.contains('is-hidden') || pages.some(page => !page.hidden)
      || !document.getElementById('consensusAnswerBody')?.textContent.trim());
    if (actions.hidden !== hide) actions.hidden = hide;
    const movedActions = place(actions, mobile ? header : homes.get(actions).parentElement);
    // In the island the toggle draws three dots and its menu also shares;
    // in the footer it is the "Cite" button beside its own Share.
    const toggle = actions.querySelector('.consensus-actions-toggle');
    if (toggle && (movedActions || actionToggle !== toggle)) {
      actionToggle = toggle;
      const label = mobile ? 'Share, copy and cite' : 'Citation and copy options';
      toggle.setAttribute('aria-label', label);
      toggle.title = label;
    }
    const desktopTarget = sidebar && !sidebar.classList.contains('collapsed') ? desktopViews : null;
    const movedViews = place(views, mobile ? sidebarViews : desktopTarget || homes.get(views).parentElement);
    if (movedViews && focusedView && mobile) document.getElementById('toggleSidebarButton')?.focus({preventScroll:true});
    else if ((movedActions && focusedAction && !actions.hidden) || (movedViews && focusedView)) focused.focus({preventScroll:true});
  }
  // Only a switch of scroll container can change the edge without a
  // scroll. Reading scrollY on every body class change forces layout
  // while the composer or sidebar is moving.
  let edgeFrame = 0;
  if (watch) new MutationObserver(() => {
    if (!edgeFrame) edgeFrame = requestAnimationFrame(() => { edgeFrame = 0; syncEdge(); });
  }).observe(watch, { attributes: true, attributeFilter: ['hidden'] });

  document.getElementById('mobileNewRunButton')?.addEventListener('click', () => {
    document.getElementById('newRunButton')?.click();
  });
  views.addEventListener('click', event => {
    if (media.matches && event.target.closest('.view-switch-btn')
      && document.querySelector('.sidebar.active')) document.getElementById('sidebarToggleInner')?.click();
  });
  // The bar's edge shows only once the page (or the Watch page, which
  // scrolls on its own) has moved beneath it.
  const bar = header.closest('.app-mobile-header');
  // It fades in under a finger, over the first lines. A chat that opens at
  // its newest question is far down in one step, and a fade would show the
  // answers above between the buttons.
  const STEP = 120;
  let edgeAt = 0;
  function syncEdge() {
    const at = Math.max(window.scrollY, watch && !watch.hidden ? watch.scrollTop : 0);
    bar?.classList.toggle('is-edge-set', Math.abs(at - edgeAt) > STEP);
    bar?.classList.toggle('is-scrolled', at > 0);
    edgeAt = at;
  }
  window.addEventListener('scroll', syncEdge, {passive:true});
  watch?.addEventListener('scroll', syncEdge, {passive:true});
  syncEdge();

  // On a phone a chat's title stands in the middle of the bar: the name its
  // row in the list carries, else the question the page is titled by
  // (#appHeading, App.setAppTitle). The start screen and the Watches page
  // have none. A tap goes back to the chat's start.
  const phone = window.matchMedia('(max-width: 640px)');
  // Keep the search and list together. Moving the original buttons also
  // keeps tab order, the Watches badge and the chat reset handler intact.
  function placeDrawerActions() {
    // The first rows of the phone's list, and they scroll with it: standing
    // still under the header they look stuck there.
    if (listPort) {
      if (!phone.matches) listRows.forEach(row => place(row, homes.get(row).parentElement));
      else if (listRows.some((row, index) => listPort.children[index] !== row)) listPort.prepend(...listRows);
    }
    if (!drawerFoot || !newChat) return;
    if (phone.matches && historyHeader && document.documentElement.classList.contains('native-tabs-ready')) {
      place(newChat, historyHeader);
      place(sidebarViews, drawerFoot);
    } else if (phone.matches && document.body.classList.contains('is-guest')) {
      // The guest list starts with New chat. Keep VoiceOver traversal in
      // the same order, including after an in-place sign-out.
      if (drawerFoot.firstElementChild !== newChat) drawerFoot.prepend(newChat, sidebarViews);
    } else if (phone.matches) {
      if (drawerFoot.lastElementChild !== newChat) drawerFoot.append(sidebarViews, newChat);
    } else {
      for (const node of [sidebarViews, newChat]) place(node, homes.get(node).parentElement);
    }
  }
  phone.addEventListener('change', placeDrawerActions);
  if (document.documentElement.classList.contains('native-tabs')) {
    new MutationObserver(placeDrawerActions).observe(document.documentElement, { attributes:true, attributeFilter:['class'] });
  }
  const title = document.getElementById('mobileChatTitle');
  const titleText = title?.querySelector('.app-mobile-title-text');
  const heading = document.getElementById('appHeading');
  const list = document.getElementById('bookmarksContainer');
  // App.setAppTitle's title without a chat (app-core.js).
  const UNTITLED = 'consens.io';
  const clean = text => String(text || '').replace(/\s+/g, ' ').trim();
  function chatTitle() {
    const page = document.body.classList;
    if (!phone.matches || page.contains('is-hero') || page.contains('is-watch-view')) return '';
    const named = clean(list?.querySelector('.bookmark.is-active > p')?.textContent);
    if (named) return named;
    const question = clean(heading?.textContent);
    return question === UNTITLED ? '' : question;
  }
  let titleFrame = 0;
  function syncTitle() {
    titleFrame = 0;
    if (!title || !titleText) return;
    const text = chatTitle();
    // Leaving, the words stay until the title has faded.
    if (text && titleText.textContent !== text) titleText.textContent = text;
    title.classList.toggle('is-shown', Boolean(text));
    // The place of a chat stands below its name then, also while it can still be chosen (connect-access.css).
    bar?.classList.toggle('has-title', Boolean(text));
    bar?.classList.toggle('has-chat-tools', Boolean(text) && bar.querySelectorAll('.temporary-chat-button:not([hidden])').length > 1);
    const index = text ? 0 : -1;
    if (title.tabIndex !== index) title.tabIndex = index;
    if (title.getAttribute('aria-hidden') !== String(!text)) title.setAttribute('aria-hidden', String(!text));
  }
  function scheduleTitle() {
    if (!phone.matches && !title.classList.contains('is-shown')) return;
    if (!titleFrame) titleFrame = requestAnimationFrame(syncTitle);
  }
  // The app's header is told in a frame of its own, which may come before the
  // one above: it would show the name of the chat before.
  window.App.settleChatTitle = () => {
    if (!titleFrame) return;
    cancelAnimationFrame(titleFrame);
    syncTitle();
  };
  title?.addEventListener('click', () => {
    window.scrollTo({ top: 0, behavior: window.App?.scrollBehavior?.() || 'smooth' });
  });
  if (title) {
    phone.addEventListener('change', scheduleTitle);
    new MutationObserver(scheduleTitle).observe(document.body, {attributes:true, attributeFilter:['class']});
    if (heading) new MutationObserver(scheduleTitle).observe(heading, {childList:true, characterData:true, subtree:true});
    if (bar) new MutationObserver(scheduleTitle).observe(bar, {attributes:true, attributeFilter:['hidden'], childList:true, subtree:true});
    // The open chat's row: marked (is-active), renamed, or drawn anew.
    if (list) new MutationObserver(scheduleTitle).observe(list, {childList:true, characterData:true, subtree:true, attributes:true, attributeFilter:['class']});
    syncTitle();
  }

  media.addEventListener('change', sync);
  const observer = new MutationObserver(sync);
  observer.observe(document.body, {attributes:true, attributeFilter:['class']});
  if (sidebar) observer.observe(sidebar, {attributes:true, attributeFilter:['class']});
  if (footer) observer.observe(footer, {attributes:true, attributeFilter:['hidden']});
  if (output) observer.observe(output, {attributes:true, attributeFilter:['hidden','class']});
  for (const page of pages) observer.observe(page, {attributes:true, attributeFilter:['hidden']});
  sync();
})();
