# Eigene Abos in consens (`connect`)

Wer Claude oder ChatGPT schon bezahlt, schreibt in consens mit diesen Modellen
über das eigene Abo. Diese Chats leben auf dem Computer des Nutzers; consens.io
ist Oberfläche und Leitung. Diese Datei ist der Vertrag zwischen den drei Teilen.
Weicht der Code ab, gilt der Code, und diese Datei wird im selben Commit
korrigiert.

## Die Grenze, die alles bestimmt

Nichts hier darf ein Konto des Nutzers bei Anthropic oder OpenAI gefährden.

- **Die Arbeit läuft auf dem Rechner des Nutzers**, in den offiziellen,
  unveränderten Programmen (`claude` von Anthropic, `codex app-server` von
  OpenAI). consens.io ruft mit dem Abo eines Nutzers nie selbst ein Modell auf.
  Auch nicht über einen Umweg, bei dem der Rechner nur das Token anhängt.
- **Der Rechner führt die Chats.** Verlauf, Titel, laufende Antworten und Dateien
  liegen dort. Der Server reicht Anfragen des angemeldeten Besitzers durch,
  speichert und protokolliert ihren Inhalt nicht und stößt selbst nie eine
  Nachricht an.
- **Zugänge verlassen den Rechner nie.** Weder Token noch Anmeldecode noch
  Anmeldeadresse laufen über consens.io, stehen in Logs oder im Protokoll
  unten. „Continue with ChatGPT“ öffnet OpenAIs Seite auf dem Rechner. **Für Claude
  bietet consens keine Anmeldung an**: Der Nutzer meldet sich selbst in Claude Code
  an, consens stößt das weder an noch nimmt es einen Code entgegen.
- **Nichts wird umgangen:** keine fremde Client-ID, kein nachgebauter Client,
  keine privaten Endpunkte, kein Kontowechsel bei leerem Limit, kein Teilen
  eines Abos zwischen Personen, keine automatische Wiederholung nach „Limit
  erreicht“ oder „nicht berechtigt“.
- **Kein stiller Wechsel der Kasse.** Eine Nachricht an ein Abo-Modell läuft
  nie von selbst über das consens-Kontingent und umgekehrt.

Quellen (gelesen am 2026-12-22):
[Claude Code, Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance),
[Agent SDK, Overview](https://code.claude.com/docs/en/agent-sdk/overview),
[ChatGPT plan usage for open-source apps](https://developers.openai.com/siwc/token-sharing-open-source),
[Preview limitations](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations),
[UI/UX guidelines](https://developers.openai.com/siwc/ui-ux-guidelines).

| | Eigener Computer | Cloud-Rechner von consens |
|---|---|---|
| ChatGPT | Open-Source-Weg, ohne Freigabe | braucht OpenAIs Freigabe, deshalb nur Betreiber |
| Claude | eigenes Claude Code des Nutzers | erlaubt unter Bedingungen, nur Betreiber bis zur Klärung |

Ob consens ein Claude Code des Nutzers fernsteuern darf, sagen Anthropics
Seiten nicht ausdrücklich. Deshalb hat **jeder Anbieter einen eigenen Schalter**.
Beide stehen zuerst auf `admin`. ChatGPT öffnet der Betreiber nach bestandenem
Test für alle, Claude bleibt vorerst bei ihm:

- `CONNECT_ACCESS` = `off` | `admin` | `all` (Standard `admin`), Hauptschalter
- `CONNECT_CLAUDE` / `CONNECT_CHATGPT` = `off` | `admin` | `all` (Standard `admin`)
- Es gilt jeweils der engere Wert. Der Server prüft ihn in jeder Route, beim
  Verbinden des Rechners und beim Durchreichen jeder Nachricht. Der Rechner kennt
  die erlaubten Anbieter aus `welcome` und startet keinen anderen.

## Die drei Teile

1. **`connect/`**: das Programm auf dem Rechner. Node ab 22, reines ESM, keine
   Laufzeit-Abhängigkeiten. Es ist die eigentliche App: speichert Chats, treibt die
   Anbieterprogramme und liefert der Oberfläche fertige Live-Frames und Turns.
2. **Server**: `app/services/connect_*.py`, `app/api/routers/connect.py`. Konto,
   Rechner, Kopplung, Schalter und die durchreichende Leitung.
   `app/api/routers/agent.py` bleibt unberührt.
3. **Oberfläche**: `static/js/connect.js`, `static/css/connect.css`, Platz in
   der Modellauswahl, Chats in der Seitenleiste, Einrichtung, Einstellungen,
   Hilfeseite `/help/connect`.

## Rechner verbinden

1. `POST /agent/connect/pairings` (angemeldet) →
   `{pairing_id, code, expires_at, commands: {mac, linux, windows}}`. Code: 10
   Zeichen ohne verwechselbare Buchstaben (`XXXXX-XXXXX`), 10 Minuten, einmal.
   Gespeichert wird nur der SHA-256.
2. Das Installationsskript lädt Node und das Programm nach `~/.consens`, prüft
   SHA-256 und startet `consens-connect pair <code>`. Ohne Code fragt das
   Programm im Terminal danach. Befehle:
   - macOS, Linux: `curl -fsSL <Basis>/static/connect/install.sh | sh -s -- <code>`
   - Windows (PowerShell): `& ([scriptblock]::Create((irm <Basis>/static/connect/install.ps1))) <code>`
3. `POST /connect/pair/inspect {code}` → `{account}` mit der **vollen** Adresse
   des Kontos. Das Programm zeigt sie ganz und fragt „Diesen Computer mit …
   verbinden?“. Ohne Bestätigung passiert nichts: sonst könnte jemand ein Opfer
   mit einem fremden Code dazu bringen, seinen Computer dem Angreifer zu öffnen,
   und eine gekürzte Adresse ließe sich nachahmen.
4. `POST /connect/pair {code, name, platform, arch, version}` →
   `{device_id, token}`. Token `cns_dev_` + `token_urlsafe(32)`, gespeichert als
   SHA-256, nur einmal gezeigt, höchstens 5 Rechner je Konto.
5. `GET /agent/connect/pairings/{pairing_id}` meldet der Seite
   `waiting | connected | expired` samt `device_id`.

Ungültiger, abgelaufener und verbrauchter Code geben dieselbe Antwort (404,
`invalid_code`). Grenze: 10 Versuche je Minute und Adresse.

Weitere Routen (angemeldet): `GET /agent/connect` → `{enabled, providers,
devices: [Device]}`; `DELETE /agent/connect/devices/{id}`;
`PATCH /agent/connect/devices/{id} {name}`;
`POST /agent/connect/devices/{id}/providers/chatgpt/login` und `/logout`
(für `claude` 404).

`GET /connect/profile` (Geräte-Token) → `{language, timezone, memory}`: dieselben
Fakten wie der lesende MCP-Zugang, `memory` nur bei eingeschaltetem Gedächtnis.
Der Rechner holt sie zu Beginn einer Nachricht und wartet höchstens 1 s darauf.

`Device` = `{id, name, platform, version, online, last_seen_at, update_required,
providers: {claude: Provider, chatgpt: Provider}}`

`Provider` = `{state, detail, account, plan, models, usage}`
- `state`: `absent` (Programm fehlt) | `installing` | `signed_out` |
  `signing_in` | `ready` | `limited` | `error`
- `detail`: Code aus der Liste unten oder leer, nie Freitext des Anbieters
- `account`: gekürzt (`m…k@g…l.com`), schon auf dem Rechner gekürzt
- `plan`: kurzes Wort (`max`, `plus`) oder leer
- `models`: `[{id, label, efforts: [..], default}]`, höchstens 30
- `usage`: `[{window: "five_hour"|"seven_day", used: 0..1, resets_at}]`

## Die Leitung: `GET /connect/ws`

WebSocket, den immer der Rechner öffnet. `Authorization: Bearer <token>`,
Anfragen mit `Origin` werden abgelehnt. Textnachrichten, je ein JSON-Objekt mit
`t`, höchstens 1 MiB. Vor jedem Schließen kommt `bye` mit Grund, weil die Proxys
vor dem Server den Close-Code verschlucken. Eine neue Verbindung desselben
Rechners ersetzt die alte.

Rechner → Server
- `hello {protocol: 2, version, name, platform, providers}`
- `providers {providers}` bei jeder Änderung
- `res {id, status, type}`: Kopf der Antwort, `type` aus einer kurzen Liste
- `chunk {id, data, b64?}`: Teil des Körpers, höchstens 64 KiB
- `end {id, error?}`
- `pull {id, bytes}`: so viel vom Anfragekörper darf noch kommen
- `pong {n}`

Server → Rechner
- `welcome {protocol, heartbeat: 20, version, minimum_version, providers: [erlaubte]}`
- `req {id, method, path, query, type, length}`, dann `chunk`/`end` für den Körper
- `pull {id, bytes}`: so viel von der Antwort darf noch kommen. Ohne Freigabe
  wartet der Rechner, damit ein langsames Handy den Server nicht füllt
- `cancel {id}`: Der Browser ist weg. Beendet nur diese Anfrage, nie den Lauf
- `login {provider: "chatgpt"}` / `logout {provider: "chatgpt"}` / `refresh`
- `ping {n}`; kommt 45 s nichts, gilt die Leitung für beide als tot
- `bye {reason}`: `replaced | revoked | disabled | update_required | shutdown | protocol`

**Durchreichen.** `ANY /connect/d/{device_id}/{path}` (angemeldet, nur der
Besitzer). Beide Seiten haben dieselbe Positivliste aus Methode und Pfad, alles
andere ist 404. Kopfzeilen des Browsers, vor allem `Authorization`, gehen nie
weiter; aus der Antwort kommen nur Status und Typ, dazu setzt der Server
`no-store`, `nosniff` und für Dateien `Content-Disposition: attachment`. JSON
höchstens 1 MiB, Dateien wie bei Anhängen, 16 offene Anfragen je Rechner. Logs:
Rechner, Pfadmuster ohne IDs, Status, Dauer. Rechner nicht verbunden: 503
`device_offline`, sofort.

**Abbrüche.** Der Rechner arbeitet ohne Leitung weiter. Er verbindet nach 0,5 s
neu, dann mit wachsendem Abstand bis 15 s und Zufallsanteil, nach dem Aufwachen
sofort. Reißt die Leitung, enden offene Anfragen mit `device_offline`, und die
Oberfläche holt die Antwort über `/live?after=` lückenlos nach. Ein Neustart des
Servers kostet also keine Arbeit. `revoked` und `disabled` beenden laufende Läufe
und verbinden nicht neu; die Chats bleiben auf dem Rechner.

## Schnittstelle des Programms

Pfade, Feldnamen, Frames und Turn-Formen sind die der vorhandenen Agent-Routen
(`app/api/routers/agent.py`, `chat_history.py`, `bookmarks.py`), damit dieselbe
Oberfläche sie zeichnet. Ein Chat hat genau einen Listeneintrag; `{chat}` und
`{bookmark}` sind dieselbe Kennung (32 Hex-Zeichen, vom Rechner gewürfelt).

- `GET /bookmarks?cursor&limit`: Liste, neueste zuerst, je Eintrag `provider`
- `GET /bookmarks/{chat}/conversation?cursor&limit`: Turns samt `running`
- `PATCH /bookmarks/{chat}/title`, `PATCH /bookmarks/{chat}/pin`
- `POST /chats {title, temporary}`, `DELETE /chats/{chat}` (mit Rückfrage der
  Oberfläche; löscht Verlauf und Sitzungen, den Arbeitsordner nur, wenn er leer
  ist, sonst bleibt er liegen und die Antwort sagt es: `folder_kept`)
- `POST /agent` → SSE mit `accepted, started, delta, activity, reset, final,
  error`; `recover_only` liefert den gespeicherten Turn
- `GET /agent/chats/{chat}/live?request_id&after`
- `POST /agent/chats/{chat}/requests/{request}/stop`, `…/notes`, `…/notes/{id}/now`
- `PUT /files/{chat}/{file}` (Name in `query`), `GET /files/{chat}/{file}`

`accepted` kommt erst, wenn die Nachricht auf der Platte liegt. Dieselbe
`client_request_id` startet nie ein zweites Mal, eine wiederholte Notiz mit
derselben `note_id` wirkt einmal, Stop wirkt mehrfach wie einmal. Stirbt das
Programm mitten in einem Lauf, endet dieser mit `interrupted` und wird nicht
wiederholt: Was er schon getan hat, ist unbekannt. Temporäre Chats stehen in
keiner Liste und werden beim Verlassen, spätestens nach 24 Stunden, gelöscht.

Fehler als `{error, code}`, Codes: `device_offline | signed_out | limit_reached |
not_eligible | model_unavailable | provider_busy | provider_error |
sandbox_unavailable | busy | cancelled | interrupted | update_required |
too_large`. `limit_reached` trägt `resets_at`, wenn der Anbieter es nennt. Texte
schreibt die Oberfläche aus dem Code, Anbietertext geht nie ungeprüft hinaus.

Die Oberfläche glaubt dem Rechner so wenig wie jeder Modellantwort: Text geht
durch denselben Markdown-Weg, Adressen nur http/https, Dateien öffnen über
dieselbe abgesicherte Vorschau.

## Was auf dem Rechner erlaubt ist

Die Grenzen setzt **das Programm auf dem Rechner**, nie eine Nachricht des
Servers. Wer ein consens-Konto übernimmt, soll nicht den Computer bekommen.

- Arbeitsordner je Chat: `~/consens/<Titel>-<Zufall>`, die Zufallskennung würfelt
  der Rechner. Der Titel wird für den Ordner bereinigt. Auch Dateinamen aus Anhängen und Ergebnissen
  bestimmen nie einen Pfad. Schreiben nur dort.
- `~/.consens` (Programm, Chats, Zugänge) hat Rechte 0700, Dateien darin 0600.
  Chats liegen je consens-Konto getrennt; ein anderes Konto sieht sie nie.
- Lesen im Heimatordner nur dort; insbesondere nie Zugänge, Schlüssel, Browser-
  und Mailprofile, `~/.consens`.
- Kein Weg, die Absperrung durch eine Nachricht zu öffnen. Fehlt sie auf dem
  System, laufen keine Befehle (`sandbox_unavailable` bzw. ohne Befehlswerkzeug).
- Eigene Einstellungen, Hooks, MCP-Server und Plugins des Nutzers in Claude Code
  und Codex werden weder geladen noch verändert.
- Ein Lauf je Chat, höchstens zwei zugleich.

Claude: `claude -p` mit `stream-json` in beide Richtungen, `--setting-sources ""`,
`--strict-mcp-config`, Sandbox mit `failIfUnavailable`. ChatGPT:
`codex app-server` über stdio mit eigenem `CODEX_HOME` unter `~/.consens`,
Anmeldung „Continue with ChatGPT“ nach dem Open-Source-Weg (dynamische
Registrierung, `agent_name_hint` = `consens`), Token nur in der Umgebung des
Kindprozesses, eigenes Berechtigungsprofil (der eingebaute Modus
`workspace-write` liest den ganzen Computer).

**Tempo.** Der Prozess für den letzten Chat bleibt nach einer Antwort 10 Minuten
wach. Gemessen am 2026-12-22 auf dem Mac des Betreibers: Claude 0,9 s bis zum
ersten Wort; Codex mit persönlicher Konfiguration 4,7 s.

**Zusammenarbeit.** Beide Anbieter arbeiten im selben Ordner. Jeder hat je Chat
seine eigene Sitzung; dazu bekommt er aus dem lokalen Verlauf nur, was seit
seiner letzten Antwort in diesem Chat geschah. So übernimmt ChatGPT, wo Claude
aufgehört hat, und umgekehrt.

## Oberfläche

- Modellauswahl für Konten mit offenem Anbieter: ein Fenster, zwei Spalten. Links
  Claude, ChatGPT und consens als Zeichen, rechts sofort die Modelle, dazu Denkstufe
  und Verbrauch. Der Kopf nennt Abo und Rechner („Läuft auf MacBook Pro“). Ein
  Klick öffnet, der zweite wählt. Hinter dem consens-Zeichen steht die bisherige
  Auswahl samt Prüfern. Konten ohne offenen Anbieter sehen die Auswahl wie bisher.
  Ist der Rechner aus, bleiben die Modelle sichtbar, grau, mit dem Grund. Nicht
  verbunden: „Claude verbinden“ bzw. „ChatGPT verbinden“ an derselben Stelle.
- `model_id` = `plan:<provider>:<model>`. **Ein Chat bleibt, wo er begonnen hat:**
  Abo-Chats auf dem Rechner, alle anderen bei consens. Wer in einem Chat zur
  anderen Seite wechselt, beginnt einen neuen; die Auswahl sagt das vorher.
- Im Browser heißt ein Abo-Chat `pc_<device_id>_<chat>`. Eine einzige Stelle in
  `connect.js` macht daraus die Adresse über `/connect/d/…`; kein anderer Code
  baut sie selbst.
- Seitenleiste: Abo-Chats stehen zwischen den anderen, nach Datum, mit dem Zeichen
  des Anbieters, der zuletzt geantwortet hat (`provider` im Listeneintrag). Keine
  eigene Gruppe. Der Browser merkt sich je Konto die letzten 50 Einträge (Kennung,
  Titel, Zeit, Anbieter), damit die Liste beim Laden nicht springt und bei
  ausgeschaltetem Rechner grau stehen bleibt. Abmelden und Trennen löschen sie.
- Claude nicht angemeldet: „Melde dich in Claude Code an“ mit dem Befehl
  `claude auth login` zum Kopieren; der Stand springt danach von selbst um.
- Teilen, Watches, Helfer, Projekte und Google-Daten gibt es für Abo-Chats nicht.
- Am Eingabefeld steht, was gleich arbeitet: Punkt, „Claude-Abo auf MacBook Pro“,
  daneben Zeichen und Modell. Ist der Rechner weg: grauer Punkt, „MacBook Pro ist
  nicht erreichbar“. Ein Klick darauf zeigt den Verbrauch und den Link zur
  Verbrauchsseite des Anbieters (Vorgabe von OpenAI).
- Limit leer: eigene Karte im Verlauf mit Uhrzeit, „Mit Claude weitermachen“
  (falls bereit, im selben Chat), „Mit einem consens-Modell fragen“ (neuer Chat,
  die Frage steht im Eingabefeld, gesendet wird nichts von selbst).
- Prüfer sind bei Abo-Nachrichten aus: Sie liefen auf Kosten des Betreibers.

## Betrieb

Aus: `CONNECT_ACCESS=off`. Logs tragen Rechner-ID, Anbieter, Lauf und Codes, nie
Inhalte, Namen oder Adressen. Kontolöschung trennt alle Rechner und löscht
Tokens und Datensätze; die Chats auf dem Rechner löscht `consens-connect
uninstall` nach Rückfrage. Datenschutzerklärung und Hilfeseite nennen, was durch
die Leitung geht (Nachricht, Verlauf, Dateien, Antwort), dass consens.io davon
nichts speichert und was auf dem Rechner liegt.
