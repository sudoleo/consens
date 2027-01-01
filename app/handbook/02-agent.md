# Agent and models
How a message is answered, choosing model and reasoning, messages while it works, questions the agent asks, and answers that end early.

## What happens after sending a message {#how-the-agent-works}
words: process, steps, how it works, what does the agent do, Ablauf, Schritte, was passiert, searches the web, Websuche, agent mode, tools, Werkzeuge, delete by itself, was macht er gerade, warum dauert das so lange, takes so long, Recherche, läuft weiter wenn ich zumache, close the tab, Fenster schließen, Handy sperren, im Hintergrund weiter, sucht im Internet, internet access
The chosen model works on the question in steps: it searches the web, reads sources, looks into attached files, makes pictures or files, uses the workspace, or asks other models for their own answers. How much of that happens is its decision; it can be asked for more or less.

The line above the answer says what is happening. Tapping it shows every step, also later. Meanwhile the reviewers read along and check the finished answer. The person can stop at any time.

The answer goes on when the page is closed: it is in the chat afterwards.

## Choose or change the model {#choose-model}
words: switch model, LLM, GPT, Claude, Gemini, DeepSeek, Grok, Kimi, Qwen, Mistral, Muse, which model, welches Modell, Modell wechseln, Modellauswahl, umstellen, default model, Standardmodell, best model, anderes Modell nehmen, wer antwortet mir, which AI is answering, welche KI ist das, schlaueres Modell, better model, stärkeres Modell, Modell unavailable, wo steht welches Modell, Modelle fehlen, use GPT instead
The name of the model stands at the message field; tapping it opens the list. The choice counts from the next message on, also in the middle of a chat, and is remembered for new chats. Where another model goes on in a chat, a thin line names both. Tap it for what the new model was given and why the one before stopped. Files it did not get are named below. A running answer keeps the model it began with.

In the iPhone app the name stands at the top. Its menu begins with the models chosen last; the others are under [[All models]].

The model that answers and the reviewers are chosen in the same place but are separate: changing one does not change the other. Models marked Pro need the Pro tier. If a chosen model is unavailable, the app picks another one for the next message and says so.

With an own Claude or ChatGPT plan its models stand in the same list. In an open chat one can also pick a model of the other side (own plan or consens): a line above the field says so, and on sending the conversation goes along into a new chat there; the old one stays. Where that is not possible, for example with Google data in the chat, the list says [[Starts a new chat]].

[[Chat models could not be loaded. Retry to continue.]]: [[Reload models]], or reload the page.

## Reasoning: how long a model thinks {#reasoning}
words: thinking, deep think, effort, Denkaufwand, nachdenken, Denktiefe, Reasoning-Stufe, low medium high extra high max, slower, gründlicher, schneller, länger denken, gründlicher nachdenken, thinking, länger überlegen, think harder, antwortet zu oberflächlich, Mathe, too quick, schneller antworten, faster, Denkstufe, Denkzeit
[[Reasoning]] stands beside the model. [[Auto]] uses what suits the model. Lower levels answer faster, higher levels think longer about hard questions, take longer and use more of the allowance. High levels ([[High]], [[Extra high]], [[Max]]) need the Pro tier; otherwise consens answers [[High reasoning levels are available on Pro. Choose Auto or a lower level.]] Some models have one fixed level or none; then nothing can be chosen. In the iPhone app [[Reasoning]] is in the menu of the model’s name at the top and in the (+) menu.

In [[Compare]], [[Reasoning]] is a switch in the (+) menu that makes all models think longer.

## Presets: Daily, Open Models, High Quality, Custom {#presets}
words: preset, Voreinstellung, Auswahl, Modellmischung, which reviewers, Daily, Open Models, High Quality, Custom, offene Modelle, strongest models, Prüfer-Mischung, fertige Auswahl, bundle, set of models, Zusammenstellung, beste Modelle, free models
A preset chooses which models check the answer and which the agent asks for a second opinion, not the model that answers. It is in the list of reviewers at the message field.
- [[Daily]]: fast models from different companies, the default choice.
- [[Open Models]]: only models with open weights.
- [[High Quality]]: the strongest models. Needs the Pro tier and uses more of the allowance.
- [[Custom]]: the person picks each model.

The same choice decides which models answer in [[Compare]]: changing it in one place changes it in the other.

## The agent asks other models {#second-opinion}
words: compare_models, second opinion, zweite Meinung, other models answer, andere Modelle fragen, cross-check, delegate, warum fragt er andere, Rat bei anderen KIs, asks other AIs, andere KIs befragen, frag auch die anderen, get another view, mehrere Meinungen, Rat holen
In a normal chat the agent can ask other models the same question and take their answers into account, by its own decision or because the person asks for it. [[Answers]] below the answer opens them, and [[Read model answers]] in its steps does too. Which models it asks is the choice of reviewers at the message field.

To see several answers side by side from the start, use [[Compare]].

## See every step {#steps}
words: progress, activity, what is it doing, Fortschritt, Schritte sehen, log, thoughts, Gedanken, commands, detailed progress, Aktivität, line above the answer, Zeile über der Antwort, was hat er gemacht, wie kam er darauf, zeig mir die Schritte, how did it get there, show work, welche Seiten hat er gelesen, Zwischenschritte, zugeklappt, thought for, Gedankengang, Details der Arbeit
The line above an answer says in plain words what is going on: searching, reading a page, running a command, waiting for a reviewer. Tap it for the list of all steps with their details, also in old chats.

[[Settings]] → [[Agent]] → [[Detailed progress]] shows each thought, command and output as it comes, instead of one quiet line.

The current step stays visible until the first words of the answer appear. Earlier steps fold into the line above the answer. You can reopen them even while they are folding away. If you have the list open on screen, it stays open. On a computer, hover over a finished answer or a progress update to see its local time. Older updates may have no recorded time.

## Write while the agent is working {#write-while-working}
words: interrupt, steer, add information, queue, unterbrechen, dazwischen schreiben, nachreichen, Nachricht hinterher, warten, Warteschlange, correction while running, send now, sofort senden, noch was vergessen zu sagen, während er schreibt, mittendrin ergänzen, während er arbeitet, add something while it works, second message, zweite Nachricht schicken, change direction mid-way, läuft noch, reingrätschen
Send to reach the agent before its next step. For later, use the plus menu → [[Send after this response]]. A single queued message can go to its original chat even after you switch chats. If it needs your input, find it there. Files in waiting or paused messages leave all {{ files_per_message }} slots free for the next message. [[Send now]] (⌘Enter, Ctrl+Enter) stops the current step and hands the message over at once. You can send a picture by itself, even while the answer is running. The arrow appears once the picture is ready; one with words waits for its files. The file name stands for the message if you leave the text blank.{% if has.own_plans %} A current version of consens on your computer can deliver photos and screenshots directly to a running ChatGPT, Claude or Gemini answer. Tap a delivered thumbnail to open the picture. If the message says to update Connect, the computer has an older version. Let the running answer finish so Connect can update.{% endif %} Where the answer cannot take the files, or the answer is almost done, the files and your words wait together until it ends.

Waiting messages stand above the field and can be changed or removed until they are read. After [[Stop]] they pause. You can remove them, move them up or send them with [[Resume]], [[Resume all]] or a new message. When an unsent message returns to its draft, pictures stay with their passages. If you stop the first file upload, the original message and its files return to the field.

## React to what the agent says {#react-while-working}
words: reaction, emoji, thumbs up, thumbs down, Daumen hoch, Daumen runter, Reaktion, reagieren, tapback, 👍, 👎, 🤔, Zustimmung, bestätigen, falscher Weg, unklar, ohne zu schreiben, Zwischenmeldung
While the agent works, one tap tells it what you think of something it just said. On a computer, move the mouse over the text; on a phone, press it for a moment. 👍 [[Looks right]]: it goes on without replying. 👎 [[Wrong direction]]: it thinks again and says what it does instead. 🤔 [[Explain this]]: it explains the point briefly.

The agent reads it before its next step, and the emoji stays at the text. Press the same one again to take it back, as long as the agent has not read it. Pointing at the text also shows, behind the emojis, when the agent said it.

A finished answer has the same three. On a computer they open at the smiley beside [[Copy]] and Share when you move the mouse over the answer; on a phone they stand at the smiley under the answer or at the top of the "…" menu. In a phone's browser the smiley is missing under earlier short answers, and as long as the answer can still be checked by another AI: the row has no room for it. 👍 only marks the answer, and only in this browser. 👎 and 🤔 send a message at once: the agent thinks again, or explains it in plain words. That is a new answer and counts like one. What you were writing in the field stays there.

## Stop an answer {#stop}
words: cancel, abort, halt, abbrechen, stoppen, anhalten, Stopp, Escape, beenden, hört nicht auf, hör auf, falsche Richtung, make it stop, Knopf zum Anhalten, Antwort abbrechen, redet zu viel, stop talking, stop generating
The send button becomes [[Stop]] while an answer is written and the message field has no new text or attachments; on a keyboard Esc does the same while the message field is empty. What is already there stays in the chat, and the next message can build on it. What was used until then counts towards the allowance.

[[The answer couldn’t be stopped. Try again.]] appears when the server could not be reached. Reload the page if it goes on.

## Edit a message or ask again {#edit-message}
words: change my question, rephrase, ändern, Frage bearbeiten, umformulieren, korrigieren, regenerate, neu generieren, nochmal, pencil, Stift, Tippfehler, repeat, last question, vertippt, versprochen, falsch gefragt, Frage korrigieren, nachträglich ändern, typo in my question, Nachricht ändern, fix my message, resend, noch einmal fragen, nochmal senden, wrong question, missverstanden
The last message has a pencil ([[Edit and send again]]); on a phone, press the message for a moment and choose [[Edit]]. The text goes back into the field and is sent as a new message; the old one and its answer stay above it. Beside the pencil stands [[Copy message]], in the phone’s menu [[Copy]]. An earlier message can be changed as well: [[Edit in a new chat]] opens a copy of the chat up to that point, and the old one stays as it is.

With an empty field the ↑ key brings back the last question. Messages with files cannot be edited; send a new one.

## Continue in a new chat from here {#branch}
words: fork, branch, copy chat, duplicate, abzweigen, verzweigen, Chat kopieren, zweite Variante, ab hier weiter, new chat from here, andere Richtung ausprobieren, different direction, ab dieser Stelle, von hier aus neu, without losing the original, split conversation, Gespräch teilen in zwei, Kopie vom Gespräch
Below an answer: [[Continue in a new chat]] (in the menu “…” if space is short). A new chat begins with everything up to there; the first one stays as it was. Useful for trying another direction or another model.

In chats on the own computer the words are copied, the files are not: they stay as they are now.

## The agent asks or waits for a decision {#agent-asks}
words: approval, confirmation, allow, question card, Rückfrage, Freigabe, Entscheidung, erlauben, bestätigen, wartet auf mich, Needs review, card above field, Karte, waiting for you, er wartet auf mich, warum macht er nicht weiter, Knopf Erlauben, was soll ich drücken, it asks for permission, popup question, Zustimmung, braucht meine Entscheidung, verlangt einen Schlüssel, Zeit abgelaufen
Sometimes the agent stops and shows a card above the message field:
- [[The agent asks before it goes on]]: [[Allow]] or [[Don’t allow]].
- [[The agent asks you to choose]]: tap an answer (keys 1 to 9 work too) or write an own one.
- [[The agent needs you in the browser]]: something only the person can do there, such as logging in. Afterwards [[Hand back]].
- [[The agent needs a key from you]]: a field for exactly this key. It is saved in the workspace for the agent's commands and never appears in the chat.
- A reviewer paused the work before a step or in the middle of it, with the reason. [[Let it run]] / [[Let it continue]], [[Stop here]], or write what should happen instead.

It waits {{ hold_minutes }} minutes. After that the agent goes on without the answer and says what is still open; after a reviewer's pause the answer ends instead, and writing again picks it up. Several cards come one after the other.

## Questions below an answer {#open-questions}
words: open question, offene Frage, offene Fragen, Frage unter der Antwort, Antwort antippen, tap an answer, white dot, weißer Punkt, Needs you, Braucht dich, Punkt geht nicht weg, dot stays, recommended, empfohlen, Frage schließen, dismiss question, später antworten, answer later, mehrere Fragen, Other answer, Andere Antwort
An answer can end with up to {{ open_questions }} questions only the person can decide. Nothing waits for them. They stand below the newest answer, the recommended option first. Tap one, or choose [[Other answer…]] and write your own. A single question is sent with the tap. With several, choose for each and then [[Send]]; any left out stay open. It goes out as an ordinary message that names question and answer.

Until then the chat needs the person: its row, its project and [[Projects]] have the white dot, on every device, also while tasks go on working. Reading the chat does not take it away. An answer does. Writing about something else leaves the questions open; if your words answer one, the AI takes it away itself. The cross closes a question without an answer; [[Undo]] brings it back.

Tapping allows nothing: a command, access or a step that needs approval still asks on a card of its own.{% if has.own_plans %} Chats on a connected computer need a current consens program for this. What the tasks of a project leave open stands in its project chat. If the computer is away, the answer waits and goes out once it is back.{% endif %}

## An answer ends early or fails {#answer-ended-early}
words: incomplete, cut off, error, abgebrochen, unvollständig, Fehler, hängt, bleibt stehen, step limit, time limit, context limit, provider busy, Modell überlastet, no answer, keine Antwort, stopped, didn't finish, saved answer, mitten im Satz Schluss, hört mittendrin auf, stopped halfway, rest of the text missing, wo ist der Rest, Antwort fehlt die Hälfte, output limit, mach weiter, continue, go on, half an answer, bricht ab, weiterschreiben, nicht fertig geworden, response reached its limit
What was written is saved. The line at the end says why it stopped:
- Allowance used up or nearly used up: go on after the reset, or with a smaller model and fewer reviewers.
- Step, time, output or context limit, or the model repeating itself: [[Continue]] below it goes on from there. If the model's tools kept failing, there is no [[Continue]]: ask again, or with another model. If a very long chat keeps reaching the context limit, start a new one with a short summary.
- The model is busy or unavailable at its provider: wait a moment, take the model the message offers, or [[Choose another model]].
- The connection broke: the answer goes on without the page. Open the chat again, or use [[Check saved answer]] / [[Recover saved answer]].
- Nobody decided within {{ hold_minutes }} minutes: write again.

[[Retry]] asks the same question again.

## “Your message wasn’t sent” {#message-not-sent}
words: not sent, sending failed, nicht gesendet, kommt nicht an, offline, connection lost, keine Verbindung, Verbindung verloren, back in the field, reload, Senden geht nicht, Something went wrong, can't be reached, kann nicht senden, Nachricht hängt, geht nicht raus, wird nicht abgeschickt, message stuck, won't send, nicht angekommen, send button does nothing, already running, too many requests, Server Fehler, server error, no internet
The text is never lost: it goes back into the field, or waits there until the connection is back ([[Goes out as soon as the connection is back]]).
- [[No connection. Continues by itself…]] Nothing to do: the answer goes on being written at consens and appears once the connection is back. What was missed then stands there at once, the page stays near the last line read, and [[Latest message]] leads to the end. A chat tapped meanwhile opens by itself as well.
- When offline, messages waiting for the same chat may be combined. If together they exceed {{ files_per_message }} files, send the second message after the first has gone out. If the browser cannot store a waiting message, keep the tab open and send it again when connected.
- [[Your message didn’t arrive and is back in the field.]] Send it again. If the page was reloaded, files have to be attached again.
- [[An answer is already running in this chat. Your message is back in the field.]] Often the same chat is open in another tab or on another device. Wait or stop that answer.
- [[Two AI runs are already active. Wait for one to finish or cancel it first.]] At most {{ active_runs }} consens answers run at the same time in one tab, normal chats included; answers on an own plan do not count.
- Too many requests in a short time: wait a minute.
- [[Something went wrong on our side.]] Try again a little later; if it stays, write to contact@consens.io.

## How long a message may be {#message-length}
words: character limit, too long, zu lang, Zeichenlimit, Wörter, maximum length, words, Textlänge, long text, langer Text, wie viel Text passt rein, zu viele Zeichen, too many characters, shorten, kürzen, ganzer Artikel einfügen, paste a long article, Buch einfügen
A message in a normal chat may have {{ question_chars }} characters. A pasted text that goes over is attached as a text file by itself. On a computer, pasting at the end of the message drops two or more trailing line breaks. A single break and paragraphs within the text stay. In [[Compare]] a question has at most {{ compare_words }} words. Longer material goes into a file.

## Sources and links in the answer {#sources}
words: citation, reference, proof, Quelle, Quellen, Beleg, Link kaputt, page not found, woher, evidence, footnote, tote Links, wo hat er das her, woher weißt du das, where did you get this, belegen, Nachweis, Webseiten Liste, Link geht nicht, link does not work, 404, stimmt die Quelle, made-up link, erfundene Quelle
Links stand in the text where they belong; [[Sources]] below the answer lists all of them. After an answer, the app opens its links. One that leads nowhere is marked: [[Page not found: the app opened this link after the answer, and the site says there is no such page.]]

No sources means the model answered from what it knows. Asking “look it up” makes it search.

## Tables, code, formulas and diagrams in answers {#answer-contents}
words: table, Tabelle, CSV, copy code, Code kopieren, diagram, chart, Diagramm, Formel, LaTeX, Excel, export table, mermaid, graph, Tabelle in Excel übernehmen, Tabelle kopieren, Code Block, Schaubild, Grafik, chart larger, Formel wird komisch angezeigt, formula, Programmcode übernehmen
- Tables: [[CSV]] and [[Markdown]] under a table copy it.
- Code: [[Copy code]] at the block, in a wide window it stays in view beside a long one; HTML also has [[View as page]].
- Diagrams are drawn in the answer and can be opened larger.
- Formulas are shown as formulas.

For a real file (Excel, Word, PDF, a website) just ask for it; it then stands under the answer to download.

## Copy, download or read an answer aloud {#copy-answer}
words: copy, clipboard, kopieren, export, exportieren, speichern, Markdown, vorlesen, read aloud, listen, anhören, voice, Stimme, print, drucken, save chat, Text rauskopieren, in Word übernehmen, als Datei sichern, ganzer Chat als Datei, ausdrucken, laut vorlesen, vorgelesen bekommen, read to me, hören statt lesen, listen to the answer, Zwischenablage, chat herunterladen
Below every answer: copy, share and [[Continue in a new chat]], on a phone partly under “…”. In a temporary chat there is only copy. The whole chat as a file: chat menu → [[Download as Markdown]]. Reading an answer aloud: on a phone “…” below it → [[Read aloud]], on a computer type /listen. It uses the voice of the device and stops when you switch chats. It is offered on devices with a voice.

## The suggested next message {#suggestion}
words: grey text, autocomplete, Vorschlag, grauer Text, Tab, Ghost text, vorgeschlagene Nachricht, suggestion off, grauer Satz im Feld, steht schon was im Feld, nicht von mir getippt, text I did not write, gray sentence, Schreibfeld Vorschlag, suggested text, predicts my next question, Satz im Eingabefeld
After an answer the empty field may show in grey what one might write next. Tab or the arrow takes it over; typing ignores it. [[Settings]] → [[Agent]] → [[Suggest the next message]] switches it off.

## Saved prompts and the “/” menu {#saved-prompts}
words: templates, snippets, Vorlagen, Textbausteine, slash commands, own commands, gespeicherte Prompts, Befehle, shortcut text, Schrägstrich, wiederverwenden, immer der gleiche Text, same text every day, reuse, insert text, Vorlage speichern, standard question, Textvorlage, Prompt speichern, jeden Morgen dasselbe tippen, keep a prompt, store
(+) at the message field → [[Your prompts]] → [[New prompt]]: a name and a text, up to {{ max_prompts }} prompts of {{ prompt_chars }} characters. Type / in the field and pick one; the text is inserted and can still be changed before sending. What stands in the field can be saved before sending: ⌘K or Ctrl+K → [[Save the message as a prompt]].

The same “/” menu has commands: new chat, temporary chat, ask on the side, continue in a new chat, copy, share, download, model, reviewers, files, workspace; it lists only what fits the chat that is open.

## Ask about a passage {#quote-passage}
words: quote, zitieren, markieren, select text, Text markieren, nachfragen zu Stelle, highlight, Stelle, comment on passage, follow-up, zu diesem Satz fragen, ask about this sentence, Absatz markieren, nur diesen Teil, einzelne Stelle ansprechen, refer to a paragraph, comment, Kommentar zu einer Stelle
Select text in an answer: a small menu offers to ask about it, on the side or in the chat. The passage stands above the field as [[Quoted]] and can be removed there with ×. The same menu saves something to memory.

After comments on several passages, the answer shows above each part the beginning of the quote it answers. Hold it to see the whole quote, tap it to keep it open. It appears only where the model says which passage it means.

To send pictures with a question about a passage in the chat, use the picture button beside its comment, paste a screenshot there or drop pictures there. On a phone, the message field belongs to the passage named in its hint. Tap the passage card to edit the comments and pictures together, then tap [[Done]]. A number on each thumbnail shows which passage it belongs to. Removing a passage also removes its pictures. All passages together share the limit of {{ files_per_message }} files for the message.
