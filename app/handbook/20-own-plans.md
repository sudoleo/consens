# Own Claude or ChatGPT plan: setting it up
Use an existing account in consens: connecting a computer, access to files, several computers and devices, disconnecting.

## Use an own Claude or ChatGPT plan {#own-plan}
words: Connect, ChatGPT Free, kostenlos verbinden, Claude Free, subscription, Claude Pro, Claude Max, ChatGPT Plus, eigenes Abo, Abo nutzen, eigener Plan, bring my plan, Claude Code, Codex, link account, OpenAI, Anthropic, connected plan, mein ChatGPT Abo benutzen, use my existing subscription, zahle schon für Claude, already paying for ChatGPT, habe schon ein Abo, eigenes Claude verbinden, ohne extra zu zahlen, Claude Abo hier nutzen, connect my Claude, Claude verbinden, ChatGPT verbinden{% if has.gemini_plan %}, Gemini verbinden, Gemini Abo, Antigravity CLI, agy{% endif %}
needs: own_plans
Messages then run on the person's own computer with their plan and use its limits, nothing of the consens allowance. It costs nothing at consens. One sets it up once on a Mac, a Windows PC or Linux, and can then write from the phone too, as long as that computer is on, awake and online.

It works in folders and projects on the computer, runs commands, opens a browser, and has answers checked by other AIs if wanted. The chats stay on the computer.

One can try ChatGPT Free. OpenAI decides at sign-in whether the account and workspace allow plan usage in consens. If access is denied, choose another eligible account. Access to Codex alone does not guarantee access in consens. Claude requires a paid plan with Claude Code, such as Pro. A free Claude account or an API key is not enough for Claude. {% if has.gemini_plan %}A personal Google account can use Gemini for free up to a weekly limit through Google's Antigravity CLI (`agy`). {% endif %}The guide with pictures is at /help/connect.

## Connect a computer {#connect-computer}
words: install, set up, einrichten, verbinden, installieren, download app, Terminal line, pairing, Mac verbinden, PC verbinden, Windows, Linux, how to connect, Programm, Code, first time, Anleitung, Computer koppeln, Laptop verbinden, wie richte ich das ein, link my laptop, auf meinem Rechner einrichten, set it up on my PC, Befehl kopieren, Zeile einfügen, paste the command
needs: own_plans
Open /app#connect on the computer itself, the model menu or [[Settings]] → [[Connections]] → {% if has.gemini_plan %}[[Connect a plan]]{% else %}[[Connect Claude or ChatGPT]]{% endif %}. Check the consens email and use [[Switch account]] if needed. Choose ChatGPT, Claude or [[Both plans]]. If only one is available, setup skips this choice. Reopen in the same tab to continue.
{% set apps = downloads() %}
{% if apps.mac is defined %}- Mac download (macOS 13.5 or later): open it and confirm the account. {% if apps.mac_intel is defined %}For Intel use the link under the button.{% else %}For Intel use the Terminal line.{% endif %}
{% endif %}
{% if apps.windows is defined %}- Windows: get consens from the Microsoft Store, open it and confirm the account.
{% endif %}
{% if apps %}[[Rather in the terminal]] gives the other way.
{% endif %}
- Without a download, including Linux: copy the line into Terminal or Windows PowerShell. Press Enter. It works once for {{ pairing_minutes }} minutes. Use [[Get a new line]] on expiry or [[Code already used?]] to replace it immediately. Do not use root or sudo.

Check the full consens email address before you connect. If it is wrong, cancel, sign in to the right account on consens.io and start again. If a number appears, compare it with the one in the browser. Type y (j in German) only if they match. No or Enter cancels the connection and leaves the browser unapproved. After a cancellation or interruption, open the app again or choose [[Get a new line]] in the browser. Your chats stay on the computer.

The initial choice is [[New folder]] (Enter in the terminal). To allow [[Whole computer]], choose it and then confirm full access separately. If Connect starts in PowerShell because the background task did not start, leave that window open. Then sign in to the plan. On a phone, the window sends or copies the link for the computer. See /help/connect#setup for blocked downloads or a failed start. If you have connected computers already, choose where to open the login page or connect this computer.

## Sign in to Claude or ChatGPT {#plan-sign-in}
words: login plan, anmelden bei Claude, anmelden ChatGPT, Claude Code install, installieren, signed out, abgemeldet, wrong account, anderes Konto, use another account, claude login, authenticate, bei Claude anmelden, log in to ChatGPT, Claude Code fehlt, wo melde ich mein Abo an, sign in with my ChatGPT, anderes Claude Konto{% if has.gemini_plan %}, Gemini anmelden, Google-Konto bestätigen, QR-Code Gemini, verify Google account, Google still needs confirmation{% endif %}
needs: own_plans
- ChatGPT: [[Continue with ChatGPT]] in the setup window, or [[Settings]] → [[Connections]] → [[Sign in]]. OpenAI's page opens on the connected computer. If Codex is missing, the first sign-in downloads about 150 MB.
- Claude: Choose [[Set up]] → [[Install]] if Claude Code is missing, then [[Sign in]] beside Claude. Paste the line in a new PowerShell or Terminal window on the named computer. It uses the reported Claude path when available. Press Enter and sign in with your paid Claude plan in the browser. Setup updates automatically. Usage history can appear even when signed out.
{% if has.gemini_plan %}- Gemini: [[Set up]] → [[Install]] downloads Google’s Antigravity CLI (about 300 MB, 800 MB during setup). [[Sign in]] opens Google Antigravity on the connected computer. Choose your Gemini account. Google may still require verification after sign-in. Follow its instructions, then return to consens and [[Sign in again]] with the same account. [[Open verification]] reopens the check. For a failed sign-in see [[Sign in with a command]]. To switch accounts use [[Other account]] if offered, otherwise `agy logout` and `agy login` in Terminal. If you see [[Show how]], update Connect or run `agy update`.
{% endif %}

consens never sees the password. Another ChatGPT account: [[Settings]] → [[Connections]] → the computer → tap the row ChatGPT → [[Use another account]]. Another Claude account: sign in to it in Claude Code on that computer.

## Finish setup and choose the first model {#finish-plan-setup}
words: Alles bereit, Loslegen, Modell fehlt, erstes Modell, beide Abos, welches Abo, five computers, fünf Computer, Zeile kopieren, PowerShell, Intel, ARM64
needs: own_plans
At {{ computers }} computers, choose one to [[Disconnect]] and confirm before adding another. For the right download, look under Apple menu → About This Mac for Chip (Apple) or Processor (Intel). Windows Settings → System → About shows the system type. The Microsoft Store chooses the build.

If the line won’t copy, it is selected for manual copying with Command+C or Ctrl+C. Find Terminal on Mac with Command and Space. On Windows, use PowerShell. Command Prompt cannot run the line. [[What does this line do?]] explains installation and removal.

[[Everything is ready]] names the computer, account when known, model and the plan your first question counts toward. [[Get started]] selects it and puts the cursor in the chat. Nothing is sent until you ask. If offered, [[Check and repair connection]] is available on errors and beside each computer in [[Connections]].

If several plans are ready and you have not picked one yet, choose which to start with. If your limit is reached, wait until the time shown or select another ready plan. If the computer lists no models, use [[Reload models]].

## What the AI may do on the computer {#plan-access}
words: permission, access level, Zugriff, Rechte, which files, welche Dateien, sicher, safe, no folder, your folders, whole computer, ganzer Computer, Ordner freigeben, allow folder, ändern, limit access, was darf der auf meinem Rechner, kann der alles lesen, can it read my files, darf er auf meine Fotos, access to everything, einschränken, nur einen Ordner erlauben, mehr Rechte geben, allow more, dangerous, gefährlich, löscht er was
needs: own_plans
There are three levels, chosen on the computer itself:
- [[No folder]] (at the computer: “[[New folder]]”): every chat has a new folder of its own and works only there.
- [[Your folders]]: it works in a folder one has allowed and asks before anything outside it, unless [[Full auto]] is on.
- [[Whole computer]]: it may do everything the person may do there, without asking first.

The current level stays in place until you change it. To change it on the computer, click the consens icon in the menu bar or taskbar → Access. Connected in the terminal: run `~/.consens/bin/consens-connect access`, on Windows `& "$HOME\.consens\bin\consens-connect.cmd" access`. The website cannot widen it, on purpose; it can only open the question on the computer.

## Choose the folder of a chat {#plan-folder}
words: working directory, Projektordner, Ordner wählen, choose folder, change folder, where does it work, Arbeitsordner, repo, repository, anderer Ordner, in welchem Ordner arbeitet er, falscher Ordner, which directory, anderes Projekt öffnen, mein Repo auswählen, work in my repo, Verzeichnis, Ordner wechseln
needs: own_plans
With [[Whole computer]] on an approved device, describe the project. The agent can locate the working folder and keep it for this chat. If several folders fit, it asks. A general question needs no project. The sidebar or history shows the folder name and icon. A new unrelated chat starts without the previous project's folder.

For project work, the agent selects the original folder. If it finds another chat’s copy first, it can still select the original. When the original is busy, consens can prepare a separate copy. To change only an existing copy, ask in the chat that owns it.

Open (+) → [[Folder]] to check or narrow access. With restricted access or an older Connect, use the folder button beside (+) or at the top. Pick [[No folder]], an allowed folder or [[Whole computer]]. Another folder starts a new chat. To add one, use the computer's own browser → [[Choose a folder]] or [[Choose another folder]] and allow it there. On a phone choose from the list.

If the folder was moved, renamed or deleted, choose another one; the chat's words stay readable.

## Allow a phone or another browser {#allow-device}
words: device, code, new device, Gerät erlauben, Handy freigeben, Freigabe, this device isn't allowed, nicht erlaubt, compare code, confirm, neues Handy, Browser freischalten, vom Handy aus weitermachen, freigeben, muss erst erlaubt werden, device not allowed, mein neues Handy, continue from my phone, Gerät freischalten, says I have to allow it, code on both screens, Gerät bestätigen, unterwegs am Handy, erst freigeben
needs: own_plans
A phone or browser that was not there during the setup must be allowed once on the computer before it may work in folders or on the whole computer. [[Allow this device]] shows a code; on the computer a window (or the terminal command shown) asks for it. Allow it only if both codes are the same.

The request waits a week, so one need not be at the computer right away. After two refusals within an hour one can ask again an hour later. [[Another question is still open on {computer}.]]: answer that one there first. Up to {{ devices }} devices (one more replaces the one not used for longest), {{ devices_waiting }} waiting. In a private window the permission lasts only until it is closed. Without it, a chat can go on in a new folder of its own.

[[Settings]] → [[Connections]] → the computer → [[Allowed devices]] shows and removes them.

## Several computers {#several-computers}
words: second computer, zweiter Computer, mehrere Rechner, laptop and desktop, switch computer, wechseln, which computer, five computers, umbenennen, rename computer, Arbeit und zuhause, zu Hause und im Büro, auf dem anderen Rechner weitermachen, continue on my other machine, zweiten Laptop, switch machine, move chat to another computer, Firmenrechner
needs: own_plans
Up to {{ computers }} computers per account: [[Settings]] → [[Connections]] → [[Connect another computer]], on that computer. Each has its own sign-ins, folders and chats; a chat stays on the computer where it began. The choice of the model shows which computer answers. Computers can be given a name in their menu.

To go on elsewhere, choose a model of the other computer (or of consens) in the chat: on sending, the conversation goes along into a new chat there, with attached and made files up to {{ plan_file_mb }} MB each (only a few, and not every type); the project folder does not. Pictures added while the answer was running go along with their passages. If there are too many, the most recent ones take priority. Before sending, consens lists the files that stay behind.

## What consens sees of these chats {#plan-privacy}
words: privacy, stored, Datenschutz, gespeichert, wo liegen die Chats, who can read, server, sieht consens meine Dateien, password, sicher, data, könnt ihr mitlesen, seht ihr meinen Code, do you see my code, liest consens mit, mitlesen auf meinem Rechner, sieht ihr meine Dateien, is my code uploaded, landet mein Code bei euch, what leaves my computer
needs: own_plans
The chats and files are stored on the computer. Messages, answers and the file changes one looks at pass through the consens server without being stored there; consens keeps the name and system of the computer, the version of the program, when it was last reachable, whether the plans are signed in and how much of them is used. The sign-ins stay on the computer. When consens or another plan checks an answer, or something is shared, that part goes there.

Everything binding is in the privacy notice (/privacy).

## The consens app on the computer {#desktop-app}
words: menu bar, taskbar, tray, Menüleiste, Symbol, icon, pause, start at login, Autostart, beenden, quit, new version, update, background, slow, memory use, open consens, kleines Programm oben in der Leiste, Icon in der Menüleiste, Programm im Hintergrund, startet von selbst, runs in the background, wie beende ich das Programm, quit the app, anhalten
needs: own_plans
The small app sits in the menu bar (Mac) or taskbar (Windows) and shows whether it is connected and what is running. Its menu: open the folder or consens, pause and resume, disconnect, access, continue in the browser, get the new version, start at login, quit. While paused or quit, no answers run on this computer.

In the background it needs little memory. A computer connected in the terminal has no icon; there the program starts by itself after signing in to the computer.

## Commands for the terminal {#connect-commands}
words: command line, CLI, consens-connect, terminal commands, Befehle, status, doctor, logout, headless, server ohne Bildschirm, Diagnose, im Terminal prüfen, command to check, Kommandozeile, Befehlsliste, server without display, ssh
needs: own_plans
Only on a computer that was connected in the terminal; with the app, use its menu. Mac and Linux: `~/.consens/bin/consens-connect <command>`, Windows: `& "$HOME\.consens\bin\consens-connect.cmd" <command>`.
- `status`: connection and plans · `doctor`: finds problems
- `login`, `logout`: sign in to or out of ChatGPT
- `access`, `folder`: what the AI may work with · `devices`: allowed devices · `tools`: own skills and tools
- `asks`: answer open questions and devices · `commands on|off`: allow or turn off commands on this computer
- `pair`: connect with a new code · `uninstall`: remove everything

## Disconnect a computer or remove the program {#disconnect}
words: uninstall, deinstallieren, trennen, entfernen, löschen, remove app, delete, loswerden, unlink, Computer entfernen, abmelden, Programm loswerden, wieder runter vom Rechner, get it off my computer, vom Mac entfernen, Computer abkoppeln, Verbindung kappen, uninstall it, alten Laptop entfernen, Laptop verkauft
needs: own_plans
Disconnect: [[Settings]] → [[Connections]] → menu of the computer → [[Disconnect]]. Its chats disappear from the list and stay on that computer; connecting it again with the same account brings them back. A running answer stops.

Remove completely: disconnect (sign out of ChatGPT before), quit the app, then move consens to the Trash (Mac) or uninstall it under Settings → Apps (Windows). Connected in the terminal: `~/.consens/bin/consens-connect uninstall`, on Windows `& "$HOME\.consens\bin\consens-connect.cmd" uninstall`; it asks whether the chats should go too. The chats are in the folder “.consens” and files in “consens”, both in the user folder. There is no other copy, so delete them only when no longer needed. Claude Code is removed separately.
