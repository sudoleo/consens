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
Open /app#connect or [[Settings]] → [[Connections]]. From a phone, send the link. Check your email or [[Switch account]]. Choose a plan or [[Both plans]], then a computer.
{% set apps = downloads() %}
{% if apps.mac is defined %}- Open the Mac download (macOS 13.5+). For Intel use {% if apps.mac_intel is defined %}the link below the button{% else %}the Terminal line{% endif %}.
{% endif %}{% if apps.windows is defined %}- On Windows open consens from the Microsoft Store.
{% endif %}{% if apps %}- Confirm only if you opened consens here. Check the account and number in both windows.
- Or choose [[Rather in the terminal]].
{% endif %}- Terminal or PowerShell: paste the line, press Enter. No root or sudo. Valid once for {{ pairing_minutes }} minutes.

For terminal setup on Mac or PC, continue in the consens window. Choose the paired computer if shown. Connect only if the email is yours and the numbers match. Switching interrupts running tasks. Escape or closing keeps the old account. After cancellation or expiry choose [[Get a new line]].

Choose access. Check any previously allowed folders. Nothing is selected. [[Whole computer]] needs separate confirmation. The original tab continues automatically. Close the terminal when setup says so. On Linux, over SSH, with older versions or if the window fails, answer in the terminal. Type y (German j) to confirm each match, then 3 for [[New folder]]. If Connect runs in the terminal, keep it open. See /help/connect#setup.

## Sign in to Claude or ChatGPT {#plan-sign-in}
words: login plan, anmelden bei Claude, anmelden ChatGPT, Claude Code install, installieren, signed out, abgemeldet, wrong account, anderes Konto, use another account, claude login, authenticate, bei Claude anmelden, log in to ChatGPT, Claude Code fehlt, wo melde ich mein Abo an, sign in with my ChatGPT, anderes Claude Konto{% if has.gemini_plan %}, Gemini anmelden, Google-Konto bestätigen, QR-Code Gemini, verify Google account, Google still needs confirmation{% endif %}
needs: own_plans
- ChatGPT: [[Continue with ChatGPT]] in the setup window, or [[Settings]] → [[Connections]] → [[Sign in]] → [[Continue with ChatGPT]]. OpenAI's page opens on the connected computer. If Codex is missing, the first sign-in downloads about 150 MB. Use [[Cancel sign-in]] to stop and start again.
- Claude: Choose [[Set up]] → [[Install]] if Claude Code is missing, then [[Sign in]] beside Claude. Paste the line in a new PowerShell or Terminal window on the named computer. It uses the reported Claude path when available. Press Enter and sign in with your paid Claude plan in the browser. Setup updates automatically. If it does not, choose [[Check again]] and look for an error in the same terminal. Usage history can appear even when signed out.
{% if has.gemini_plan %}- Gemini: [[Set up]] → [[Install]] downloads Google’s Antigravity CLI (about 300 MB, 800 MB during setup). [[Sign in]] opens Google Antigravity on the connected computer. Choose your Gemini account. Google may still require verification after sign-in. Follow its instructions, then return to consens and [[Sign in again]] with the same account. [[Open verification]] reopens the check. For a failed sign-in see [[Sign in with a command]]. To switch accounts use [[Other account]] if offered, otherwise `agy logout` and `agy login` in Terminal. If you see [[Show how]], update Connect or run `agy update`.
{% endif %}

consens never sees the password. For Claude switch accounts in Claude Code.

## Switch the ChatGPT account on a connected computer {#plan-switch-account}
words: anderes ChatGPT-Konto, Kontowechsel, Konto wechseln, falsches Abo, bisheriges Konto, Konto unverändert, use another ChatGPT account, switch account, same email, workspace
needs: own_plans
Wait for running work to finish. Choose [[Settings]] → [[Connections]] → the computer → ChatGPT → [[Use another account]]. Choose the other account on OpenAI’s page.

While OpenAI is open, messages still use the account shown. [[Show sign-in]] opens the choices in consens. [[Open again]] reopens OpenAI. [[Cancel switch]] or closing the setup window keeps the current account. Closing only the OpenAI tab leaves the current account usable. If an answer is running when the new sign-in finishes, wait for the answer and retry the switch.

If the switch is canceled, rejected or fails, the working account stays connected. If the request never reached the computer, the same tab still asks after a reload. Check which account is shown. Choose [[Retry]] or [[Keep using this account]]. The tab remembers your choice for that attempt. A successful sign-in clears the notice even when you choose the same workspace. Approvals apply only to the same clearly identified workspace.

On an older version, choose [[Update Connect]] if offered. Otherwise, sign out of ChatGPT first and sign in again. This ends the previous sign-in even if the new one fails.

## Finish setup and choose the first model {#finish-plan-setup}
words: Alles bereit, Loslegen, Modell fehlt, erstes Modell, beide Abos, welches Abo, five computers, fünf Computer, Zeile kopieren, PowerShell, Intel, ARM64
needs: own_plans
Setup links start fresh. After reload, use [[Continue setup]] in the same tab’s model menu. The desktop app opens its own tab. Compare the number there with the number in the app. Reloading that tab resumes a pending comparison. After switching accounts during comparison or if the link expires, start again in the app. For a used link or an unclear result, choose [[Open Connections]] and check the computer list. Update older apps when asked.

At {{ computers }} computers, choose one to [[Disconnect]] and confirm before adding another. {% set apps = downloads() %}{% if apps.mac is defined %}For the right Mac download, look under Apple menu → About This Mac for Chip (Apple) or Processor (Intel).{% endif %}{% if apps.windows is defined %} Windows Settings → System → About shows the system type. The Microsoft Store chooses the build.{% endif %}

If copying fails, press Command+C or Ctrl+C on the selected line. Find Terminal with Command+Space. Use PowerShell on Windows. See [[What does this line do?]] for removal.

At [[Everything is ready]] check the computer, account, model and plan. [[Get started]] selects it and focuses the chat without sending. If the plan changes, check and confirm again. If offline, reconnect and choose [[Check again]]. See [[Check and repair connection]] in [[Connections]].

With [[Both plans]] choose the first model. From Claude instructions go back or use ChatGPT if ready. At a limit, wait until the time shown or choose another ready plan. For an empty list use [[Reload models]].

## What the AI may do on the computer {#plan-access}
words: permission, access level, Zugriff, Rechte, which files, welche Dateien, sicher, safe, no folder, your folders, whole computer, ganzer Computer, Ordner freigeben, allow folder, ändern, limit access, was darf der auf meinem Rechner, kann der alles lesen, can it read my files, darf er auf meine Fotos, access to everything, einschränken, nur einen Ordner erlauben, mehr Rechte geben, allow more, dangerous, gefährlich, löscht er was
needs: own_plans
If the access request below an answer fails to load, choose [[Retry]]. This only loads the question. To grant access choose [[Allow and continue]] and confirm on the computer if asked.

There are three levels, chosen on the computer itself:
- [[No folder]] (at the computer: “[[New folder]]”): each chat has its own folder. A command you allow may reach other files.
- [[Your folders]]: choose folders in the chat. Some commands need approval even there unless [[Full auto]] is on.
- [[Whole computer]]: by default the AI can read, change and delete files with your permissions, run commands and send data over the internet without asking. Additional safeguards apply. See /help/connect#files to change access.

In [[Settings]] → [[Connections]], choose [[Change access]] for the computer. Check any folders already approved for this account and choose a level in the consens window on that computer. To limit it again, choose [[New folder]]. [[Whole computer]] and switching on [[Full auto]] for [[Your folders]] need a second confirmation. This also applies to scheduled tasks. The website can only ask. If nobody answers within two minutes, access stays the same. Unlock the computer and try again there. {% set apps = downloads() %}{% if apps.mac is defined %}In the Mac app you can also choose Access from the consens icon in the menu bar. {% endif %}{% if apps.windows is defined %}In the Windows app you can also choose Access from the consens icon in the taskbar. {% endif %}With older programs or without a desktop see /help/connect#files.

## Choose the folder of a chat {#plan-folder}
words: working directory, Projektordner, Ordner wählen, choose folder, change folder, where does it work, Arbeitsordner, repo, repository, anderer Ordner, in welchem Ordner arbeitet er, falscher Ordner, which directory, anderes Projekt öffnen, mein Repo auswählen, work in my repo, Verzeichnis, Ordner wechseln
needs: own_plans
With [[Whole computer]] on an approved device, describe the project. The agent can locate the working folder and keep it for this chat. If several folders fit, it asks. A general question needs no project. The sidebar or history shows the folder name and icon. A new unrelated chat starts without the previous project's folder.

For project work, the agent selects the original folder. If it finds another chat’s copy first, it can still select the original. When the original is busy, consens can prepare a separate copy. To change only an existing copy, ask in the chat that owns it.

Use the folder button beside (+) or at the top to check or narrow access. With an older Connect, look under (+) → [[Folder]] if the button is missing. Pick [[No folder]], an allowed folder or [[Whole computer]]. Another folder starts a new chat. To add one, use the computer's own browser → [[Choose a folder]] or [[Choose another folder]] and allow it there. On a phone choose from the list.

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
{% endif %}{% if apps %}Choose [[Confirm account]] only if you opened the app on this computer and the address is yours. Otherwise use [[Switch account]] or [[Cancel]]. Compare the number in the app with consens.io and check the account and browser. Choose access, then “Numbers match – connect account”. Nothing is selected. Whole computer needs another confirmation. You can go back to the choices. Change access later under “Access …” in the consens menu.

Setup continues in the browser. Refresh the page or update the app if asked. If the result is unclear, use [[Open Connections]] to check the computer before starting over.

Its menu lets you open the folder or consens, pause and resume, disconnect, change access, continue in the browser, get the new version, start at login or quit. While paused or quit, no answers run on this computer.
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

Sign out of ChatGPT before disconnecting. {% set apps = downloads() %}{% if apps.mac is defined %}Quit the Mac app and move consens to the Trash. {% endif %}{% if apps.windows is defined %}Quit the Windows app and uninstall it under Settings → Apps. {% endif %}For a terminal installation run `~/.consens/bin/consens-connect uninstall`, on Windows `& "$HOME\.consens\bin\consens-connect.cmd" uninstall`; it asks whether the chats should go too. The chats are in the folder “.consens” and files in “consens”, both in the user folder. There is no other copy, so delete them only when no longer needed. Claude Code is removed separately.
