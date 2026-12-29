# Connected services
Gmail, Google Calendar and Drive, own tools through MCP servers, and an API.

## What can be connected {#connections}
words: integrations, connect, Verbindungen, verbinden, Outlook, Notion, Slack, Dropbox, OneDrive, iCloud, apps verknüpfen, plugins, connectors, Schnittstellen, mit anderen Programmen verbinden, link other apps, geht das mit Outlook, works with, Zusammenspiel, anbinden, Kalender Mail Drive Übersicht
[[Settings]] → [[Connections]]: own Claude and ChatGPT plans, GitHub, logins in the workspace and an own OpenRouter key. Own tools (MCP servers, for example Notion, Linear or Todoist) are under [[Settings]] → [[Agent]] → [[Your tools]]. Gmail, Calendar and Drive are in the (+) menu at the message field.

What is not switched on for an account does not appear there. There is no direct connection to Outlook, iCloud, Dropbox or OneDrive.

## Gmail and Google Calendar {#gmail-calendar}
words: email, Mails lesen, Kalender, calendar, inbox, Termine, Google verbinden, connect Gmail, appointments, search mail, Posteingang, was habe ich nächste Woche für Termine, my appointments, meine Mails durchsuchen, read my email, Terminkalender, meeting, was steht an, what's on my calendar, E-Mail beantworten, Mail schreiben lassen, reply to an email, Termin eintragen, unread mails
needs: google
(+) → [[Gmail & Calendar]]: connect a Google account and choose what may be read: emails, calendars, or both, up to {{ calendars }} calendars. Switch it on for the message, and once per chat allow sharing the data with the models of that chat.

The agent then finds and reads only what matters for the question.
{% if has.google_writes %}It can also prepare an email or an event; nothing is sent or changed before the person confirms exactly that card, within 30 minutes. [[Check these recipients before sending]]: addresses the person never named; an instruction hidden in a mail can add such. [[{count} items need your review]] leads to cards still open.
{% else %}It only reads: consens sends, changes and deletes nothing in Google.
{% endif %}
In a chat with Google data the agent does not use the web, the workspace, pictures or own tools; the chat cannot be shared publicly, other chats do not find it, and Watches do not run in it. Start a new chat for other things. Details on data: /privacy.

## Google connection problems or ending it {#google-problems}
words: reconnect, needs reconnection, disconnect Google, trennen, Google Zugriff entfernen, neu verbinden, Verbindung abgelaufen, remove access, authorization not completed, Google Verbindung weg, Google will nicht, Mails werden nicht mehr gelesen, Gmail stopped working, Zugriff von Google entziehen, revoke Google
needs: google
- [[Reconnect]]: consens no longer has access to the Google account. If this happens while loading calendars, choose [[Reconnect]] for that account and grant access again.
- [[Google authorization was not completed. No permissions were added.]]: Google was cancelled or refused the access. Connect again. If only a box there was not ticked, the account is connected without that part; connect once more and tick it.
- To end it: (+) → [[Gmail & Calendar]] → [[Account options]] → [[Disconnect]]. It can also be removed in the Google account itself.

## Files from Google Drive {#google-drive}
words: Drive, Google Docs, Sheets, Slides, Dokument aus Drive, attach from Drive, Google Dokument, aus meinem Google Laufwerk, Tabelle aus Google, Google Tabelle, from my drive, ohne herunterladen, Google Laufwerk, spreadsheet from Google
needs: google_drive
(+) → [[Drive]] opens Google's own window to choose files, up to {{ files_per_message }} per message. consens sees only the chosen files. Docs arrive as Word, Sheets as CSV of the first table, Slides as PDF; {{ file_mb }} MB per file, pictures {{ picture_mb }} MB. Once per chat one allows sharing it with the models. Not in [[Compare]]. The chat then counts as a chat with Google data: no web, no workspace, no public sharing.

## Own tools: MCP servers {#mcp-servers}
words: MCP, model context protocol, custom tools, Notion, Linear, Todoist, Sentry, Granola, plugin, eigene Werkzeuge, server hinzufügen, add tool, connector, mein Tool anbinden, connect my tool, eigener Server, tool server, integrate a service, Notion verbinden, Jira, own integration, Werkzeug hinzufügen, zusätzliche Tools
needs: mcp
[[Settings]] → [[Agent]] → [[Your tools]] → [[Add MCP server]]: pick a known service or enter the public HTTPS address of a server, then sign in there or give a key. Up to {{ mcp_servers }} servers.

For each server one decides whether it is [[On in new chats]], and for each of its tools [[Allowed]], [[Ask first]] or [[Off]]. (+) → [[Your tools]] switches them for the current chat. A server receives what the agent sends to its tools, so connect only services one trusts.

Servers on the own computer or home network cannot be reached. [[Compare]], chats on the own plan, chats with Google data and Watches do not use them.

## An MCP server does not work {#mcp-problems}
words: sign-in expired, no tools, tool failed, needs access, Verbindung fehlgeschlagen, Werkzeug geht nicht, server not reachable, sign in again, key, 401, unauthorized, tool server error, every call fails, Tool antwortet nicht, connected but does not work, Server Tool Fehler, calls fail, token abgelaufen
needs: mcp
Open the server under [[Settings]] → [[Agent]] → [[Your tools]]:
- [[Finish signing in to {service} in the other window, then return here.]]: the sign-in goes on in the window of the service.
- [[Sign in again]] when the sign-in expired or a tool needs more access.
- [[Test connection]] loads its tools again.
- [[This server needs a key.]]: enter the key the service gives its users.
- [[This server offers no tools.]]: a matter of the service.
- Removing it here ends the use by consens; the service may still list consens as allowed, which is ended there.

## API for developers {#api}
words: REST, developer, programmatic, Entwickler, Programmierschnittstelle, API key, automation, integrate consens, endpoint, SDK, aus meinem eigenen Programm nutzen, use from code, Python script, gibt es eine API, developers, in meine Website einbauen, embed
There is no page where one creates an own API key for consens. Whoever wants to use consens from a program can write to contact@consens.io. A saved memory can be read by other AI apps (see connected apps), and a webhook can start a prepared task.

The OpenRouter key in the settings is something else: it lets [[Compare]] run on the person's own OpenRouter account.
