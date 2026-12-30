/**
 * A message that comments on several numbered passages of an answer
 * (static/js/composer-quote.js). The model is asked to say which part of its
 * answer belongs to which passage, and the page shows the quote there
 * (static/js/quote-refs.js). The same words as app/services/quote_refs.py.
 */
const PASSAGES = /(?:^|\n\n)(?:Quoted from the previous answer|Please comment on this passage from the previous answer):\n“\[1\] [\s\S]*\n\[2\] /;
const NOTE = "\n\n[The passages in this message are numbered. Begin each paragraph, heading or list item of your answer that answers one of them with its number, as in `↳ [2]`, or `↳ [1] [3]` where it answers two. The app turns that into a line that shows the person the quoted words. Mark each passage once, where its answer begins, and nothing that belongs to no passage in particular.]";

/** Stands behind the message. */
export const quoteNote = (question) => (PASSAGES.test(String(question || "")) ? NOTE : "");

const MARKS = /^([ \t]*(?:>[ \t]*)*(?:(?:[-*+]|\d{1,9}[.)]|#{1,6})[ \t]+)*(?:\*\*|__)?)↳(?: ?,? ?\[\d{1,2}\])+[ \t]*(?:[:.–—-][ \t]+)?(?:\n(?=\S))?/gm;
/** An answer without them, for whoever does not show the quotes. */
export const withoutRefs = (text) => (text.includes("↳") ? text.replace(MARKS, "$1") : text);
