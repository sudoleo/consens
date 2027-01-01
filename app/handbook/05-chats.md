# Chats and the sidebar
Finding, naming, tidying up and deleting chats, temporary chats, asking on the side, notifications and keyboard shortcuts.

## Find a chat again {#find-chat}
words: search, history, old chat, Suche, Verlauf, alte Chats, wiederfinden, verschwunden, chat missing, where are my chats, weg, find text, durchsuchen, altes Gespräch finden, wo ist mein Chat, can't find a conversation, letzten Monat gefragt, asked last month, Chat ist weg, chat disappeared, Unterhaltung suchen, frühere Frage, search old questions, look up
Chats stand in the sidebar on every device with the account. On a phone, open it at the top left. The chats of a project are not in the list: open [[Projects]] above it. The search there looks at names and, from {{ search_chars }} letters on, inside the chats. ⌘K or Ctrl+K searches from anywhere, projects and commands included.

If a chat is missing: it may be in a project (look under [[Projects]]), settled (look under {% if has.inbox %}[[All chats]] or {% endif %}[[Archived chats]]){% if has.inbox %}, snoozed{% endif %}, have been a temporary chat, or be in another account.{% if has.own_plans %} What a project chat has handed out stands on the page of its project.{% endif %} Chats on the own Claude or ChatGPT plan lie on the computer and appear once it is reachable.

One can also ask the agent: it looks through all chats of the account, however old, by what was said in them and by time, and can read one. Left out are temporary chats, chats with Google data and those on the own computer. In a chat on the own plan, the AI finds the chats on that computer and those at consens (not in a temporary chat).

## All chats {#all-chats}
words: overview, list, page, Liste aller Chats, Übersicht, History tab, alle anzeigen, komplette Liste, alle Unterhaltungen, every conversation, ganze Liste
needs: inbox
[[All chats]] in the sidebar lists every chat with search, also settled ones. If the list only partly loaded, [[Try again]] continues the search from the missing page.

## Rename, pin, sort {#rename-pin}
words: rename, title, name, pin, pin chat, favorite, umbenennen, anheften, Chat anheften, oben halten, Titel ändern, Reihenfolge, sortieren, anpinnen, drag, anderer Name für den Chat, oben festhalten, wichtiger Chat nach oben, keep at the top, Überschrift ändern, change the title, falscher Titel, Lieblingschat, new tab, neuer Tab, zwei Chats nebeneinander
The menu “…” at a chat has [[Rename]] and [[Pin]]; with a mouse, a double click on the open chat in the list renames it too. In a wider window with the sidebar closed the open chat’s name stands at the top left: a click on it opens the same menu. Pinned chats stay at the top. A chat gets its first name by itself from the first question; a name given by hand stays.

Two chats side by side on a computer: [[Open in a new tab]] in the same menu, or a click on the chat with ⌘ (Ctrl) or the middle mouse button.

## Delete chats {#delete-chat}
words: remove, löschen, entfernen, alle Chats löschen, Papierkorb, trash, undo delete, rückgängig, wiederherstellen, restore deleted chat, delete all chats, Gespräch wegwerfen, Unterhaltung weg, get rid of a chat, aus Versehen gelöscht, accidentally deleted, endgültig löschen, alles löschen, alten Kram löschen, kann ich gelöschte zurückholen
Menu “…” at the chat → [[Delete]]. A single chat can be brought back with [[Undo]] for a few seconds, when deleted from the list; after that it is gone for good, with its answers. In [[Archived chats]] the app asks first and there is no [[Undo]]. Several at once and chats on the own computer are asked about first and cannot be brought back. A public link to an answer is separate: end it under [[Shared links]].

Several at once: “…” → [[Select]], mark them, [[Delete]]. There is no button for all chats at once other than deleting the account.

A chat on the own plan is deleted from that computer. Files it made stay in its folder there.

## Settle a chat (archive) {#settle}
words: archive, archivieren, done, erledigt, erledigen, Archiv, aufräumen, unarchive, zurückholen, clean up, Ordnung, tidy, ablegen, Liste zu voll, zu viele Chats, aus der Liste nehmen ohne löschen, put away, hide a chat, weglegen, wegräumen, alte Chats aufräumen, declutter, liste sauber, alte Chats archivieren, aus dem Weg
[[Settle]] in the menu “…” of a chat{% if has.own_plans %}, or the check at a result on a project’s page,{% endif %} means: done with it. The chat leaves the list but is not deleted, and [[Undo]] takes it back.

Settled chats are under {% if has.inbox %}[[All chats]] or {% endif %}[[Archived chats]] (account menu, on a phone [[Settings]] → [[Account]]){% if has.inbox %}; the search finds them too{% endif %}. [[Unarchive]] or simply a new question in it brings it back.

[[Settle old chats]] (⌘K or Ctrl+K{% if has.inbox %}, also on the page [[All chats]]{% endif %}) offers to settle chats not used for a week. [[Settle chats]] only settles chats counted in that confirmation that still qualify. Pinned and unread ones stay.{% if has.inbox %} [[Settle all]] above [[For you]] settles the finished chats listed there at once. Due reminders stay, even if an unread answer arrived.{% endif %}

## Snooze a chat {#snooze}
words: remind later, reminder, wieder vorlegen, später erinnern, zurückstellen, Wiedervorlage, Erinnerung, schlummern, hide until, bis Montag ausblenden, erst nächste Woche wieder zeigen, brauche ich erst später, vorübergehend verschwinden, später wieder auftauchen, aus der Liste verschwinden bis, come back later, erst am Montag, for next week
needs: inbox
Menu “…” → [[Snooze chat]], choose a time. The chat leaves the list until then. Questions, approvals, errors and new messages bring it back early. Nothing runs because of it; for a task at a certain time use [[Scheduled]]. It is not offered for chats on the own computer.

## Several chats at once {#select-chats}
words: bulk, multiple, mehrere Chats, auswählen, markieren, multi select, Mehrfachauswahl, mehrere auf einmal löschen, viele Chats gleichzeitig, delete several at once, alle markieren, in einem Rutsch, multiple chats, nicht einzeln
Menu “…” → [[Select]] (or ⌘K → [[Select chats]]), then mark chats and move them to a project, settle or delete them together.

## Temporary chat {#temporary-chat}
words: private, incognito, not saved, privat, inkognito, ohne Speichern, geheim, ohne Verlauf, disappearing, temporär, Wegwerfchat, ohne dass es gespeichert wird, ohne Spuren, nicht speichern, keiner soll das sehen, don't save this, off the record, anonym fragen, heimlich, leave no trace, soll nicht im Verlauf stehen, vertrauliche Frage
The icon at the top of a new chat, or /temporary. It can do what a normal chat can, but it is not in the list of chats, saves nothing to memory and is gone with its files when it is left. Existing memories can still be read. After that it cannot be brought back.

It cannot be shared publicly and has no Watch. How data is handled in general is in the privacy notice (/privacy).

## Ask on the side {#side-chat}
words: side question, side chat, nebenbei fragen, Zwischenfrage, Nebenfrage, without interrupting, kurz was anderes, quick question, kurze Frage zwischendurch, etwas anderes fragen ohne zu stören, quick question meanwhile, ohne den Chat durcheinander zu bringen, nebenher
[[Ask on the side]] at the top of a chat (or /side) opens a small window for questions about this chat, also while an answer is still being written. It knows the chat, but its questions stay out of it. They are gone a day after the last message.

[[Use in chat]] quotes up to 5,000 characters of the answer in your draft. [[Keep as its own chat]] makes a separate copy. You can still ask follow-up questions in the original side chat until it expires. [[Start over]] empties it.

## What the signs in the sidebar mean {#chat-states}
words: status, dot, badge, icon, Punkt, Zeichen, working, waiting, unread, ungelesen, For you, Für dich, inbox, Posteingang, Kreis, Error, in line, bold, kleiner Punkt neben dem Chat, blauer Punkt, dot next to a chat, Symbol neben Gespräch, was bedeutet der Punkt, fett geschrieben, small circle, Kringel, Zeichen links, was will der von mir, läuft noch
Under the name of a chat stands what is up with it: working, waiting for a decision, in line, or an error{% if has.inbox %}; also done but not opened yet, and snoozed. [[For you]] collects the chats that need the person or have something new, and opening a chat takes the sign away, except that of a question it left open{% endif %}. [[Tasks]] in the sidebar shows what runs on a connected computer.

While the page is in the background, the title of the browser tab says how the answer stands, for example “[[Answer ready]]” or “[[Waiting for you]]”.

## Drafts {#drafts}
words: unsent, Entwurf, draft lost, nicht gesendet, Text weg, unfinished message, angefangene Nachricht, Text verschwunden, getippt und weg, lost what I typed, angefangen zu schreiben, halbfertige Frage, noch nicht abgeschickt
What is typed and not sent stays with its chat in this browser tab, also after a reload; once you go to another chat, the sidebar lists it under [[Drafts]]. The new chat of each project and a new project keep their own words too. Closing the tab loses it, and drafts do not travel to other devices.

Draft files stay with their chat too, except files from Google Drive and temporary chats. If the browser cannot save them, keep the tab open until you send them. If older drafts lose files to make room, consens warns you. Check their attachments before sending. When a reload restores more files than fit in one message, remove the extras and send them separately.

## Notifications when an answer is done {#notifications}
words: push, notify, sound, Benachrichtigung, Mitteilung, Meldung, Bescheid sagen, browser notification, keine Mitteilungen, blocked, notifications not working, only when needed, Bescheid wenn fertig, Bescheid wenn die Antwort da ist, tell me when done, Ton, Handy vibriert, sag Bescheid wenn du fertig bist, ping me when done, let me know when ready, push wenn fertig, Meldung am Handy, Bescheid geben, Benachrichtigungen ausschalten, turn off notifications, zu viele Meldungen, alert when ready
[[Settings]] → [[Agent]] → [[Notifications]]. The browser asks once for permission. It then says when a message is answered, waits for a decision or ended with an open question, also when the page is not in front. [[Only when a chat needs my input]] limits it to questions. While an answer runs, the browser may also offer [[Notify me when it’s done]]. In the iPhone app a finished answer appears in the Live Activity without a separate alert.

It is set per browser and device, up to {{ push_devices }}. If nothing arrives: the browser or system may block it ([[Blocked in this browser’s site settings.]]); allow notifications for consens.io there. On an iPhone it needs the consens app or the page added to the home screen.

## A chat or its storage is full {#chat-full}
words: maximum length, too long, limit, voll, zu lang, Chat voll, Maximum, saved chats full, Speicher voll, storage full, 2000, Speicherplatz für Chats voll, alte löschen um Platz zu machen, no more chats, too many chats, Chat nimmt nichts mehr an, zu viele Nachrichten, maximum number, Platz schaffen
- One chat holds {{ max_turns }} messages with their answers. Then start a new chat, best with a short summary or a file.
- An account holds {{ max_chats }} chats, settled ones included. [[Your saved chats are full. Delete an old chat to save new ones.]]: delete old ones; settling does not make room.
- An answer that could not be saved can be brought back with [[Recover saved answer]] after making room.

## Keyboard shortcuts {#shortcuts}
words: hotkeys, Tastenkürzel, Tastenkombination, Tastatur, keys, Kurzbefehle, ctrl, cmd, command palette, Befehle, ohne Maus, with the keyboard, Tasten, schneller bedienen, keyboard, Tastaturbefehl
⌘ on a Mac, Ctrl elsewhere (a button's hint names its keys when the mouse rests on it):
- ⌘K search and commands · ⌘/ list of all shortcuts · ⌘, settings
- ⇧⌘O new chat · ⇧⌘S sidebar
- Esc stops the answer (with an empty field) · ⇧Esc goes to the message field
- ⌥↑ / ⌥↓ (Alt, with an empty field) previous or next chat · ⌥⇧↓ next chat waiting
- In the field: Enter sends, ⇧Enter new line, ⌘Enter sends at once while an answer runs, ↑ last question, / commands

They cannot be changed.

## Jump to a message in a long chat {#chat-outline}
words: outline, table of contents, lines beside the text, Striche am Rand, Striche neben dem Text, zu einer Frage springen, Gliederung, jump to an earlier question, scroll back, weit nach oben scrollen, Übersicht im Chat, langer Chat
From four messages on, fine lines stand at the left edge of the chat, one for each of your messages (only in a wide window on a computer). The bright ones are on the screen right now. Pause briefly over the lines to see the list. Keyboard focus opens it immediately. Click a message to jump to it.

## Work with the sidebar and the window {#layout}
words: sidebar, collapse, width, wide, breite, Seitenleiste, einklappen, ausblenden, Breite, wider answers, Vollbild, schmal, Fenster, Layout, linke Leiste weg, Leiste verschwunden, sidebar gone, Seitenleiste wieder einblenden, mehr Platz, breiter machen, hide the left bar, Menü links, linke Spalte
[[Collapse sidebar]] or ⇧⌘S hides it; its edge can be dragged. [[New chat]] then stands at the top left. In [[Compare]], [[Wider answers]] at the message field uses the whole width of the window. The panel beside a chat (files, browser, workspace) is as wide as one drags it.

## “consens.io was updated. Reload the page to go on.” {#page-updated}
words: update, reload, neue Version, neu laden, aktualisieren, app updated, stale, refresh, Seite neu laden Meldung, reload message, wurde aktualisiert, es gibt eine neue Version, asks me to reload
consens.io got a new version while the page was open. Reload it. Text in the field stays where it can; if it might be lost, the page says so and waits. A temporary chat ends with the reload, so finish it first.
