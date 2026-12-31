// The sheet that starts a Watch (agent_watches.py, watch-composer.js): from
// the pill under an answer in that chat, its question already written, and
// from "New Watch" on the page Scheduled, whose empty page has the field
// itself (watch-dashboard.js compose). The Watch the Agent prepared itself
// has its card under the answer (agent-watch.js). The same sheet makes and
// changes a task of the user's own plan (plan-tasks.js): `item` is one to
// change, `proposal` one the AI of a chat prepared, `taken` one of the Claude or
// ChatGPT app to take over, `plan` begins with it, "claude" or "chatgpt" with that one.
// `at` opens one of its rows at once, such as "folder".
//
//   App.watchSheet.open({ chatId, task, trigger, source, onStarted, item, proposal, taken, plan, at })
(function () {
  'use strict';
  const App = window.App = window.App || {};
  let sheet = null;
  let current = null;

  function node(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function build(chatId, source, { item, proposal, taken }) {
    const own = item || proposal || taken;
    if (!own && !sheet?.own && sheet?.dialog.isConnected && sheet.chatId === chatId && sheet.source === source) return sheet;
    sheet?.composer.destroy();
    sheet?.dialog.remove();
    const dialog = node('dialog', 'modal watch-sheet');
    dialog.setAttribute('aria-labelledby', 'watchSheetTitle');
    const content = node('div', 'modal-content watch-sheet-content');
    const close = node('button', 'close close-button watch-sheet-close');
    close.type = 'button';
    close.setAttribute('aria-label', App.t('Close'));
    close.innerHTML = App.closeIcon ? App.closeIcon() : '';
    const title = node('h2', 'watch-sheet-title', 'New Watch');
    title.id = 'watchSheetTitle';
    title.tabIndex = -1;
    dialog.setAttribute('aria-describedby', 'watchSheetLead');
    const about = App.t(chatId ? 'I’ll let you know here if anything changes.' : 'You’ll only be notified when something changes.');
    const lead = node('p', 'watch-sheet-lead', about);
    lead.id = 'watchSheetLead';
    const schedule = own ? App.planTasks.scheduleOf(own.when) : undefined;
    const say = (element, words) => { if (element.textContent !== words) element.textContent = words; };
    const composer = App.watchComposer.create({ mode: 'sheet', chatId, source, schedule, item, proposal, taken,
      onHead(head) {
        say(title, head.title);
        say(lead, head.lead || about);
      },
      onStarted(watch) {
        const opened = current;
        closeSheet();
        opened?.onStarted?.(watch);
      } });
    content.append(close, title, lead, composer.element);
    dialog.append(content);
    document.body.append(dialog);
    // While it starts, the sheet stays: closed then, the Watch would start unseen.
    App.modalDialog?.bind(dialog, { onClose: () => { current = null; }, keepOpen: () => composer.isBusy() });
    dialog.addEventListener('cancel', event => { if (composer.isBusy()) event.preventDefault(); });
    close.addEventListener('click', () => { if (!composer.isBusy()) closeSheet(); });
    sheet = { dialog, composer, chatId, source, title, own };
    return sheet;
  }

  function closeSheet() {
    if (!sheet) return;
    if (App.modalDialog) App.modalDialog.close(sheet.dialog);
    else sheet.dialog.removeAttribute('open');
    current = null;
  }

  function open({ chatId = '', task = '', trigger = null, source = '', onStarted = null, item = null, proposal = null, taken = null, plan = false, at = '' } = {}) {
    if (!window.auth?.currentUser) {
      App.watchUi?.requireAccount?.({ question: task }, trigger);
      return;
    }
    const chat = String(chatId || '');
    build(chat, source || (chat ? 'agent_answer' : 'sheet'), { item, proposal, taken });
    current = { chatId: chat, source, onStarted };
    sheet.composer.reset();
    sheet.composer.setTask(task, { raw: Boolean(item || proposal || taken) });
    if (plan) sheet.composer.preferPlan(plan);
    // The slots and intervals as they are now (a Watch ended since the last time).
    sheet.composer.load();
    // A prefilled question is ready for review. Focusing it would bring up
    // the phone keyboard over the schedule before the reader wants to edit.
    const filled = Boolean(sheet.composer.task());
    const focus = filled ? sheet.title : sheet.dialog.querySelector('.wc-task');
    if (App.modalDialog) App.modalDialog.open(sheet.dialog, { focus, opener: trigger });
    else {
      sheet.dialog.setAttribute('open', '');
      focus.focus();
    }
    sheet.composer.resize();
    if (at) sheet.composer.openRow(at);
  }

  App.watchSheet = { open, close: closeSheet };
})();
