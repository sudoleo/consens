# Projects
Keep related chats together, see how they stand, have tasks handed out, give common instructions, move chats in and out.

## Create a project {#projects}
words: folder, group chats, Ordner, Projekt anlegen, gruppieren, Projekte, organize, sortieren, Themen, zusammenhalten, categories, Ordner anlegen, make a folder, alles zu einem Thema zusammen, Chats ordnen, keep things together, in one folder, Chats sortieren, für die Arbeit und privat trennen, sort my chats, Mappe, Sammlung, group my conversations, Projekt teilen mit Kollegen, share a project
[[Projects]] in the sidebar → [[New project]]: write what it is about and send. That makes the project and begins its first chat. Within seconds it gets a short name for its topic; [[Rename]] in the menu “…” of its tile or page changes it. Leaving without sending leaves nothing.{% if has.own_plans %} To work in a folder of the own computer, choose it there as in any new chat. The folder is only the place where the project works: one folder can have several projects, and a chat that merely works in a folder is in no project.{% endif %} Up to {{ max_projects }} projects, names up to {{ project_name_chars }} characters, no projects inside projects.

The page [[Projects]] has a tile for each project. What needs the person comes first, then what works, what waits and what was used last. A tile names up to three tasks in the same order, with a check for a new result. “+ more” without a number: older chats are not loaded yet. The chat list has neither projects nor their chats. A sign at [[Projects]] in the sidebar or [[History]] says how those stand that are not pinned there: a dot when one needs the person, else a turning ring while one works, else a check for a new result. A pinned chat keeps its own row, and the search{% if has.inbox %} and [[All chats]] show{% else %} shows{% endif %} every chat.

A project here holds chats and instructions. It has no shared files: a file belongs to the chat it was added to. Projects belong to one account and cannot be shared with others.

## Pin a project to the sidebar {#pin-project}
words: Projekt, project, unpin, in die Seitenleiste, favourite project, Lieblingsprojekt, Projekt immer sichtbar, project in the sidebar, lösen, Schnellzugriff, quick access
Menu “…” of a project, on its tile, its page or the panel beside its chats → [[Pin to sidebar]]. It then has a row of its own below [[Projects]], above the chats, in the order of pinning. A click opens it like its tile, and the row says how it stands. “…” at the row, or a right click, has [[Unpin from sidebar]]. Many pinned projects scroll within their own place, so that the chats stay in sight.

Pinned projects are the same on every device.{% if has.own_plans %} Only a project that belongs to a folder on a computer is pinned in this browser alone, because consens stores nothing about folders.{% endif %}

## The page of a project {#project-page}
words: Projektseite, overview, Übersicht, Status, Stand, Updates, feed, picture updates, Bild-Updates, was ist passiert, how far, was läuft gerade im Projekt, project dashboard, open tasks, done chats, fertig, stop all, alles anhalten
Open [[Projects]] and choose the project. A sentence below its name says how it stands{% if has.own_plans %}, also when a limit ends{% endif %}. What needs you comes first.{% if has.own_plans %} Answer questions and approvals from your computer here.{% endif %}

The newest result stands there with its picture, then earlier ones; [[Show earlier]] adds more. The check settles a result{% if has.own_plans %}, 👍 👎 🤔 at the newest answer it{% endif %}. Each task has a row.{% if has.own_plans %} Ask the project chat for picture updates.{% endif %}

Up to three tasks at work show their step, “2 more” the others. “4 waiting” or “3 done” opens that list, [[Show all]] the rest.{% if has.own_plans %} “1 not finished” holds stopped tasks. Below an open list of finished tasks, [[Look for older tasks]] searches further back on your computer.

Waiting tasks include those that resume later. If only memory or [[Go easy on this computer]] holds one back, choose [[Start anyway]] for this task or [[Stop limiting parallel work]] for the computer.{% endif %} Scheduled tasks stay separate.

“…” includes [[Instructions]], [[Rename]]{% if has.own_plans %}, the folder location and [[New chat]] where the field continues a project chat{% endif %}. [[Stop all]] ends all running and waiting answers and prevents automatic restarts.

The field begins a chat{% if has.own_plans %} or writes to the project chat{% endif %}. A new one knows the newest chats and results. A temporary chat hides the field.

## A project beside its chat {#project-runs}
words: rechte Leiste, panel, Läufe, sessions, runs, overview, side panel, Übersicht neben dem Chat, Aufgaben rechts, Projekt öffnet Chat, wo ist die Projektseite
needs: own_plans
On a computer with a wide window, a project opens in its main chat: the project chat, else the first chat it had on your computer. The project has a narrow panel of its own at the right, which is always there. It lists the agents at work in the other chats: who needs you, works, waits or is done. Below the current step of a working one stand the steps before it. Choose one to open its chat; “…” at the top of the panel has [[Instructions]], [[Rename]] and [[Stop all]]. Files, branch and helpers of the chat you are reading are behind [[This chat]] at the bottom. Narrower windows and phones show the page of the project instead.

## The project chat, which hands out tasks {#project-chat}
words: Projektchat, coordinator, Koordinator, orchestrate, distribute tasks, Aufgaben verteilen, delegate, parallel, several tasks at once, mehrere Aufgaben gleichzeitig, start chats, Unteraufgaben, project manager, collect results
needs: own_plans
The first message on a project page starts a project chat with a model of your own plan, a connected computer running current consens, and either a folder or whole-computer access. Without a folder, give the path. Otherwise an ordinary chat starts.

The project chat reads the project and writes in its own folder. Only Claude on a Mac with a sandbox runs commands there. ChatGPT can read known text files and search cached web results. Claude on Windows and Linux has no command line here. Under (+) → [[Full Auto]] you can change whether it and its tasks ask about web addresses and commands, even before the first message. A merge always needs your approval.

The speech bubble ([[Open project chat]]) at the top opens it. A dot marks a new answer. [[Back to project]] at its top left, on a phone the arrow, returns to your place on the project page. Sending a message there opens the project chat. In a wide window [[Projects]] stands there and leads to all.

Tap “Working on 3 things” or “3 things done” under its answer for tasks and pictures. Answer questions there or on the project page. A dot at [[Projects]] or an alert means you are needed. Search finds tasks. The browser or iPhone Live Activity shows when all are done.

You can write to or stop each task. Each message can start up to {{ project_chat_starts }} chats and continue up to {{ project_chat_wakes }} times on your plan. Stopping the answer leaves tasks running. [[Stop all]] in the project's “…” menu ends all of them.

## How the tasks of a project work together {#project-tasks}
words: Kopie, own copy, working copy, merge, zusammenführen, übernehmen, taken over, Konflikt, conflict, wait for the folder, wartet auf den Ordner, parallel tasks, Prüfer im Projektchat, reviewer, one voice, report, Prüfbericht, Nachrichten zwischen Chats, Zustellung, vorgemerkt, Wartezeit, Statusantwort, Auskunft, message delivery, full report
needs: own_plans
Tasks start in copies. In the project chat, (+) → [[Full Auto]] → [[Allow direct changes]] lets tasks edit and delete original files. The project chat can also give work to existing chats there. Tasks there take turns. Ask the project chat about delays due to memory, a busy folder or provider, or [[Go easy on this computer]].

With Git, ask the project chat to apply the work or use [[Chat details]] → [[Review changes]] → [[Bring into the project]] in the task’s chat. Without Git, compatible changes apply automatically only if direct changes stayed on from the start. Undo them in the task’s chat. Otherwise a finished task says [[Changes waiting]] on the project’s tile and page, under [[Tasks]] and in the project chat. A click opens its files: choose [[Bring into the project]] or [[Discard the copy]].

Chats on the same computer can send each other messages. Open the step to see text and times. [[Queued for delivery]] means the message is saved. [[Answer started]] means the receiving chat has left the queue. [[Delivered]] means its model received the message. Waiting time is separate from work.

A task can start an answer. An information-only update goes to the running answer or waits for the next one without starting it. Tasks still send their results to the project chat automatically. In a report, [[Open the original answer]] shows the full text.

Reviews cover the final project answer. Open the line above it to read the report. Messages while tasks run go without review.

## Move chats into or out of a project {#move-to-project}
words: verschieben, move chat, add to project, remove from project, zuordnen, herausnehmen, Chat ins Projekt, drag, mehrere verschieben, in den Ordner legen, Gespräch in Ordner schieben, put a chat into a folder, einsortieren, falscher Ordner, aus dem Ordner raus
Menu “…” at the chat → [[Move to project]] or [[Remove from project]]. [[Move to project]] is only there once there is another project to choose; a new one begins on the page [[Projects]]. Several at once: “…” → [[Select]], mark them, then move. A chat is in one project at most. From the next message on, the instructions of its new project apply.

Chats on the own computer can be in projects too, up to {{ project_plan_chats }} of them.

## Instructions for a project {#project-instructions}
words: custom instructions, rules, context, system prompt, Anweisungen, Vorgaben, Regeln, eigene Anweisungen, Rolle, tone, immer beachten, Kontext für alle Chats, in diesem Ordner immer, für alle Gespräche im Ordner, in this folder always, only for this project, nur in diesem Projekt, siezen, duzen, gilt für alle Chats im Projekt, project rules
[[Projects]] → choose the project → “…” at the top of its page → [[Instructions]]: a text that applies in all its chats, up to {{ project_instruction_chars }} characters. Good for facts, rules and wishes that would otherwise be repeated in every chat. A change counts from the next message.

The agent, its helpers and the reviewers know it. The models of a comparison do not. For things that apply everywhere, use the memory.

In a project with chats on the own computer, consens asks before the instructions go there, and again after they changed: [[Send along]] or [[Leave out]].

## Rename, hide or delete a project {#manage-project}
words: Projekt aus Verlauf nehmen, Projekt nicht im Verlauf, project not in history, umbenennen, löschen, ausblenden, delete project, hide project, verstecken, remove, Projekt weg, rename, Ordner umbenennen, Ordner löschen, was passiert mit den Chats im Ordner, delete a folder, rename the folder, Ordner weg, sind die Unterhaltungen dann auch weg, Ordner wegmachen, folder name
On a project page, [[Settle]] on a finished chat keeps it in [[All chats]] until you need it again.

Use [[Delete project]] in the menu “…” of its tile or at the top of the project page to remove the project and its instructions. Its chats stay. [[Undo]] is offered for a moment. [[Rename]] is in the same menu. A name you gave is never replaced.

A project chat in a folder that is in no project of its own makes the folder's project. It has [[Hide project]] instead: it disappears from [[Projects]] in this browser until a new task starts there; its chats stay in the list, and nothing happens to the folder. It cannot be renamed here, because its name is that of the folder on the computer.

## Project limits and problems {#project-problems}
words: too many projects, couldn't be created, Limit, voll, Projekt lässt sich nicht, project full, Fehler, Ordner lässt sich nicht anlegen, can't create a folder, zu viele Ordner, Projekt lädt nicht
At {{ max_projects }} projects, delete one to make another. If chats of a project do not load, it is usually the connection: reload. If a chat cannot be moved, the project may have been deleted on another device.
