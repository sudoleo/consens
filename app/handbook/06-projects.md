# Projects
Keep related chats together, see how they stand, have tasks handed out, give common instructions, move chats in and out.

## Create a project {#projects}
words: folder, group chats, Ordner, Projekt anlegen, gruppieren, Projekte, organize, sortieren, Themen, zusammenhalten, categories, Ordner anlegen, make a folder, alles zu einem Thema zusammen, Chats ordnen, keep things together, in one folder, Chats sortieren, für die Arbeit und privat trennen, sort my chats, Mappe, Sammlung, group my conversations, Projekt teilen mit Kollegen, share a project
The first one: at a chat “…” → [[Move to project]] → [[New project]]. Once there is one, [[Projects]] in the sidebar opens the list of projects, with [[New project]] at its end. Choosing a project opens its page. In the normal list each chat names its project; once one of a project's chats is opened from its page, the list shows only the chats of that project, and the arrow beside its name leads back to all chats. Up to {{ max_projects }} projects, names up to {{ project_name_chars }} characters, no projects inside projects.

A project here holds chats and instructions. It has no shared files: a file belongs to the chat it was added to. Projects belong to one account and cannot be shared with others.

## The page of a project {#project-page}
words: Projektseite, overview, Übersicht, Status, Stand, how far, was läuft gerade im Projekt, project dashboard, open tasks, done chats, fertig, stop all, alles anhalten
[[Projects]] → choose the project. The page has one line for each open chat, in this order: [[Needs you]] (a question or an approval waits), [[Failed]] or [[Limit reached]], then what works (a turning ring), then [[Waiting]]. A tick means done. Clicking a line opens the chat. What is over is folded into the last line, for example “3 done”; clicking it unfolds the chats. When nothing is open any more, they are unfolded already.
{% if has.own_plans %}
What the project chat handed out stands together below the message it came of, with how far it is, for example “2 of 4 done”; a click on that message leads to the project chat. Chats the person began themselves come after it under [[Your own chats]]; one of them that waits for the person stands at the very top.
{% endif %}
“…” at the top holds the rest: [[New chat]], [[Stop all]] while something is going on, and what else belongs to the project{% if has.own_plans %}; for a folder on the own computer also where it lies{% endif %}. [[Stop all]] ends every running and waiting answer of the project, and nothing goes on by itself afterwards.

The message field at the bottom begins a new chat in the project{% if has.own_plans %} or writes to its project chat{% endif %}. Only looking at the page changes nothing: going back leads to the chat from before. While a temporary chat is open the page has no field.

## The project chat, which hands out tasks {#project-chat}
words: Projektchat, coordinator, Koordinator, orchestrate, distribute tasks, Aufgaben verteilen, delegate, parallel, several tasks at once, mehrere Aufgaben gleichzeitig, start chats, Unteraufgaben, project manager, collect results
needs: own_plans
A project can have one chat that coordinates: told what is to be done, it starts a chat of its own for each task, writes to them and hears by itself how they ended. It begins with the first message in the field of the project's page, if that goes to a model of the own plan on a reachable computer with a current consens program and a folder is chosen. A new project of one's own does not know its folder yet: the field says [[Choose a folder]], and sending asks for it first. Otherwise the field begins an ordinary chat.

Afterwards [[Project chat]] at the top of the page leads to it; a dot there says that it waits for the person. Below its answer stand the tasks that came of the message, how many are done, and small pictures a task has shown; a click opens the task or the picture. Once all are done they fold into one line above the result. What a task asks can be answered right there. In the list of all chats the project chat stands for its tasks. A notification comes when somebody is needed and once when all is done.

The chats it starts are ordinary ones and can be stopped or written to. They are never allowed more than the project chat. It reads the project folder but changes nothing there itself.

After each message it can start up to {{ project_chat_starts }} chats and go on by itself up to {{ project_chat_wakes }} times. Stopping its answer lets the chats it started go on; [[Stop all]] in the page's menu ends all of them. All of it uses the limits of the own plan.

## Move chats into or out of a project {#move-to-project}
words: verschieben, move chat, add to project, remove from project, zuordnen, herausnehmen, Chat ins Projekt, drag, mehrere verschieben, in den Ordner legen, Gespräch in Ordner schieben, put a chat into a folder, einsortieren, falscher Ordner, aus dem Ordner raus
Menu “…” at the chat → [[Move to project]] or [[Remove from project]]. Several at once: “…” → [[Select]], mark them, then move. A chat is in one project at most. From the next message on, the instructions of its new project apply.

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

A folder on the own computer that has chats stands in the list like a project. It has [[Hide project]] instead: it disappears from [[Projects]] in this browser until a new chat starts there; its chats stay in the list, and nothing happens to the folder.

## Project limits and problems {#project-problems}
words: too many projects, couldn't be created, Limit, voll, Projekt lässt sich nicht, project full, Fehler, Ordner lässt sich nicht anlegen, can't create a folder, zu viele Ordner, Projekt lädt nicht
At {{ max_projects }} projects, delete one to make another. If chats of a project do not load, it is usually the connection: reload. If a chat cannot be moved, the project may have been deleted on another device.
