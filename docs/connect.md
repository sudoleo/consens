# Eigene Abos in consens (`connect`)

Wer Claude oder ChatGPT schon bezahlt, schreibt in consens mit diesen Modellen
über das eigene Abo. Diese Datei ist der Vertrag zwischen den drei Teilen.
Weicht der Code ab, gilt der Code, und diese Datei wird im selben Commit
korrigiert.

## Die Grenze, die alles bestimmt

Nichts hier darf ein Konto des Nutzers bei Anthropic oder OpenAI gefährden.

- **Die Arbeit läuft auf dem Rechner des Nutzers**, in den offiziellen,
  unveränderten Programmen (`claude` von Anthropic, `codex app-server` von
  OpenAI). consens.io ist Oberfläche und Leitung und ruft mit dem Abo eines
  Nutzers nie selbst ein Modell auf. Auch nicht über einen Umweg, bei dem der
  Rechner nur das Token anhängt.
- **Zugänge verlassen den Rechner nie.** Weder Token noch Anmeldecode noch
  Anmeldeadresse laufen über consens.io, stehen in Logs oder im Protokoll
  unten. Die Anmeldung öffnet der Anbieter in seinem eigenen Fenster.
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
Seiten nicht ausdrücklich. Deshalb hat **jeder Anbieter einen eigenen Schalter**
und beide stehen auf `admin`, bis der Betreiber sie bewusst öffnet:

- `CONNECT_ACCESS` = `off` | `admin` | `all` (Standard `admin`), Hauptschalter
- `CONNECT_CLAUDE` / `CONNECT_CHATGPT` = `off` | `admin` | `all` (Standard `admin`)
- Es gilt jeweils der engere Wert. Der Server prüft ihn in jeder Route, beim
  Verbinden des Rechners und beim Start jeder Nachricht.

## Die drei Teile

1. **`connect/`**: das Programm auf dem Rechner. Node ab 22, reines ESM, keine
   Laufzeit-Abhängigkeiten.
2. **Server**: `app/services/connect_*.py`, `app/api/routers/connect.py`. Er
   hält die Leitung und übersetzt Ereignisse in die vorhandenen Live-Frames und
   den gespeicherten Turn.
3. **Oberfläche**: `static/js/connect.js`, `static/css/connect.css`, Gruppe in
   der Modellauswahl, Einrichtung, Einstellungen, Hilfeseite `/help/connect`.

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
`POST /agent/connect/devices/{id}/providers/{provider}/login` und `/logout`.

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
- `hello {protocol: 1, version, name, platform, providers, runs: [{run_id, last_seq, done}]}`
- `providers {providers}` bei jeder Änderung
- `accepted {run_id}`: Der Auftrag liegt auf der Platte. Kommt vor dem Start des
  Anbieterprogramms und erneut auf jedes doppelte `run`
- `event {run_id, seq, event}`; `seq` beginnt je Lauf bei 1, lückenlos
- `noted {run_id, note_id}`: Die Nachricht ist im laufenden Schritt angekommen
- `pong {n}`

Server → Rechner
- `welcome {protocol, heartbeat: 20, version, minimum_version}`
- `run {run_id, chat_id, folder, provider, model, effort, instructions,
  history, message, files: [{id, name, size, sha256}]}`
  Der Server wiederholt es bis `accepted`
- `ack {run_id, seq}`: bis hier gespeichert, der Rechner darf es vergessen
- `note {run_id, note_id, text}`: Nachricht des Nutzers in den laufenden Schritt,
  wiederholt bis `noted`, dieselbe `note_id` wirkt nur einmal. Kommt vorher
  `done` oder `failed`, hat die Nachricht den Lauf nicht mehr erreicht
- `stop {run_id}`: wirkt mehrfach wie einmal, wiederholt bis zum Endereignis
- `login {provider}` / `logout {provider}` / `refresh`
- `ping {n}`; kommt 45 s nichts, gilt die Leitung für beide als tot
- `bye {reason}`: `replaced | revoked | disabled | update_required | shutdown | protocol`

**Abbrüche.** Der Rechner arbeitet ohne Leitung weiter und legt jedes Ereignis in
ein Journal auf der Platte, bis `ack` kommt. Er verbindet nach 0,5 s neu, dann
mit wachsendem Abstand bis 15 s und Zufallsanteil, nach dem Aufwachen sofort.
Nach `hello` schickt der Server `ack` je bekanntem Lauf, der Rechner sendet den
Rest. `run` mit bekannter `run_id` startet nichts neu; der Rechner merkt sich
beendete Läufe mindestens 7 Tage. Stirbt das Programm mitten in einem
angenommenen Lauf, wird dieser nie ein zweites Mal ausgeführt, sondern endet mit
`interrupted`: Was er schon getan hat, ist unbekannt. Ohne Leitung hält der
Rechner einen Lauf nach 60 Minuten selbst an. Der Server wartet auf
einen getrennten Rechner 10 Minuten und zeigt das an, danach endet die Nachricht
mit `device_offline`. `revoked` und `disabled` beenden laufende Arbeit und
verbinden nicht neu.

`event.k`
- `status {state: "starting"|"working"}`
- `text {text}`: Zuwachs der Antwort
- `aside {text}`: Der bisherige Text war eine Zwischenbemerkung vor einem
  Werkzeug, die Antwort beginnt leer neu
- `reasoning {id, text}`: Zuwachs einer Zusammenfassung
- `tool {id, name, state: "running"|"succeeded"|"failed", title, detail, sources: [{url, title}]}`;
  `name`: `command | read | write | edit | search | fetch | other`
- `file {id, name, size, mime}`: Ergebnis, vorher hochgeladen
- `usage {input_tokens, output_tokens, windows}`
- `done {text, model, session}`: ganzer Text, gilt vor den Zuwächsen
- `failed {code}`

Fehlercodes: `device_offline | signed_out | limit_reached | not_eligible |
model_unavailable | provider_busy | provider_error | sandbox_unavailable |
busy | cancelled | interrupted | update_required | too_large`. `limit_reached` trägt
`resets_at`, wenn der Anbieter es nennt.

Der Server glaubt dem Rechner nichts: Typen, Längen, Anzahl, Reihenfolge und
Adressen (nur http/https) werden geprüft, Unbekanntes verworfen. Text einer
Antwort höchstens 400.000 Zeichen.

Dateien gehen über HTTPS mit demselben Token: `GET /connect/runs/{run_id}/files/{id}`,
`PUT /connect/runs/{run_id}/files/{id}` (Kopfzeile `X-File-Name`,
prozentkodiert), nur für den eigenen laufenden Lauf, Größen wie bei Anhängen.

## Was auf dem Rechner erlaubt ist

Die Grenzen setzt **das Programm auf dem Rechner**, nie eine Nachricht des
Servers. Wer ein consens-Konto übernimmt, soll nicht den Computer bekommen.

- Arbeitsordner je Chat: `~/consens/<Titel>-<Zufall>`. Der Rechner würfelt die
  Kennung je Konto und Chat selbst; `folder` ist nur ein Vorschlag für den
  lesbaren Teil und wird bereinigt. Auch Dateinamen aus Anhängen und Ergebnissen
  bestimmen nie einen Pfad. Schreiben nur dort.
- `~/.consens` hat Rechte 0700, Dateien darin 0600.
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
seine eigene Sitzung; `history` trägt nur, was seit seiner letzten Antwort in
diesem Chat geschah. So übernimmt ChatGPT, wo Claude aufgehört hat, und
umgekehrt.

## Oberfläche

- Modellauswahl: oben die Gruppe „Deine Abos“ mit den Modellen verbundener
  Rechner. Ist der Rechner aus, bleiben sie sichtbar, grau, mit dem Grund. Nicht
  verbunden: eine Zeile „Claude oder ChatGPT verbinden“.
- `model_id` = `plan:<provider>:<model>`, dazu `device_id`. Watches, Helfer und
  Chats mit Google-Daten nehmen kein Abo-Modell.
- Läuft eine Nachricht über ein Abo, steht das am Eingabefeld („Über dein
  ChatGPT-Abo“) mit Link zur Verbrauchsseite des Anbieters (Vorgabe von OpenAI).
- Limit leer: eigene Karte im Verlauf mit Uhrzeit, „Mit Claude weitermachen“
  (falls bereit), „Mit einem consens-Modell weitermachen“. Der Nutzer wählt.
- Prüfer sind bei Abo-Nachrichten aus: Sie liefen auf Kosten des Betreibers.

## Betrieb

Aus: `CONNECT_ACCESS=off`. Logs tragen Rechner-ID, Anbieter, Lauf und Codes, nie
Inhalte, Namen oder Adressen. Kontolöschung trennt alle Rechner und löscht
Tokens und Datensätze. Datenschutzerklärung und Hilfeseite nennen, was über die
Leitung geht (Nachricht, Verlauf, Dateien, Antwort) und was auf dem Rechner
bleibt.
