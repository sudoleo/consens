# Own Claude or ChatGPT plan: when something does not work
Computer not reachable, signed out, limits, updates, folders, copies, and what the messages mean.

## Check and repair a connection {#plan-diagnosis}
words: Verbindung prüfen und reparieren, Diagnose, doctor, Start reparieren, Reparatur, Hintergrundstart, Anmeldeobjekte, IT, Bericht für den Support, connection check, repair startup, support report, reload model list
needs: own_plans
Open [[Settings]] → [[Connections]] for the computer or use [[Check and repair connection]] during setup. It checks the computer and the last sign-in, model list and limit reported for each plan. It does not send a question to a model. Expand [[Show all checks]] for details or to change the account. An unknown limit has no estimate.

- Choose the button beside a problem. The result is checked again. If a task is running, wait for it to finish. For browser approval, compare the code on both devices and confirm only on the computer.
- {% if downloads() %}For an installed app choose Start at login in its menu. {% endif %}For a terminal installation use [[Repair startup]] or [[Start service]]. If Connect is busy or unresponsive, wait for replies to finish before trying again.
- If the program is too old for these checks, update it on the computer. If an access question is still open, answer it there first. If the pairing has expired, use [[Create a new connection]]. If setup reports an interrupted connection, choose [[Get a new line]].
- A company network or policy may block a download or startup. [[Help for your IT team]] gives a text to copy. For an unexplained problem, [[View support report]] shows the complete report before [[Copy report]]. It leaves out names, addresses, keys, paths and chat content. Nothing is sent automatically.

## An answer could not start {#plan-not-started}
words: konnte nicht beginnen, nichts gesendet, startet gar nicht, couldn't start, nothing was sent, not sent, computer busy, ausgelastet, dieser computer ist nicht mehr verbunden, no longer connected
needs: own_plans
Nothing was run and the text is not lost.
- [[The answer couldn’t start]]: consens could not make sure that the AI stays within this chat's access. Ask a consens model instead.{% if has.gemini_plan %} Gemini does not start in a folder that brings hooks, tools, plugins or agents of its own for it: take Claude or ChatGPT there.{% endif %}

- [[{computer} is busy right now]]: too much is running there; try again later.
- [[This computer is no longer connected]]: it was removed or connected anew. Go on in a new chat.
- [[A model you named with @ isn’t available right now]], [[Pictures can’t be made right now]], [[Your cloud computer isn’t available right now]]: leave that part out, or try again later.
- [[This answer has gone on already]]: it was continued elsewhere; reload the chat.
- [[Your own plans aren’t available right now]]: a matter of consens, not of the computer.

## Computer not reachable {#computer-offline}
words: offline, asleep, nicht erreichbar, schläft, not connected, waiting for your computer, wartet auf Computer, no connection, laptop closed, zugeklappt, keine Verbindung, isn't reachable, Rechner ist aus, Computer nicht gefunden, my computer is on but, sagt nicht erreichbar, Laptop zu, can't reach my computer, steht offline, wartet auf meinen Computer, wake up, Ruhezustand
needs: own_plans
The computer must be on, awake and online; a closed laptop usually sleeps. Then:
1. Wake it up and check its internet connection.
2. Finish any open access question on that computer. Check the computer name in [[Settings]] → [[Connections]].
{% set apps = downloads() %}
3. In [[Check and repair connection]], look at the last known status. If the computer is unreachable the page cannot test it.{% if apps.mac is defined %} For the Mac app use Command and Space to open consens and check its menu bar icon.{% endif %}{% if apps.windows is defined %} For the Windows app search for consens in Start and check its taskbar icon.{% endif %}
4. For a terminal installation, run the command shown in Terminal or PowerShell. On older versions use the Connect command with the argument run. If background startup fails, keep that window open. If Connect stops, run the repair command it shows. If repair fails, run the local doctor command. See /help/connect#background for manual startup.

In an existing chat, a waiting message goes out when the computer is back and consens is open, for up to a day. It stays if another account is logged in by then, or the computer has only just confirmed it, as after updating an older Connect. The notice names the plan and why: check the account, then send again. You cannot start a new chat there until then. In a hurry, ask a consens model. To keep it reachable, set the computer not to sleep.

## Claude sign-in is waiting or shows a code {#claude-window}
words: Claude Anmeldung hängt, Claude öffnet sich nicht, kein Tab, Authentifizierungscode, Paste code here, Schlüsselbund, terminal window, Claude Code sign in, code to paste, keychain locked, Claude is waiting, nichts passiert
needs: own_plans
On the computer named in consens, use the browser tab Claude Code opens. Choose [[No tab or just a code?]] if the tab did not open. Only then use the link in the terminal. If Anthropic shows a code, copy it in that browser, paste it only in the open Claude Code terminal and press Enter. Never send it in chat.

Choose [[Check again]] in consens. If Claude is still signed out, check the terminal for an error. Unlock a locked Mac keychain in Keychain Access. If sign-in ended without confirmation, choose [[Open again]]. You can close the window when Claude Code finishes. Every open tab shows how this sign-in stands, also after a reload. For a plan without access, choose [[Use another account]] and follow the instructions in Claude Code.

If the computer is locked, unlock it. If consens is using it, wait until that action ends. Choose [[Retry]]. If the window won’t open, expand [[Sign in with a command]]. On older versions or over SSH the command is already shown. Paste it in Terminal or PowerShell on the named computer and press Enter.

## Signed out, or the wrong account {#plan-signed-out}
words: signed out, abgemeldet, sign in again, login expired, falsches Konto, account not allowed, plan can't be used, work account, Firmenkonto, free account, Abo wird nicht erkannt, is signed out, falsches Konto angemeldet, mit dem falschen Konto, private statt Arbeit, wrong Claude account, privates Konto, Claude sagt abgemeldet, switch account, Schulkonto, nicht mehr eingeloggt, ausgeloggt
needs: own_plans
- For ChatGPT, choose [[Settings]] → [[Connections]] → [[Sign in]] → [[Continue with ChatGPT]]. OpenAI's page opens on the connected computer. [[OpenAI hasn’t enabled this account for consens]] can reflect a restriction on the account or workspace. Check the workspace. Wait until ChatGPT is idle before switching. If the switch fails, check the account shown before choosing [[Retry]] or [[Keep using this account]].
- For Claude, choose [[Check again]] and look for errors in the terminal. Signed in, no models? Choose [[Reload models]]. If it fails twice, sign in again. The account must have a paid plan with Claude Code. Free, API keys and Console accounts do not qualify.
{% if has.gemini_plan %}- For Gemini, open [[Settings]] → [[Connections]] → Gemini. At [[Google needs verification]], choose [[Continue]] and follow Google’s instructions on the connected computer. Return and choose [[Sign in again]] with the same account. If Google asks again, check the account and wait a little. [[Open verification]] resumes an unfinished check.
{% endif %}
- [[This {provider} plan can’t be used here]] means the provider does not allow this account in other apps. For a work or school account, ask the administrator or use another account.
- [[{provider} may be logged in with another account now]] means a planned message was held back. Check the account, then send again.

## The limit of the plan is used up {#plan-limit-reached}
words: usage limit reached, rate limit, Limit erreicht, aufgebraucht Abo, wann wieder frei, ChatGPT limit for each app, used up for now, weekly limit reached, Limit vom Abo erreicht, Claude sagt Limit, my Claude is maxed out, out of messages, Codex limit, wann geht Claude wieder, when the plan resets, reset time, nächstes Zeitfenster, anderes Abo nutzen
needs: own_plans
If ChatGPT hasn’t reported a current allowance or the workspace is uncertain, setup, the model menu and Limits show [[Usage unknown]]. This also happens when the last measured period ends. In place of the number stands a dash, never 0%. ChatGPT sends new numbers with its next answer. [[Refresh]] in Limits asks the computer again; when it cannot be reached, doesn’t answer or needs a newer version of consens, the card of the plan says so. You can still use the plan unless ChatGPT reports a limit. A new refusal without a reset time takes precedence over older readings. In [[Check and repair connection]], look under the plan for the reset time. If the provider gives no time, the check says so. [[Choose another plan]] lets you switch without sending anything. Until then: one click lets the chat continue at that time, or go on with the other plan on the same computer, or ask a consens model. consens cannot raise the limit; it belongs to Anthropic{% if has.gemini_plan %}, OpenAI or Google{% else %} or OpenAI{% endif %}.

[[Your ChatGPT limit for consens is used up]]: ChatGPT lets people set a limit for each app; it can be raised in the settings of ChatGPT, even if the plan itself still has room.

## Program or Claude Code out of date {#plan-update}
words: update, version, veraltet, needs a newer, aktualisieren, neue Version, update needed, claude update, outdated, consens app out of date, zu alte Version, says outdated, muss ich updaten, warum kommt das Update nicht, update waits, wartet, Programm aktualisieren, how do I update, update Claude Code
needs: own_plans
- consens program: {% if downloads() %}if installed as an app, use its icon → get the new version. Otherwise {% endif %}[[Settings]] → [[Connections]] → [[Update]] on that computer. Chats and sign-ins stay. Open the menu next to a connected computer to see its running version. If a newer version is available, the menu shows it too. Connect waits for answers and running projects to finish; the menu names what it is waiting for. End that, or leave it: the update then comes by itself. Reloading the page only refreshes the display. If the new program fails to start, Connect returns to its last working version. The update window shows which version is running again. Leave it running. It waits a day before retrying that same version.
- Connect can update Claude Code automatically only for an unambiguous user installation. If the installation changed, check the program and choose again. If consens cannot identify its source, use the original installer or package manager on that computer. For the native installer run `claude update`. For Homebrew run `brew upgrade claude-code` or `brew upgrade claude-code@latest` for the latest channel. For WinGet use `winget upgrade Anthropic.ClaudeCode`. For a global npm installation use `npm install -g @anthropic-ai/claude-code@latest` with the original npm prefix.
{% if has.gemini_plan %}- Antigravity CLI (Gemini): run `agy update` there.
{% endif %}

Some features appear only once the program there is new enough; the page then says so.

## An answer broke off or was refused {#plan-answer-failed}
words: session lost, interrupted, unterbrochen, declined, safeguards, busy, couldn't finish, abgebrochen, answer too long, overloaded, abgelehnt, verweigert, crashed, model not available, stopped in the middle, einfach stehen geblieben, stopped halfway with a message, was doing fine and then stopped, weigert sich, refuses, abgebrochen mittendrin, nothing happens anymore, just stopped, unterbrochen am Rechner, lost the session, Fehler beim Antworten
needs: own_plans
- [[The answer got too long]]: the text stays; [[Continue]] picks up from there.
- [[The answer was interrupted]]: the text stays, but it is unclear how far it got. Look at what changed, then [[Continue]].
- [[{provider}’s answer broke off]]: some steps may already have happened. Look at what changed before going on; nothing starts again by itself.
- Busy, could not finish or could not start: wait a moment, [[Try again]], or another model.
- [[{provider} declined to go on]]: the provider's own safeguards; they are sometimes wrong. Put it differently or take another model.
- [[This model is no longer part of your plan.]]: choose another one.
- [[This message is too large for {provider}]]: shorten it or leave files out ({{ plan_file_mb }} MB per file).

## Nothing was run, or access is denied {#plan-access-problems}
words: access denied, not allowed, kein Zugriff, nothing was run, permission changed, folder gone, Ordner weg, darf nicht, sandbox, clocks don't match, choose access again, restricted, darf auf den Ordner nicht zugreifen, permission denied, sagt kein Zugriff, Ordner nicht gefunden, macOS fragt nach Zugriff, node möchte zugreifen, Uhrzeit falsch, .claude/worktrees, protected folder, gesperrter Ordner, Bild nicht geladen, image not loaded, blocked command, Befehl gesperrt
needs: own_plans
- [[This device isn’t allowed yet]]: allow it once on the computer, then send again.
- [[This chat’s access has changed]]: what is allowed was changed on the computer; choose the access again at the folder button.
- [[The folder is no longer in your list]]: allow it on the computer again.
- The folder is no longer there: it was moved, renamed or deleted; choose another.
- [[The clocks don’t match]]: set date and time to automatic on both devices.
- consens could not make sure that the AI stays within the access of the chat: then nothing runs. Choose another access or ask a consens model.
- “macOS wants access to a folder for node”: that is the consens program. Allow it only when one expected this folder.
- consens protects folders such as .claude and .git, including worktrees inside them. Choose an approved project folder or a separate worktree outside protected folders.
- For a blocked image, attach a safe image in the chat or ask for a new preview in an allowed folder. Protected folders may contain credentials or settings.
- For a blocked command, check which rule the message names. Ask for a permitted step, such as a file review with read access or a shorter command that fits in the approval card.

## Setting it up fails {#plan-setup-trouble}
words: pairing failed, line not valid, code expired, wrong account in window, installation failed, Einrichtung klappt nicht, five computers, Code ungültig, PowerShell error, can't install, Verbindung klappt nicht, Zeile funktioniert nicht, command does not work, Fehler beim Einrichten, installer fails, Fenster zeigt falsches Konto, hängt beim Verbinden, connection line expired, pairing
needs: own_plans
- Each code works once for {{ pairing_minutes }} minutes. Get a new line if needed. At {{ computers }} computers disconnect one first. Wrong account? Cancel (n), sign in again in the browser and retry.
- Policy can block PowerShell.{% if downloads().windows is defined %} Try the Microsoft Store.{% endif %} Ask IT if curl and wget are missing.
- Use 64-bit Windows 10 1809+ or macOS 13.5+. Allow 512 MiB and write access to .consens in your user folder.
- Use PowerShell, not cmd. Ask IT about downloads, policy blocks, firewall or proxy.
- For locked files wait for antivirus. For invalid signatures or checksums download again from consens.io. Rerun interrupted setup. Pairing, settings and chats stay.
- Check Windows Startup Apps or Mac Login Items and retry repair. For terminal installs leave `consens-connect run` open. {% if downloads().mac is defined %}If Mac takeover fails keep the service, move the app to Applications, allow Login Items and retry in its menu.{% endif %}
- Even with the Claude app, missing Claude Code needs [[Set up]] → [[Install]]. Choose [[Sign in to Claude]] or run the line shown. If ChatGPT’s first download stops, check network and space (150 MB).
- Check the default browser there if sign-in did not open. Restart expired sign-ins.
- If models failed to load, check the connection there and reopen [[Connections]]. If none are available, check the account and plan. A chat needs a model.

## Copies and projects cause trouble {#plan-copy-trouble}
words: copy wasn't finished, too many copies, too large for copy, no space left, kein Speicherplatz, project not running, crashed, port taken, Kopie fehlgeschlagen, startet nicht, damaged file, disk full, Kopie kaputt, copy failed, Festplatte voll, no space, Server stürzt ab, Port belegt, port already in use
needs: own_plans
- The copy was not finished: the message did not run in the original either. [[Create a copy and send]] tries again.
- [[There are too many project copies]]: discard one that no chat needs any more.
- [[This project is too large for a copy of its own]] (over {{ copy_files }} files): work directly in the project.
- [[There is no storage space left on your computer]]: free some up, then try again.
- A project is not running: the reason and its last output stand there (crashed, port taken, too much memory, nobody looked at it). [[Start again]], or ask in the chat what went wrong.
- [[A file of this chat is damaged]]: it can still be read or deleted, but not continued. Start a new chat.

## Older chats or answers are missing {#plan-chats-missing}
words: chats disappeared, Chats weg, chat not found, verschwunden, archived chats missing, only found by name, chats on computer, wo sind meine Chats, search doesn't find, Verlauf weg, Chats vom Mac verschwunden, history gone, my chats are gone, letzte Woche weg, old chats on my computer missing, Unterhaltungen vom Rechner fehlen
needs: own_plans
These chats are on the computer. They appear and open as soon as it is on and connected. After disconnecting, connect it again with the same consens account and they are back. After removing the program including its data, or on a new computer, they are not there: there is no copy at consens.

The browser keeps a copy of recently opened chats to read while the computer is away; newer messages may be missing in it.

## consens cannot show or do something there {#own-plans-unavailable}
words: own plans not available, not available for this account, feature missing, Funktion fehlt, nicht verfügbar, freischalten, get access, wann verfügbar, don't see it, sehe die Option nicht, finde Connect nicht, no option to connect, warum habe ich das nicht, how do I get this feature, Claude verbinden fehlt
Using an own Claude or ChatGPT plan is switched on per account. If [[Settings]] → [[Connections]] does not show it, it is not available for this account; whoever would like it can write to contact@consens.io.

[[Your own plans aren’t available right now]] is a passing problem at consens: ask a consens model and try again later.
