// Which words of a message field came from consens' own microphone. The server
// and the user's computer hear only whether a message holds any (`dictated`):
// a misheard word reads like a meant one otherwise. Followed by place and
// never guessed from the words, so a text typed anew in its place is typed.
//
// Outside a field (a draft, a waiting message, a passage's comment) the
// surviving pieces travel as `spoken`, a list of strings.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  // field -> { value, ranges: [[start, end]], replaced: [start, end] | null, lost: [string] }
  const fields = new WeakMap();

  // The first letters of a typed text can equal those it replaced, and the
  // iPhone's own editor reports no selection: so short a rest proves nothing.
  const enough = text => (text.match(/[\p{L}\p{N}]/gu) || []).length > 1;

  // `sure`: the editor said what was replaced. Else a rest shorter than what
  // went is as likely a few letters that two texts have in common.
  function replace(state, start, end, value, sure = true) {
    const grown = value.length - state.value.length, inserted = end - start + grown;
    const before = state.ranges.map(range => state.value.slice(...range));
    state.ranges = state.ranges.flatMap(([from, to]) => {
      if (to <= start) return [[from, to]];
      if (from >= end) return [[from + grown, to + grown]];
      // A correction within dictated words leaves them dictated.
      const rest = from < start && to > end ? [from, to + grown] : from < start ? [from, start] : [end + grown, to + grown];
      const gone = Math.min(end, to) - Math.max(start, from);
      return rest[1] > rest[0] && enough(value.slice(...rest)) && (sure || !inserted || rest[1] - rest[0] >= gone) ? [rest] : [];
    });
    state.value = value;
    if (state.ranges.length < before.length) state.lost = before;
  }

  // Also after a change nobody announced: a module that writes the field
  // may ask before its input event.
  function follow(field) {
    const state = fields.get(field);
    if (!state) return null;
    const { value: old, replaced } = state, { value } = field;
    state.replaced = null;
    if (value === old) return state;
    if (replaced && old.slice(0, replaced[0]) === value.slice(0, replaced[0])
        && value.length - replaced[0] >= old.length - replaced[1] && value.endsWith(old.slice(replaced[1]))) {
      replace(state, ...replaced, value);
      return state;
    }
    const most = Math.min(old.length, value.length);
    let start = 0, tail = 0;
    while (start < most && old[start] === value[start]) start += 1;
    while (tail < most - start && old.at(-1 - tail) === value.at(-1 - tail)) tail += 1;
    replace(state, start, old.length - tail, value, false);
    return state;
  }

  function mark(field, spoken, text) {
    if (!field || !spoken?.length) return;
    let state = follow(field);
    if (!state) fields.set(field, state = { value: text ?? field.value, ranges: [], replaced: null, lost: [] });
    for (const piece of spoken) {
      const at = piece ? state.value.indexOf(piece) : -1;
      if (at >= 0) state.ranges.push([at, at + piece.length]);
    }
  }

  document.addEventListener("beforeinput", ({ target }) => {
    const state = follow(target);
    if (state && target.selectionStart < target.selectionEnd) state.replaced = [target.selectionStart, target.selectionEnd];
  }, true);
  document.addEventListener("input", ({ target, inputType }) => {
    const state = follow(target);
    // The words are back as they were, so they are the dictated ones.
    if (state && !state.ranges.length && /^history|^insertFromPaste$/.test(inputType || "")) mark(target, state.lost);
  }, true);

  function pieces(field) {
    const state = field && follow(field);
    return state ? state.ranges.map(range => state.value.slice(...range).trim()).filter(Boolean) : [];
  }

  App.dictated = Object.freeze({
    // Writes a transcript over [start, end) of the field.
    insert(field, text, start, end) {
      const state = follow(field) || { value: field.value, ranges: [], replaced: null, lost: [] };
      fields.set(field, state);
      field.setRangeText(text, start, end, "end");
      replace(state, start, end, field.value);
      // Without the spaces that join it to its neighbours: a draft loses them at its ends.
      const from = start + text.search(/\S/);
      state.ranges.push([from, from + text.trim().length]);
    },
    // The field holds another text now. `text` where it is not written yet.
    set(field, spoken = [], text) {
      fields.delete(field);
      mark(field, spoken, text);
    },
    // Pieces that came into the field beside what it already held.
    add: mark,
    pieces,
    // What is left of `spoken` once a text kept outside the field was changed.
    after(spoken, before, value) {
      const text = { value: before };
      mark(text, spoken);
      text.value = value;
      return pieces(text);
    },
  });
})();
