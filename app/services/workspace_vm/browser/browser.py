"""consens.io workspace: the one program the server runs here for the
agent's ``browser`` tool (agent_browser.py), as the provider's user, on the
workbench next to the agent's user, who reaches neither Chrome's protocol
(cdp.py, a socket only this user opens), its screen (display.sh) nor this
folder.

One action per call, as JSON on stdin, typed by the server: {"action":
"open", "url": ...}, {"action": "click", "ref": "e12"} and so on (ACTIONS).
The answer is one JSON object on stdout: {"status", "text"} and, for a
screenshot, "png" (base64); open adds "preview", a small JPEG of the page
for its card in the chat (base64), and so does another action whose request
asks for it. Status "ok", "refused" (the action cannot be
done, the text says why), "user" (the user has the browser), "setup" (the
browser is being installed) or "failed". No code of the agent runs here: it
only chooses among these actions and their typed arguments. Two actions are
the server's own and never the agent's: "warm" starts the browser, "rest"
lets the VM sleep soon after the message.

The same Chrome the user sees and steers in the live view, with the sign-ins
the user made there. Pages are read as text: ``read`` lists the page's
headings and the elements one can act on, each with a ref (e12) that click,
type, select and upload take; ``find`` looks up a text in what the page shows
and names the ref of the element it lies in. Every action on a page says
which elements changed after it, the nearest first (HIT_JS; a click or drag
at x,y also what lay at its points, with their boxes in the screenshot's
pixels), and then the page: the whole list after a navigation, else only the
lines that changed since the agent's last look, after a scroll first what is
in view (after_text). Its answer comes once the page
rests, not the network (quiet). A failure names its cause from Playwright's
log and the page in front (on_failure). The page's head says whether the
browser holds cookies for its address (yes or no, never which).

What a page asks during a call comes in its answer too (ASKED): a dialog
(alert, confirm, prompt, leaving the page) is answered at once, a confirm or
prompt with Cancel unless the request says accept_dialog (answer_dialog),
and a file picker a click opens stays empty; upload, also on the button that
opens one, chooses its file there.

Two things the agent never does here: type into a password field (the user
signs in in the live view), and act while the user has taken over the
browser (CONTROL, written by consens.io's server, which also holds the
agent's calls meanwhile).

A Chrome that stops answering costs one call, not the rest of the message
(on Max's browser VM a page load ran into its 30 s, the
next connection into its 20 s, and each later call would have too): a call
that does not finish within CALL_LIMIT ends with "failed" and restarts
Chrome (display.sh --restart, tabs and sign-ins stay), a connection that
does not come about restarts it once and tries again, and open returns a
page that answered but is still loading instead of failing.

Awake between the agent's steps: the VM pauses after a
few idle seconds (measured: 46 of 60 seconds frozen without a command), and a
paused Chrome loses every live connection of its pages; a game on foony.com
went "offline" between two moves, and so do consens.io's live updates. Each
call therefore holds the VM awake for AWAKE_FOR after it, through the Sprites
Tasks API like the workbench's background processes (agent_vm_processes): an
expiring hold, renewed by the next call, gone by itself after the last one.
The live view keeps it awake anyway (its exec session). At the end of a
message the server shortens it to REST_FOR (the action rest), so the VM
does not stay awake AWAKE_FOR after every run.

A resident helper keeps Playwright's driver running between calls (serve)
and connects to Chrome for each call only: a call that finds none runs by
itself and starts one for the next; one it reaches gets
the request over a unix socket of the server's user and runs the same
run() (see "The resident helper" below).
"""
import base64
import contextlib
import hashlib
import json
import math
import mimetypes
import os
import re
import subprocess
import sys
import threading
import time

HERE = os.path.dirname(os.path.abspath(__file__))
HOME = os.path.expanduser("~")
STATE = os.path.join(HOME, ".consens/browser")
SETUP_MARKER = os.path.join(STATE, "setup-done-2")
CONTROL = os.path.join(STATE, "control.json")
# The last ref given in this browser: refs are never given twice.
REF_COUNTER = os.path.join(STATE, "ref-count")
# Where the server puts a file of the agent's for an upload.
UPLOADS = os.path.join(STATE, "uploads")
# Chrome's protocol through cdp.py's socket.
CDP = "ws+unix://" + os.path.join(STATE, "cdp.sock") + ":/devtools/browser"
READ_CHARS = 6000
AFTER_ACTION_CHARS = 4000
# The page as the agent last looked at it (after_text):
# its address, when, and read's lines, for the next action's answer. Older
# than LOOK_SECONDS it no longer counts; a list up to WHOLE_BELOW_CHARS
# comes whole, a diff would save nothing.
LOOKED = os.path.join(STATE, "last-look.json")
LOOK_SECONDS = 600
WHOLE_BELOW_CHARS = 600
TEXT_CHARS = 12000
# find: the text to look for, how many places it lists, and the characters
# of the page it shows on either side of one.
FIND_CHARS = 200
FIND_MATCHES = 20
FIND_AROUND = 60
WAIT_MAX = 120
# A first setup in one call, within the server's limit (agent_browser.CALL_SECONDS).
SETUP_SECONDS = 100
# One action once the browser runs (a wait adds its seconds), the connection
# to Chrome (cdp.py's socket), and how long open waits for an address to
# answer and then for its document. Together with a restart they stay within
# the server's limit (agent_browser.CALL_SECONDS).
CALL_LIMIT = 70
CONNECT_SECONDS = 15
RESTART_SECONDS = 30
OPEN_SECONDS = 30
LOADED_SECONDS = 10
# After a navigation, how long the network may take to rest (loaded).
IDLE_SECONDS = 2
# Without a navigation (quiet): an action's effect is
# there once the page has not changed for QUIET_MS since the action and no
# request it started is open, at most QUIET_SECONDS; after a scroll or a key
# other than Enter and Space BRIEF_QUIET_MS and BRIEF_SECONDS. Looked at
# every POLL_SECONDS while a request is open.
QUIET_MS = 300
QUIET_SECONDS = 1.0
BRIEF_QUIET_MS = 100
BRIEF_SECONDS = 0.3
POLL_SECONDS = 0.05
# The Tasks API hold that keeps the VM awake after a call (stay_awake), and
# what the server's rest leaves of it at the end of a message.
AWAKE_TASK = "consens-browser-awake"
AWAKE_FOR = "10m"
REST_FOR = "2m"
# What the server's rest leaves after its warm-up before the user opens the
# workspace (agent_workspace._warm, rest with "for": "view"): longer than the
# app's pace of asking again, so the VM runs on while the user is at work in
# the app. A paused VM took 6.6 s to take a connection again, 150 s after
# its last call (test Sprite 2026-11-20).
WARM_FOR = "5m"
# The resident helper (serve): its socket, the lock one
# of them holds while it runs, how long it waits for a call (as long as a
# call keeps the VM awake), how long a call waits to connect and then for
# the helper's FREE, and how long the helper waits for a
# call's request and its GO.
SERVE_SOCKET = os.path.join(STATE, "serve.sock")
SERVE_LOCK = os.path.join(STATE, "serve.lock")
SERVE_IDLE = 600
SERVE_CONNECT_SECONDS = 2
SERVE_FREE_SECONDS = 1
SERVE_REQUEST_SECONDS = 10
API_SOCKET = "/.sprite/api.sock"
KEYS = {"Enter", "Tab", "Escape", "Backspace", "Delete", "Space", "ArrowUp", "ArrowDown", "ArrowLeft",
        "ArrowRight", "PageUp", "PageDown", "Home", "End", "Shift+Tab"}
# Several keys at once and how long they are held (agent_browser.py checks the
# same). A held key writes again after the first pause, as on a keyboard.
KEYS_AT_ONCE = 4
KEY_HOLD_MAX = 10
KEY_REPEAT = (400, 50)
ACTIONS = {"open", "read", "text", "find", "click", "drag", "type", "select", "key", "scroll", "back", "forward",
           "tabs", "tab", "screenshot", "upload", "download", "wait", "warm", "rest"}
# The server's own (agent_browser.py), never the agent's: they look at no page.
SERVER_ACTIONS = {"warm", "rest"}
# What changes the page or sends something: never while the user has the browser.
ACTING = {"open", "click", "drag", "type", "select", "upload", "download", "key", "scroll", "back", "forward", "tab"}
# A place on the page and drag's strokes (agent_browser.py checks the same).
MAX_COORDINATE = 10_000
MAX_STROKES = 50
MAX_STROKE_POINTS = 500
MAX_POINTS = 2_000
DRAG_STEP_PIXELS = 8
# What a click or drag at x,y says after it (HIT_JS, look_at): the changed
# elements nearest to its points, the removed ones, and how far around a
# point on a canvas, a frame or a video its picture is compared.
CHANGES_SHOWN = 5
REMOVED_SHOWN = 3
PICTURE_AROUND = 40
PICTURE_SECONDS = 2
# Files a page downloaded (a click, Enter, an address that downloads, the
# action download) until the server copies them into the chat's folder and
# deletes them here (agent_browser.py). What the user downloads in
# the live view lands in Chrome's own folder and is taken along as well.
DOWNLOADS = os.path.join(STATE, "downloads")
CHROME_DOWNLOADS = os.path.join(HOME, "Downloads")
DOWNLOAD_SECONDS = 60
# What the server keeps of a download (agent_browser.DOWNLOAD_BYTES). The
# action download asks with HEAD first (HEAD_SECONDS): Playwright's request
# API holds the whole body in memory, and a file of some GB took the browser
# down for the message.
DOWNLOAD_BYTES = 25 * 1024 * 1024
HEAD_SECONDS = 10
# The picture of an opened page on its card in the chat (agent-activity.js):
# the viewport at this width, as a JPEG of this quality. 720 px: the card
# shows it up to 360 CSS pixels, and less is soft on a retina screen. At
# most PREVIEW_BYTES (agent_browser.PREVIEW_BYTES: a larger one is no card picture); measured
# locally, a news page 41 KB at 720/50, a page full of small text 98 KB,
# 53 KB at 600/35 and 31 KB at 480/40 (PREVIEW_TRIES, in this order).
PREVIEW_WIDTH = 720
PREVIEW_QUALITY = 50
PREVIEW_BYTES = 64 * 1024
PREVIEW_TRIES = ((PREVIEW_WIDTH, PREVIEW_QUALITY), (600, 35), (480, 40))
# How long a click, a typed text or a choice on an element waits for it to
# take the action (visible, still, enabled, nothing over it) before it fails
# with the reason (failure_text). Not longer: an element a layer covered or
# a list hid kept the agent waiting for nothing.
ACT_MS = 3_000
# upload on what is no file field clicks it and waits this long for the file
# picker it opens: it comes while the click's handler runs, or a moment
# later from a menu. A dialog's text in the answer, at most DIALOG_CHARS.
CHOOSER_SECONDS = 1.0
DIALOG_CHARS = 300

# What an element says of itself, as read lists it, without what is typed
# into it. read keeps it on the element
# (data-consens-key); an action on the element's ref compares it first
# (located). A list that draws its rows anew, as WhatsApp's chat list does,
# gives a row's element, ref and all, another row's content: a click on the
# ref would reach another chat without an error, the check makes it a stale ref.
KEY_JS = r"""
el => {
  const clean = text => (text || '').replace(/\s+/g, ' ').trim();
  const typed = el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable ||
    ['', 'true', 'plaintext-only'].includes(el.getAttribute('contenteditable')) ||
    (el.tagName === 'INPUT' && !['checkbox', 'radio', 'submit', 'button', 'reset', 'image', 'file', 'range']
      .includes(el.type));
  const labelled = (el.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean)
    .map(id => clean((document.getElementById(id) || {}).innerText)).join(' ');
  const own = clean(el.getAttribute('aria-label')) || labelled ||
    (el.labels && el.labels.length ? clean(el.labels[0].innerText) : '') || clean(el.getAttribute('placeholder')) ||
    clean(el.getAttribute('alt')) || clean(el.getAttribute('title')) || clean(el.getAttribute('name')) || el.id || '';
  const said = typed ? own : own || clean(el.innerText) || clean(el.getAttribute('href'));
  return (el.tagName + ' ' + said).slice(0, 300);
}
""".strip()
# The key read kept and the element's key now. Within one step of the agent
# (the request's ``step``) the snapshots after its earlier
# calls note what an element says now apart (data-consens-next, with the step
# in data-consens-step), and its key stays as the agent last saw it, before
# this step: the step's results come back to it all at once. Otherwise the
# snapshot after "type e40 ... enter" would rewrite the key of a chat row the
# send had moved, and the same step's "click e17" would reach another chat
# without a StaleRef. A request without a step: the key of the
# last snapshot the agent was shown the element in (SHOWN_JS).
KEY_CHECK_JS = r"""
(el, step) => {
  const at = el.getAttribute('data-consens-step');
  const kept = step && at !== null && at !== step ? el.getAttribute('data-consens-next')
    : el.getAttribute('data-consens-key');
  return [kept, (%KEY_JS%)(el)];
}
""".strip().replace("%KEY_JS%", KEY_JS)

# A ref stays with its element, and a new element takes the next number of
# the browser (``start``, REF_COUNTER), so a ref from an older read names
# its element or none, never another one.
SNAPSHOT_JS = r"""
arg => {
  // A number (the next ref's start), or {start, step} within a step of the agent (KEY_CHECK_JS).
  const start = typeof arg === 'number' ? arg : arg.start;
  const step = typeof arg === 'number' ? null : arg.step || null;
  const key = %KEY_JS%;
  const ACT = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],' +
    '[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=menuitemcheckbox],[role=option],' +
    '[role=switch],[role=combobox],[role=textbox],[role=searchbox],[role=slider],[contenteditable=""],' +
    '[contenteditable=true]';
  const clean = text => (text || '').replace(/\s+/g, ' ').trim();
  const clip = (text, size) => text.length > size ? text.slice(0, size - 1) + '…' : text;
  const shown = el => {
    const style = getComputedStyle(el);
    if (style.visibility === 'hidden' || style.display === 'none') return false;
    const box = el.getBoundingClientRect();
    return box.width > 0 && box.height > 0;
  };
  const labelled = el => (el.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean)
    .map(id => clean((document.getElementById(id) || {}).innerText)).join(' ');
  const name = el => clean(el.getAttribute('aria-label')) || labelled(el) ||
    (el.labels && el.labels.length ? clean(el.labels[0].innerText) : '') || clean(el.getAttribute('placeholder')) ||
    clean(el.getAttribute('alt')) || clean(el.getAttribute('title')) ||
    (el.tagName === 'INPUT' ? '' : clean(el.innerText)) ||
    (el.querySelector && el.querySelector('img[alt]') ? clean(el.querySelector('img[alt]').alt) : '');
  const TYPES = {checkbox: 'checkbox', radio: 'radio', submit: 'button', button: 'button', reset: 'button',
                 image: 'button', file: 'file field', range: 'slider', search: 'searchbox', password: 'password field',
                 email: 'textbox', tel: 'textbox', url: 'textbox', number: 'textbox', date: 'date field'};
  const role = el => el.getAttribute('role') ||
    ({A: 'link', BUTTON: 'button', SELECT: 'list', TEXTAREA: 'textbox', SUMMARY: 'button'})[el.tagName] ||
    (el.tagName === 'INPUT' ? (TYPES[el.type] || 'textbox') : el.isContentEditable ? 'textbox' : 'element');
  // The page's main content first, the rest (header, navigation, footer)
  // after it, so the first page of a read is what the page is about. Before
  // both, what lies over the page (since 2026-10-30): a dialog or a fixed
  // layer at the middle of the view, such as a consent dialog, also one in a
  // frame. On bild.de its "Alle akzeptieren" stood 600 lines down, after the
  // page it covered.
  const main = document.querySelector('main, [role=main]');
  const lines = [], outside = [], front = [];
  const cover = (() => {
    if (typeof document.elementFromPoint !== 'function') return null;
    let dialog = null, fixed = null;
    for (let node = document.elementFromPoint(innerWidth / 2, innerHeight / 2); node && node !== document.body &&
         node !== document.documentElement; node = node.parentElement) {
      const role = node.getAttribute('role');
      if (!dialog && (role === 'dialog' || role === 'alertdialog' || node.getAttribute('aria-modal') === 'true' ||
          node.tagName === 'DIALOG')) dialog = node;
      if (getComputedStyle(node).position === 'fixed') fixed = node;
    }
    const found = dialog || fixed;
    if (!found || (main && found.contains(main))) return null;
    // A fixed shell that holds the page is the page, not a layer over it.
    const all = (document.body || document.documentElement).querySelectorAll(ACT).length;
    return all && found.querySelectorAll(ACT).length > all * 0.8 ? null : found;
  })();
  // This read's marks only: an iframe hidden since an earlier read keeps none.
  for (const old of document.querySelectorAll('[data-consens-frame]')) old.removeAttribute('data-consens-frame');
  let count = start, frames = 0;
  // What the list leaves out (read's last line, unlisted_line): pictures,
  // canvases and videos of at least 40 pixels each way (no icons) outside
  // listed elements, and the text outside them. A page drawn on a canvas
  // listed a few buttons and nothing said there was more to see.
  const unlisted = {pictures: 0, canvas: 0, video: 0, text: 0};
  // The heading counted last: a link in it is listed too, its text counted once.
  let listedText = 0, heading = null;
  const big = el => {
    if (!shown(el)) return false;
    const box = el.getBoundingClientRect();
    return box.width >= 40 && box.height >= 40;
  };
  // The element listed last: what lies inside it is part of it. Listed
  // elements never nest, and the walk is in document order.
  let listed = null;
  const given = new Set();
  const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_ELEMENT);
  for (let el = walker.currentNode; el; el = walker.nextNode()) {
    if (listed && listed !== el && listed.contains(el)) continue;
    const into = cover && cover.contains(el) ? front : main && !main.contains(el) ? outside : lines;
    if (/^H[1-6]$/.test(el.tagName) || el.getAttribute('role') === 'heading') {
      if (shown(el) && clean(el.innerText)) {
        into.push('heading "' + clip(clean(el.innerText), 200) + '"');
        listedText += clean(el.innerText).length;
        heading = el;
      }
      continue;
    }
    if ((/^(CANVAS|VIDEO|IMG)$/.test(el.tagName) || (el.tagName === 'svg' && el.getAttribute('role') === 'img')) &&
        !el.matches(ACT) && big(el)) {
      unlisted[el.tagName === 'CANVAS' ? 'canvas' : el.tagName === 'VIDEO' ? 'video' : 'pictures'] += 1;
    }
    if (el.tagName === 'IFRAME' && shown(el)) {
      // Marked for this read (page_lines puts the frame's elements here),
      // with its size: a tracking pixel is not read.
      const id = 'f' + (++frames);
      el.setAttribute('data-consens-frame', id);
      const box = el.getBoundingClientRect();
      into.push('frame ' + id + ' ' + Math.round(box.width) + 'x' + Math.round(box.height) + ' ' +
        clip(clean(el.src) || '(inline)', 100));
      continue;
    }
    if (!el.matches(ACT) || !shown(el)) continue;
    listed = el;
    if (!(heading && heading.contains(el))) listedText += clean(el.innerText).length;
    let ref = el.getAttribute('data-consens-ref');
    // A copied element (a framework's clone) brings its original's ref along.
    if (!/^e\d+$/.test(ref || '') || given.has(ref)) {
      ref = 'e' + (++count);
      el.setAttribute('data-consens-ref', ref);
    }
    given.add(ref);
    // What it says now; it becomes its key only if the answer shows its line (SHOWN_JS).
    el.setAttribute('data-consens-seen', key(el));
    const kind = role(el);
    let label = name(el) || clean(el.value && el.type !== 'password' ? el.value : '');
    if (!label && el.tagName === 'A') label = clip(clean(el.getAttribute('href')), 60);
    if (!label) label = clean(el.getAttribute('name') || el.id || '');
    let line = '[' + ref + '] ' + kind + ' "' + clip(label, 200) + '"';
    if (el.tagName === 'SELECT') {
      const option = el.options[el.selectedIndex];
      line += ' selected="' + clip(clean(option ? option.text : ''), 60) + '"';
    } else if (el.type === 'checkbox' || el.type === 'radio' || el.getAttribute('aria-checked')) {
      line += (el.checked || el.getAttribute('aria-checked') === 'true') ? ' checked' : ' unchecked';
    } else if (el.type === 'password') {
      line += el.value ? ' (filled)' : ' (empty)';
    } else if ((el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') && el.type !== 'submit' && el.type !== 'button') {
      line += el.value ? ' value="' + clip(clean(el.value), 60) + '"' : ' (empty)';
    }
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') line += ' disabled';
    if (el.getAttribute('aria-expanded')) line += el.getAttribute('aria-expanded') === 'true' ? ' expanded' : ' collapsed';
    into.push(line);
  }
  if (outside.length && lines.length) lines.push('(outside the main content: header, navigation, footer)');
  if (front.length) front.push('(the page under it:)');
  unlisted.text = Math.max(0, clean((document.body || document.documentElement).innerText).length - listedText);
  return {lines: front.length ? ['(over the page:)', ...front, ...lines, ...outside] : lines.concat(outside), count,
          unlisted};
}
""".replace("%KEY_JS%", KEY_JS)

# What the agent was shown of an element becomes its key.
# A snapshot lists every element, but an answer shows only a part of the
# list: READ_CHARS from an offset, AFTER_ACTION_CHARS after an action, or only
# the lines that changed. Were every snapshot to write the key of every
# element, a row out of the part shown that the list drew another chat into
# would get that chat as its key, and the agent's click on the ref it had
# read before would reach that chat without a StaleRef.
# So the snapshot leaves what an element says in data-consens-seen, and the
# elements whose lines the answer shows (shown_to_agent) take it as their
# key: within a step of the agent as data-consens-next (KEY_CHECK_JS).
SHOWN_JS = r"""
([refs, step]) => {
  for (const ref of refs) {
    const el = /^e\d+$/.test(ref) ? document.querySelector('[data-consens-ref="' + ref + '"]') : null;
    const said = el ? el.getAttribute('data-consens-seen') : null;
    if (said === null) continue;
    if (step) {
      // Within a step its key stays as the agent saw it before; what it was
      // shown now becomes its key in a later step.
      const at = el.getAttribute('data-consens-step');
      if (at !== null && at !== step) el.setAttribute('data-consens-key', el.getAttribute('data-consens-next') || '');
      el.setAttribute('data-consens-next', said);
      el.setAttribute('data-consens-step', step);
    } else {
      el.setAttribute('data-consens-key', said);
      el.removeAttribute('data-consens-step');
    }
  }
}
"""

# find: what the page shows as one string, its whitespace folded. A text
# counts where its element is shown; a new block or a line break starts with
# a space, where innerText starts a new line. A place's ref is the one of the
# listed element it lies in (``refs``: what read listed just before).
FIND_JS = r"""
({query, refs, limit, around}) => {
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'TEXTAREA', 'SELECT']);
  const seen = new Map();
  const shown = el => {
    if (!seen.has(el)) {
      const style = getComputedStyle(el);
      const box = el.getBoundingClientRect();
      seen.set(el, style.visibility !== 'hidden' && style.display !== 'none' && box.width > 0 && box.height > 0);
    }
    return seen.get(el);
  };
  const blocks = new Map();
  const blockOf = el => {
    if (!blocks.has(el)) {
      let node = el;
      while (node.parentElement && /^(inline|contents)/.test(getComputedStyle(node).display)) node = node.parentElement;
      blocks.set(el, node);
    }
    return blocks.get(el);
  };
  const root = document.body || document.documentElement;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode: node => node.nodeType === 1 && SKIP.has(node.tagName) ? NodeFilter.FILTER_REJECT
      : NodeFilter.FILTER_ACCEPT
  });
  let full = '';
  const parts = [];
  let block = null, gap = false;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeType === 1) {
      if (node.tagName === 'BR') gap = true;
      continue;
    }
    const el = node.parentElement;
    if (!el || !shown(el)) continue;
    let text = node.data.replace(/\s+/g, ' ');
    const here = blockOf(el);
    if (block !== null && here !== block) gap = true;
    block = here;
    if (gap && full && !full.endsWith(' ') && !text.startsWith(' ')) full += ' ';
    gap = false;
    if (text.startsWith(' ') && (!full || full.endsWith(' '))) text = text.slice(1);
    if (!text) continue;
    parts.push([full.length, el]);
    full += text;
  }
  const wanted = new Set(refs);
  const refOf = el => {
    for (let node = el; node; node = node.parentElement) {
      const ref = node.getAttribute('data-consens-ref');
      if (ref && wanted.has(ref)) return ref;
    }
    return '';
  };
  const needle = query.replace(/\s+/g, ' ').trim();
  // An empty pattern matches at 0 for ever: the page hung (U+FEFF is \s).
  if (!needle) return { total: 0, matches: [] };
  const pattern = new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
  const matches = [];
  let total = 0, part = 0, found;
  while ((found = pattern.exec(full))) {
    total += 1;
    if (matches.length >= limit) continue;
    const at = found.index, end = at + found[0].length;
    while (part + 1 < parts.length && parts[part + 1][0] <= at) part += 1;
    let from = Math.max(0, at - around), to = Math.min(full.length, end + around);
    if (from > 0) {
      const space = full.indexOf(' ', from);
      if (space !== -1 && space < at) from = space + 1;
    }
    if (to < full.length) {
      const space = full.lastIndexOf(' ', to);
      if (space >= end) to = space;
    }
    const snippet = (from > 0 ? '…' : '') + full.slice(from, to).trim() + (to < full.length ? '…' : '');
    matches.push({snippet, ref: refOf(parts[part][1])});
  }
  return {total, matches};
}
"""

IS_SECRET_JS = r"""el => el.type === 'password' || /password/i.test(el.autocomplete || '') ||
  /one-time-code/i.test(el.autocomplete || '')"""
# Whether what is typed now goes into such a field.
SECRET_NOW_JS = r"""() => {
  let el = document.activeElement;
  while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
  return Boolean(el) && (""" + IS_SECRET_JS + r""")(el);
}"""
SECRET_REFUSED = ("That is a password or code field: only the user types those. Hand the browser to them "
                  "with ask_user (browser) to sign in, then go on.")

# The file field of an element, itself or the control of the label around
# it, else null. Upload sets the files on that field, not on the element:
# Playwright follows the label only from an element that is no button, link
# or role=button/checkbox/radio/switch, and a button in a file field's label
# failed ("Node is not an HTMLInputElement"). Sites mostly hide the field
# (read lists no hidden element) behind a button that opens the file picker.
FILE_FIELD_JS = r"""el => {
  const label = el.tagName === 'INPUT' ? null : el.closest('label');
  const field = (label && label.control) || el;
  return field.tagName === 'INPUT' && field.type === 'file' ? field : null;
}"""

# What a click or drag at x,y met. With only "Clicked at 337,623." as its
# answer, DeepSeek V4.1 Flash spent 20 steps on one move on chess.com,
# guessing the board's squares from screenshots at 58 and then 86 pixels,
# with a screenshot after every try. "before" (once the
# mouse is at the first point) says what lies at each point, the element a
# press there reaches, with its box in the screenshot's pixels, the ref it
# lies in and the element around it with a box of its own (a board, whose
# box gives every square's), and watches the page; "after" lists what
# changed since, nearest to the points first. A change inside a shadow root
# or a frame is no change here: what a canvas, a frame or a video shows is
# compared as a picture (look_at). Every action on the page in front has
# this watch: "refs" names the elements it acts on, whose
# middles count as its points for "after" (the nearest changes first), and
# "idle" says how long the page has not changed (quiet: the action's effect
# is there once it rests; ``fresh`` counts from now, the action's end).
HIT_JS = r"""
({mode, points, limit, refs}) => {
  const KEY = '__consensHit';
  if (mode === 'after') {
    const state = window[KEY];
    delete window[KEY];
    return state && typeof state.report === 'function' ? state.report(points, limit) : null;
  }
  const clean = text => (text || '').replace(/\s+/g, ' ').trim();
  const clip = (text, size) => text.length > size ? text.slice(0, size - 1) + '…' : text;
  const DRAWN = new Set(['CANVAS', 'IFRAME', 'VIDEO', 'EMBED', 'OBJECT']);
  // A form's fields shadow its properties (a field named getAttribute,
  // tagName or parentElement): the tree is walked, and boxes and attributes
  // are read, through the DOM's own getters only, at most STEPS up (with a
  // field named parentElement the walk went round forever, review
  // 2026-10-30); what still fails makes it "element", never a failed look.
  const STEPS = 200;
  const getter = (type, name) => Object.getOwnPropertyDescriptor(type.prototype, name).get;
  const parentOf = getter(Node, 'parentElement'), typeOf = getter(Node, 'nodeType'),
    shadowOf = getter(Element, 'shadowRoot'), nameOf = getter(Element, 'localName'),
    textOf = getter(Node, 'textContent'), rootOf = Node.prototype.getRootNode;
  const up = node => parentOf.call(node) || rootOf.call(node).host || null;
  const box = el => {
    const rect = Element.prototype.getBoundingClientRect.call(el);
    return [Math.round(rect.left), Math.round(rect.top), Math.round(rect.right), Math.round(rect.bottom)];
  };
  const attr = (el, name) => Element.prototype.getAttribute.call(el, name);
  const label = el => clean(attr(el, 'aria-label')) || clean(attr(el, 'title')) || clean(attr(el, 'alt')) ||
    clean(attr(el, 'placeholder'));
  const refOf = el => {
    let steps = 0;
    for (let node = el; node && steps < STEPS; node = up(node), steps += 1) {
      const ref = node instanceof Element ? attr(node, 'data-consens-ref') : '';
      if (/^e\d+$/.test(ref || '')) return ref;
    }
    return '';
  };
  const describe = el => {
    try {
      let tag = String(nameOf.call(el) || 'element');
      const id = attr(el, 'id');
      if (id) tag += '#' + clip(id, 40);
      const classes = clean(attr(el, 'class')).split(' ').filter(Boolean).slice(0, 4).map(name => clip(name, 30));
      if (classes.length) tag += '.' + classes.join('.');
      // Only a short text names it (a square's piece, a button): a board's would be all of it.
      const raw = textOf.call(el) || '';
      const text = raw.length <= 200 ? clean(raw) : '';
      return {tag, name: clip(label(el) || (text.length <= 40 ? text : ''), 60), ref: refOf(el), box: box(el),
              drawn: DRAWN.has(String(nameOf.call(el)).toUpperCase())};
    } catch (error) {
      let shown = [0, 0, 0, 0];
      try { shown = box(el); } catch (inner) {}
      return {tag: 'element', name: '', ref: '', box: shown, drawn: false};
    }
  };
  const container = el => {
    try {
      const own = box(el).join();
      let steps = 0;
      for (let node = up(el); node && node !== document.body && node !== document.documentElement && steps < STEPS;
           node = up(node), steps += 1) {
        if ((attr(node, 'id') || clean(attr(node, 'class')) || attr(node, 'role') || label(node))
            && box(node).join() !== own) {
          return describe(node);
        }
      }
    } catch (error) {}
    return null;
  };
  const at = ([x, y]) => {
    let el = x < innerWidth && y < innerHeight ? document.elementFromPoint(x, y) : null;
    for (let steps = 0; el && shadowOf.call(el) && steps < STEPS; steps += 1) {
      const inner = shadowOf.call(el).elementFromPoint(x, y);
      if (!inner || inner === el) break;
      el = inner;
    }
    return el ? {...describe(el), in: container(el)} : null;
  };
  const old = window[KEY];
  if (old && old.observer) old.observer.disconnect();
  // The middles of the elements the action is on (a click on a ref).
  const around = [];
  for (const ref of Array.isArray(refs) ? refs : []) {
    const el = /^e\d+$/.test(ref) ? document.querySelector('[data-consens-ref="' + ref + '"]') : null;
    if (!el) continue;
    const [left, top, right, bottom] = box(el);
    if (right > left && bottom > top) around.push([(left + right) / 2, (top + bottom) / 2]);
  }
  // Element -> how it changed; a busy page counts the rest without them,
  // each once.
  const changed = new Map(), beyond = new WeakSet();
  let more = 0, last = performance.now();
  const note = (el, kind, what) => {
    last = performance.now();
    let entry = changed.get(el);
    if (!entry) {
      if (changed.size >= 500) {
        if (!beyond.has(el)) {
          beyond.add(el);
          more += 1;
        }
        return;
      }
      entry = {kinds: new Set(), what: new Set(), gone: null};
      changed.set(el, entry);
    }
    entry.kinds.add(kind);
    if (what) entry.what.add(what);
    // As it was: its box went with it.
    if (kind === 'removed' && !entry.gone) entry.gone = describe(el);
  };
  const inPage = node => !!document.body && document.body.contains(node);
  const take = records => {
    for (const record of records) {
      const target = typeOf.call(record.target) === 1 ? record.target : parentOf.call(record.target);
      if (!target || !inPage(target)) continue;
      if (record.type === 'attributes') {
        // read's own marks on an element are no change of the page.
        if (!/^data-consens-/.test(record.attributeName || '')) note(target, 'changed', record.attributeName);
      } else if (record.type === 'characterData') {
        note(target, 'changed', 'text');
      } else {
        let text = false;
        for (const node of record.addedNodes) {
          if (typeOf.call(node) === 1) note(node, 'added');
          else if (typeOf.call(node) === 3) text = true;
        }
        for (const node of record.removedNodes) {
          if (typeOf.call(node) === 1) note(node, 'removed');
          else if (typeOf.call(node) === 3) text = true;
        }
        if (text) note(target, 'changed', 'text');
      }
    }
  };
  const observer = new MutationObserver(take);
  // A call that never asks again leaves no watch behind.
  const timer = setTimeout(() => observer.disconnect(), 120000);
  const report = (points, size) => {
    take(observer.takeRecords());
    observer.disconnect();
    clearTimeout(timer);
    const near = (Array.isArray(points) ? points : []).concat(around);
    const distance = ([left, top, right, bottom]) => Math.min(...near.map(([x, y]) =>
      Math.hypot(Math.max(left - x, 0, x - right), Math.max(top - y, 0, y - bottom))));
    const shown = [], gone = [];
    let count = more;
    for (const [el, entry] of changed) {
      const added = entry.kinds.has('added'), removed = entry.kinds.has('removed');
      if (!getter(Node, 'isConnected').call(el)) {
        // What came and went again counts for nothing.
        if (removed && !added) {
          count += 1;
          gone.push(entry.gone);
        }
        continue;
      }
      count += 1;
      const item = describe(el);
      item.how = removed ? 'moved' : added ? 'new' : [...entry.what].slice(0, 3).join(', ');
      const [left, top, right, bottom] = item.box;
      item.distance = right > left && bottom > top ? distance(item.box) : Infinity;
      shown.push(item);
    }
    shown.sort((a, b) => a.distance - b.distance);
    return {count, changed: shown.slice(0, size).map(({distance, ...item}) => item), removed: gone.slice(0, size)};
  };
  // Milliseconds without a change; ``fresh``: counted from now at the latest.
  const idle = fresh => {
    take(observer.takeRecords());
    const now = performance.now();
    if (fresh) last = Math.max(last, now);
    return now - last;
  };
  observer.observe(document, {subtree: true, childList: true, attributes: true, characterData: true});
  window[KEY] = {observer, report, idle};
  return {view: [innerWidth, innerHeight], at: points.map(at)};
}
"""

# quiet: how long the page in front has not changed since the action, or
# null once its document is another (the watch went with the old one).
QUIET_JS = r"""
fresh => {
  const state = window.__consensHit;
  const idle = state && typeof state.idle === 'function' ? state.idle(fresh) : null;
  return typeof idle === 'number' && isFinite(idle) ? Math.round(idle) : null;
}
"""


class Refused(Exception):
    status = "refused"


class UserHasControl(Exception):
    status = "user"


class SettingUp(Exception):
    status = "setup"


class Failed(Exception):
    """An action that failed on a page: its text already names the cause
    and the page (run)."""
    status = "failed"


class StaleRef(Refused):
    """A ref no element on the page has any more: run adds the page as it is now."""


def user_control():
    """Whether the user has the browser now (the view's takeover; it
    expires by itself when the view stops refreshing it)."""
    try:
        with open(CONTROL, encoding="utf-8") as handle:
            control = json.load(handle)
    except (OSError, ValueError):
        return False
    return control.get("holder") == "user" and float(control.get("until") or 0) > time.time()


def ensure_browser():
    """Installs the browser once (in this call: the VM sleeps between calls,
    and a setup left running in the background would sleep with it), then
    starts it unless it runs."""
    if not os.path.exists(SETUP_MARKER):
        try:
            subprocess.run(["bash", os.path.join(HERE, "install.sh")], stdout=subprocess.DEVNULL,
                           stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL, timeout=SETUP_SECONDS)
        except subprocess.TimeoutExpired:
            pass
        if not os.path.exists(SETUP_MARKER):
            raise SettingUp("The browser is being set up (once, about two minutes). Call browser again in a "
                            "minute.")
    started = subprocess.run(["bash", os.path.join(HERE, "display.sh")], capture_output=True, text=True, timeout=60)
    if started.returncode != 0:
        raise RuntimeError("The browser did not start: " + (started.stderr.strip() or "no reason given"))


def stay_awake(expire=AWAKE_FOR):
    """The VM awake for ``expire`` from now (an expiring Tasks API hold; the
    next call renews it, rest shortens it to REST_FOR). A failure only costs
    the hold."""
    try:
        subprocess.run(["curl", "-s", "--max-time", "5", "--unix-socket", API_SOCKET,
                        "-H", "Content-Type: application/json", "-X", "PUT",
                        f"http://sprite/v1/tasks/{AWAKE_TASK}", "-d", json.dumps({"expire": expire})],
                       stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=8)
    except Exception:
        pass


# rest's answer: the server ends a message with it (agent_browser.py) and
# only logs it.
RESTED = (f"The hold that keeps the workspace awake ends in {REST_FOR} now; then it sleeps unless a call or "
          "the live view keeps it awake.")


def restart_browser():
    """Chrome anew, its profile and tabs kept (display.sh --restart)."""
    started = subprocess.run(["bash", os.path.join(HERE, "display.sh"), "--restart"], capture_output=True, text=True,
                             stdin=subprocess.DEVNULL, timeout=RESTART_SECONDS)
    if started.returncode != 0:
        raise RuntimeError("The browser did not start again: " + (started.stderr.strip() or "no reason given"))


def connect(playwright):
    """The running Chrome; one fresh start when it does not take the
    connection (once connect_over_cdp ran into its limit, and every later
    call would have too)."""
    try:
        return playwright.chromium.connect_over_cdp(CDP, timeout=CONNECT_SECONDS * 1000)
    except Exception:
        restart_browser()
        return playwright.chromium.connect_over_cdp(CDP, timeout=CONNECT_SECONDS * 1000)


def load_playwright():
    """Playwright's sync_playwright. A first setup installed it into the
    user's site folder, which Python only looks at when it exists at its
    start."""
    import importlib
    import site
    site.addsitedir(site.getusersitepackages())
    importlib.invalidate_caches()
    from playwright.sync_api import sync_playwright
    return sync_playwright


# The resident helper's Playwright and, for one call, its connection to
# Chrome (serve_one). The connection never outlives the call: while
# Playwright is connected, Chrome saves downloads into Playwright's own
# folder (not ~/Downloads, where the user's downloads in the live view are
# taken from) and answers every dialog, also the user's (answer_dialog).
# A call of its own (``with`` below) ends it the same way.
KEPT = {}


@contextlib.contextmanager
def chrome():
    """The running Chrome over CDP: the resident helper's connection of this
    call (made here when ready made none: the user handed the browser back
    meanwhile), else one of the call's own."""
    if "playwright" in KEPT:
        if KEPT.get("browser") is None:
            KEPT["browser"] = connect(KEPT["playwright"])
        yield KEPT["browser"]
        return
    with load_playwright()() as playwright:
        yield connect(playwright)


# The call's one answer: from main (or the resident helper, serve_one), or
# from the watchdog when the browser stopped answering (then main writes
# nothing). On stdout, or to the call that asked the resident helper.
_ANSWER_LOCK = threading.Lock()
_answered = False
_watchdog_done = threading.Event()
_timer = None


def _to_stdout(data):
    sys.stdout.write(data.decode("utf-8"))
    sys.stdout.flush()


_sink = _to_stdout


def answer_once(answer):
    global _answered
    with _ANSWER_LOCK:
        if _answered:
            return False
        _answered = True
    _sink(json.dumps(answer).encode("utf-8"))
    return True


def watchdog(seconds):
    """Ends the call after ``seconds`` when the browser did not answer, and
    restarts Chrome so that the next call finds one that does. Its answer
    goes where the call's would have gone (the sink when it started)."""
    sink = _sink

    def expire():
        global _answered
        with _ANSWER_LOCK:
            if _answered:
                return
            _answered = True
        try:
            restart_browser()
            said = "it was restarted with its tabs and sign-ins"
        except Exception:
            said = "the next call starts it again"
        stay_awake()
        try:
            sink(json.dumps({"status": "failed", "text": (
                f"The browser did not answer within {seconds} s; {said}. Read the page again, or open it "
                "anew.")}).encode("utf-8"))
        except OSError:
            pass
        _watchdog_done.set()
        # Also the resident helper ends: its next call starts a fresh one.
        os._exit(0)
    global _timer
    _timer = threading.Timer(seconds, expire)
    _timer.daemon = True
    _timer.start()
    return _timer


def current_page(context):
    """The tab the user sees (its document is visible), else the newest."""
    pages = [page for page in context.pages if not page.is_closed()]
    if not pages:
        return context.new_page()
    for page in reversed(pages):
        try:
            if page.evaluate("document.visibilityState") == "visible":
                return page
        except Exception:
            continue
    return pages[-1]


def loaded(page, idle=True):
    """After a navigation (or on a page without a watch): its document,
    then with ``idle`` up to IDLE_SECONDS for the network to rest."""
    try:
        page.wait_for_load_state("domcontentloaded", timeout=LOADED_SECONDS * 1000)
    except Exception:
        pass
    if idle:
        try:
            page.wait_for_load_state("networkidle", timeout=IDLE_SECONDS * 1000)
        except Exception:
            pass


class Traffic:
    """What a tab sends while an action runs and its effect comes (quiet):
    a navigation of its main frame, whether it committed
    or ended (a download, an error), and the requests started since whose
    answers can change the page and are still open. A navigation answered
    with a redirect goes on as the request that follows it: its own request
    finishing is no end (else a form sent with Enter read the next page
    before it loaded)."""
    KINDS = frozenset({"fetch", "xhr", "script", "document"})
    REDIRECTS = frozenset({301, 302, 303, 307, 308})

    def __init__(self, page):
        self.page, self.open = page, set()
        self.navigation, self.committed, self.ended, self.redirected = None, False, False, False
        self._handlers = (("request", self._request), ("response", self._response),
                          ("requestfinished", self._finished), ("requestfailed", self._finished),
                          ("framenavigated", self._navigated))
        for event, handler in self._handlers:
            with contextlib.suppress(Exception):
                page.on(event, handler)

    def _request(self, request):
        with contextlib.suppress(Exception):
            if request.is_navigation_request() and request.frame == self.page.main_frame:
                self.navigation, self.redirected, self.ended = request, False, False
            elif request.resource_type in self.KINDS:
                self.open.add(request)

    def _response(self, response):
        with contextlib.suppress(Exception):
            if response.request is self.navigation and response.status in self.REDIRECTS:
                self.redirected = True

    def _finished(self, request):
        self.open.discard(request)
        if request is self.navigation and not self.redirected:
            self.ended = True

    def _navigated(self, frame):
        with contextlib.suppress(Exception):
            if self.navigation is not None and frame == self.page.main_frame:
                self.committed = True

    def until_committed(self):
        """Until the navigation committed or ended, at most LOADED_SECONDS
        (Playwright hands over its events while it waits)."""
        deadline = time.monotonic() + LOADED_SECONDS
        while not (self.committed or self.ended) and (left := deadline - time.monotonic()) >= 0.001:
            try:
                self.page.wait_for_timeout(max(1, round(min(POLL_SECONDS, left) * 1000)))
            except Exception:
                return

    def stop(self):
        for event, handler in self._handlers:
            with contextlib.suppress(Exception):
                self.page.remove_listener(event, handler)


def keys_of(request):
    """The keys of a request, one or several held together, or Refused. No
    Control, Alt or function key: those are the browser's own shortcuts."""
    keys = str(request.get("key") or "").split()
    if not 1 <= len(keys) <= KEYS_AT_ONCE or not all(
            key in KEYS or key == "Shift" or re.fullmatch("[A-Za-z0-9]", key) for key in keys):
        raise Refused("key takes " + ", ".join(sorted(KEYS)) + f", Shift, a letter or a digit, or up to {KEYS_AT_ONCE} "
                      "of them with a space between. Text goes in with the action type.")
    return keys


def secret_now(page):
    """Whether the cursor is in a password or code field, in whichever frame."""
    for frame in page.frames:
        with contextlib.suppress(Exception):
            if frame.evaluate(SECRET_NOW_JS):
                return True
    return False


def held_seconds(request):
    return min(KEY_HOLD_MAX, max(0, int(request.get("seconds") or 0)))


def press(page, keys, seconds):
    """Presses ``keys`` one after the other, holds them for ``seconds`` and
    lets go of the last one first."""
    # Shift+Tab is one press, whatever else is asked for.
    if keys == ["Shift+Tab"] or (len(keys) == 1 and not seconds):
        page.keyboard.press(keys[0])
        return
    keys = [part for key in keys for part in key.split("+")]
    down = []
    try:
        for key in keys:
            # Playwright writes the letter it is given, whatever is held.
            key = key.upper() if len(key) == 1 and "Shift" in down else key
            page.keyboard.down(key)
            down.append(key)
        until, pause = time.monotonic() + seconds, KEY_REPEAT[0]
        while (left := (until - time.monotonic()) * 1000) > 0:
            page.wait_for_timeout(min(pause, left))
            if left > pause:
                page.keyboard.down(down[-1])
            pause = KEY_REPEAT[1]
    finally:
        for key in reversed(down):
            page.keyboard.up(key)


def brief(action, request):
    """Whether an action's effect is there almost at once: a scroll, a key
    that moves. Enter, Space and a letter can act like a click."""
    return action == "scroll" or (action == "key" and request.get("key") in KEYS - {"Enter", "Space"})


def quiet(page, traffic, short=False):
    """Until the page shows an action's effect. Waiting up to 2 s for the
    network to rest does not do: pages with tracking, polling or a websocket
    never rest (a click took a median 1.9 s in Prod), and a page that had
    rested once got no wait at all, so its answer could come before a menu
    opened. A navigation of the tab (Traffic) loads (loaded); else the page
    has not changed for QUIET_MS since the action (HIT_JS's watch, a
    MutationObserver from before the action) and no request it started is
    open, at most QUIET_SECONDS; ``short`` (a scroll, most keys) for
    BRIEF_QUIET_MS, at most BRIEF_SECONDS. ``page`` is the document the
    watch is on: the tab's (traffic.page), or a frame's for a ref in one."""
    still, most = (BRIEF_QUIET_MS, BRIEF_SECONDS) if short else (QUIET_MS, QUIET_SECONDS)
    deadline, fresh = time.monotonic() + most, True
    while True:
        if traffic.navigation is not None:
            traffic.until_committed()
            loaded(traffic.page)
            return
        try:
            idle = _whole(page.evaluate(QUIET_JS, fresh))
        except Exception:
            # Its document went with a navigation, or its frame left the page.
            idle = None
        if idle is None:
            loaded(page)
            if page is not traffic.page:
                # A frame that left (a dialog closed) or loads anew: the page around it may still change.
                with contextlib.suppress(Exception):
                    traffic.page.wait_for_timeout(still)
            return
        fresh = False
        left = deadline - time.monotonic()
        if left < 0.001 or (idle >= still and not traffic.open):
            return
        # Until it would have rested that long, or a while when a request is open.
        pause = min(max(POLL_SECONDS, (still - idle) / 1000), left)
        try:
            page.wait_for_timeout(max(1, round(pause * 1000)))
        except Exception:
            if page is not traffic.page:
                # Its frame left the page meanwhile: the page around it may still change.
                with contextlib.suppress(Exception):
                    traffic.page.wait_for_timeout(still)
            return


def saved_sign_in(page):
    """Whether the browser holds cookies for the page's address, "yes" or
    "no"; None for a page with no web address or when it cannot tell. Only
    that: never a cookie's name, value or their number. Said as cookies, not
    as a sign-in: consent and bot-protection cookies are cookies too."""
    url = str(page.url or "")
    if not url.startswith(("http://", "https://")):
        return None
    try:
        return "yes" if page.context.cookies([url]) else "no"
    except Exception:
        return None


def header(page):
    try:
        title = page.title()
    except Exception:
        title = ""
    lines = [f'Page: "{title}"', f"URL: {page.url}"]
    tab = tab_line(page)
    if tab:
        lines.append(tab)
    saved = saved_sign_in(page)
    if saved:
        lines.append(f"Cookies saved for this site: {saved}")
    return "\n".join(lines)


def tab_line(page):
    """Which tab of how many ``page`` is, once there is more than one: the
    browser is shared, and tabs the user or an earlier message opened were
    out of sight until a call of tabs."""
    try:
        pages = list(page.context.pages)
        number = pages.index(page) + 1
    except Exception:
        return ""
    return f"Tab {number} of {len(pages)} (tabs lists them)" if len(pages) > 1 else ""


# Text outside read's list below this many characters is the labels around
# its elements, no text to read (unlisted_line).
UNLISTED_TEXT_CHARS = 200


def unlisted_line(unlisted):
    """read's last line: what the page shows that its list leaves out
    (SNAPSHOT_JS ``unlisted``), or ""."""
    if not isinstance(unlisted, dict):
        return ""
    parts = []
    text = unlisted.get("text")
    if type(text) is int and text >= UNLISTED_TEXT_CHARS:
        parts.append(f"about {round(text, -2) if text >= 1000 else text:,} characters of text (action text)")
    seen = []
    for key, one, many in (("pictures", "picture", "pictures"), ("canvas", "canvas", "canvases"),
                           ("video", "video", "videos")):
        count = unlisted.get(key)
        if type(count) is int and count > 0:
            seen.append(f"{count} {one if count == 1 else many}")
    if seen:
        parts.append(", ".join(seen) + " (screenshot)")
    return "(not listed: " + "; ".join(parts) + ")" if parts else ""


def page_lines(page, frames="front", unlisted=None):
    """read's lines of the page; ``frames``: "all" reads the elements of
    every frame (the action read), "front" only of a frame over the page (a
    consent dialog; after every action), "none" of none (find).
    ``unlisted`` (a dict) gets what the list leaves out of the page itself."""
    try:
        with open(REF_COUNTER, encoding="utf-8") as handle:
            start = int(handle.read().strip() or 0)
    except (OSError, ValueError):
        start = 0
    result = page.evaluate(SNAPSHOT_JS, snapshot_arg(start))
    lines, count = result["lines"], result["count"]
    if unlisted is not None and isinstance(result.get("unlisted"), dict):
        unlisted.update(result["unlisted"])
    if frames != "none":
        allowed = None if frames == "all" else front_frames(lines)
        refs = {}
        lines, count = with_frames(page.main_frame, lines, count, allowed=allowed, refs=refs)
        if refs:
            remember_frames(refs)
    if count != start:
        os.makedirs(os.path.dirname(REF_COUNTER), exist_ok=True)
        with open(REF_COUNTER, "w", encoding="utf-8") as handle:
            handle.write(str(count))
    return lines


def front_frames(lines):
    """The marks of the frames read lists over the page."""
    keys, over = set(), False
    for line in lines:
        if line == OVER_PAGE:
            over = True
        elif line == UNDER_IT:
            over = False
        elif over and (found := FRAME_LINE.match(line)):
            keys.add(found.group(1))
    return keys


def remember_frames(refs):
    """Which frame each ref of a frame was read in (its address), so that
    element looks there and nowhere else: another frame or the page holding
    the same mark never gets the text, and a frame that hangs is not asked."""
    known = frame_refs()
    known.update(refs)
    keep = dict(list(known.items())[-FRAME_REFS_KEPT:])
    os.makedirs(os.path.dirname(FRAME_REFS), exist_ok=True)
    with open(FRAME_REFS, "w", encoding="utf-8") as handle:
        json.dump(keep, handle)


def frame_refs():
    try:
        with open(FRAME_REFS, encoding="utf-8") as handle:
            known = json.load(handle)
    except (OSError, ValueError):
        return {}
    return {str(ref): str(url) for ref, url in known.items()} if isinstance(known, dict) else {}


def frame_hidden(frame):
    """Whether ``frame`` or a frame it lies in is the workspace itself."""
    for _ in range(FRAME_DEPTH + 8):
        if frame is None:
            return False
        if own_computer(str(getattr(frame, "url", "") or ""), LOCAL_PORTS):
            return True
        frame = getattr(frame, "parent_frame", None)
    return True


# A frame's elements in read: the consent dialog of many sites is a frame,
# and opening its address leaves the page; on bild.de three clicks at x,y
# missed its "Alle akzeptieren", and the agent gave up on the page. The
# elements of a frame of at least FRAME_MIN_PIXELS each way come under its
# line with refs like the page's own (element finds them in any frame), at most
# FRAMES_READ frames of one page, FRAME_LINES lines each, FRAME_DEPTH deep.
# A frame that hangs holds its read (Playwright gives an evaluate no time
# limit), so only the action read reads every frame; the read after an
# action reads a frame only over the page. FRAME_REFS keeps which frame
# each such ref came from (element).
FRAME_LINE = re.compile(r"frame (f\d+) (\d+)x(\d+) (.*)$")
FRAME_MIN_PIXELS = 40
FRAMES_READ = 8
FRAME_LINES = 80
FRAME_DEPTH = 2
FRAME_REFS = os.path.join(STATE, "frame-refs.json")
FRAME_REFS_KEPT = 2000
OUTSIDE_MAIN = "(outside the main content: header, navigation, footer)"
OVER_PAGE = "(over the page:)"
UNDER_IT = "(the page under it:)"
REF_AT_START = re.compile(r"\s*\[(e\d+)\] ")


def with_frames(frame, lines, count, depth=1, budget=None, allowed=None, refs=None):
    """``(lines, count)``: read's lines of ``frame`` with each frame's line
    followed by that frame's own elements, numbered on from ``count``;
    ``allowed``: the marks of the frames to read (None: all), ``refs`` gets
    each ref read in a frame with its frame's address."""
    budget = budget if budget is not None else [FRAMES_READ]
    refs = refs if refs is not None else {}
    children = {}
    for child in frame.child_frames:
        try:
            marked = child.frame_element().get_attribute("data-consens-frame")
        except Exception:
            continue
        if marked:
            children[marked] = child
    out = []
    for line in lines:
        found = FRAME_LINE.match(line)
        if not found:
            out.append(line)
            continue
        key, width, height, src = found.group(1), int(found.group(2)), int(found.group(3)), found.group(4)
        child = children.get(key)
        if min(width, height) < FRAME_MIN_PIXELS:
            out.append(f"frame {src}")
            continue
        if allowed is not None and key not in allowed:
            out.append(f"frame {src} (read lists its elements)")
            continue
        if child is None or budget[0] <= 0:
            out.append(f"frame {src} (not read)")
            continue
        if frame_hidden(child):
            out.append(f"frame {src} (the workspace's own, which you do not read)")
            continue
        budget[0] -= 1
        try:
            inner = child.evaluate(SNAPSHOT_JS, snapshot_arg(count))
        except Exception:
            out.append(f"frame {src} (its content could not be read)")
            continue
        count = inner["count"]
        inner_lines = [item for item in inner["lines"] if item not in (OUTSIDE_MAIN, OVER_PAGE, UNDER_IT)]
        for item in inner_lines:
            if found_ref := REF_AT_START.match(item):
                refs[found_ref.group(1)] = str(child.url or "")
        if depth < FRAME_DEPTH:
            inner_lines, count = with_frames(child, inner_lines, count, depth + 1, budget, refs=refs)
        else:
            inner_lines = [item for item in inner_lines if not FRAME_LINE.match(item)]
        if not inner_lines:
            out.append(f"frame {src} (nothing to act on in it)")
            continue
        out.append(f"frame {src}, its elements:")
        out.extend("  " + item for item in inner_lines[:FRAME_LINES])
        if len(inner_lines) > FRAME_LINES:
            out.append(f"  (… {len(inner_lines) - FRAME_LINES} more in this frame)")
    return out, count


def paged(lines, offset, limit_chars):
    """Lines from ``offset`` up to ``limit_chars``, and how many follow."""
    shown, size = [], 0
    for line in lines[offset:]:
        if size + len(line) + 1 > limit_chars and shown:
            break
        shown.append(line)
        size += len(line) + 1
    rest = len(lines) - offset - len(shown)
    return shown, rest


def read_text(page, offset=0, limit=READ_CHARS, frames="front", keep=False):
    """The page's head and read's lines from ``offset`` (``frames``: see
    page_lines); with ``keep`` the agent's look at it, for the next action's
    answer (after_text)."""
    if hidden(page):
        return hidden_text(page)
    unlisted = {}
    lines = page_lines(page, frames, unlisted=unlisted)
    if keep:
        remember(page, lines)
    return shown_to_agent(page, listed_text(page, lines, offset, limit, unlisted=unlisted))


# An element's line in an answer: read's line, a frame's element indented
# under its frame, a find's place or a change marked + or ~ (or unmarked,
# where it is). Gone lines (-) name an element as it was.
SHOWN_REF = re.compile(r"^(?:[+~ ] )? *\[(e\d+)\] ", re.M)


def shown_to_agent(page, text):
    """``text``, once the elements whose lines it shows have what the
    snapshot saw of them as their key (SHOWN_JS): in the page's own document
    or in the frame read found them in (remember_frames). Elements out of the
    part shown keep the key of the last answer that showed them."""
    refs = list(dict.fromkeys(SHOWN_REF.findall(text)))
    if not refs:
        return text
    known, groups = frame_refs(), {}
    for ref in refs:
        groups.setdefault(known.get(ref), []).append(ref)
    for address, group in groups.items():
        try:
            documents = [page] if address is None else [
                frame for frame in page.frames
                if frame != page.main_frame and str(frame.url or "") == address and not frame_hidden(frame)]
        except Exception:
            continue
        for document in documents:
            try:
                document.evaluate(SHOWN_JS, [group, STEP])
            except Exception:
                # A page or frame going away keeps its keys: an action then
                # finds its ref stale or gone, never another element.
                continue
    return text


def listed_text(page, lines, offset, limit, unlisted=None):
    shown, rest = paged(lines, offset, limit)
    out = [header(page), "\n".join(shown) if shown else
           "(no headings or elements to act on; read the page with the action text)"]
    if rest > 0:
        out.append(f"(… {rest} more lines: read with offset {offset + len(shown)})")
    left_out = unlisted_line(unlisted)
    if left_out:
        out.append(left_out)
    return "\n".join(out)


# The page after an action: read's list again after every action, up to
# 4,000 characters, also after a type without Enter, a key or a scroll, was
# about 950 tokens of repetition per step, and a menu that opened past them
# took a read with an offset. So the whole list comes after a navigation (another address, another tab,
# FULL_AFTER), the first time and when the last look is older than
# LOOK_SECONDS; on the page the agent looked at last only the lines that
# changed since (+ new, ~ changed, - gone, by their refs: a ref names its
# element or none, see SNAPSHOT_JS), the whole list again when more than half
# of it changed (another document at the same address). After a scroll the
# elements in view come first: read's list does not depend on the view.
FULL_AFTER = frozenset({"open", "back", "forward", "tab"})


def remember(page, lines):
    """The agent's look at ``page`` (read's ``lines``), kept in LOOKED: the
    resident helper and a call of its own both answer from it."""
    try:
        os.makedirs(os.path.dirname(LOOKED), exist_ok=True)
        with open(LOOKED + ".new", "w", encoding="utf-8") as handle:
            json.dump({"url": str(page.url), "at": time.time(), "lines": list(lines)}, handle)
        os.replace(LOOKED + ".new", LOOKED)
    except (OSError, TypeError, ValueError):
        pass


def remembered(page):
    """read's lines at the agent's last look, when it was at ``page``'s
    address within LOOK_SECONDS; else None."""
    try:
        with open(LOOKED, encoding="utf-8") as handle:
            look = json.load(handle)
        at = float(look["at"])
    except (OSError, ValueError, TypeError, KeyError):
        return None
    if look.get("url") != str(page.url) or not 0 <= time.time() - at <= LOOK_SECONDS:
        return None
    lines = look.get("lines")
    return [line for line in lines if isinstance(line, str)] if isinstance(lines, list) else None


# A frame's line in read (with_frames): its address, then whether its
# elements follow, or why not. Read after an action, a frame not over the
# page is "(read lists its elements)" where read listed them.
FRAME_HEAD = re.compile(r"(\s*)frame (.+?)(, its elements:| \((?:read lists its elements|not read|the browser's own "
                        r"computer, which you do not read|its content could not be read|nothing to act on in it)\))?")
FRAME_UNREAD = (" (read lists its elements)", " (not read)", " (its content could not be read)")


def outline(lines):
    """read's lines as changes compares them: each with its ref, the key
    of a frame's line (its depth, its address and how many such came before)
    and whether its elements were read, the frames it lies in, and the lines
    that say where it is (over the page, its frames' lines)."""
    items, stack, over, seen = [], [], None, {}
    for index, line in enumerate(lines):
        indent = len(line) - len(line.lstrip(" "))
        while stack and stack[-1][0] >= indent:
            stack.pop()
        if line == OVER_PAGE:
            over = index
        elif line == UNDER_IT:
            over = None
        head, key = FRAME_HEAD.fullmatch(line), None
        if head:
            base = (indent, head.group(2))
            seen[base] = seen.get(base, 0) + 1
            key = (*base, seen[base])
        found = REF_AT_START.match(line)
        items.append({"line": line, "ref": found.group(1) if found else None, "key": key,
                      "unread": bool(head) and (head.group(3) or "") in FRAME_UNREAD,
                      "frames": {frame for _, frame, _ in stack},
                      "where": ([over] if over is not None and over != index else []) + [at for _, _, at in stack]})
        if head:
            stack.append((indent, key, index))
    return items


def changes(before, after, shown=()):
    """What changed from read's lines ``before`` to ``after``: ``[(mark,
    line)]``, new (+) and changed (~) in the page's order, then the gone
    (-) as they were, each after the lines that say where it is (mark " ":
    over the page, its frame's line) unless those are marked themselves.
    An element's line goes by its ref, a frame's by its address, a
    heading's and the like by its text. The elements of a frame not read
    now (after an action read reads a frame only over the page) are
    neither new nor gone, a frame's other wording no change, and a frame
    that went goes as one line. ``shown``: lines of ``after`` the answer
    lists anyway (in view after a scroll), not marked again."""
    old, new = outline(before), outline(after)
    unread = {item["key"] for item in new if item["unread"]}
    new_refs = {item["ref"] for item in new if item["ref"]}
    new_keys = {item["key"] for item in new if item["key"]}
    old_refs = {item["ref"]: item["line"] for item in old if item["ref"] and not item["frames"] & unread}
    old_keys = {item["key"] for item in old if item["key"]}
    plain = {}
    for item in old:
        if not (item["ref"] or item["key"]):
            plain[item["line"]] = plain.get(item["line"], 0) + 1
    marks = {}
    for index, item in enumerate(new):
        if item["line"] in shown and (item["ref"] or item["key"]):
            continue
        if item["ref"]:
            if item["ref"] not in old_refs:
                marks[index] = "+"
            elif old_refs[item["ref"]] != item["line"]:
                marks[index] = "~"
        elif item["key"]:
            if item["key"] not in old_keys:
                marks[index] = "+"
        elif plain.get(item["line"]):
            plain[item["line"]] -= 1
        elif item["line"] not in shown:
            marks[index] = "+"
    gone_frames = old_keys - new_keys
    gone = {}
    for index, item in enumerate(old):
        if item["frames"] & (unread | gone_frames):
            continue
        if (item["ref"] and item["ref"] not in new_refs) or (item["key"] and item["key"] in gone_frames):
            gone[index] = "-"
        elif not (item["ref"] or item["key"]) and plain.get(item["line"]):
            plain[item["line"]] -= 1
            gone[index] = "-"
    out = []
    for items, marked in ((new, marks), (old, gone)):
        said = set()
        for index in sorted(marked):
            for at in items[index]["where"]:
                if at not in said and at not in marked:
                    out.append((" ", items[at]["line"]))
                    said.add(at)
            out.append((marked[index], items[index]["line"]))
            said.add(index)
    return out


def marked_only(marked):
    """Of changes' answer: the lines that changed, without the lines that say where."""
    return [entry for entry in marked if entry[0] != " "]


def counted(lines):
    return "1 line" if len(lines) == 1 else f"{len(lines)} lines"


# What of read's list is in view: the refs of the elements and the
# headings as read words them (SNAPSHOT_JS). In view means in the window and
# in every box around it that cuts off its content (overflow): the rows a
# chat list scrolled out of its box are not, though the window holds their
# place. A fixed element leaves the boxes around it.
IN_VIEW_JS = r"""
() => {
  const clean = text => (text || '').replace(/\s+/g, ' ').trim();
  const clip = (text, size) => text.length > size ? text.slice(0, size - 1) + '…' : text;
  const styles = new Map();
  const style = node => {
    if (!styles.has(node)) {
      const computed = getComputedStyle(node);
      const cut = /^(hidden|clip|auto|scroll|overlay)$/;
      styles.set(node, {fixed: computed.position === 'fixed', cuts: computed.display !== 'contents' &&
        (cut.test(computed.overflowX) || cut.test(computed.overflowY))});
    }
    return styles.get(node);
  };
  // The DOM's own getters: a form's field named parentElement shadows the
  // form's (HIT_JS).
  const parentOf = Object.getOwnPropertyDescriptor(Node.prototype, 'parentElement').get;
  const rect = node => Element.prototype.getBoundingClientRect.call(node);
  const seen = el => {
    const box = rect(el);
    if (!(box.width > 0 && box.height > 0 && box.bottom > 0 && box.right > 0 && box.top < innerHeight &&
          box.left < innerWidth)) return false;
    for (let node = el, steps = 0; node && node !== document.body && node !== document.documentElement &&
         steps < 200; node = parentOf.call(node), steps += 1) {
      if (node !== el && style(node).cuts) {
        const around = rect(node);
        if (box.bottom <= around.top || box.top >= around.bottom || box.right <= around.left ||
            box.left >= around.right) return false;
      }
      if (style(node).fixed) break;
    }
    return true;
  };
  const refs = [], headings = [];
  for (const el of document.querySelectorAll('[data-consens-ref]')) {
    if (seen(el)) refs.push(el.getAttribute('data-consens-ref'));
  }
  for (const el of document.querySelectorAll('h1, h2, h3, h4, h5, h6, [role=heading]')) {
    if (seen(el) && clean(el.innerText)) headings.push('heading "' + clip(clean(el.innerText), 200) + '"');
  }
  return {refs, headings};
}
"""


def in_view(page, lines):
    """read's ``lines`` that are in view now, or None when the page cannot tell."""
    try:
        seen = page.evaluate(IN_VIEW_JS)
        refs = {ref for ref in seen["refs"] if isinstance(ref, str)}
        headings = {heading for heading in seen["headings"] if isinstance(heading, str)}
    except Exception:
        return None
    return [line for line in lines if ((found := REF_AT_START.match(line)) and found.group(1) in refs)
            or line.strip() in headings]


def after_text(page, action):
    """The page after ``action``: its head, then the whole list or what
    changed since the agent's last look (see FULL_AFTER), and this look kept
    for the next. Its frames as read reads them after an action: only one
    over the page with its elements (page_lines)."""
    if hidden(page):
        return hidden_text(page)
    return shown_to_agent(page, changed_text(page, action))


def changed_text(page, action):
    """after_text's answer, before its elements' keys are kept."""
    lines = page_lines(page)
    before = None if action in FULL_AFTER else remembered(page)
    remember(page, lines)
    shown = in_view(page, lines) if action == "scroll" else None
    marked = None if before is None else changes(before, lines, shown or ())
    most = marked is not None and len(marked_only(marked)) * 2 > len(lines)
    if shown is not None:
        return scrolled_text(page, lines, shown, None if most else marked, most)
    if marked is None or most or sum(len(line) + 1 for line in lines) <= WHOLE_BELOW_CHARS:
        return listed_text(page, lines, 0, AFTER_ACTION_CHARS)
    if not marked:
        return (f"{header(page)}\nThe page's headings and elements are as at your last look "
                f"({counted(lines)}; read lists them).")
    part, rest = paged([f"{mark} {line}" for mark, line in marked], 0, AFTER_ACTION_CHARS)
    out = [header(page), f"Changed since your last look at this page ({CHANGE_MARKS}; read lists all "
                         f"{counted(lines)}):", *part]
    if rest > 0:
        out.append(f"(… {rest} more lines of changes; read lists the page)")
    return "\n".join(out)


CHANGE_MARKS = "+ new, ~ changed, - gone, unmarked: where"


def scrolled_text(page, lines, shown, marked, most):
    """After a scroll: what is in view now, then what changed elsewhere."""
    out = [header(page)]
    if shown:
        part, rest = paged(shown, 0, AFTER_ACTION_CHARS)
        out += [f"In view now ({len(shown)} of {counted(lines)}; read lists all):", *part]
        if rest > 0:
            out.append(f"(… {rest} more in view; read lists the page)")
    else:
        out.append(f"No heading or element of the page is in view now ({counted(lines)}; read lists them).")
    if most:
        out.append("Most of the page changed since your last look; read lists it.")
    elif marked:
        part, more = paged([f"{mark} {line}" for mark, line in marked], 0, AFTER_ACTION_CHARS // 2)
        out += [f"Changed elsewhere since your last look ({CHANGE_MARKS}):", *part]
        if more > 0:
            out.append(f"(… {more} more lines of changes; read lists the page)")
    return "\n".join(out)


# text: the main content's text and the whole page's, so the main content
# comes first as in read (else Wikipedia's text began with its menus).
TEXT_JS = r"""
() => {
  const main = document.querySelector('main, [role=main]');
  return {main: main ? main.innerText || '' : '', all: (document.body || document.documentElement).innerText || ''};
}
"""


def page_text(page, offset):
    if hidden(page):
        return hidden_text(page)
    texts = page.evaluate(TEXT_JS)
    split = lambda text: [line.strip() for line in str(text or "").splitlines() if line.strip()]
    main, lines = split(texts.get("main")), split(texts.get("all"))
    if main:
        # The rest of the page after it, without the main content's lines again.
        inside = set(main)
        rest = [line for line in lines if line not in inside]
        lines = main + (["(outside the main content: header, navigation, footer)"] + rest if rest else [])
    shown, rest = paged(lines, offset, TEXT_CHARS)
    out = [header(page), "\n".join(shown) if shown else "(the page shows no text)"]
    if rest > 0:
        out.append(f"(… {rest} more lines: text with offset {offset + len(shown)})")
    return "\n".join(out)


def find_query(request):
    """find's text with its whitespace folded, or Refused. A byte order mark
    counts as space, as it does to the page's search (FIND_JS)."""
    query = " ".join(str(request.get("text") or "").replace("\ufeff", " ").split())
    if not 1 <= len(query) <= FIND_CHARS:
        raise Refused(f"find needs text, 1 to {FIND_CHARS} characters.")
    return query


def listed_refs(lines):
    """The refs of read's lines (an element's line starts with its ref)."""
    return [match.group(1) for match in (re.match(r"\[(e\d+)\] ", line) for line in lines) if match]


# An element's line of read: its ref and its name, '[e12] link "Name" ...'.
ELEMENT_NAME = re.compile(r'\[(e\d+)\] [^"]*"(.*?)"(?= |$)')


def find_text(page, query):
    """Where ``query`` stands in what the page shows (any case): the first
    FIND_MATCHES places, each with the page around it and the ref of the
    element it lies in when read lists one. The refs come from read itself,
    so they are the ones read gives."""
    lines = page_lines(page, frames="none")
    found = page.evaluate(FIND_JS, {"query": query, "refs": listed_refs(lines), "limit": FIND_MATCHES,
                                    "around": FIND_AROUND})
    total, matches = int(found.get("total") or 0), found.get("matches") or []
    # Elements whose name holds it (a search box named only by its label or
    # placeholder is in no page text), as read lists them.
    seen = {str(match.get("ref") or "") for match in matches}
    named = [line for line in lines if (name := ELEMENT_NAME.match(line)) and name.group(1) not in seen
             and query.casefold() in name.group(2).casefold()][:FIND_MATCHES]
    out = [header(page)]
    if not total and not named:
        out.append(f'"{query}" is neither in the text the page shows nor in the name of an element.')
        return "\n".join(out)
    if total:
        counted = "1 match" if total == 1 else f"{total} matches"
        out.append(f'{counted} for "{query}"' + (f", the first {len(matches)}:" if total > len(matches) else ":"))
    for match in matches:
        ref = str(match.get("ref") or "")
        out.append((f"[{ref}] " if ref else "") + f'"{match.get("snippet") or ""}"')
    if named:
        out.append(f'Elements whose name holds "{query}":')
        out.extend(named)
    return shown_to_agent(page, "\n".join(out))


def element(page, ref):
    """The element read gave ``ref``: on the page, or in the frame read
    found it in (remember_frames), never in one that is the workspace's own."""
    return located(page, ref)[1]


def located(page, ref):
    """``(frame, element)`` for ``ref`` (element): the frame it lies in,
    None for the page's own document."""
    if not isinstance(ref, str) or not ref.startswith("e") or not ref[1:].isdigit():
        raise Refused(f"{ref} is no ref: take one from read (like e12).")
    address = frame_refs().get(ref)
    if address is None:
        frames = [page.main_frame]
    else:
        frames = [frame for frame in page.frames
                  if frame != page.main_frame and str(frame.url or "") == address and not frame_hidden(frame)]
    for frame in frames:
        locator = frame.locator(f'[data-consens-ref="{ref}"]')
        if locator.count():
            target = locator.first
            try:
                kept, now = target.evaluate(KEY_CHECK_JS, STEP)
            except Exception:
                kept = now = None
            if kept and now != kept:
                # The page drew other content into the element (KEY_JS).
                raise StaleRef(f"{ref} shows something else now than when you read it: the page reused its element. "
                               "The page as it is now:")
            return (None if address is None else frame), target
    # The page as it is now follows (on_failure), which saves the agent a read.
    raise StaleRef(f"{ref} is not on the page any more (it changed). The page as it is now:")


def point(x, y):
    """x, y as whole pixels of the viewport, or Refused."""
    if not all(type(value) is int and 0 <= value <= MAX_COORDINATE for value in (x, y)):
        raise Refused(f"A place needs x and y, whole pixels of the screenshot (0 to {MAX_COORDINATE}).")
    return x, y


def drag(page, strokes, seen=None):
    """Each stroke: press the mouse at its first point, move through the
    others, release at the last (drawing, a slider, drag and drop). Between
    two points the mouse moves in small steps, as a hand would, so a canvas
    gets a line and not two dots. ``seen`` takes what lay at the first
    stroke's press and release points (look_at)."""
    if not isinstance(strokes, list) or not 1 <= len(strokes) <= MAX_STROKES:
        raise Refused(f"drag needs strokes: 1 to {MAX_STROKES}, each a list of x,y points of the screenshot.")
    total = 0
    paths = []
    for stroke in strokes:
        if not isinstance(stroke, list) or not 2 <= len(stroke) <= MAX_STROKE_POINTS:
            raise Refused(f"Each stroke needs 2 to {MAX_STROKE_POINTS} points.")
        paths.append([point(*pair) if isinstance(pair, list) and len(pair) == 2 else point(None, None)
                      for pair in stroke])
        total += len(stroke)
    if total > MAX_POINTS:
        raise Refused(f"At most {MAX_POINTS} points in one drag.")
    for number, path in enumerate(paths):
        page.mouse.move(*path[0])
        if number == 0 and seen is not None:
            seen.append(look_at(page, [path[0], path[-1]], first_of=len(paths)))
        page.mouse.down()
        last = path[0]
        for x, y in path[1:]:
            steps = max(1, int(max(abs(x - last[0]), abs(y - last[1])) / DRAG_STEP_PIXELS))
            page.mouse.move(x, y, steps=steps)
            last = (x, y)
        page.mouse.up()
    count = "1 stroke" if len(paths) == 1 else f"{len(paths)} strokes"
    return f"Dragged {count} ({total} points)."


def look_at(page, points, first_of=1, refs=()):
    """Before an action on the page in front (for a click or drag at x,y
    with the mouse at its first point): a watch on the page (HIT_JS), what
    lies at each point, and where a point lies on a canvas, a frame or a
    video, the picture around it; ``refs`` are the elements the action is
    on. For quiet and for hit_report once the action's effect is there;
    None for a page the agent does not read or one that cannot tell, and the
    action goes on all the same."""
    if hidden(page):
        return None
    points = [tuple(pair) for pair in points]
    try:
        found = page.evaluate(HIT_JS, {"mode": "before", "points": [list(pair) for pair in points],
                                       "limit": CHANGES_SHOWN, "refs": [str(ref) for ref in refs]})
        view = (_whole(found["view"][0]), _whole(found["view"][1]))
        hits = list(found["at"])[:len(points)] if isinstance(found["at"], list) else []
    except Exception:
        return None
    if None in view:
        return None
    hits += [None] * (len(points) - len(hits))
    pictures = [around(page, x, y, view) if isinstance(hit, dict) and hit.get("drawn") is True else None
                for (x, y), hit in zip(points, hits)]
    return {"page": page, "points": points, "hits": hits, "view": view, "pictures": pictures, "strokes": first_of}


def around(page, x, y, view):
    """The PNG of the view PICTURE_AROUND pixels around x,y, or None."""
    left, top = max(0, x - PICTURE_AROUND), max(0, y - PICTURE_AROUND)
    width, height = min(view[0], x + PICTURE_AROUND) - left, min(view[1], y + PICTURE_AROUND) - top
    if width <= 0 or height <= 0:
        return None
    try:
        # The caret as it is: hiding it, Playwright sets every field's style,
        # which the watch on the page (HIT_JS) counted as a change.
        # At most PICTURE_SECONDS: Playwright waits for the page's fonts, by
        # default up to 30 s, which a stalled web font takes.
        return page.screenshot(type="png", clip={"x": left, "y": top, "width": width, "height": height},
                               caret="initial", timeout=PICTURE_SECONDS * 1000)
    except Exception:
        return None


def _said(value, size):
    """A string of HIT_JS's answer, at most ``size`` characters: the page
    answers it, so nothing of another type gets through."""
    return " ".join(value.split())[:size] if isinstance(value, str) else ""


def _whole(value):
    """A whole number of HIT_JS's answer, or None: Playwright brings the
    page's Infinity and NaN as floats, which int() refuses."""
    if type(value) is int:
        return value
    if type(value) is float and math.isfinite(value):
        return int(value)
    return None


def _items(value, size):
    """The first ``size`` objects of a list in HIT_JS's answer."""
    return [item for item in value if isinstance(item, dict)][:size] if isinstance(value, list) else []


def hit_words(item, with_box=True):
    """An element as HIT_JS describes it: div#board.piece.wn "name" [e12]
    (box x 300-375, y 585-660), its box in the screenshot's pixels."""
    words = _said(item.get("tag"), 200) or "element"
    name, ref = _said(item.get("name"), 60), _said(item.get("ref"), 12)
    if name:
        words += f' "{name}"'
    if re.fullmatch(r"e\d{1,8}", ref):
        words += f" [{ref}]"
    box = [_whole(value) for value in item.get("box")] if isinstance(item.get("box"), list) else []
    if with_box and len(box) == 4 and None not in box:
        left, top, right, bottom = box
        words += f" (box x {left}-{right}, y {top}-{bottom})" if right > left and bottom > top else " (not shown)"
    return words


def change_words(how):
    """How HIT_JS saw an element change: new, moved, or what of it changed
    (its attributes' names, "text")."""
    return how if how in {"new", "moved"} else f"{how} changed" if how else "changed"


def hit_report(seen, page):
    """What a click or drag at x,y met (look_at) and what changed after it,
    once the page settled: lines for the action's answer, or "". An action
    on a ref in a frame was watched there: its changes are the frame's,
    their boxes in the frame."""
    if not seen:
        return ""
    lines = []
    width, height = seen["view"]
    names = ["At"] if len(seen["points"]) == 1 else ["Pressed at", "Released at"]
    of = " (the first stroke)" if seen["strokes"] > 1 else ""
    for name, (x, y), hit in zip(names, seen["points"], seen["hits"]):
        if not isinstance(hit, dict):
            lines.append(f"{name} {x},{y}{of}: nothing, " + (
                f"it lies outside the page's view ({width}x{height})." if x >= width or y >= height
                else "no element there."))
            continue
        line = f"{name} {x},{y}{of}: {hit_words(hit)}"
        if isinstance(hit.get("in"), dict):
            line += f", in {hit_words(hit['in'])}"
        lines.append(line + ".")
    acted = seen["page"]
    if page is not seen.get("tab", acted):
        lines.append("Another tab is in front now.")
        return "\n".join(lines)
    framed = acted is not seen.get("tab", acted)
    if framed and _detached(acted):
        lines.append("Its frame left the page after it.")
        return "\n".join(lines)
    if hidden(acted):
        # It led to the workspace itself: nothing of it, as in read.
        return "\n".join(lines)
    try:
        changes = acted.evaluate(HIT_JS, {"mode": "after", "points": [list(pair) for pair in seen["points"]],
                                          "limit": CHANGES_SHOWN})
    except Exception:
        return "\n".join(lines)
    if not isinstance(changes, dict):
        lines.append("Its frame loaded anew after it." if framed else "The page loaded anew after it.")
        return "\n".join(lines)
    listed = _items(changes.get("changed"), CHANGES_SHOWN)
    removed = _items(changes.get("removed"), REMOVED_SHOWN)
    count = _whole(changes.get("count"))
    count = len(listed) + len(removed) if count is None else count
    if count <= 0:
        lines.append("No element of its frame changed after it." if framed else
                     "No element of the page changed after it.")
    else:
        said = ("Changed in its frame after it (boxes in the frame): " if framed else "Changed after it: ") + (
            "1 element" if count == 1 else f"{count} elements")
        if listed:
            said += (", nearest first: " if len(listed) > 1 else ": ") + "; ".join(
                f"{hit_words(item)} {change_words(_said(item.get('how'), 60))}" for item in listed)
        if removed:
            said += ("; removed: " if listed else ", removed: ") + "; ".join(hit_words(item, with_box=False)
                                                                           for item in removed)
        lines.append(said + ".")
    for (x, y), before in zip(seen["points"], seen["pictures"]):
        if before is not None:
            after = around(acted, x, y, seen["view"])
            if after is not None:
                lines.append(f"The picture around {x},{y} {'did not change' if after == before else 'changed'}.")
    return "\n".join(lines)


def _detached(frame):
    try:
        return bool(frame.is_detached())
    except Exception:
        return False


def safe_name(name):
    """A download's file name without folders or odd characters."""
    name = re.sub(r"[^\w.\- ]", "_", os.path.basename(str(name or "").replace("\\", "/"))).strip(". ")
    return name[:120] or "download"


def free_path(folder, name):
    os.makedirs(folder, exist_ok=True)
    stem, dot, ext = name.rpartition(".") if "." in name else (name, "", "")
    path, number = os.path.join(folder, name), 2
    while os.path.exists(path):
        path = os.path.join(folder, f"{stem} ({number}){dot}{ext}")
        number += 1
    return path


def keep_downloads(caught):
    """The downloads this action started, saved in DOWNLOADS once complete;
    their names."""
    names = []
    for download in caught:
        path = free_path(DOWNLOADS, safe_name(download.suggested_filename))
        try:
            download.save_as(path)
        except Exception:
            continue
        names.append(os.path.basename(path))
    return names


# localhost is the agent's on the ports its user listens on (agent_ports):
# a page there is the agent's own server, any other
# port is not its to read.
LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1"}
OWN_COMPUTER = ("This page is the workspace's own (a file, the browser's own pages, a private network or a localhost "
                "port none of your servers listens on), which you do not read. Open a page of the web, or "
                "http://localhost:<port> where your server listens.")
# The ports the agent's servers listen on, as this request found them (run).
LOCAL_PORTS = set()
# The agent's user (agent_vm.AGENT_UID) and where Linux lists the listening sockets.
AGENT_UID = 1500
SOCKET_TABLES = ("/proc/net/tcp", "/proc/net/tcp6")


def agent_ports(tables=SOCKET_TABLES, uid=AGENT_UID):
    """The TCP ports the agent's user listens on (state 0A), from 1024 up,
    and no other user on any address: what localhost in the browser may show
    of it. The kernel's own table, never what a page or a process says of
    itself. Ports another user listens on too go: the agent's listener on
    127.0.0.2 made another user's server on 127.0.0.1 with the same port
    readable as localhost."""
    ports, others = set(), set()
    for table in tables:
        try:
            with open(table, encoding="ascii") as handle:
                rows = handle.read().splitlines()[1:]
        except OSError:
            continue
        for row in rows:
            fields = row.split()
            if len(fields) < 8 or fields[3] != "0A":
                continue
            try:
                port = int(fields[1].rsplit(":", 1)[1], 16)
            except (IndexError, ValueError):
                continue
            if fields[7] != str(uid):
                others.add(port)
            elif port >= 1024:
                ports.add(port)
    return ports - others
# Chrome's empty new tab, which shows nothing of the VM.
NEW_TAB = ("chrome://newtab", "chrome://new-tab-page")


def hidden(page):
    return own_computer(str(getattr(page, "url", "") or ""), LOCAL_PORTS)


def hidden_text(page):
    """What the agent learns of such a page: its address, never its title or text."""
    return f"URL: {page.url}\n{OWN_COMPUTER}"


# wait with text: whether the page in front shows the
# text, its whitespace folded and in any case, as find looks for it (not in
# its frames). What the focused editor holds does not count: after "type
# e40 Hello enter" the draft itself would meet "wait text Hello" when Enter
# had sent nothing. The text must be on the page more
# often than in that editor; a field's value is not in innerText anyway, and
# an editor without focus or a body that is one counts like the rest.
SHOWS_JS = r"""
query => {
  const fold = text => (text || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const count = (text, part) => {
    let found = 0;
    for (let at = text.indexOf(part); at >= 0; at = text.indexOf(part, at + part.length)) found++;
    return found;
  };
  const wanted = fold(query);
  const shown = fold(document.body ? document.body.innerText : '');
  if (!shown.includes(wanted)) return false;
  const active = document.activeElement;
  const editing = active && active !== document.body && active !== document.documentElement &&
    (active.isContentEditable || ['', 'true', 'plaintext-only'].includes(active.getAttribute('contenteditable')));
  return !wanted || !editing || count(shown, wanted) > count(fold(active.innerText), wanted);
}
"""
TEXT_POLL_SECONDS = 0.25


def wait_for_text(context, request, query):
    """wait with text: until the page in front shows ``query``, at most its
    seconds (default 30), looking every TEXT_POLL_SECONDS. Instead of a fixed
    wait, or screenshots to see whether a message went out or a page is done.
    Not finding it is an answer, not a failure: the page as it is follows."""
    seconds = min(WAIT_MAX, max(1, int(request.get("seconds") or 30)))
    started = time.time()
    while True:
        page = current_page(context)
        if hidden(page):
            return {"text": hidden_text(page)}
        try:
            found = bool(page.evaluate(SHOWS_JS, query))
        except Exception:
            # The page is loading anew: the next look tells.
            found = False
        if found or time.time() - started >= seconds:
            break
        time.sleep(TEXT_POLL_SECONDS)
    said = (f'"{query}" is on the page, after {time.time() - started:.1f} s.' if found
            else f'"{query}" did not appear within {seconds} s.')
    return with_preview(page, request, with_picture(page, request, {"text": said + "\n" + after_text(page, "wait")}))


def own_computer(url, local_ports=()):
    """Whether the page at ``url`` is the workspace's own or a private
    network (a link or a redirect there too): never read nor shown to the
    agent. For every page, not only for an address the
    agent opens; localhost on a port of ``local_ports`` (agent_ports) is the
    agent's own server."""
    from urllib.parse import urlsplit
    parts = urlsplit(url)
    if not url or parts.scheme in {"about", "chrome-error", "blob", "data"} or url.startswith(NEW_TAB):
        return False
    if parts.scheme not in {"http", "https"}:
        # file://, chrome://, view-source: and the like: the computer's own files and
        # the browser's own pages, also after a takeover or with back.
        return True
    host = (parts.hostname or "").lower().rstrip(".")
    if host in LOCAL_HOSTS:
        try:
            return parts.port not in local_ports
        except ValueError:
            return True
    return not public_address(url)


def public_address(url):
    """Only an http(s) address of the open web: never the browser's own
    computer nor a private network."""
    import ipaddress
    from urllib.parse import urlsplit
    parts = urlsplit(url)
    host = (parts.hostname or "").lower().rstrip(".")
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        address = None
    return (parts.scheme in {"http", "https"} and bool(host) and host != "localhost"
            and not host.endswith((".localhost", ".internal", ".flycast"))
            and (address is None or address.is_global))


def fetch(context, page, url):
    """download: the file at ``url`` (else the current page's address) with
    the browser's sign-ins, as Chrome would send its cookies; a PDF Chrome
    shows in its viewer comes as the file this way. Its answer is the file
    alone, so that a sign-in page saved as report.pdf, or 0 bytes, does not
    pass for a download: its name, its bytes, its Content-Type and where a
    redirect led; an empty answer is refused, and so is a file whose HEAD declares
    more than the server keeps (declared_bytes), before it is fetched."""
    target = url or page.url
    if not public_address(target):
        raise Refused("download takes the address of a file on the web (or the current page's).")
    declared = declared_bytes(context, target)
    if declared is not None and declared > DOWNLOAD_BYTES:
        raise Refused(f"The file is larger than the {DOWNLOAD_BYTES // (1024 * 1024)} MB a download keeps: "
                      f"{declared // (1024 * 1024)} MB by its Content-Length. Nothing was saved.")
    response = context.request.get(target, timeout=DOWNLOAD_SECONDS * 1000, max_redirects=10)
    if not public_address(response.url):
        raise Refused("That download leads to the workspace itself or a private network.")
    if not response.ok:
        raise Refused(f"The download failed: HTTP {response.status}.")
    body = response.body()
    kind = " ".join(str(response.headers.get("content-type") or "").split())[:120]
    typed = f"Content-Type {kind}" if kind else "no Content-Type"
    moved = f", after a redirect to {response.url[:300]}" if response.url != target else ""
    if not body:
        raise Refused(f"The download came back empty: 0 bytes (HTTP {response.status}, {typed}{moved}). Nothing "
                      "was saved.")
    disposition = response.headers.get("content-disposition", "")
    named = re.search(r"filename\*?=(?:UTF-8'')?\"?([^\";]+)", disposition, re.I)
    from urllib.parse import unquote, urlsplit
    name = safe_name(unquote(named.group(1)) if named else unquote(urlsplit(response.url).path.rsplit("/", 1)[-1]))
    path = free_path(DOWNLOADS, name)
    with open(path, "wb") as handle:
        handle.write(body)
    return f"Downloaded {os.path.basename(path)}: {len(body)} bytes, {typed}{moved}."


def declared_bytes(context, target):
    """The size a HEAD request for ``target`` declares (its Content-Length,
    with the browser's sign-ins), else None: a server that refuses HEAD,
    fails it or names no length gets the GET all the same. Without a length
    the GET still reads it whole: Playwright's request API has no limit."""
    try:
        head = context.request.head(target, timeout=HEAD_SECONDS * 1000, max_redirects=10)
        if not head.ok or not public_address(head.url):
            return None
        return int(str(head.headers.get("content-length") or "").strip())
    except Exception:
        return None


def finished_downloads():
    """The files waiting for the server: what this helper saved and what
    Chrome finished in its own folder (the user's downloads in the view)."""
    if os.path.isdir(CHROME_DOWNLOADS):
        for name in sorted(os.listdir(CHROME_DOWNLOADS)):
            source = os.path.join(CHROME_DOWNLOADS, name)
            if os.path.isfile(source) and not name.endswith((".crdownload", ".tmp")):
                try:
                    os.replace(source, free_path(DOWNLOADS, safe_name(name)))
                except OSError:
                    pass
    if not os.path.isdir(DOWNLOADS):
        return []
    return [{"file": os.path.join(DOWNLOADS, name), "name": name,
             "bytes": os.path.getsize(os.path.join(DOWNLOADS, name))}
            for name in sorted(os.listdir(DOWNLOADS)) if os.path.isfile(os.path.join(DOWNLOADS, name))]


# What the pages asked during this call (run), for its answer: each dialog
# as (type, message, default, answered OK; None when the call's answer came
# too late), and the file pickers that opened while it acted (FileChooser;
# upload takes the one its click opened).
# Unhandled, Playwright closes a dialog unseen: a confirm got Cancel, and the
# agent's click on "Delete" did nothing it could tell.
ASKED = {"dialogs": [], "choosers": []}


def answer_dialog(dialog, accept):
    """Answers a dialog the page shows during the call and notes it (ASKED).
    An alert has only OK; leaving the page (beforeunload) is what the action
    asked for, and Playwright's own answer to it. A confirm or prompt gets
    Cancel unless ``accept`` (the request's accept_dialog), a prompt then its
    default, which Playwright's accept() would leave empty."""
    kind = str(dialog.type)
    message = " ".join(str(dialog.message or "").split())[:DIALOG_CHARS]
    default = str(dialog.default_value or "")[:DIALOG_CHARS]
    yes = accept or kind in {"alert", "beforeunload"}
    try:
        if not yes:
            dialog.dismiss()
        elif kind == "prompt":
            dialog.accept(default)
        else:
            dialog.accept()
    except Exception:
        # The page or its dialog went away meanwhile, or the user answered
        # it in the live view: what it got is not this call's answer.
        yes = None
    ASKED["dialogs"].append((kind, message, default, yes))


def asked_text():
    """The lines of what the pages asked since the last time (ASKED), which
    it empties: "" when they asked nothing."""
    lines = []
    for kind, message, default, yes in ASKED["dialogs"]:
        said = f' "{message}"' if message else ""
        if yes is None and kind == "alert":
            lines.append(f"The page showed a message (alert){said}; it was closed.")
        elif yes is None:
            lines.append(f"The page asked ({kind}){said}; it was answered or closed before this call could answer "
                         "it, so read the page to see what happened.")
        elif kind == "beforeunload":
            lines.append("The page warned before it was left (it may have had unsaved changes); it was left.")
        elif kind == "alert":
            lines.append(f"The page showed a message (alert){said}; it was closed with OK.")
        elif not yes:
            lines.append(f"The page asked ({kind}){said}; it got Cancel, so what it asked about did not happen. To "
                         "answer OK, take the same action again with accept_dialog.")
        elif kind == "prompt":
            lines.append(f"The page asked (prompt){said}; it got OK with "
                         + (f'its default "{default}".' if default else "an empty answer."))
        else:
            lines.append(f"The page asked ({kind}){said}; it got OK.")
    if ASKED["choosers"]:
        lines.append("The page opened a file picker, which closed without a file. To choose one, take upload on the "
                     "same element (its ref, or x and y) with file.")
    ASKED["dialogs"].clear()
    ASKED["choosers"].clear()
    return "\n".join(lines)


def opened_chooser(page):
    """The file picker the action's click opened, waited for up to
    CHOOSER_SECONDS; None when none opened."""
    deadline = time.monotonic() + CHOOSER_SECONDS
    while not ASKED["choosers"] and time.monotonic() < deadline:
        # Playwright's events (the picker) arrive only within its own calls.
        page.wait_for_timeout(POLL_SECONDS * 1000)
    chooser = ASKED["choosers"][-1] if ASKED["choosers"] else None
    ASKED["choosers"].clear()
    return chooser


def run(request):
    action = request.get("action")
    if action not in ACTIONS:
        raise Refused(f"Unknown action {action}.")
    if action in ACTING and user_control():
        raise UserHasControl("The user has taken over the browser in the workspace view. Do not act in it now: "
                             "your next call waits until they hand it back, or answer with what you have.")
    if action == "rest":
        # The server's end of a message (main shortens the hold): no
        # browser to start, no page to look at.
        return {"text": RESTED}
    query = find_query(request) if action == "find" or (action == "wait" and request.get("text")) else ""
    LOCAL_PORTS.clear()
    LOCAL_PORTS.update(agent_ports())
    if not KEPT.get("prepared"):
        # The resident helper did it before it took the call (ready).
        ensure_browser()
    if action == "warm":
        # The server's own start of the browser while the agent's side gets
        # ready (agent_browser.BrowserTools._warm): it
        # reads nothing of the pages, and the agent never asks for it.
        return {"text": ""}
    with chrome() as browser:
        watchdog(call_seconds(request))
        context = browser.contexts[0] if browser.contexts else browser.new_context()
        page = current_page(context)
        # A download this action starts, in any tab, also one it opens.
        # A function of its own: Playwright marks each handler, which a
        # builtin like list.append does not allow (every action failed).
        caught = []
        ASKED["dialogs"].clear()
        ASKED["choosers"].clear()
        accept = request.get("accept_dialog") is True
        # Taking the file pickers costs a message to Chrome for every tab,
        # and only a gesture on the page opens one.
        listened = ("download", "dialog") + (("filechooser",) if action in WATCHED else ())

        def catch(download):
            caught.append(download)

        def ask(dialog):
            answer_dialog(dialog, accept)

        def chose(chooser):
            ASKED["choosers"].append(chooser)
        handlers = {"download": catch, "dialog": ask, "filechooser": chose}

        def watch(tab):
            for event in listened:
                tab.on(event, handlers[event])
        for tab in context.pages:
            watch(tab)
        context.on("page", watch)
        try:
            answer = on_page(context, page, action, request, query, caught)
            # What a page asked after the action's own lines were written.
            said = asked_text()
            if said:
                answer["text"] = f"{answer.get('text') or ''}\n{said}".lstrip("\n")
            return answer
        except (UserHasControl, SettingUp):
            raise
        except Exception as exc:
            failure, said = on_failure(context, page, action, exc), asked_text()
            raise (type(failure)(f"{failure}\n{said}") if said else failure) from None
        finally:
            # The resident helper keeps the connection: this call's
            # listeners end with the call.
            for tab in context.pages:
                for event in listened:
                    try:
                        tab.remove_listener(event, handlers[event])
                    except Exception:
                        pass
            try:
                context.remove_listener("page", watch)
            except Exception:
                pass


def call_seconds(request):
    """How long the browser may take for ``request`` before the watchdog."""
    action = request.get("action")
    return (CALL_LIMIT + (min(WAIT_MAX, max(1, int(request.get("seconds") or 30))) if action == "wait" else 0)
            + (held_seconds(request) if action == "key" else 0)
            + (DOWNLOAD_SECONDS if action == "download" else 0))


# The actions on the page in front that it watches (look_at in act, quiet).
WATCHED = frozenset({"click", "drag", "type", "select", "upload", "key", "scroll"})


def on_page(context, page, action, request, query, caught):
    """``action`` on ``page`` (the tab in front) once the browser is connected."""
    offset = int(request.get("offset") or 0)
    if action == "read":
        return {"text": read_text(page, offset, frames="all", keep=True)}
    if action == "text":
        return {"text": page_text(page, offset)}
    if action == "find":
        if hidden(page):
            return {"text": hidden_text(page)}
        return {"text": find_text(page, query)}
    if action == "tabs":
        lines = []
        for number, tab in enumerate(context.pages, 1):
            try:
                title = "" if hidden(tab) else tab.title()
            except Exception:
                title = ""
            lines.append(f"{'*' if tab == page else ' '}{number}. \"{title[:80]}\" {tab.url[:160]}")
        lines.append("(* = the tab in front; switch with the action tab)")
        return {"text": "\n".join(lines)}
    if action == "screenshot":
        if hidden(page):
            raise Refused(OWN_COMPUTER)
        line, png = picture(page)
        return {"text": header(page) + "\n" + line, "png": png}
    if action == "download":
        # The file, never the tab: the request changes no page (fetch).
        return {"text": act(context, page, action, request)}
    if action == "wait" and query:
        return wait_for_text(context, request, query)
    if action == "wait":
        seconds = min(WAIT_MAX, max(1, int(request.get("seconds") or 30)))
        deadline, held = time.time() + seconds, user_control()
        while time.time() < deadline:
            time.sleep(1)
            if held and not user_control():
                break
        said = ("The user still has the browser.\n" if user_control() else
                "The user handed the browser back.\n" if held else "")
        page = current_page(context)
        loaded(page, idle=False)
        return with_preview(page, request, with_picture(page, request, {"text": said + after_text(page, action)}))
    # An action on the page in front: its watch (look_at, in act) and the
    # tab's requests (Traffic) until its effect is there (quiet). One that
    # loads a page (open, back, forward), brings another tab to the front, or
    # has no watch, waits for its load (loaded).
    seen, watch = [], None
    traffic = Traffic(page) if action in WATCHED else None
    try:
        done = act(context, page, action, request, seen)
        watch = seen[0] if seen else None
        if traffic is not None and watch is not None:
            # On the document it watches: the page's, or its frame's for a ref in one.
            quiet(watch["page"], traffic, short=brief(action, request))
    finally:
        if traffic is not None:
            traffic.stop()
    acted, page = page, current_page(context)
    if watch is None or page is not acted:
        loaded(page, idle=action != "tab")
    report = ""
    if watch is not None:
        # The action ran: what the page answers about it never fails
        # its answer (the agent would take it again, a send twice).
        try:
            report = hit_report(watch, page)
        except Exception:
            report = ""
    # Right after what the action did: a dialog it led to says why the page
    # changed or did not.
    done = "\n".join(filter(None, (done, asked_text(), report)))
    saved = keep_downloads(caught)
    if saved:
        done += "\nDownloaded: " + ", ".join(saved) + "."
    answer = with_picture(page, request, {"text": done + "\n" + settled_text(page, action)})
    return with_preview(page, request, answer)


def settled_text(page, action):
    """after_text once the action ran: a page that cannot be read now (it
    is going away) is read again once it loaded, and one that still cannot
    costs the page, never the answer of an action that ran (the agent would
    take it again)."""
    try:
        return after_text(page, action)
    except Exception:
        loaded(page, idle=False)
    try:
        return after_text(page, action)
    except Exception as exc:
        return f"URL: {page.url}\n(the page could not be read after it: {failure_text(exc, log=False)})"


def picture(page):
    """(the line that says its size, the PNG as base64) of the page now. It
    is the viewport, one pixel per CSS pixel: its x,y are what click and drag
    take."""
    png = page.screenshot(type="png")
    width, height = page.evaluate("() => [window.innerWidth, window.innerHeight]")
    return f"Picture: {width}x{height} pixels, the x,y that click and drag take.", base64.b64encode(png).decode()


def preview(page):
    """A small JPEG (base64) of the page now, for the card of its open step
    in the chat; "" when Chrome gives none, which never fails the step.
    Chrome scales it itself (a scaled clip of the viewport), so nothing here
    decodes a picture. A page whose JPEG is over PREVIEW_BYTES goes again
    smaller (PREVIEW_TRIES); one too large even then has none."""
    try:
        x, y, width, height = page.evaluate("() => [scrollX, scrollY, innerWidth, innerHeight]")
        session = page.context.new_cdp_session(page)
        try:
            for wide, quality in PREVIEW_TRIES:
                shot = session.send("Page.captureScreenshot", {
                    "format": "jpeg", "quality": quality,
                    "clip": {"x": x, "y": y, "width": width, "height": height, "scale": min(1, wide / width)}})
                data = str(shot.get("data") or "")
                if len(base64.b64decode(data)) <= PREVIEW_BYTES:
                    return data
        finally:
            session.detach()
        return ""
    except Exception:
        return ""


def with_preview(page, request, answer):
    """An action's answer, with the small picture for the page's card in the
    chat: always after open, after another action when the server asks for
    it (agent_browser.PREVIEW_SECONDS)."""
    if (request.get("action") == "open" or request.get("preview") is True) and not hidden(page):
        answer["preview"] = preview(page)
    return answer


def with_picture(page, request, answer):
    """An action's answer, with the picture of the page after it when the
    agent asked for it (screenshot_after): else every move on a page drawn
    on a canvas took a call of its own to look. The
    action ran: a picture Chrome cannot take (a web font that never loads
    holds its screenshot 30 s) never fails its answer (the agent would take
    it again, a send twice)."""
    if not request.get("screenshot_after") or hidden(page):
        return answer
    try:
        line, png = picture(page)
    except Exception as exc:
        return {**answer, "text": answer["text"] + f"\n(no picture after it: {failure_text(exc, log=False)})"}
    return {**answer, "text": answer["text"] + "\n" + line, "png": png}


def act(context, page, action, request, seen=None):
    """One action that changes the page; returns what it did. An action on
    the page in front puts its watch into ``seen`` (look_at, just before it
    acts), a click or drag at x,y with what lay at its points."""
    def watch(refs=(), frame=None):
        # A ref in a frame: the watch is on the frame's document (its
        # changes are no change of the page's own).
        if seen is not None:
            seen.append(look_at(frame or page, [], refs=refs))
            if seen[-1] is not None:
                seen[-1]["tab"] = page

    def click_at():
        # A place on the page as the screenshot shows it (CSS pixels of the
        # viewport): for what read lists no element of, such as a canvas,
        # a map or an app drawn in one.
        x, y = point(request.get("x"), request.get("y"))
        # The mouse there first, as the click would move it: what lies at
        # the point is then what the click reaches, hovered as for it.
        page.mouse.move(x, y)
        if seen is not None:
            seen.append(look_at(page, [(x, y)]))
        page.mouse.click(x, y)
        return f"{x},{y}"
    if action == "open":
        target = str(request.get("url") or "")
        if not target:
            raise Refused("open needs a URL.")
        if request.get("new_tab"):
            page = context.new_page()
        page.bring_to_front()
        try:
            # Until the address answers; its document may still be coming.
            page.goto(target, wait_until="commit", timeout=OPEN_SECONDS * 1000)
        except Exception as exc:
            # An address that downloads a file instead of showing a page.
            if "Download is starting" in str(exc):
                return f"Opened {target}: it downloads a file."
            if "Timeout" in str(exc):
                raise RuntimeError(f"{target} did not answer within {OPEN_SECONDS} s.") from None
            raise
        try:
            page.wait_for_load_state("domcontentloaded", timeout=LOADED_SECONDS * 1000)
        except Exception:
            return f"Opened {page.url} (still loading: this is what it shows so far)"
        return f"Opened {page.url}"
    if action == "download":
        return fetch(context, page, str(request.get("url") or ""))
    if action == "click":
        if request.get("ref"):
            frame, target = located(page, request.get("ref"))
            watch([request.get("ref")], frame)
            target.click(timeout=ACT_MS)
            return f"Clicked {request.get('ref')}."
        return f"Clicked at {click_at()}."
    if action == "drag":
        return drag(page, request.get("strokes"), seen)
    if action == "type":
        ref, text = request.get("ref"), str(request.get("text") or "")
        frame, target = located(page, ref)
        if target.evaluate(IS_SECRET_JS):
            raise Refused(SECRET_REFUSED)
        watch([ref], frame)
        if target.evaluate("el => el.isContentEditable"):
            target.click(timeout=ACT_MS)
            page.keyboard.insert_text(text)
        else:
            target.fill(text, timeout=ACT_MS)
        if request.get("enter"):
            # The field has the focus: Enter through the keyboard, like the
            # action key. Pressed on the element it waited up to 30 s while a
            # suggestion list covered it (Wikipedia's search).
            page.keyboard.press("Enter")
        return f"Typed into {ref}" + (" and pressed Enter." if request.get("enter") else ".")
    if action == "select":
        ref, choice = request.get("ref"), str(request.get("option") or "")
        frame, target = located(page, ref)
        watch([ref], frame)
        try:
            target.select_option(label=choice, timeout=ACT_MS)
        except Exception:
            target.select_option(choice, timeout=ACT_MS)
        return f"Selected \"{choice}\" in {ref}."
    if action == "upload":
        ref, path = request.get("ref"), str(request.get("file") or "")
        # Only a file the server put here for this call.
        if os.path.dirname(os.path.abspath(path)) != os.path.abspath(UPLOADS) or not os.path.isfile(path):
            raise Refused("The file to upload is missing.")
        name = os.path.basename(path)
        # Its bytes, not its path: Chrome reads a path only when the form is
        # sent, and the server deletes the file once this call is over (a
        # submit in the next call failed with ERR_FILE_NOT_FOUND).
        with open(path, "rb") as fh:
            payload = {"name": name, "mimeType": mimetypes.guess_type(name)[0] or "application/octet-stream",
                       "buffer": fh.read()}
        if ref:
            frame, target = located(page, ref)
            watch([ref], frame)
            field = target.evaluate_handle(FILE_FIELD_JS).as_element()
            if field is not None:
                field.set_input_files(payload, timeout=10_000)
                return f"Put {name} into {ref}."
            # A button, a label or a drop zone that opens the file picker.
            target.click(timeout=ACT_MS)
            where = ref
        else:
            where = f"at {click_at()}"
        chooser = opened_chooser(page)
        if chooser is None:
            # The click ran (it may have opened a menu): its answer, not a failure.
            return (f"Clicked {where}, which opened no file picker, so no file was chosen. upload goes on a file "
                    "field or on what opens the file picker.")
        chooser.set_files(payload, timeout=10_000)
        return f"Clicked {where}, which opened a file picker, and chose {name} in it."
    if action == "key":
        keys, seconds = keys_of(request), held_seconds(request)
        if any(len(key) == 1 for key in keys) and secret_now(page):
            raise Refused(SECRET_REFUSED)
        watch()
        press(page, keys, seconds)
        return f"Pressed {' '.join(keys)}" + (f" for {seconds} s." if seconds else ".")
    if action == "scroll":
        direction = -1 if request.get("direction") == "up" else 1
        ref, frame = request.get("ref"), None
        if not ref and request.get("x") is None:
            watch()
            return scrolled(direction, page.evaluate(SCROLL_JS, direction))
        if ref:
            frame, target = located(page, ref)
            watch([ref], frame)
            around = f"around {ref}"
        else:
            x, y = point(request.get("x"), request.get("y"))
            watch()
            target = page.evaluate_handle("([x, y]) => document.elementFromPoint(x, y)", [x, y])
            around = f"at {x},{y}"
        inside = target.evaluate(BOX_SCROLL_JS, direction)
        if isinstance(inside, dict):
            return scrolled(direction, inside.get("moved"), f"the box {around} ({_said(inside.get('tag'), 120)})")
        # No box of its own there: the page, or the frame the ref lies in.
        moved = (frame or page).evaluate(SCROLL_JS, direction)
        return (f"Nothing {around} scrolls on its own; the {'frame' if frame else 'page'} instead.\n"
                + scrolled(direction, moved))
    if action in {"back", "forward"}:
        (page.go_back if action == "back" else page.go_forward)(wait_until="domcontentloaded", timeout=15_000)
        return f"Went {action}."
    if action == "tab":
        pages = context.pages
        number = int(request.get("tab") or 0)
        if not 1 <= number <= len(pages):
            raise Refused(f"There is no tab {number}; the action tabs lists them.")
        pages[number - 1].bring_to_front()
        return f"Tab {number} is in front."
    raise Refused(f"Unknown action {action}.")


# Playwright's call log, which follows its message, lists every step of an
# action: these say nothing of why one failed (its waits and retries, the
# scrolling, our own selector, the text typed).
ROUTINE_STEP = re.compile(
    r"(?:waiting for (?:locator\(|element to be |navigation|scheduled navigations)|locator resolved to |"
    r"attempting \w+ action|retrying \w+ action|waiting \d+ms|element is visible, enabled and |"
    r"scrolling into view|done scrolling|performing \w+ action|\w+ action done|navigations have finished|"
    r"navigating to |\w+\(.*\)$)")


def failure_text(exc, log=True):
    """What failed, for the agent: Playwright's message and, with ``log``,
    the last step of its call log that says why (the message alone may be
    "Timeout 10000ms exceeded.", where the log says
    "<div class="consent-layer"></div> intercepts pointer events"). A page of
    the workspace itself gives no ``log``: its steps quote the page."""
    text = str(exc).strip()
    if not text:
        return type(exc).__name__
    first, _, rest = text.partition("\n")
    said = " ".join(first.split())[:400]
    if log and "Call log:" in rest:
        steps = [re.sub(r"^\d+ × ", "", re.sub(r"^-\s*", "", line.strip()))
                 for line in rest.split("Call log:", 1)[1].splitlines()]
        why = [step for step in steps if step and not ROUTINE_STEP.match(step)]
        if why:
            said += "\nLast step in Playwright's log: " + " ".join(why[-1].split())[:300]
    return said


def on_failure(context, page, action, exc):
    """An action on a page that failed or was refused, as the exception
    answer_for turns into its answer: the reason, then the page in front as
    it is now (without it the agent read the page again in its next step).
    A ref no element
    has any more brings the page's whole list (StaleRef); a download, which
    changes no page, only its reason."""
    if action == "download":
        return exc if isinstance(exc, Refused) else Failed(failure_text(exc))
    try:
        now = current_page(context)
        own = hidden(now) or hidden(page)
    except Exception:
        now, own = None, True
    said = str(exc) if isinstance(exc, Refused) else failure_text(exc, log=not own)
    try:
        if now is None:
            where = ""
        elif hidden(now):
            where = f"URL: {now.url}"
        elif isinstance(exc, StaleRef):
            where = read_text(now, 0, AFTER_ACTION_CHARS, keep=True)
        else:
            where = header(now)
    except Exception:
        where = ""
    said = "\n".join(filter(None, (said, where)))
    return Refused(said) if isinstance(exc, Refused) else Failed(said)


def failed(exc):
    return {"status": "failed", "text": failure_text(exc)}


# scroll: the page by 80 % of its view, at once (a page's smooth scrolling
# would still be under way when the view is read), and where its view is
# before and after, in CSS pixels of the page ("Scrolled down." alone would
# say so also when the page did not move, a page that scrolls in a box of
# its own).
SCROLL_JS = r"""
direction => {
  const root = document.scrollingElement || document.documentElement;
  const before = Math.round(scrollY);
  scrollBy({top: direction * innerHeight * 0.8, behavior: 'instant'});
  return [before, Math.round(scrollY), innerHeight, root ? root.scrollHeight : 0];
}
"""

# scroll with a ref or x,y: the box that scrolls there, the element itself
# or the nearest around it (a chat list, a side pane, a dialog's text), as
# SCROLL_JS scrolls the page, and its name as HIT_JS words an element
# (div#chats.list). null when none does: then the page scrolls. Through the
# DOM's own getters, at most 200 steps up (HIT_JS: a form's fields shadow
# the form's properties).
BOX_SCROLL_JS = r"""
(start, direction) => {
  const own = name => Object.getOwnPropertyDescriptor(Element.prototype, name).get;
  const parentOf = Object.getOwnPropertyDescriptor(Node.prototype, 'parentElement').get;
  const top = own('scrollTop'), height = own('scrollHeight'), view = own('clientHeight'), tagOf = own('localName');
  const attr = (el, name) => Element.prototype.getAttribute.call(el, name) || '';
  const scrolls = el => /^(auto|scroll|overlay)$/.test(getComputedStyle(el).overflowY) &&
    height.call(el) > view.call(el) + 1;
  let box = start instanceof Element ? start : null;
  for (let steps = 0; box && box !== document.body && box !== document.documentElement && steps < 200;
       box = parentOf.call(box), steps += 1) {
    if (!scrolls(box)) continue;
    const before = Math.round(top.call(box));
    Element.prototype.scrollBy.call(box, {top: direction * view.call(box) * 0.8, behavior: 'instant'});
    const id = attr(box, 'id').slice(0, 40);
    const classes = attr(box, 'class').trim().split(/\s+/).filter(Boolean).slice(0, 3);
    return {tag: tagOf.call(box) + (id ? '#' + id : '') + (classes.length ? '.' + classes.join('.') : ''),
            moved: [before, Math.round(top.call(box)), view.call(box), height.call(box)]};
  }
  return null;
}
"""


def scrolled(direction, moved, box=""):
    """What a scroll did, from SCROLL_JS's answer, or from BOX_SCROLL_JS's
    for the box ``box`` names."""
    way = "up" if direction < 0 else "down"
    values = [_whole(value) for value in moved] if isinstance(moved, list) and len(moved) == 4 else []
    if len(values) != 4 or None in values:
        return f"Scrolled {way} in {box}." if box else f"Scrolled {way}."
    before, top, view, height = values
    where = f"{'it' if box else 'the view'} shows {top}-{top + view} of {max(height, top + view)} px"
    whole = "box" if box else "page"
    if top == before:
        return f"{box[0].upper() + box[1:]} did not move: {where}." if box else f"The page did not move: {where}."
    if top + view >= height - 1:
        where += f", the end of the {whole}"
    elif top <= 0:
        where += f", the top of the {whole}"
    return f"Scrolled {way} in {box}: {where}." if box else f"Scrolled {way}: {where}."


# The step of the agent the current request belongs to (its ``step``), or
# None: see KEY_CHECK_JS. One request at a time, here and in the resident helper.
STEP = None
STEP_TEXT = re.compile(r"[A-Za-z0-9._:-]{1,80}")


def snapshot_arg(start):
    """SNAPSHOT_JS's argument: the next ref's start, with the request's step."""
    return {"start": start, "step": STEP} if STEP else start


def answer_for(request):
    """The answer to one request, from run, with the finished downloads."""
    global STEP
    step = request.get("step") if isinstance(request, dict) else None
    STEP = step if isinstance(step, str) and STEP_TEXT.fullmatch(step) else None
    try:
        if not isinstance(request, dict):
            raise Refused("The request is no JSON object.")
        answer = {"status": "ok", **run(request)}
        answer["downloads"] = finished_downloads()
    except (Refused, UserHasControl, SettingUp, Failed) as exc:
        answer = {"status": exc.status, "text": str(exc)}
    except Exception as exc:
        answer = failed(exc)
    if _timer is not None:
        _timer.cancel()
    return answer


# The resident helper. With a process and Playwright's driver of its own
# per call, a read took a median 1.5 s in Prod; measured on the browser VM,
# Python's import took 0.14 s, Playwright's driver 0.44 s and the
# connection to Chrome 0.06 s of it. A call that finds no helper runs by
# itself and starts one for the next call (``--serve``): it keeps
# Playwright's driver and runs the requests it gets over SERVE_SOCKET, a
# socket only the server's user on
# this VM reaches (never a TCP port: a page reaches those), with the same
# run(). It connects to Chrome for each call and lets go after it (KEPT):
# connected, Playwright makes Chrome save downloads into its own folder and
# answers every dialog, also the user's in the live view.
#
# Never twice: a free helper says FREE at once (a call does not wait behind
# a busy one, another chat's wait or download: it runs itself), then gets
# the browser ready for the call (ready) and says TOOK; only the call's GO
# makes it act. A call that gets no TOOK in time, or a DECLINED (the browser
# or the helper's Playwright broke: the helper ends), runs here itself;
# one that said GO never runs the request here: unanswered, it fails like a
# call the browser did not finish, unless it only reads (the call reads
# here). A call that ends before its answer (the server's limit, Stop) ends
# the helper and with it the action, as when the helper was the call's own
# process. The helper ends after SERVE_IDLE without a call, at a request of
# another version of this file (VERSION, STALE: the call starts the new
# one) and with the watchdog.
VERSION = hashlib.sha256(open(os.path.abspath(__file__), "rb").read()).hexdigest()[:16]
FREE = b"free\n"
TOOK = b"took\n"
GO = b"go\n"
STALE = b"stale\n"
DECLINED = b"declined\n"
# How long a call waits for TOOK: a running browser (display.sh mends one
# whose debugging pipe does not answer, ~20 s) and a connection to Chrome
# (CONNECT_SECONDS). Not longer: with a hanging display.sh the call then
# runs itself, with its own restart and the 70 s of its watchdog, which must
# stay within the server's 180 s (agent_browser.CALL_SECONDS).
READY_SECONDS = 35
# A request: a few kilobytes, up to a drag's 2000 points or 20,000 characters
# of text; an answer, up to a screenshot (agent_browser.ANSWER_BYTES).
REQUEST_BYTES = 1024 * 1024
ANSWER_BYTES = 12 * 1024 * 1024
NOT_FINISHED = ("The browser did not finish this action, and whether it took effect is unknown. Read the page "
                "before you go on.")


def read_line(conn, limit, start=b""):
    """``(line, rest)`` from ``conn`` after the bytes ``start`` it sent
    before: the bytes up to its first newline and what came after it in the
    same reads; ``(None, b"")`` when it ends before one or sends more than
    ``limit``."""
    data = bytearray(start)
    while b"\n" not in data:
        chunk = conn.recv(65536)
        if not chunk or len(data) + len(chunk) > limit:
            return None, b""
        data.extend(chunk)
    end = data.index(b"\n")
    return bytes(data[:end]), bytes(data[end + 1:])


def exchange(conn, request):
    """``request`` through the resident helper on ``conn`` (connected):
    its answer, or None when the call is to run here instead (not taken, or
    a request that only reads broke off)."""
    import socket
    busy = False
    try:
        conn.sendall(json.dumps({"version": VERSION, "request": request}).encode("utf-8") + b"\n")
        conn.settimeout(SERVE_FREE_SECONDS)
        said, rest = read_line(conn, 64)
        if said is not None and said + b"\n" == FREE:
            conn.settimeout(READY_SECONDS)
            said, rest = read_line(conn, 64, rest)
            if said is not None and said + b"\n" == TOOK:
                conn.sendall(GO)
    except socket.timeout:
        # Busy with another call (no FREE), or not ready in time.
        said, rest, busy = None, b"", True
    except OSError:
        said, rest = None, b""
    if said is None or said + b"\n" != TOOK:
        # Not taken: busy, ended, declined or of another version. Only a
        # helper that is gone needs a new one.
        if not busy:
            start_server()
        return None
    conn.settimeout(call_seconds(request) + RESTART_SECONDS + 15)
    data = bytearray(rest)
    try:
        while len(data) <= ANSWER_BYTES and (chunk := conn.recv(65536)):
            data.extend(chunk)
    except OSError:
        pass
    try:
        answer = json.loads(bytes(data).decode("utf-8"))
    except ValueError:
        answer = None
    if isinstance(answer, dict) and answer.get("status"):
        return answer
    # Taken and never answered: never a second time.
    stop_server()
    if request.get("action") in ACTING:
        return {"status": "failed", "text": NOT_FINISHED}
    return None


def through_server(request):
    """``request`` through the resident helper, or None (exchange): also
    when none runs, and then one is started for the next call."""
    import socket
    if not hasattr(socket, "AF_UNIX"):
        return None
    conn = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    conn.settimeout(SERVE_CONNECT_SECONDS)
    try:
        conn.connect(SERVE_SOCKET)
    except OSError:
        conn.close()
        start_server()
        return None
    with conn:
        return exchange(conn, request)


def start_server():
    """The resident helper for the next call, in a session of its own (it
    outlives this call, as display.sh's Chrome does); only once the browser
    is set up, since it needs Playwright."""
    if not os.path.exists(SETUP_MARKER):
        return
    try:
        subprocess.Popen([sys.executable, os.path.abspath(__file__), "--serve"], stdin=subprocess.DEVNULL,
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True, cwd=HOME)
    except OSError:
        pass


def stop_server():
    """Ends the resident helper (its pid is in SERVE_LOCK)."""
    import signal
    try:
        with open(SERVE_LOCK, encoding="utf-8") as handle:
            pid = int(handle.read().strip() or 0)
        with open(f"/proc/{pid}/cmdline", "rb") as handle:
            argv = handle.read().split(b"\0")
    except (OSError, ValueError):
        return
    if pid != os.getpid() and b"--serve" in argv and any(arg.endswith(b"browser.py") for arg in argv):
        with contextlib.suppress(OSError):
            os.kill(pid, signal.SIGKILL)


def ready(request):
    """Before the resident helper takes a call: the browser running and,
    for an action on the pages, this call's connection to Chrome, which
    restarts Chrome once when it takes none (connect, as a call of its own
    does, so the call need not wait and heal the browser itself). False
    when that fails too: the call then runs itself, and this helper ends,
    since its Playwright may be what broke."""
    action = request.get("action") if isinstance(request, dict) else None
    if action == "rest":
        # It lets the VM sleep (main answers it without a helper): no browser to start.
        return True
    try:
        ensure_browser()
        KEPT["prepared"] = True
        # What run refuses before it looks at a page needs no connection,
        # nor do the server's own actions.
        if action in ACTIONS and action not in SERVER_ACTIONS and not (action in ACTING and user_control()):
            KEPT["browser"] = connect(KEPT["playwright"])
        return True
    except Exception:
        disconnect()
        return False


def disconnect():
    """The end of the resident helper's call: it lets go of Chrome, which
    then saves downloads and shows dialogs as without Playwright (KEPT)."""
    KEPT.pop("prepared", None)
    browser = KEPT.pop("browser", None)
    if browser is not None:
        with contextlib.suppress(Exception):
            browser.close()


def serve_one(conn):
    """One call on ``conn``: the browser ready, TOOK, and on the call's GO
    the answer as main gives it. False when this helper is to end (another
    version asked, or the browser was not ready)."""
    global _answered, _sink
    import socket
    conn.settimeout(SERVE_REQUEST_SECONDS)
    try:
        conn.sendall(FREE)
        line, rest = read_line(conn, REQUEST_BYTES)
        message = json.loads(line.decode("utf-8")) if line is not None else None
    except (OSError, ValueError):
        message, rest = None, b""
    if not isinstance(message, dict):
        return True
    if message.get("version") != VERSION:
        with contextlib.suppress(OSError):
            conn.sendall(STALE)
        return False
    request = message.get("request")
    if not ready(request):
        with contextlib.suppress(OSError):
            conn.sendall(DECLINED)
        return False
    try:
        conn.sendall(TOOK)
        go, _ = read_line(conn, 16, rest)
    except OSError:
        go = None
    if go is None or go + b"\n" != GO:
        # The call gave up waiting and runs itself: nothing happens here.
        disconnect()
        return True
    conn.settimeout(None)
    finished = threading.Event()

    def gone():
        # The call sends nothing after GO: its end before the answer (the
        # server's limit, Stop) ends this helper, and the action with it.
        with contextlib.suppress(OSError):
            conn.recv(1)
        if not finished.is_set():
            os._exit(1)
    threading.Thread(target=gone, daemon=True).start()
    with _ANSWER_LOCK:
        _answered = False
    _watchdog_done.clear()
    _sink = conn.sendall
    try:
        if not answer_once(answer_for(request)):
            # The watchdog answered: it ends this helper once Chrome restarted.
            _watchdog_done.wait(RESTART_SECONDS + 10)
        finished.set()
        # The answer is whole: the call reads it to its end now.
        conn.shutdown(socket.SHUT_WR)
    except OSError:
        pass
    finally:
        finished.set()
        _sink = _to_stdout
        disconnect()
    return True


def serve():
    """The resident helper (``browser.py --serve``): one at a time, holding
    SERVE_LOCK with its pid, the socket only its user can open."""
    import fcntl
    import socket
    os.makedirs(STATE, exist_ok=True)
    lock = open(SERVE_LOCK, "a+", encoding="utf-8")
    deadline = time.time() + 5
    while True:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            break
        except OSError:
            # Another one runs; one that is ending (another version) lets go soon.
            if time.time() > deadline:
                return 0
            time.sleep(0.2)
    lock.seek(0)
    lock.truncate()
    lock.write(str(os.getpid()))
    lock.flush()
    KEPT["playwright"] = load_playwright()().start()
    listener = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    with contextlib.suppress(FileNotFoundError):
        os.unlink(SERVE_SOCKET)
    mask = os.umask(0o177)
    try:
        listener.bind(SERVE_SOCKET)
    finally:
        os.umask(mask)
    listener.listen(4)
    listener.settimeout(SERVE_IDLE)
    try:
        while True:
            try:
                conn, _ = listener.accept()
            except socket.timeout:
                return 0
            with conn:
                if not serve_one(conn):
                    return 0
    finally:
        # A call that connects now finds no helper and runs itself.
        listener.close()
        with contextlib.suppress(OSError):
            os.unlink(SERVE_SOCKET)
        with contextlib.suppress(Exception):
            KEPT.pop("playwright").stop()


POLICY = "/etc/opt/chrome/policies/managed/consens.json"


def net_counters():
    """The bytes the VM received and sent on its network (all interfaces but
    loopback) and the boot they count from, or None (relay.py the same)."""
    try:
        with open("/proc/net/dev", encoding="utf-8") as handle:
            lines = handle.read().splitlines()[2:]
        with open("/proc/sys/kernel/random/boot_id", encoding="utf-8") as handle:
            boot = handle.read().strip()[:36]
    except OSError:
        return None
    rx = tx = 0
    for line in lines:
        name, _, numbers = line.partition(":")
        fields = numbers.split()
        if name.strip() == "lo" or len(fields) < 9:
            continue
        rx += int(fields[0])
        tx += int(fields[8])
    return {"rx": rx, "tx": tx, "boot": boot}


def policy_print():
    """The fingerprint of Chrome's policy on this VM ("" without one)."""
    try:
        with open(POLICY, "rb") as handle:
            return hashlib.sha256(handle.read()).hexdigest()[:16]
    except OSError:
        return ""


def main():
    global _answered
    if sys.argv[1:] == ["--serve"]:
        return serve()
    # One call per process on the VM; tests call main again in one process.
    with _ANSWER_LOCK:
        _answered = False
    _watchdog_done.clear()
    started, served, resting = time.monotonic(), False, False
    try:
        request = json.loads(sys.stdin.buffer.read().decode("utf-8") or "{}")
    except Exception as exc:
        answer = failed(exc)
    else:
        # rest only shortens the hold: no helper, no browser, nothing else.
        resting = isinstance(request, dict) and request.get("action") == "rest"
        answer = {"status": "ok", "text": RESTED} if resting else (
            through_server(request) if isinstance(request, dict) else None)
        served = answer is not None and not resting
        if answer is None:
            answer = answer_for(request)
    # For the server's log: the helper's own time, and whether the resident one answered.
    answer.update(seconds=round(time.monotonic() - started, 3), served=served)
    # For the server's safety rules (workspace_guard.py):
    # the VM's network counters and the fingerprint of Chrome's policy.
    answer.update(net=net_counters(), policy=policy_print())
    if resting:
        stay_awake(WARM_FOR if request.get("for") == "view" else REST_FOR)
    else:
        stay_awake()
    if not answer_once(answer):
        # The watchdog answered: it ends the process once Chrome restarted.
        _watchdog_done.wait(RESTART_SECONDS + 10)
    return 0


if __name__ == "__main__":
    sys.exit(main())
