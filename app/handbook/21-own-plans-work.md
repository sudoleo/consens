# Own Claude or ChatGPT plan: working with it
Projects on the computer, approvals, Git, copies, undo, several answers, checking, planned tasks, browser, simulator and control of the computer.

## Models and limits of the own plan {#plan-models-limits}
words: five-hour limit, weekly limit, Wochenlimit, Fünf-Stunden-Limit, how much left, wie viel übrig, switch Claude ChatGPT, reasoning, Limits, plan models, Verbrauch Abo, Opus fehlt, nur Sonnet, why can't I pick Opus, welche Modelle habe ich im Abo, five hours, fünf Stunden, wie viel habe ich noch vom Abo, weekly, how much of my plan is left, wo ist Opus, missing model
needs: own_plans
The models of the plans are in the model list at the message field. In a chat one can switch between Claude{% if has.gemini_plan %}, ChatGPT and Gemini{% else %} and ChatGPT{% endif %} on the same computer; a consens model starts a new chat. Which models there are depends on the plan.

[[Limits]] at the bottom of the sidebar shows how much of the five-hour and the weekly limit is left and when it is full again. Where the use so far allows a forecast, it also says whether the limit lasts until then or when it runs out. Numbers are as fresh as the computer: while it is asked the page says [[Updating…]], and numbers that are older say from when they are. These are limits of Anthropic{% if has.gemini_plan %}, OpenAI or Google{% else %} or OpenAI{% endif %}; use outside consens counts too. The AI in a chat on an own plan can look this up as well: ask it what the plans have left, or to plan several tasks around it. In the iPhone app they are in the (+) menu and under [[All models]] in the menu of the model’s name.

## Let consens choose a plan {#plan-balance}
words: Automatisch, Abos von selbst ausgleichen, automatische Modellauswahl, welches Abo, plan balance, automatic choice, Auto, wechseln bei Limit
needs: own_plans
With two plans signed in on one computer and a recent version of the app there, choose [[Automatic]] at the message field. Check which providers may receive your conversations. [[Turn on and use]] enables it for that computer and selects it for this chat. A new or changed account needs a separate yes. The switch [[Balance plans automatically]] under [[Settings]] → [[Connections]] starts off.

consens chooses a plan for the work, taking remaining limits into account. A chat keeps its model while it can answer. The field says [[Automatic]], the answer names the model and [[This chat]] shows the reason when available. The AI can also choose for project tasks and helpers.

At a limit the chat can continue on another approved plan. Even if you picked a specific model, after a switch the chat stays on the new plan. If all plans are used up, send with [[Automatic]] to wait for the next refill. [[Don’t continue]] cancels this. Turning off the switch cancels pending switches and waits. A chat outside the agreement stays with its account. Sign back in or choose a model if needed. The computer must be on and connected. Temporary chats do not switch or wait. Comparisons and scheduled tasks are excluded.

## Ask before a step, or Full Auto {#plan-approvals}
words: approve command, allow command, Befehl erlauben, fragt ständig, asks every time, full auto, autopilot, ohne Nachfrage, don't ask again, Freigabe, erlauben, yolo, permissions, auto mode, fragt bei jedem Schritt, dauernd bestätigen, nervt mit Fragen, asks for every little thing, always confirm, stop asking me, ob er darf, einfach machen lassen, soll nicht fragen, let it run without me, permission prompts, ständig klicken
needs: own_plans
With [[Full Auto]] off, a command that needs your own permissions or an internet address can bring up a card. Claude on a Mac can run commands inside a sandbox. Web search in ChatGPT uses cached results here.

The card offers [[Allow once]] (for an address [[Allow for this chat]]), [[Don’t allow]], and either [[Always allow this command in this chat]] for that exact command in the same working directory or [[Turn on Full Auto for this chat]], which switches [[Full Auto]] on. One can also write what it should do instead. A question waits {{ ask_minutes }} minutes, then it counts as no.

Only the latest completed answer can offer [[Allow and continue]] for access to the whole computer. Sending a follow-up closes that offer. Choose [[Not now]] to keep the current access.

## Full Auto on one computer or in one chat {#plan-auto}
words: full auto, Full Auto einschalten, am Ordnerknopf, ganzer Computer, alle Chats, fragt nach Befehlen, permissions, starts automatically, stop asking, Projektchat
needs: own_plans
Confirm [[Whole computer]] during setup to use [[Full Auto]] for commands and web addresses. With [[Your folders]] you can opt in separately. If an update needs confirmation, use (+) → [[Set up Full Auto]] or [[Settings]] → [[Connections]] → [[Change access]]. Confirm once in the access window on this computer. Commands can delete files even outside your folders and send data over the internet. Commands running with your permissions can also read files containing passwords and keys. This covers new and existing chats, helpers and scheduled tasks. In [[New folder]], Full Auto stays off. Update Connect and reload the page if a switch is missing.

Use (+) → [[Full Auto]] or the folder button to turn it off for a chat. It stays off. An unrestricted answer stops. You can stop services there. On Windows and Linux, [[Start with your permissions]] can change files outside the folder. Merges from the project chat, screen control and new setup commands need separate approval. Read-only helpers, tasks with a condition and messages with less access keep their limits. Unsigned conversations cannot use Full Auto.

## What project chats and their tasks may run {#plan-task-commands}
words: Befehle gesperrt, commands are blocked in this task, Aufgabe ohne Full Auto, task cannot run commands, Aufgabe in einer Kopie, Projektchat Befehle, project chat no commands, git push in einer Aufgabe, tests in a task, warum führt die Aufgabe nichts aus, didn’t start this reply yourself
needs: own_plans
The project chat hands out work and has no commands beyond a sandbox, even with [[Full Auto]]. There, Claude on a Mac can run commands in the sandbox. ChatGPT, and Claude on Windows and Linux, have no command line; ChatGPT can read known text files but cannot search the folder or inspect Git history.

A task in a copy starts with the [[Full Auto]] setting of its project chat. While it is on, commands run without asking and with your permissions, so they can also reach files outside the copy, including the originals. File edits through the AI’s own tools stay in the copy.

[[Full Auto]] holds once confirmed on the computer, or once you turn it on in one chat; new tasks take it over from their project chat. Without it nobody is asked: commands that need your permissions are blocked, and the task says why. ChatGPT, and Claude on Windows and Linux, then have no command line in the task. Turn on [[Full Auto]] under (+) in the task, or [[Set up Full Auto]] if that is offered, then send a message. It applies from the next reply. A reply you did not start yourself can also run without it: send a message to continue.

## See, undo and bring back file changes {#plan-undo}
words: revert, rückgängig machen, changed files, geänderte Dateien, take back, zurücknehmen, diff, undo edit, Dateien wiederherstellen, bring back, restore file, was hat er geändert, Änderungen zurücknehmen, hat meine Datei kaputt gemacht, undo what you changed, Datei wie vorher, broke my code, put it back, was wurde geändert, which files did you touch, alles zurück, zerschossen
needs: own_plans
In its own folder, a chat automatically offers up to 20 new or changed files per answer for download, each up to {{ plan_file_mb }} MB. Files at the top level come first. For four or more entries, tap [[Files]] to open the list. Temporary work in `.consens-tmp/` stays on the computer.

In [[Chat details]], expand the plan for all steps or the helpers for individual updates. Questions and running previews stay visible. Open [[Tools and details]] for the browser, simulator, stopped previews, computer, folder and Git. Expand [[Files]] for files made in the chat.

In a worktree, a separate copy or after choosing a model’s answer, open [[Chat details]] → [[Files by answer]]. For direct edits, open the summary below the answer. Tap a file for the changed lines. [[Take back]] returns one or all of them to how they were before the answer, [[Bring back]] reverses that. One can write comments on single lines and send them.

If a file was changed again since, only this answer's part is taken out where that is clear; otherwise it stays, and the list says why. [[Authorship unclear]] means a file may also contain work by you or someone else, so [[Take back]] leaves it as it is and none of that is lost. Files that are too large and what commands did outside the folder stay as they are; commits stay in Git. It needs a device that is allowed on the computer. Older versions are kept up to about {{ undo_mb }} MB per chat. A backup or Git is still a good idea.

## Two chats in one project: worktrees {#plan-copies}
words: worktree, working copy, Arbeitskopie, parallel chats, gleicher Ordner, same folder, base branch, Basis-Branch, Branch wählen, choose branch, merge into main, in main mergen, separate copy, eigene Kopie, direkt im Projekt, zwei Chats gleiches Repo, überschreiben sich, overwrite each other, two chats same repo, gleichzeitig am selben Projekt, kommen sich in die Quere, conflict between chats, isolated, T3 Code, wo ist meine Änderung, change is missing in my project
needs: own_plans
With Git, each chat can use its own folder and branch “consens/…”. In the folder menu, [[Choose automatically]] uses a worktree while another chat works in the project. [[In the project folder]] waits instead. [[In a worktree of its own]] always takes one.

[[Begins with]] sets the branch. By default it uses the server’s main branch or, with [[Choose automatically]], your project’s branch. Uncommitted and ignored files such as .env stay behind. The server may lack local commits.

In [[Chat details]] → [[Review changes]], [[Bring into the project]] applies changes locally. Nothing is published. Confirm if other changes could come along. [[Git details]] shows the branch and, with a server, [[Push and open a pull request into {branch}]]. For conflicting lines, [[Have the AI combine them]] prepares a result to review. Your open edits stay safe.

If the staged and saved versions differ, check both in Git and save the one you want. If a full disk or a crash stops a merge, nothing is lost: make room, close programs using the project and try again. Connect finishes or takes back the rest itself. It cannot apply changes to links, submodules or folder names. [[Have the chat check the files]] explains the way.

[[Discard the worktree]] keeps commits on their branch. If another program blocks the move, close it and try again.

At most {{ copies }} chats can have a worktree or copy you asked for.

## Projects without Git: copies {#plan-copies-plain}
words: Kopie, ohne Git, no git, bring into the project, in Projekt übernehmen, discard copy, Kopie verwerfen, Kopie vom Projekt, stale copy, old tests, Kopie veraltet, Projektstand, Tests in der Kopie, subfolder, Unterordner, submodule, sparse checkout, missing copy, too many files
needs: own_plans
Without Git, a second chat uses a copy ([[{folder} · copy]]). A subfolder, submodules, a partial checkout or a repository without a commit can also require a copy.

If a worktree fails, the chat tells you it uses a folder copy. It has no branch to merge into your project. After the reply, open [[Chat details]] and choose [[Bring into the project]] for the files you want. Only files come over. Keep the copy until you have saved any commits you need. Existing copies stay as they are.

Without Git, Connect brings compatible edits from automatic copies into the project when the answer ends and the folder is free, for project tasks only with [[Allow direct changes]] from the start. A copy with Git waits for your click. Use [[Have the AI combine them]] for conflicts, [[Take the files out of the project again]] to undo a transfer or [[Bring into the copy]] for a chosen answer. Only you can change protected files. [[Discard the copy]] asks you to confirm. Connect saves unique files separately and keeps the copy if it cannot verify everything. Check the files and Git history in the chat folder.

Tests cover the copy. A warning about a stale or incomplete comparison leaves both folders unchanged. Each project can have up to {{ copy_files }} files. If a copy is missing, reconnect its drive or [[Create a new copy]].

## A command for each new worktree {#plan-setup-command}
words: setup script, Setup-Skript, npm install, node_modules fehlt, .env fehlt, install packages automatically, Pakete installieren, consens.json, t3.json, runOnWorktreeCreate, prepare worktree, Worktree vorbereiten, copy env file
needs: own_plans
A project can name a command that prepares each new worktree, for example installs packages or copies .env. It stands in a file “consens.json” in the project folder:

`{"scripts": [{"id": "setup", "name": "Setup", "command": "npm ci", "runOnWorktreeCreate": true}]}`

A “t3.json” of T3 Code works as well. The command runs in the worktree; CONSENS_PROJECT_ROOT holds the path of the project. The AI begins meanwhile. With `"async": false` it waits, and if the command fails, the message is not sent.

Even with [[Full Auto]], setup runs with your permissions only after [[Run once]] or [[Always run it in this project]]. The latter applies to this exact command in this project. In the project menu (…), choose [[Setup commands]] → [[Remove permission]] to revoke it. Or choose [[Continue without this command]]. Unattended tasks skip a command that still needs approval.

## Where old worktrees and copies go {#plan-copies-end}
words: Kopie löschen, Speicherplatz, disk space, vollgemüllt, clean up, aufräumen, old copies, alte Kopien, Ordner consens, Sicherung, backup, alte Fassung, Festplatte voll, delete worktrees, zu viele Ordner, aufräumen abschalten, turn off cleanup, wie lange bleibt ein Worktree, retention
needs: own_plans
Connect sets idle worktrees and automatic copies aside under “consens” in your home folder. After a day it can move a worktree if your project or a push has the changes, or a copy if your project has them. Otherwise it checks again after three days. A copy with [[Changes waiting]] stays until you bring them in or discard it. Commits stay on the branch. Deleting a chat can also leave a worktree for three days.

Automatic cleanup can save up to 300 uncommitted files (50 MB) in a folder ending in “saved files”, shown beside the chat. With more, it waits. If Git data lives outside the folder, save staged and unstaged changes separately and finish any Git operation first.

For a copy you requested, choose [[Tools and details]] → [[Discard the copy]]. After confirmation the folder is set aside and a slot opens. Work in other chats during the check. Send your draft afterwards. If disconnected, check [[Chat details]] before trying again.

## Backups of replaced files {#plan-backups}
words: Sicherung, Sicherungen anzeigen, backup, show backups, alte Fassung, Datei wiederherstellen, restore file, Festplatte voll, disk full, Speicherplatz, Papierkorb, trash, .consens-backups, recovery
needs: own_plans
consens never deletes backups: replaced files, merges and cleared copies stay on your computer. On an approved device open [[Settings]] → [[Connections]]. Under your computer, [[Show backups]] opens their folder there. On a phone or another computer, open consens on that computer and choose [[Show backups]] there; you also see the path, with [[Copy path]].

Each folder name shows project, date and chat; your files are in “files”. Copy back what you need.

To free up space, delete folders you no longer need yourself and close programs using them first, then empty the trash. From about 10 GB, or when a drive runs low, a line above the message field tells you; hide it and it returns only after another 10 GB. The file size shown is approximate, and deleting can free less. Backups on another drive have their own button. Removing consens keeps them too.

## Git, commits and pull requests {#plan-git}
words: commit, push, branch, PR, CI, checks failed, Pull-Request, GitHub Actions, merge, conflicts, Konflikte, rerun, automatisch reparieren, fix checks, review whole change, mach einen PR, Tests rot, build failed, push it, hochladen zu GitHub, create a PR, CI ist rot, red checks, main einmischen, merge conflicts, Pull Request erstellen, committen
needs: own_plans
In a folder with Git, [[Tools and details]] in the panel beside the chat shows branch, open files and the pull request with its checks. Its buttons ask the AI to [[Commit]], [[Commit and push]], [[Push and open a pull request]] or bring in the newest main branch; it uses the Git and GitHub login of the computer. Existing local history needs no GitHub connection. Connecting GitHub in consens is for the cloud workspace.

Failed checks: read the log there, rerun a job, or [[Fix failed checks automatically]]: the AI then tries up to {{ fix_tries }} times and pushes, as long as the computer is on; it stops when the same checks fail again without a new commit, at the limit of the plan, when one writes in the chat oneself, or when the computer was away for more than 2 hours. [[Checks need approval on GitHub]]: somebody has to allow them there. [[Choose a pull request]]: several belong to the folder. [[Have the AI fix it]] does it once, [[Have the AI combine them]] solves conflicts with the main branch. [[Have {provider} check the whole change]] lets an own plan read the complete change once. All of it counts towards the plan.

## Run and look at a project {#plan-run-project}
words: dev server, localhost, website ansehen, preview, start project, npm run dev, Projekt starten, View, live ansehen, auf dem Handy ansehen, point at something, zeigen, phone preview, zeig mir die Seite, app laufen lassen, show me the page you built, start the server, Seite läuft nicht mehr, am Handy testen, open localhost on my phone, wie sieht es aus, see it live, PDF öffnen, Datei anklicken, Link geht nicht, open a file from the answer, 404 link
needs: own_plans
Ask for the project to be started; [[View]] then stands under the answer and shows it beside the chat, on the phone too. [[Point at something]] lets one tap a part of the page and write what should change. Only the account can open it, on a device that is allowed on the computer.

Up to {{ projects_per_chat }} per chat and {{ projects_running }} on a computer (half as many with less than 12 GB of memory). A project nobody looks at is stopped after {{ project_hours }} hours ({{ project_battery_minutes }} minutes on battery), and when it needs too much memory. [[Start again]] or ask in the chat. Content the project loads from other addresses is off until one presses [[Allow]]. [[Another project is open in another window]]: one can be shown at a time; [[Show here]] brings it over. [[Too much was loaded]]: more than fits in an hour; try later.

When an answer names a file of the chat’s folder, a click opens it beside the chat: text, a PDF with its pages, or a picture. Files outside that folder and files that may hold passwords or keys do not open here.

## The browser of the AI {#plan-browser}
words: web browser, open website, Chrome, Browser öffnen, Webseite testen, screenshot, log in website, Tabs, click, internet, page, sieht er meine Passwörter im Browser, Seite im Internet öffnen, open a page for me, sein Browser, uses my Chrome, surfen, klickt auf der Seite, go to a website
needs: own_plans
The AI has an invisible browser on the computer for public web pages and projects it started. It needs Chrome, Edge, Brave or Chromium there. It starts without the person's logins and types no passwords or payment details; whoever signs in there oneself lets the AI use that page while it is open. Downloads, choosing files and addresses in the home or company network do not work there. With [[Your folders]] it asks before a new address, unless [[Full Auto]] is on.

The browser icon at the top of the chat shows it beside the chat (as does [[Open browser]] at a picture of a page in the steps), and one can use it oneself: address field, up to {{ browser_tabs }} tabs. While the person has it, the AI waits until [[Hand back]].

When the browser closes after a period of inactivity, it loses sign-ins and form entries. The AI can still wait and open a specified address. Before clicking or typing on the reopened page, it needs a fresh view of it.

## iPhone simulator {#plan-simulator}
words: Xcode, iOS simulator, app testen, Simulator öffnen, Swift, iPhone App entwickeln, run app, mobile development, iPhone auf dem Bildschirm, iOS app zeigen, simulator does not start, see my iOS app
needs: own_plans
On a Mac with Xcode the AI can start an app in the simulator, look at it and use it; it opens beside the chat, where one can tap, turn the device, switch to dark and comment on a part. It needs a simulator in Xcode (Settings → Components) and Xcode opened once. Claude needs a chat with a folder or the whole computer for it; without the whole computer it asks before building, unless [[Full Auto]] is on. It works with projects one builds, not with apps from the App Store.

[[Xcode is missing]]: it is free in the App Store of the Mac. [[Xcode isn’t set up yet]]: open it once and finish its setup. [[This Xcode is new to us]]: consens cannot show the simulators of this version yet.

## The AI uses my computer (mouse and keyboard) {#plan-computer}
words: computer use, PC steuern, Computer steuern, Steuerung meines PCs, Maus, Tastatur, control my PC, remote control, Bildschirm sehen, screen, Programme bedienen, Fenster, Mac steuern, Windows steuern, Bildschirmaufnahme, Bedienungshilfen, klick für mich, open an app, Programm öffnen
needs: own_plans
In a chat on the person's computer the AI can see and use any program there: it clicks, types, scrolls and opens programs. This works on a Mac and on Windows, not on Linux. It is off at first. The first time, the chat asks [[May the AI use this computer itself?]], also with [[Full Auto]]. [[Allow]] or [[Don’t allow]] then counts for all chats on that computer. The switch [[Let the AI use this computer]] in Settings → Connections, under the computer, changes it; only the person can do that.

Then ask for it in the chat, also from the phone. Claude needs a chat with a folder or the whole computer for it. With [[Full Auto]] off the person can be asked again in each answer. The project chat and its tasks in copies cannot control the screen. The steps show what it did, with a picture.

On a Mac it mostly works behind the person's window: buttons and fields need no mouse. What does need mouse or keyboard waits until the person rests, then gives their window back. On Windows it always takes the mouse. One chat uses it at a time. The computer must be on and unlocked. It types no passwords or payment details and does not answer questions of the system. It never uses the pages of consens itself.

## Allow the AI to use a Mac or Windows computer {#plan-computer-allow}
words: Bedienungshilfen, Accessibility, Device Control and Data Access, screen recording, Bildschirmaufnahme erlauben, node in den Einstellungen, consens in den Mac-Einstellungen, macOS permission, Datenschutz und Sicherheit, als Administrator, UAC
needs: own_plans
On a Mac the person allows it once at the Mac: the first use brings up a question of macOS that leads to System Settings → Privacy & Security. There consens is switched on under “Device Control and Data Access” (called “Accessibility” before macOS 27) and under “Screen & System Audio Recording”. Without the second the AI reads only the text in the windows.

An older installation from the terminal is listed there as “node”: at the first use consens moves to its own name once no answer is running and the person is at the Mac. macOS then asks again; after that “node” can be removed from the lists.

On Windows the system itself asks for nothing. Programs that run as administrator, and the question whether an app may make changes, stay with the person.

## Skills and own tools on the computer {#plan-skills}
words: MCP, skills, Claude skills, Codex tools, Werkzeuge, plugin, slash commands, enable tool, einschalten, CLAUDE.md, AGENTS.md, meine eigenen Skills, MCP vom Rechner, my Claude Code tools, Skill fehlt, use my MCP, skills not showing, eigene Tools am Rechner
needs: own_plans
Skills and tools (MCP servers) set up for Claude Code or ChatGPT on the computer can be used in chats with access to the whole computer. Each must be switched on once at the computer; it is off again when its content changes. [[Settings]] → [[Connections]] → the computer → [[Skills and tools]] lists them (only if the whole computer is allowed there): [[Turn on]] asks for the yes at the computer, [[Turn off]] works at once. If a tool needs a sign-in, the chat shows it.{% if has.gemini_plan %} Gemini cannot use them.{% endif %}

## Have an answer checked {#plan-reviewers}
words: reviewer, prüfen lassen, check this, second opinion, Prüfer beim eigenen Abo, Quick Normal Thorough, Claude checks ChatGPT, consens checks, gegenprüfen, review depth, feedback, soll jemand gegenlesen, GPT soll drüberschauen, let GPT look over it, code review, vor dem Merge prüfen, before I merge, kontrollieren lassen, let the other one check, Zweitmeinung, reviewed by another AI
needs: own_plans
One plan is enough, consens checks too: [[Have {provider} check this]]. The menu says that consens receives the chat up to that answer and uses your daily allowance. [[Choose a reviewer]] changes only this answer’s reviewer.

If consens is unavailable, you can choose a ready plan. Otherwise try at the time shown or later. Retry checks the saved chat, not the task again. Reviewers cannot open the project or run commands. For Git history, ask the answering agent to run git log.

For automatic checks, open [[Reviewers]] in (+) or the model menu. Choose the same plan, another plan or consens. A plan uses its own limit. Of attachments, consens gets only the names. If asked, read the notice and choose [[Enable automatic consens checks]] for this and later answers. Checking one answer does not turn that on. A scheduled task has its own reviewer; consens checks as you open the chat. Choosing it there, or [[Enable checks for this task]], covers that task only. If a check cannot start, reason and retry stay below the answer even with subtasks folded.

[[Quick]] reads the chat and answer. [[Normal]] also reads commands and file changes at the end. [[Thorough]] follows the work and can pause risky steps. The provider can improve its answer once from feedback{% if has.gemini_plan %} (except Gemini){% endif %}.

On iPhone, tap the model name or, once a reviewer is chosen, the line above the message field on the start screen. [[Model and depth]] sets the model and how thoroughly it checks.

## Several models answer the same task {#plan-several}
words: ask several at once, compare answers, mehrere antworten, parallel models, Varianten, best of, two models, go on with this, vergleichen Claude ChatGPT, beide gleichzeitig machen lassen, let both try, Claude und ChatGPT gegeneinander, wer macht es besser, zwei Lösungen, several versions, run it with both
needs: own_plans
In the model list (iPhone app: under [[All models]]): [[Ask several at once]], up to {{ several }} models of the own plans on the same computer. In a project each works in a copy of its own. Look at the answers, then [[Go on with this]] at the best one; open [[Chat details]] to bring its changes into the project. The others remain readable. Every model uses its plan's limit.

## Continue after a limit {#plan-later}
words: resume automatically, limit reached continue, automatisch weitermachen, weiter wenn Limit frei, wait for reset, später fortsetzen, continue by itself, over night, macht er nachts weiter, carry on by itself, while I'm asleep, von selbst weiter, wenn das Limit wieder da ist, pick up later, resume after the limit, muss ich wieder kommen, weiterlaufen lassen
needs: own_plans
When the limit of a plan stops an answer, the button names the time at which the chat can go on: one click and it continues once at that time; if the computer is off then, up to {{ later_hours }} hours later, after a weekly limit up to 3 days. If the provider names no time, this button is missing. [[Settings]] → [[Connections]] → the computer → [[Continue after a limit]] or [[Always continue by itself]] on the card does it always: up to {{ later_rounds }} times in a row, within a day. It is off at first. [[Don’t continue]] cancels.

It does not go on if the account, the access or the folder has changed; the chat then says why.

## Planned tasks on the own plan {#plan-tasks}
words: schedule, cron, Automatisierung, geplante Aufgabe, jeden Morgen, regelmäßig, daily task, recurring, automate, run every day, Zeitplan, Claude schedule, ChatGPT tasks, take over, jeden Morgen meinen Code prüfen, nightly job, automatisch jeden Tag am Rechner, run every night, wöchentlich ausführen, recurring job on my computer, zu bestimmter Zeit am Rechner
needs: own_plans
[[Scheduled]] → [[New]] → choose your plan, or ask in chat. An approved browser can set up {{ planned }} tasks per computer, each with prompt, schedule, model, folder and optional reviewer. Repeating tasks can report only news or run only after a local Git commit changes.

Beside the latest report: [[Pause schedule]] or [[Resume schedule]] (needs an approved browser). A changed main account, folder or access stops the task. If a helper's account is unconfirmed, open the task in [[Scheduled]]: [[Confirm account]] or, after a one-time run, [[Confirm and run again]].

The computer must be online; runs over {{ watch_late_hours }} hours late are skipped. Approval waits {{ ask_minutes }} minutes at most. For unattended runs use [[Full Auto]] in chat (not with the Git condition or [[New folder]]). [[Same local Git commit. Skipped without asking a model.]] is normal. [[Run now]] starts immediately.

[[Take over into consens]] copies tasks from the Claude and ChatGPT apps (not chatgpt.com). Pause the original, or it runs twice. If clocks change, pick a local time.

An Opus task follows the current Opus. [[Last runs]] shows the Claude version that answered, if known, and any change. A copied task with a fixed version requests exactly that one. If an older tab cannot confirm it, reload. If the model is missing or you are signed out, you get one notice per reason until a run succeeds: sign in on the computer or [[Choose another model]]. A missed one-time run stays under [[Scheduled]].

## Bring in consens: @ models, pictures, cloud computer {#plan-mention}
words: @, mention, at sign, erwähnen, @Image, @Bild, @Cloud, picture in own plan, Bild im eigenen Abo, consens model as helper, Datei erwähnen, files with @, anderes Modell im Chat dazuholen, bring another model in, Klammeraffe, ein Bild machen im Claude Chat, picture with my own plan, bestimmte Datei nennen, refer to a file
needs: own_plans
Type @ in the message:
- a file or folder of the project;
- another model of the own plans on this computer: it does that part and uses that plan;
- a model of consens (at most 4 in a message): it does that part and reports back. What it is given goes to consens and uses the daily allowance;
- @Image: a picture is made; description and photo go through consens and use the allowance; the picture is saved on the computer;
{% if has.cloud_computer %}- @Cloud: a task for the workspace, the computer in the cloud, away from the own computer.
{% endif %}

## Long chats: summarize {#plan-context}
words: context window, context full, Kontext voll, compact, zusammenfassen, chat too long, vergisst, forgets, summarize chat, fills, Gespräch zu lang, vergisst die Hälfte, forgets what I said, eindampfen, kürzer machen, compress, chat getting long, vergisst was ich gesagt habe, running out of context, conversation too long, lost track
needs: own_plans
Tapping the model at the message field shows [[This chat]] with how full it is for the AI. When it gets full, earlier messages are summarized for the AI; everything stays readable. [[Summarize chat]] does it right away and uses a little of the plan{% if has.gemini_plan %} (not with Gemini){% endif %}. For a new topic a new chat is better.

## Fast answers from ChatGPT {#plan-fast}
words: Fast, Fast mode, Speed, Tempo, schneller, schneller antworten, priority, Codex fast, /fast, zu langsam, too slow, speed up, Turbo, beschleunigen
needs: own_plans
[[Fast]], the lightning sign that opens with the model at the message field, makes ChatGPT models of the person's plan answer 1.5 to 2 times as fast. The same switch is [[Fast answers from ChatGPT]] in [[Settings]] → [[Connections]] → the computer. While it is on, the sign stands beside the model's name. It is off at first, because most models use up the limits of the plan sooner for it. It counts for all ChatGPT chats, tasks and helpers on that computer from the next message on, not for checks of an answer. The switch is missing while ChatGPT is not signed in there or the consens program on the computer is older. Other plans have no such switch.

## Persistent: ChatGPT works on until the goal is reached {#plan-persistent}
words: Persistent, Persistence, Persistent mode, Persistent-Modus, /persistent, /goal, goal, Ziel, dranbleiben, arbeitet allein weiter, selbstständig weiterarbeiten, über Nacht, stundenlang, keep going, keep working, overnight, long-running, watch a deployment, babysit, Unendlich-Zeichen
needs: own_plans
[[Persistent]], the infinity sign that opens with the model at the message field (also under [[Reasoning]]), is there for models of a ChatGPT plan that OpenAI offers it for (at present GPT-6.3 Astra). The model then goes on by itself until the goal is reached, for hours or longer, tells results on the way and can wait in between to look again later; the chat then says [[Waiting until {time}…]]. Say in the message what the goal is, what to check and when to stop. It uses much more of the plan’s limits. While it works, messages, questions and [[Stop]] work as with any answer; approvals stay as they are set, and the computer has to stay on. It counts for this chat until the sign is tapped again or another level is chosen. New chats, helpers, tasks and checks do not take it over. If it is missing, the model has no such level or the consens program on the computer is older.

## Several tasks at once, and going easy on the computer {#plan-load}
words: slow computer, Computer langsam, memory, RAM, Arbeitsspeicher, lüfter, fan, battery, Akku, queue, in line, wartet, starts as soon as there is room, schonen, performance, Tasks page, Lüfter dreht hoch, laut, Laptop heiß, fan is loud, computer gets hot, Rechner lahm, drei Sachen parallel, wartet in der Schlange, slows my computer, Akku leer, everything is slow, ruckelt
needs: own_plans
Chats, helpers and scheduled tasks can run together as long as there is enough free memory, even on battery. You can have more than eight running at once. Open [[Tasks]] to see what is running and what is waiting. When another chat holds the folder, [[View tasks]] lets you find and stop it. [[Start anyway]] lets a task begin if it is waiting for memory or because you chose to spare the computer.

[[Go easy on this computer]] ([[Limits]] → the computer, or [[Settings]] → [[Connections]] → the computer) normally runs up to two answers together and spaces out heavy commands. A message you write to the project chat can use one extra place when there is enough memory. [[Start anyway]] lets the chosen answer and its heavy commands proceed while the setting stays on. Use [[Stop limiting parallel work]] on the project page, in a waiting chat in a wide window or under [[Limits]] to switch it off for the computer. Memory protection still applies. When memory gets tight, [[Tasks]] says so and shows what uses it under [[Details]]. A chat mentions it only when its own message waits for memory or something it ran was stopped. Quitting a large program helps most. If one command uses far too much, consens ends just that command and the answer goes on.

## Instructions, memory and notes in these chats {#plan-instructions}
words: custom instructions own plan, project instructions, CLAUDE.md, memory own plan, Gedächtnis im eigenen Abo, Anweisungen, rules, hält sich nicht an CLAUDE.md, ignores my rules, Regeln im Projekt, follows AGENTS.md, kennt mein Gedächtnis nicht
needs: own_plans
The instructions of a consens project also apply in its chats on the computer; where the chat can reach the person's own files, consens asks before sending them along. CLAUDE.md and AGENTS.md at the top of the chosen folder both apply, for Claude and for ChatGPT{% if has.gemini_plan %}; with Gemini those rules and GEMINI.md{% endif %}; those in subfolders and CLAUDE.local.md are not passed on. The memory of consens is used only in chats that have no folder and never had wider access.
