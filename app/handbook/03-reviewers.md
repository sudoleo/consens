# Reviewers and marks
Other AIs check the answer: what their marks mean, corrections, switching them off, own instructions and unfinished checks.

## What reviewers do {#reviewers}
words: cross-check, check, fact check, Prüfer, geprüft, prüfen mit, Gegenprüfung, Kontrolle, second AI, verification, wie wird geprüft, other AIs, wer kontrolliert die Antwort, die anderen KIs, was machen die anderen, who checks the answer, double-check, wird das überprüft, Kontrolleure, was sind Prüfer, why several AIs
Reviewers are AI models that read along while another model works on the question. They see its steps and sources, check the finished answer and mark the passages they object to. They work separately from each other, and it is best when they come from other companies than the model that answers.

They can also pause the work when a step looks risky. Then the person decides.

They use the same daily allowance as the answer: more reviewers use more of it. They only check; they never change the answer themselves.

## What the marks and colours mean {#marks}
words: highlight, colors, red, dotted, underline, Markierung, Farbe, rot, gepunktet, blass, wrong, doubtful, incomplete, falsch, zweifelhaft, unvollständig, legend, unterstrichen, markierte Stelle, farbige Stellen, bunt unterstrichen, unterstrichene Wörter, coloured text, gelb, orange, rote Stelle, what does the red mean, was bedeutet das Rote, dotted line, wavy line, gestrichelt, angestrichen, Striche unter dem Text, highlighted sentence, marks, Markierungen, Marken
- Red: a reviewer says the statement is wrong.
- Dotted: a reviewer doubts it.
- Fainter: something is missing there.

Tapping a mark shows who objects and why, a source if there is one, and what the agent made of it. To ask about the passage, select its text.

No mark means that nobody objected, not that the passage is proven. If the marks are not visible at all, see [[Settings]] → [[Display]] → [[Answer highlights]].

## Take over a correction {#corrections}
words: apply correction, fix, Korrektur übernehmen, korrigieren, corrected, automatically, automatisch, rückgängig, undo correction, Before, After, Vorher Nachher, Fehler ausbessern, berichtigen, wrong number fixed, fix the mistake, falsche Zahl, falsches Jahr, one AI says it is wrong, Verbesserung übernehmen, accept the change, Text wurde geändert, ausgebessert
If the agent agreed with a reviewer, the answer has a corrected sentence. Whoever has the answer open while it is checked gets it as an offer: [[Apply now]] above the answer takes all corrections, tapping a marked passage just that one, and [[Undo]] takes back the last step. Opened later, the chat shows the corrected text straight away; sharing and the next messages use it as well.

[[Settings]] → [[Agent]] → [[Apply corrections automatically]] puts them in without asking (shown only while [[Reviewers]] and [[Pass notes to the agent]] are on). If the agent sees it differently from the reviewer, its reason stands at the mark ([[The agent disagrees]]).

## Pass the reviewers' notes to the agent {#notes-to-agent}
words: findings, feedback loop, Hinweise weitergeben, Notizen, does the agent see the marks, sieht der Agent die Markierungen, notes, weiß er dass es falsch ist, reads the reviewers' comments, reagiert er auf die Prüfer, Einwände weiterreichen, tell the agent
[[Settings]] → [[Agent]] → [[Pass notes to the agent]], on by default; hidden while [[Reviewers]] is [[Off]]. The agent then reads what the reviewers noted and corrects the sentence or says why it stands. Switched off, only the person sees the notes. If a note was not dealt with, the mark says so and why.

## Choose reviewers {#choose-reviewers}
words: which models check, Prüfer auswählen, Prüfer ändern, how many reviewers, wie viele Prüfer, add reviewer, remove reviewer, Anzahl, andere Prüfer nehmen, wer soll prüfen, mehr Prüfer, fewer reviewers, prüfende Modelle, change who checks, AIs cross-check, Prüfer austauschen, einen Prüfer rauswerfen
At the message field: the small icons beside the model (“{{ compare_most }} AIs cross-check” or fewer). They are there only while somebody checks. Without a reviewer, open [[Reviewers]] in the (+) menu or in the model’s menu, or type /reviewers. Pick a preset or [[Custom]] and choose single models, up to {{ compare_most }}; with none, nobody checks. It counts from the next message, and the same models answer in [[Compare]].

In the iPhone app: tap the line above the message field on the start screen that says who checks (without a reviewer it is not there), or open [[Reviewers]] in the menu of the model’s name at the top or in the (+) menu.

A reviewer from another company than the answering model is the better choice, because models of one company often share the same mistakes.

## Switch the reviewers off, or only in the workspace {#reviewers-off}
words: disable, turn off, ausschalten, deaktivieren, keine Prüfung, ohne Prüfer, always, only workspace, immer, nur im Arbeitsplatz, save allowance, sparen, nicht mehr prüfen, ohne Kontrolle, skip the check, stop double checking, don't check, Prüfung abschalten, no more checking, nervt die Prüfung, dauert zu lange wegen Prüfung, too slow because of checks
[[Settings]] → [[Agent]] → [[Reviewers]]:
- [[Always]]: every message is checked.
- [[Only in the workspace]]: checking starts once the agent works in its workspace; other answers are not reviewed and use less of the allowance.
- [[Off]]: nobody checks the work or pauses it.

The same switch is in the list of reviewers at the message field. Switched off, the message field no longer mentions reviewers; [[Reviewers]] in the (+) menu brings them back. Without reviewers the line at the answer says [[Not reviewed]].

## Instructions for the reviewers {#reviewer-instructions}
words: custom instructions, Anweisung an die Prüfer, eigene Regeln, worauf achten, what to look for, primary source, always check, den Prüfern sagen, tell the reviewers, Prüfer sollen darauf achten, strenger prüfen, stricter, Vorgaben für Prüfer
[[Settings]] → [[Agent]] → [[Instructions for the reviewers]]: what they should always look out for, up to {{ reviewer_instruction_chars }} characters, for example “Check every figure against a primary source”. It saves by itself, and is hidden while [[Reviewers]] is [[Off]]. Only the reviewers read it; the agent never sees it. An empty field removes it.

If an answer is shared publicly, the page says that the reviewers had own instructions, without showing them.

## Read all notes of a review {#review-details}
words: review details, notes, who checked, Prüfbericht, Anmerkungen, alle Hinweise, all details, no objections, keine Einwände, was haben die Prüfer gesagt, what did the reviewers say, Kommentare der Prüfer, Liste der Einwände, all objections, Notizen lesen
[[Notes]] below the answer opens the list: notes on the answer, notes on the work, and who finished. [[No objections]] means that the reviewer read it and marked nothing; without any note the button is missing, unless a reviewer did not finish: then it says why. The line above the answer says by how many it was checked.

On a phone, arrows in an opened mark lead to the next passage.

## The check failed, is unfinished or was stopped {#review-unfinished}
words: not reviewed, partly checked, review stopped, nicht geprüft, teilweise geprüft, Prüfung fehlgeschlagen, abgebrochen, hängt, still reviewing, marks missing, no review from, Prüfung nicht fertig, prüft ewig, only two of three, Prüfer fehlt, reviewer missing, wurde nicht kontrolliert, check failed, one reviewer did not respond, noch nicht geprüft
The answer stands either way; only its check is incomplete. The notes name the reason for each reviewer, for example that a reviewer was busy at its provider, ran out of time, or returned nothing readable. The marks of the others stay valid.

- [[Not reviewed because the reviewers did not finish]]: in a chat on your own plan, use the retry button below the answer to repeat just the failed check. In other chats, you can ask the agent to check the saved answer.
- [[Not reviewed: the reviewers were off for this message.]] / [[Not reviewed: the reviewers check only work in the workspace.]]: that is the setting [[Reviewers]].
- After stopping an answer, its check ends too; notes from before stay visible.

If it happens often with the same reviewer, choose another one.

## The reviewers paused the work {#reviewer-paused}
words: reviewer paused, halt, angehalten, pausiert, gestoppt durch Prüfer, risky step, riskant, let it run, warum hält es an, Prüfer hat gestoppt, stopped by a reviewer, plötzlich angehalten, reviewer blocks it, Prüfer greift ein, weitermachen lassen
[[A reviewer paused the work]] or [[A reviewer paused before a step]] means that a reviewer thinks the next step may be wrong or do harm. The card shows the reason and what the step is. Only the person decides: let it run, stop, or write what should be done instead. Without a decision within {{ hold_minutes }} minutes the answer ends there.

## Hide or change the highlights {#highlights-setting}
words: too many colors, zu bunt, Markierungen ausblenden, highlights off, all checks, contradictions, critical only, colour blind, farbenblind, underline highlights, Lesbarkeit, Farben weg, farbige Striche loswerden, get rid of the lines, coloured lines annoying, turn off marks, Unterstreichung ausschalten, keine Markierungen mehr, clean text, nur das Wichtigste markieren, hide marks
[[Settings]] → [[Display]] → [[Answer highlights]]: [[Disagreements]] (the default) and [[All checks]] show every mark of the reviewers, [[Contradictions]] and [[Critical only]] only the red ones, [[No highlights]] none. The notes themselves stay available in the review.

[[Underline highlights]] adds a line under each mark for people who cannot tell the colours apart.

## Is a checked answer true? {#can-i-trust}
words: trust, reliable, hallucination, correct, zuverlässig, stimmt das, Halluzination, vertrauen, Garantie, proof, medical, legal, wahr, accuracy, verlässlich, kann ich mich darauf verlassen, trotzdem falsch, ist das sicher richtig, Fehlerquote, lügt er, does it lie, make things up, erfindet Sachen, geprüft heißt richtig, checked but wrong, stimmt das wirklich, how accurate
No. The check finds many mistakes, but models can share the same blind spot or the same wrong source. Unmarked text means no objection, not confirmed. Important things (health, law, money) should be looked up in the linked sources or with a professional. Below an answer, [[Sources]] shows what it is based on.
