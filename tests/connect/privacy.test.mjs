/** What the privacy notice says goes to a reviewer (templates/privacy.html), held against what really does. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { reviewMaterial, reviewRequest } from "../../connect/review.mjs";
import { WorkLog } from "../../connect/worklog.mjs";

const page = readFileSync(new URL("../../templates/privacy.html", import.meta.url), "utf8");
const paragraph = (start) => {
  const at = page.indexOf(`<p>${start}`);
  assert.notEqual(at, -1, start);
  return page.slice(at, page.indexOf("</p>", at));
};
const names = (text, words) => { for (const word of words) assert.ok(text.includes(word), word); };

const turn = {
  chat_id: "c", id: "t", position: 1, question: "Fix it", assistant_response: "Fixed.", attachments: [{ name: "plan.pdf", size: 9 }],
  agent_activity: [{ name: "command", command: "cat ~/notes", output: "MY NOTES", sources: [{ url: "https://example.com/a", title: "A" }] }],
};
/** Which words of the notice stand for a field of the material or the record. */
const MATERIAL = { earlier: "the chat up to that answer", question: "the chat up to that answer", answer: "the chat up to that answer", web_pages: "the addresses and titles of the pages it used", files: "the names of attached files" };
const RECORD = {
  command: "the commands the AI ran", output: "with their output", searched: "its searches", said: "what it wrote", thought: "and thought in between",
  read: "the names of files it read or changed", changed: "the changed lines",
};
/** The person's own words, pages told above, and what says nothing about them. */
const PLAIN = ["entry", "exit_code", "user_added", "opened_page"];

test("what every reviewer reads is what the notice names, and no command is among it", () => {
  const material = reviewMaterial(turn, []);
  assert.deepEqual(Object.keys(material).sort(), Object.keys(MATERIAL).sort());
  for (const start of ["If the models of consens check", "If one of your plans checks"]) names(paragraph(start), Object.values(MATERIAL));
  assert.match(paragraph("If the models of consens check"), /We do not include commands or the contents of your files/);
  const told = JSON.stringify(material) + reviewRequest(turn, []);
  assert.doesNotMatch(told, /notes|NOTES/);
  assert.deepEqual(material.files, ["plan.pdf"]);
});

test("the record of the work holds what the notice names and nothing else", () => {
  const text = paragraph("When it checks by itself");
  const log = new WorkLog({ folder: "/home/anna/shop", home: "/home/anna" });
  for (const event of [
    { k: "reasoning", id: "r", text: "Let me see." }, { k: "aside", text: "I look first." }, { k: "note", text: "Also this." },
    { k: "tool", id: "1", name: "command", state: "succeeded", command: "printenv", output: "API_KEY=abcd1234efgh5678", exit_code: 0 },
    { k: "tool", id: "2", name: "search", state: "succeeded", query: "vat" }, { k: "tool", id: "3", name: "fetch", state: "succeeded", url: "https://example.com" },
    { k: "tool", id: "4", name: "read", state: "succeeded", path: "a.txt", output: "WHAT IS IN IT" },
    { k: "wrote", steps: [{ path: "/home/anna/shop/b.txt", was: "one\n", text: "two\n" }] },
  ]) log.add(event);
  const atTheEnd = log.summary(), along = log.take();
  const fields = new Set([...atTheEnd, ...along].flatMap(Object.keys));
  assert.deepEqual([...fields].filter((field) => !PLAIN.includes(field)).sort(), Object.keys(RECORD).sort());
  names(text, Object.values(RECORD));
  assert.doesNotMatch(JSON.stringify(along), /WHAT IS IN IT|abcd1234/);
  assert.match(text, /removes what it recognizes as a password or access key; it does not recognize every one/);
});
