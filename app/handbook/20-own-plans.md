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
Open /app#connect or [[Settings]] → [[Connections]]. From a phone send or copy the link. Check your email and [[Switch account]] if needed. Choose a plan or [[Both plans]], then a computer.
{% set apps = downloads() %}
{% if apps.mac is defined %}- Open the Mac download (macOS 13.5+). For Intel use {% if apps.mac_intel is defined %}the link below the button{% else %}the Terminal line{% endif %}.
{% endif %}{% if apps.windows is defined %}- On Windows open consens from the Microsoft Store.
{% endif %}{% if apps %}- Or choose [[Rather in the terminal]].
{% endif %}- Paste the line in Terminal or PowerShell and press Enter. Avoid root and sudo. It works once for {{ pairing_minutes }} minutes.

Continue in the consens window on Mac or Windows. If already paired, choose the connected computer. Connect only if the email is yours and the numbers match. Switching interrupts running tasks. Escape or closing keeps the old account. After cancellation or expiry choose [[Get a new line]].

Choose access for the account shown. Check any previously allowed folders. Nothing is selected. [[Whole computer]] needs separate confirmation. The original browser tab automatically shows the next step. Close the terminal yourself when setup says it is done. On Linux, over SSH, with older versions or if the window fails, answer in the terminal. Type y (German j) to confirm each match, then 3 for [[New folder]]. If Connect runs in the terminal, keep it open. See /help/connect#setup.

## Sign in to Claude or ChatGPT {#plan-sign-in}
words: login plan, anmelden bei Claude, anmelden ChatGPT, Claude Code install, installieren, signed out, abgemeldet, wrong account, anderes Konto, use another account, claude login, authenticate, bei Claude anmelden, log in to ChatGPT, Claude Code fehlt, wo melde ich mein Abo an, sign in with my ChatGPT, anderes Claude Konto{% if has.gemini_plan %}, Gemini anmelden, Google-Konto bestätigen, QR-Code Gemini, verify Google account, Google still needs confirmation{% endif %}
needs: own_plans
- ChatGPT: [[Continue with ChatGPT]] in the setup window, or [[Settings]] → [[Connections]] → [[Sign in]] → [[Continue with ChatGPT]]. OpenAI's page opens on the connected computer. If Codex is missing, the first sign-in downloads about 150 MB. Use [[Cancel sign-in]] if available.
- Claude: [[Set up]] → [[Install]] if needed, then [[Sign in]]. On Mac and Windows, [[Sign in to Claude]] asks the named computer to open a terminal. Keep it open. Sign in at Anthropic in the tab Claude Code opens on that computer. If only a command appears, paste it in Terminal or PowerShell and press Enter. Setup continues after confirmation. Usage history may appear even when signed out.
{% if has.gemini_plan %}- Gemini: [[Set up]] → [[Install]] downloads Google’s Antigravity CLI (about 300 MB, 800 MB during setup). [[Sign in]] opens Google Antigravity on the connected computer. Choose your Gemini account. Google may still require verification after sign-in. Follow its instructions, then return to consens and [[Sign in again]] with the same account. [[Open verification]] reopens the check. For a failed sign-in see [[Sign in with a command]]. To switch accounts use [[Other account]] if offered, otherwise `agy logout` and `agy login` in Terminal. If you see [[Show how]], update Connect or run `agy update`.
{% endif %}

consens never sees the password. For Claude switch accounts in Claude Code.

## Switch the ChatGPT account on a connected computer {#plan-switch-account}
words: anderes ChatGPT-Konto, Kontowechsel, Konto wechseln, falsches Abo, bisheriges Konto, Konto unverändert, use another ChatGPT account, switch account, same email, workspace
needs: own_plans
Wait for running work to finish. Choose [[Settings]] → [[Connections]] → the computer → ChatGPT → [[Use another account]]. Choose the other account on OpenAI’s page.

With [[Cancel switch]] available, [[Open again]] reopens OpenAI. [[Keep chatting]] returns to your chat with the account shown. [[Show sign-in]] returns to setup. [[Cancel switch]], closing setup with × or reloading the starting tab asks the computer to stop that attempt. Closing just OpenAI’s tab leaves the current account usable. Wait for any answer to finish before completing a switch.

A message only goes to the ChatGPT and Claude accounts shown when you sent it. If one changed before the message arrived, or your computer has only just confirmed it, nothing is sent and your message stays. The notice says which plan it is about and why. Check the account, then send again. A waiting message may also need this after reconnecting an older computer. If the switch failed, choose [[Retry]] or [[Keep using this account]]. Approvals and limits stay with the identified workspace.

On 1.17.17 and the released 1.17.19, choose [[Update Connect]] if offered. Otherwise, sign out first and sign in again. This ends the previous sign-in even if the new one fails. Older versions can pause sending during sign-in. Reload an old tab before switching.

## Finish setup and choose the first model {#finish-plan-setup}
words: Alles bereit, Loslegen, Modell fehlt, erstes Modell, beide Abos, welches Abo, five computers, fünf Computer, Zeile kopieren, PowerShell, Intel, ARM64
needs: own_plans
Setup links start fresh. After reload, use [[Continue setup]] in the same tab’s model menu. The desktop app opens its own tab. If the request expires, choose [[Set up the connection again]].

At {{ computers }} computers, choose one to [[Disconnect]] and confirm before adding another. {% set apps = downloads() %}{% if apps.mac is defined %}For the right Mac download, look under Apple menu → About This Mac for Chip (Apple) or Processor (Intel).{% endif %}{% if apps.windows is defined %} Windows Settings → System → About shows the system type. The Microsoft Store chooses the build.{% endif %}

If copying fails, press Command+C or Ctrl+C on the selected line. Find Terminal with Command+Space. Use PowerShell on Windows. See [[What does this line do?]] for removal.

At [[Everything is ready]] check computer, account, model and plan. [[Get started]] opens chat without sending. Reconfirm plan changes. If offline, reconnect and choose [[Check again]]. See [[Check and repair connection]] in [[Connections]].

With two ready plans, choosing one checks account and model and opens chat. Switching accounts waits for running answers: finish or stop them. If asked, restart afterwards. For a postponed update, try later. The current account stays connected until the switch is confirmed and saved.

With [[Both plans]] choose the first model. From Claude instructions go back or use ChatGPT if ready. At a limit, wait until the time shown or switch plans. For an empty list use [[Reload models]].

## Which Claude version answered {#claude-version}
words: Modellversion, version unknown, Version unbekannt, Opus, Sonnet, which Claude, welches Claude, version number missing
needs: own_plans
If the Claude menu lacks version numbers, consens checks again by itself. Replies, helpers and reviews, also older ones, show a version only if Claude Code confirms it for all text kept. Otherwise you see the family or Claude.

## What the AI may do on the computer {#plan-access}
words: permission, access level, Zugriff, Rechte, which files, welche Dateien, sicher, safe, no folder, your folders, whole computer, ganzer Computer, Ordner freigeben, allow folder, ändern, limit access, was darf der auf meinem Rechner, kann der alles lesen, can it read my files, darf er auf meine Fotos, access to everything, einschränken, nur einen Ordner erlauben, mehr Rechte geben, allow more, dangerous, gefährlich, löscht er was
needs: own_plans
[[Retry]] reloads a missing access request. To grant it, choose [[Allow and continue]] and confirm at the computer if asked.

There are three levels, chosen on the computer itself:
- [[New folder]] gives each chat a folder of its own for your attachments. Full Auto stays off here. Commands you approve can reach other files.
- [[Your folders]] lets you choose project folders. To use [[Full Auto]] for all chats, confirm it separately on the computer.
- [[Whole computer]]: by default, the AI can read, change and delete files with your permissions, run commands and send data over the internet without asking. This includes scheduled tasks. Safeguards still apply.

In [[Settings]] → [[Connections]], choose [[Change access]]. The website can only request more access. Confirm in the consens window on the computer. [[Whole computer]] and [[Full Auto]] for [[Your folders]] need a second confirmation. To restrict immediately, choose [[Use only a new folder]]. Replies needing more access stop. Saved folders stay inactive. End remote sessions before confirming. If nobody answers, unlock the computer and retry there. {% set apps = downloads() %}{% if apps.mac is defined %}In the Mac app you can also choose Access from the consens icon in the menu bar. {% endif %}{% if apps.windows is defined %}In the Windows app you can also choose Access from the consens icon in the taskbar. {% endif %}With older programs or without a desktop see /help/connect#files.

## Choose the folder of a chat {#plan-folder}
words: working directory, Projektordner, Ordner wählen, choose folder, change folder, where does it work, Arbeitsordner, repo, repository, anderer Ordner, in welchem Ordner arbeitet er, falscher Ordner, which directory, anderes Projekt öffnen, mein Repo auswählen, work in my repo, Verzeichnis, Ordner wechseln
needs: own_plans
With [[Whole computer]] on an approved device, describe the project. The agent can locate the working folder and keep it for this chat. If several folders fit, it asks. A general question needs no project. The sidebar or history shows the folder name and icon. A new unrelated chat starts without the previous project's folder.

For project work, the agent selects the original folder. If it finds another chat’s copy first, it can still select the original. When the original is busy, consens can prepare a separate copy. To change only an existing copy, ask in the chat that owns it.

Use the folder button or (+) → [[Full Auto]] to check or narrow access. With an older Connect, look under (+) → [[Folder]]. Pick [[New folder]], an allowed folder or [[Whole computer]]. Another folder starts a new chat. To add one, use the computer's own browser → [[Choose a folder]] or [[Choose another folder]] and select it in the Mac or Windows folder picker. If no window is available, follow the instructions in the chat. On a phone choose from the list.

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

## Running Connect on the computer {#desktop-app}
words: menu bar, taskbar, tray, Menüleiste, Symbol, icon, pause, start at login, Autostart, beenden, quit, new version, update, background, slow, memory use, open consens, kleines Programm oben in der Leiste, Icon in der Menüleiste, Programm im Hintergrund, startet von selbst, runs in the background, wie beende ich das Programm, quit the app, anhalten
needs: own_plans
{% set apps = downloads() %}
{% if apps.mac is defined %}The Mac app is in the menu bar.
{% endif %}{% if apps.windows is defined %}The Windows app is in the taskbar.
{% endif %}{% if apps %}Its menu lets you open the folder or consens, pause and resume, disconnect, change access, continue in the browser, get the new version, start at login or quit. While paused or quit, no answers run on this computer.
{% endif %}A computer connected in the terminal has no icon. Connect normally starts when you sign in to the computer.

## Commands for the terminal {#connect-commands}
words: command line, CLI, consens-connect, terminal commands, Befehle, status, doctor, logout, headless, server ohne Bildschirm, Diagnose, im Terminal prüfen, command to check, Kommandozeile, Befehlsliste, server without display, ssh
needs: own_plans
For a computer connected in the terminal. Mac and Linux: `~/.consens/bin/consens-connect <command>`, Windows: `& "$HOME\.consens\bin\consens-connect.cmd" <command>`.
- `status`: connection and plans · `doctor`: finds problems · `repair`: repairs background startup
- `login`, `logout`: sign in to or out of ChatGPT
- `access`, `folder`: what the AI may work with · `devices`: allowed devices · `tools`: own skills and tools
- `asks`: answer open questions and devices · `commands on|off`: allow or turn off commands on this computer
- `pair`: connect with a new code · `uninstall`: remove everything

## Disconnect a computer or remove the program {#disconnect}
words: uninstall, deinstallieren, trennen, entfernen, löschen, remove app, delete, loswerden, unlink, Computer entfernen, abmelden, Programm loswerden, wieder runter vom Rechner, get it off my computer, vom Mac entfernen, Computer abkoppeln, Verbindung kappen, uninstall it, alten Laptop entfernen, Laptop verkauft
needs: own_plans
Disconnect: [[Settings]] → [[Connections]] → menu of the computer → [[Disconnect]]. Its chats disappear from the list and stay on that computer; connecting it again with the same account brings them back. A running answer stops.

Sign out of ChatGPT before disconnecting. {% set apps = downloads() %}{% if apps.mac is defined %}Quit the Mac app and move consens to the Trash. {% endif %}{% if apps.windows is defined %}Quit the Windows app and uninstall it under Settings → Apps. {% endif %}For a terminal installation run `~/.consens/bin/consens-connect uninstall`, on Windows `& "$HOME\.consens\bin\consens-connect.cmd" uninstall`; it asks whether the chats should go too. Backups always stay, and it names their folders: delete them yourself if you no longer need them. The chats are in the folder “.consens” and files in “consens”, both in the user folder. There is no other copy, so delete them only when no longer needed. Claude Code is removed separately.
