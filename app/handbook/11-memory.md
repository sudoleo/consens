# Memory
What consens remembers about the person: switching it on, looking at it, changing, importing, exporting and using it in other apps.

## What the memory is and how to see it {#memory}
words: remember, Gedächtnis, merken, was weißt du über mich, what do you know about me, Erinnerung, gespeichert über mich, profile, Profil, personalization, woher weiß der das, how does it know that, was hat er sich gemerkt, kennt mich, weiß Dinge über mich, knows about me, what have you stored about me, persönliche Infos, about my kids, Notizen über mich, was weißt du von mir
[[Settings]] → [[Memory]] shows every single thing consens remembers, sorted into who the person is, what they work on, how they want answers, and what always applies. Up to {{ max_memories }} memories of one short sentence each. While [[Use my memory]] is on they go along with every question (not with looks of a Watch; [[Compare]] gets the newest part of a long memory) and shape how it is answered; where memory and evidence disagree, the evidence counts.

Chats on the own computer use it only when they have no folder.

## Switch the memory on, off or pause it {#memory-switches}
words: enable memory, disable, ausschalten, deaktivieren, einschalten, pausieren, let agent update memory, automatisch merken, nichts merken, stop remembering, nichts über mich merken, hör auf zu merken, don't remember anything, stop saving things about me, soll sich nichts merken, forget everything automatically, Gedächtnis aus, Merken ausschalten, keine Infos über mich speichern
[[Settings]] → [[Memory]] has two switches:
- [[Use my memory]]: off means paused. Nothing goes with the questions or to connected apps, nothing is deleted.
- [[Let Agent update memory]], off until one switches it on: then the agent keeps lasting things from the person's own messages (never from web pages, files or emails) and tidies up once a day. Off: only the person adds things.

For a single chat without anything being saved, use a temporary chat.

## Add, change or delete a memory {#memory-edit}
words: remember this, forget, vergiss, merk dir, löschen, korrigieren, wrong memory, falsch gemerkt, edit, bearbeiten, delete all memories, hinzufügen, manually, stimmt nicht mehr, veraltet, falsche Info über mich, das ist falsch gespeichert, vergiss das, wrong info about me, bin umgezogen, neuer Job, merke dir dass, please remember, alles über mich löschen, Eintrag ändern, Eintrag löschen
- Tell the agent “remember that …” or “forget that …” (with [[Let Agent update memory]] on).
- Select text in a chat → [[Remember]], or [[Correct memory]] to fix an outdated one (on a computer behind “…”).
- [[Settings]] → [[Memory]] → [[Add]] in one of the groups (while nothing is saved yet: [[Write a memory yourself]]); [[Search memories]] finds one, tap an entry to edit, “···” to move or delete it. [[Delete all]] empties everything and cannot be undone.

If the same memory changes while you edit it, your draft stays open. After a conflict message, cancel to see the saved version or save again to replace it with your draft.

Each has up to {{ memory_chars }} characters. Passwords, keys and account numbers are never saved, and sensitive details such as health only when the person explicitly asks.

## Undo a change of the memory {#memory-undo}
words: recently changed, history, rückgängig, wiederherstellen, was hat sich geändert, tidy-up, deleted by agent, zuletzt geändert, restore memory, versehentlich vergessen, hat etwas gelöscht was es wusste, bring back a memory, threw out something it noted, gemerktes ist weg, Erinnerung zurückholen, deleted note about me
[[Settings]] → [[Memory]] → [[Recently changed]]: the latest changes (up to {{ memory_changes }}) of the last {{ memory_undo_days }} days, by whom they were made, with [[Undo]] where that is still possible. While an answer is being written, the note [[Memory updated]] offers it too.

## Import from ChatGPT, Claude, Gemini or notes {#memory-import}
words: import memories, transfer, übernehmen, aus ChatGPT holen, umziehen, CLAUDE.md, AGENTS.md, migrate, mitnehmen, switch from ChatGPT, Chatverlauf importieren, von ChatGPT umsteigen, coming from ChatGPT, bei ChatGPT alles gespeichert, take my data from ChatGPT, von einer anderen KI, Verlauf mitnehmen, switch over, alte Notizen
[[Settings]] → [[Memory]] → [[Import memories]] (while nothing is saved yet: [[Import from another assistant]]). The page gives a sentence to ask the other assistant; paste its answer. CLAUDE.md, AGENTS.md and own notes work too, up to {{ import_chars }} characters at a time and {{ import_previews }} times a day. consens suggests memories, and only those ticked are saved. The whole import can be undone. An older note of one's own stands there as [[Your earlier note]]: [[Turn into memories]] splits it up.

Whole chats from other apps cannot be imported.

## Export the memory {#memory-export}
words: download memory, Markdown, JSON, herunterladen, sichern, backup, Gedächtnis speichern, exportieren, alles was du über mich weißt als Datei, gemerktes herunterladen, download what you know about me, Datei mit meinen Infos, runterladen
[[Settings]] → [[Memory]] → [[Export]]: as Markdown to read or JSON for programs.

## Use the memory in Claude Code, Codex or Cursor {#memory-apps}
words: connected apps, MCP, connect an app, token, Claude Code memory, Cursor, Codex, andere App verbinden, external access, read my memory, Claude Code soll mein Gedächtnis kennen, use my memory elsewhere, in meinem Editor, other tools read what you know, share memory with other AI
[[Settings]] → [[Memory]] → [[Connected apps]] → [[Connect an app]]: give it a name, copy the token (shown only once) and follow the three steps. The app can then read the memory, never change it. Up to {{ memory_apps }} apps. If the token was lost or an app should lose access, remove the connection; the token stops working at once.

## The memory is full or something cannot be saved {#memory-full}
words: memory full, voll, limit reached, can't save memory, Gedächtnis voll, 100, changed elsewhere, konnte nicht gespeichert werden, hundert Einträge, merkt sich nichts mehr, no room for more, kein Platz mehr im Gedächtnis
At {{ max_memories }} memories delete some or join several into one sentence. [[Memory changed elsewhere. The latest version is loaded; please try again.]] appears when it was changed on another device or by the agent at the same moment; just do it again.
