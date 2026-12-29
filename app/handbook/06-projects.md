# Projects
Keep related chats together, see how they stand, have tasks handed out, give common instructions, move chats in and out.

## Create a project {#projects}
words: folder, group chats, Ordner, Projekt anlegen, gruppieren, Projekte, organize, sortieren, Themen, zusammenhalten, categories, Ordner anlegen, make a folder, alles zu einem Thema zusammen, Chats ordnen, keep things together, in one folder, Chats sortieren, für die Arbeit und privat trennen, sort my chats, Mappe, Sammlung, group my conversations, Projekt teilen mit Kollegen, share a project
[[Projects]] in the sidebar → [[New project]]: write what it is about and send. That makes the project and begins its first chat. It gets its name from the title of that chat; [[Rename]] in the menu “…” of its page changes it. Whoever leaves the page without sending leaves nothing behind.{% if has.own_plans %} To work in a folder of the own computer, choose it there as in any new chat. The folder is only the place where the project works: one folder can have several projects, and a chat that merely works in a folder is in no project.{% endif %} Up to {{ max_projects }} projects, names up to {{ project_name_chars }} characters, no projects inside projects.

The page [[Projects]] has a tile for each project. What needs the person comes first, then what is at work, then what was used last. Each says how it stands: [[Needs you]], [[Working]], [[Done]] while the result was not looked at yet, else the day it was last used. A dot at [[Projects]] in the sidebar means that one of them needs the person. In the list of chats a project is one row in place of its chats, for example “consens · 2 working”; it opens the page of the project. A pinned chat keeps its own row, and the search{% if has.inbox %} and [[All chats]] show{% else %} shows{% endif %} every chat.

A project here holds chats and instructions. It has no shared files: a file belongs to the chat it was added to. Projects belong to one account and cannot be shared with others.

## The page of a project {#project-page}
words: Projektseite, overview, Übersicht, Status, Stand, Updates, feed, picture updates, Bild-Updates, was ist passiert, how far, was läuft gerade im Projekt, project dashboard, open tasks, done chats, fertig, stop all, alles anhalten
[[Projects]] → choose the project. From top to bottom, and only what there is:
- What waits for the person. {% if has.own_plans %}A question or an approval of a chat on the own computer can be answered right there; anything else{% else %}It{% endif %} opens its chat with a click, also a chat that failed.
- What is at work: each task with the step it is at and for how long.
- [[Updates]], the newest first: what happened, and below it in small which chat it comes from and when. The result of every task stands there, with its last picture.{% if has.own_plans %} To hear more on the way, tell the project chat in one's own words, for example “I want picture updates from every task”; it passes that on, and the tasks post words or pictures while they work.{% endif %}

A click on any of them opens its chat, and Back or a swipe to the right leads to the project again. Scheduled tasks are not part of a project.

“…” at the top holds the rest: [[Stop all]] while something is going on, [[Instructions]], [[Rename]] and what else belongs to the project{% if has.own_plans %}; for a project in a folder also where it lies, and [[New chat]] where the field goes on with a project chat{% endif %}. [[Stop all]] ends every running and waiting answer of the project, and nothing goes on by itself afterwards.

The message field at the bottom begins a new chat in the project{% if has.own_plans %} or writes to its project chat{% endif %}. While a temporary chat is open the page has no field.

## The project chat, which hands out tasks {#project-chat}
words: Projektchat, coordinator, Koordinator, orchestrate, distribute tasks, Aufgaben verteilen, delegate, parallel, several tasks at once, mehrere Aufgaben gleichzeitig, start chats, Unteraufgaben, project manager, collect results
needs: own_plans
A project can have one chat that coordinates: told what is to be done, it starts a chat of its own for each task, writes to them and hears by itself how they ended. It begins with the first message in the field of the project's page, if that goes to a model of the own plan on a reachable computer with a current consens program and in a folder. A project of one's own that has no chat in a folder yet begins an ordinary chat instead.

Afterwards the field of the page writes to it. Below its answer stands one line, for example “Working on 3 things”, later “3 things done”; a click unfolds the tasks with small pictures of what they have shown. What a task asks can be answered there and on the project's page. The tasks belong to the project: in the list of chats its one row stands for them, with a dot when one of them needs the person. The search finds them. A notification comes when somebody is needed and once when all is done.

The chats it starts can be stopped or written to and are never allowed more than the project chat. It reads the project folder but changes nothing there itself.

After each message it can start up to {{ project_chat_starts }} chats and go on by itself up to {{ project_chat_wakes }} times. Stopping its answer lets the chats it started go on; [[Stop all]] in the menu “…” of the project ends all of them. All of it uses the limits of the own plan.

## How the tasks of a project work together {#project-tasks}
words: Kopie, own copy, working copy, merge, zusammenführen, übernehmen, taken over, Konflikt, conflict, wait for the folder, wartet auf den Ordner, parallel tasks, Prüfer im Projektchat, reviewer, one voice, report, Prüfbericht
needs: own_plans
Every task works at once in its own copy of the project, so none waits for another. Once its answer is complete, consens brings its changes into the project folder by itself; that can be taken back in the chat of the task. If two tasks changed the same place, the task is asked to put both together. The person is asked only where something the project has would be lost, or for a protected file.

In the project chat only one voice speaks: what it says while its tasks still work is not reviewed, and of the review of the result only the line above the answer says how it ended. Open that line to read the report.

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
words: umbenennen, löschen, ausblenden, delete project, hide project, verstecken, remove, Projekt weg, rename, Ordner umbenennen, Ordner löschen, was passiert mit den Chats im Ordner, delete a folder, rename the folder, Ordner weg, sind die Unterhaltungen dann auch weg, Ordner wegmachen, folder name
[[Projects]] → choose the project → “…” at the top of its page:
- [[Rename]].
- [[Delete project]]: removes the project and its instructions. The chats stay in the list, without the project; to delete them as well, select and delete them first. [[Undo]] is offered for a moment.

A project chat in a folder that is in no project of its own makes the folder's project. It has [[Hide project]] instead: it disappears from [[Projects]] in this browser until a new task starts there; its chats stay in the list, and nothing happens to the folder.

## Project limits and problems {#project-problems}
words: too many projects, couldn't be created, Limit, voll, Projekt lässt sich nicht, project full, Fehler, Ordner lässt sich nicht anlegen, can't create a folder, zu viele Ordner, Projekt lädt nicht
At {{ max_projects }} projects, delete one to make another. If chats of a project do not load, it is usually the connection: reload. If a chat cannot be moved, the project may have been deleted on another device.
