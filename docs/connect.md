# Eigene Abos in consens (`connect`)

Auf dem eigenen Computer gelten die Kontingente des verbundenen Kontos.
[OpenAI](https://help.openai.com/en/articles/20001542-using-your-chatgpt-plan-in-other-apps-and-sites)
öffnet unterstützte Open-Source-Werkzeuge auch für ChatGPT Free. Entscheidend für
consens ist die Freigabe zur Nutzung des Kontingents bei „Continue with ChatGPT“.
Ein Login bei Codex allein sagt darüber nichts aus. [Claude Code](https://code.claude.com/docs/en/setup)
braucht einen bezahlten Tarif mit diesem Zugang, etwa Pro.
[Gemini](#gemini) kann über ein privates Google-Konto kostenlos bis zum
[Wochenlimit](https://antigravity.google/docs/plans) genutzt werden, sobald es für
das betreffende consens-Konto freigeschaltet ist.

Diese Chats leben auf dem Computer des Nutzers; consens.io
ist Oberfläche und Leitung. Diese Datei ist der Vertrag zwischen den drei Teilen.
Weicht der Code ab, gilt der Code, und diese Datei wird im selben Commit
korrigiert.

## Die Grenze, die alles bestimmt

Nichts hier darf ein Konto des Nutzers bei Anthropic, OpenAI oder Google gefährden.

- **Die Arbeit läuft auf dem Rechner des Nutzers**, in den offiziellen,
  unveränderten Programmen (`claude` von Anthropic, `codex app-server` von
  OpenAI, `agy acp` von Google). consens.io ruft mit dem Abo eines Nutzers nie selbst ein Modell auf.
  Auch nicht über einen Umweg, bei dem der Rechner nur das Token anhängt.
- **Der Rechner führt die Chats.** Verlauf, Titel, laufende Antworten und Dateien
  liegen dort. Der Server reicht Anfragen des angemeldeten Besitzers durch,
  speichert und protokolliert ihren Inhalt nicht und stößt selbst nie eine
  Nachricht an. Lesen darf consens.io aus einem solchen Chat nur zweierlei: was die
  Oberfläche zur [Gegenprüfung](#gegenprüfung) durch consens-Modelle schickt, auf Klick
  oder nach jeder Antwort, wenn der Nutzer das als [Prüfer](#prüfer) gewählt hat, und den
  Auftrag an einen Helfer, dessen Modell er selbst
  [mit @ genannt hat](#modelle-von-consens-als-helfer). Auch das kommt in keine Datenbank und kein Log.
  Setzt der Nutzer ein Gespräch mit einem consens-Modell fort, wird aus dem Gesagten ein
  gewöhnlicher Chat bei consens ([„Ein Gespräch wechselt die Seite“](#ein-gespräch-wechselt-die-seite)).
- **Zugänge verlassen den Rechner nie.** Weder Token noch Anmeldecode noch
  Anmeldeadresse laufen über consens.io, stehen in Logs oder im Protokoll
  unten. „Continue with ChatGPT“ öffnet OpenAIs Seite auf dem Rechner. **Für Claude öffnet Connect auf ausdrücklichen Klick ein Terminalfenster** mit dem
  unveränderten `claude auth login`. Der Nutzer meldet sich bei Anthropic in Claude Code mit
  seinem eigenen Abo an. Claude Code öffnet selbst den Browser, nimmt die Antwort entgegen
  und verwahrt den Zugang. consens liest weder die Ausgabe noch die Eingaben dieser Anmeldung.
  Grundlage sind Anthropics [Nutzungsregeln](https://code.claude.com/docs/en/legal-and-compliance)
  und [Anmeldehilfe](https://code.claude.com/docs/en/authentication), gelesen am 01.01.2027.
  Für Gemini startet das Programm auf dem
  Rechner nach einem Klick Googles eigenes, unverändertes `agy login`: Es öffnet Googles Seite selbst, nimmt die
  Antwort selbst entgegen und behält den Zugang ([Gemini einrichten](#gemini-einrichten)).
- **Nichts wird umgangen:** keine fremde Client-ID, kein nachgebauter Client,
  keine privaten Endpunkte, kein zweites Konto beim selben Anbieter bei leerem Limit, kein Teilen
  eines Abos zwischen Personen, keine automatische Wiederholung nach „Limit
  erreicht“ oder „nicht berechtigt“. Nach einem leeren Limit geht ein Chat nur weiter, wenn
  der Nutzer das ausdrücklich beauftragt hat: mit einem Klick für diesen einen Chat oder im
  Voraus für einen Computer, ab Werk aus. Beides erst nach der Zeit, die der Anbieter selbst
  nennt, mit demselben Abo und in festen Grenzen
  ([Weitermachen, sobald es wieder geht](#weitermachen-sobald-es-wieder-geht)). Auf ein anderes seiner eigenen Abos geht ein Chat
  nur, wenn er das für diesen Computer eingeschaltet hat ([Abos von selbst ausgleichen](#abos-von-selbst-ausgleichen)).
- **Kein stiller Wechsel der Kasse.** Eine Nachricht an ein Abo-Modell läuft
  nie von selbst über das consens-Kontingent und umgekehrt, auch nicht beim Ausgleichen der Abos; die Seite wechselt nur, wer
  dort ein Modell wählt und dann sendet. Für die Gegenprüfung
  gilt dasselbe: Knopf und Wahl nennen, wer prüft und wessen Limit das kostet, und ist
  dieser Weg gerade zu, springt kein anderer ein. Ein consens-Modell hilft nur, wenn der
  Nutzer es in dieser Nachricht mit @ genannt hat; von selbst kann der Agent keines rufen.

Quellen (gelesen am 2026-12-25):
[Claude Code, Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance),
[Agent SDK, Overview](https://code.claude.com/docs/en/agent-sdk/overview),
[Use the Claude Agent SDK with your Claude plan](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan)
(`claude -p` und Programme Dritter zählen zu den Limits des Abos),
[Claude Code, Errors](https://code.claude.com/docs/en/errors)
(Claude Code bietet das Weitermachen nach dem Auffüllen selbst an, einmal per Klick und in
der Desktop-App als Einstellung im Voraus),
[ChatGPT plan usage for open-source apps](https://developers.openai.com/siwc/token-sharing-open-source),
[Preview limitations](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations),
[UI/UX guidelines](https://developers.openai.com/siwc/ui-ux-guidelines).
Zu Gemini (gelesen am 2026-12-28): [Antigravity, Additional Terms](https://antigravity.google/terms),
[FAQ](https://antigravity.google/docs/faq), [Plans](https://antigravity.google/docs/plans),
[Getting started](https://antigravity.google/docs/cli/getting-started),
[Authentication](https://antigravity.google/docs/cli/authentication).

| | Eigener Computer | Cloud-Rechner von consens |
|---|---|---|
| ChatGPT | Open-Source-Weg | braucht OpenAIs Freigabe, deshalb nur Betreiber |
| Claude | eigenes Claude Code des Nutzers | nur Betreiber |
| Gemini | eigenes `agy` des Nutzers | nein |

Claude und ChatGPT werden zusammen für alle geöffnet. Ohne Eintrag steht jeder Schalter auf
`admin`, nur der von Gemini auf `off`. **Jeder Anbieter behält seinen eigenen Schalter** und lässt sich einzeln
schließen; die Texte der öffentlichen Seiten richten sich danach
([„Betrieb“](#betrieb)):

- `CONNECT_ACCESS` = `off` | `admin` | `testers` | `all` (Standard `admin`), Hauptschalter
- `CONNECT_CLAUDE` / `CONNECT_CHATGPT` / `CONNECT_GEMINI` = dieselben Werte (Standard `admin`,
  bei Gemini `off`: Ein Abo, das noch niemand geöffnet hat, soll die beiden anderen nicht davon abhängig
  machen, ob sich die Rolle des Kontos lesen lässt). Solange die öffentlichen Seiten nichts von Gemini sagen, zählt
  bei ihm auch `all` nur als `testers` (`most` in `connect_access.PLANS`)
- `testers` heißt: der Betreiber und die Konten, die er einzeln freigeschaltet hat.
  Das geschieht auf der Admin-Seite **Accounts** (Konto suchen, „Test group for their
  own AI plans“; `PUT /api/admin/connect-tester {identifier, tester, note}`) und steht
  als `connect_tester` in `users/{uid}`, dem Dokument, aus dem Stufe und Rolle ohnehin
  gelesen werden: kein weiterer Lesezugriff. Kein anderer Weg schreibt das Feld. Die
  Stufe (Free, Plus, Pro) spielt keine Rolle, auch Testern gehören höchstens fünf
  Rechner. Entziehen trennt offene Leitungen so schnell wie der Schalter; nur ein
  zweiter Prozess während eines Deploys braucht bis zu 60 s.
- Es gilt jeweils der engere Wert. Der Server prüft ihn in jeder Route, beim
  Verbinden des Rechners und beim Durchreichen jeder Nachricht. Der Rechner kennt
  die erlaubten Anbieter aus `welcome` und startet keinen anderen. Ein unbekannter
  Wert zählt als `off`.
- `/user_status` trägt `connect: {claude: true, chatgpt: true}`, nur mit den
  Anbietern, die für dieses Konto offen sind (sonst `{}`).
- Offene Leitungen fragen alle 5 s nach. Schließt der letzte Anbieter, kommt `bye
  disabled`; ändert sich nur die Liste, kommt `welcome` mit der neuen noch einmal.
  Geschlossen antworten die Routen der Oberfläche 403 `disabled`, bis auf zwei:
  die Liste (`enabled: false`) und das Trennen eines Rechners. Ein Code gilt dann
  als `invalid_code`.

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
   Gespeichert wird nur der SHA-256. Mit `{challenge}` (64 hex, SHA-256 eines
   Geheimnisses) gilt der Code nur zusammen mit diesem Geheimnis: `inspect` und
   `pair` verlangen es dann als `verifier`, sonst `invalid_code`. So bindet ihn die
   App an sich; die Zeile fürs Terminal tippt ein Mensch, sie bleibt ohne. Mit
   `{key: {spki, name}}` kann der Browser am neuen Rechner gleich mit
   [freigegeben](#unterschrift) werden. Im Terminal gehört dazu die
   [Zahl](#die-zahl-beim-verbinden), die die Seite neben der Zeile zeigt.
2. Die Skripte `connect/install.sh` und `connect/install.ps1` prüfen vor dem ersten Paket die Plattform,
   den Prozessor, den nötigen Platz und die Schreibrechte für Programm,
   Starter und Node. Windows braucht ab 10 Version 1809 ein 64-Bit-System
   (x64 oder ARM64), macOS mindestens 13.5. Bei emulierter Shell entscheidet
   der Prozessor des Systems. Wenn der Store gesperrt ist, funktioniert der
   PowerShell-Weg unabhängig davon, soweit ihn die IT erlaubt. Eine falsche
   Shell oder eine Richtlinie kann schon den Aufruf des Skripts verhindern.
   Die Zeile prüft vor dem Laden den Sprachmodus von PowerShell. Unter macOS
   und Linux verwendet sie curl oder wget und erklärt, wenn beide fehlen.

   Bei vorhandenem passendem Node reserviert die Platzprüfung 24 MiB für
   Connect und den Austausch der Dateien. Fehlt auf dem Mac die passende
   Kopie mit eigenem Namen, kommt deren Größe dazu. Bei einem neuen Node
   rechnet die Prüfung für Download und Entpacken mit insgesamt 448 MiB auf
   dem Mac, 320 MiB auf Linux und 192 MiB auf Windows. Vorher räumt sie nur
   Arbeitsordner mit eigener, zum Ordner passender Markierung und beendeter
   Prozessnummer auf. Alte unmarkierte Ordner bleiben liegen.

   Node kommt mit der im Skript festgelegten SHA-256-Prüfsumme nach
   `~/.consens/node/<Paketname>`. Ein vorhandenes ausführbares Node derselben
   Fassung und Architektur darf bleiben, auch im Ordner einer älteren Installation.
   Die Skripte prüfen das Connect-Paket mit dem öffentlichen Ed25519-Schlüssel
   aus `connect/release-key.mjs`, Größe, SHA-256 und einem Versionsaufruf.
   Erst danach ersetzen sie den Starter atomar. Der Dienst kann bis dahin
   und während einer laufenden Sitzung weiter seinen bisherigen Pfad benutzen.
   Ein Abbruch hinterlässt höchstens Dateien neben dem laufenden Programm.
   Die Deinstallation nimmt alle Laufzeitfassungen unter `node/` mit.

   Ohne Kopplung ersetzt das geprüfte Paket die Startdatei. Eine veraltete
   Versionsauswahl gilt dann nicht mehr. Bei einer Reparatur zählt die
   gespeicherte Prüfsumme. Eine intakte Versionsdatei kann die Startdatei
   wiederherstellen, sonst hilft das geprüfte Paket. Chats, Freigaben,
   Kopplung und Einstellungen bleiben dabei erhalten.

   Der Installer übergibt bei einer bestehenden Verbindung den Code an
   `repair <code>`. Beim selben Konto bleibt die Verbindung erhalten.
   Ist der Dienst beschäftigt, wartet die Einrichtung im selben Versuch.
   `service_steps` vereinbart mit dem Server die Meldungen `busy`, `answers` und
   `updating` sowie die Abschlussgründe `offline`, `repair_failed`, `update` und `stopped`.
   `offline` setzt einen laufenden Dienst für diese Verbindung voraus.
   Fehlt sein Start, führt `repair_failed` zur Hilfe für den automatischen Start.
   Bei zurückgenommener Aktualisierung schließt `deferred` den Wechsel ab,
   sofern `inspect` diesen Grund unterstützt. Ein erneuter Versuch mit
   derselben Fassung ist erst nach 24 Stunden möglich. Das bisherige Konto
   bleibt bis zum bestätigten und gespeicherten Wechsel verbunden.
   Nach einer erfolgreichen Reparatur nennt das Terminal für ältere offene
   Seiten das Neuladen als nächsten Schritt, falls sie eine neue Zeile verlangen.
   `stopped` nennt den Startbefehl, wenn der Dienst nicht läuft und seine
   Aktualisierung zurückgenommen ist.
   Ein Kontowechsel wartet nur auf laufende Antworten (`answers`): `status`
   nennt unter `holding`, was läuft. Offene Ansichten und laufende Projekte halten ihn nicht auf, das
   Fenster oder Terminal nennt sie vor der Zustimmung. Ein Dienst ohne dieses
   Feld muss ganz frei sein (`busy`). Solange gewartet wird, sagen Seite und
   Terminal, was zu beenden ist, auch wenn die Zeit dabei abläuft.
   Bei einem Kontowechsel wartet die Einrichtung auf die automatische
   Aktualisierung des Dienstes. Der Installer legt die geprüfte Fassung
   bei älterer stabiler Auswahl für den nächsten Start als Probe bereit, wenn
   der Dienst nicht läuft. Ein laufender Dienst verwaltet seine Aktualisierung selbst.
   Kann der Dienst nicht selbst wechseln, führt die Seite durch den Neustart
   nach Ende der Arbeit. Das bisherige Konto bleibt bis zur Zustimmung aktiv.
   Für ein anderes Konto nennt Connect beide Adressen und weist vor der
   Bestätigung darauf hin, dass der Wechsel laufende Antworten und Aufgaben
   unterbricht. Abbrechen oder Schließen lässt die bestehende Verbindung unberührt. Erst nach Zustimmung, Kopplung und gespeicherter Zugriffsstufe
   ersetzt das Programm die Verbindung. Der Installer merkt sich vor dem Wechsel
   die Prozessnummer. „Fertig“ setzt die neue Kopplung und die Bestätigung
   des Servers voraus. Meldet sich noch das alte Programm, wartet der Installer
   auf die Freigabe des Kontrollsockets. Startet der Dienst nach dem Wechsel
   nicht, übernimmt das Terminal. Erst nach der Bestätigung geht es im Browser
   weiter. Scheitert auch dieser Start, nennt das Terminal den Befehl für die
   Reparatur und endet mit einem Fehler. Ohne Code repariert `repair` nur
   den Dienst. Kennt eine ältere signierte Fassung diesen Befehl noch nicht,
   zeigt der Installer `status`. Ohne Verbindung startet `pair <code>`.

   macOS führt ein Programm ohne App in „Datenschutz & Sicherheit“ unter seinem Dateinamen. Deshalb
   legt das Skript dort eine Kopie von Node als `bin/consens` neben Node an (auf APFS ohne eigenen Platz, mit
   der Unterschrift von Node), und der Dienst startet sie (`connect/listed.mjs`). Eine ältere Installation
   läuft weiter als „node“, bis jemand das Skript neu ausführt oder die KI den [Computer bedienen](#den-computer-bedienen)
   soll: Mit dem Namen gelten die Freigaben nicht mehr, und danach soll macOS nur fragen, wenn jemand davor sitzt. Den geltenden Namen erfährt das Modell mit
   „Ganzer Computer“ und Full Auto, damit es den richtigen Schalter nennt. Windows kennt solche Schalter für
   Programme nicht.
3. `POST /connect/pair/inspect {code, verifier?, guided: true, steps?}` liefert
   `{account, key?, pairing_id, order}`. Vor der Entscheidung zeigt das Programm
   die **volle** Adresse des consens-Kontos. Wer das falsche Konto sieht, bricht ab,
   meldet sich auf consens.io mit dem richtigen Konto an und beginnt erneut.
   Bei Ablehnung löscht `POST /connect/pair/decline {code, verifier?, pairing_id}`
   genau diesen offenen Code. Eine bestehende Verbindung und die Chats bleiben.
   Bei `steps: true` in Anfrage und Antwort liefert der Server auch die Restzeit in
   Sekunden (`seconds`) und `account_key` zum Anzeigen der früher erlaubten Ordner. Dann zeigt der Computer alle Fragen **vor** Schritt 4.
   `POST /connect/pair/step {code, verifier?, pairing_id, step}` gibt der Seite
   nur einen Hinweis. `window` steht für Konto und ggf. Zahl, `terminal` für die
   Kontofrage im Terminal, `number` für den Vergleich dort. Bei `access_window`,
   `access_terminal`, `all_window` und `all_terminal` nennt die Seite den Ort für
   Zugriff oder Vollzugriff. Kein Schritt erteilt Rechte oder verlängert den Code.
   Die Meldung braucht denselben Code und ggf. Nachweis wie beim Einlösen.
4. `POST /connect/pair {code, verifier?, name, platform, arch, version, guided: true, awaiting?}`
   liefert `{device_id, token, account_key, pending: true}`. Unter `account_key`
   liegen die Chats eines Kontos auch nach einer Änderung der Adresse.
   Token `cns_dev_` + `token_urlsafe(32)`, gespeichert als SHA-256, nur einmal gezeigt.
   Höchstens fünf Rechner je Konto, auch während der Auswahl.
5. `GET /agent/connect/pairings/{pairing_id}` meldet der Seite
   `waiting | connected | expired` samt `device_id` bei `connected`. `waiting` kann
   `step` mitgeben, `expired` den Grund aus `decline` (`cancelled`, `mismatch`, `timeout`,
   aus der App auch `window`, `network` oder ein Fehlercode der Kopplung wie
   `disk_full`). Beim selben Konto steht `checking` für die Prüfung des Dienstes.
   `unavailable` bietet einen neuen Versuch an. Erst nach der Online-Meldung des
   zugehörigen Geräts beendet `kept` den
   Code ohne weitere Freigabe und führt zur Rechnerwahl. Alte Seiten können
   beides ignorieren. Bei einem älteren Programm
   ohne `steps` meldet die Prüfung ohne App-Nachweis `terminal`.
   Ohne Unterstützung für `steps` schickt das Terminal bei Schritt 4
   `awaiting: "access"` mit. Solange die Frage offen ist,
   steht dieses Feld am Rechner in `GET /agent/connect`. Das Programm erneuert
   die vorläufige Anmeldung alle 20 s über `POST /connect/device/pairing` mit
   Geräte-Token und `{awaiting: "access"}`. Nach 75 s ohne Nachricht verfällt sie.
   Das App-Fenster fragt bereits vor Schritt 4 nach der Stufe.
6. Erst `POST /connect/device/pairing` mit `{}` schaltet den Geräte-Token für
   die Leitung frei, entfernt `awaiting` und veranlasst die Mail. Eine späte
   Erneuerung hat dann keine Wirkung mehr. Bei Abbruch gibt das Programm den
   vorläufigen Token über `DELETE /connect/device` zurück. Bei einem Absturz
   räumen Geräteliste, Kopplungsstatus, nächste Kopplung oder stündliche Wartung auf.
   Ältere Programme ohne `guided` und `awaiting` schließen die Kopplung in Schritt 4 ab.

`order` legt die Reihenfolge der Codes fest. Beim Einlösen verfallen ältere offene
Codes des Kontos. Der Rechner merkt sich den Versuch in `pairing.json` und prüft
vor dem Wechsel auch die bisherige Verbindung. Ein neuer Versuch räumt eine
unterbrochene Anmeldung weg. Der Stopp für einen alten Dienst nennt dessen Geräte-ID.
Läuft die App, fragt ihr Fenster nach der Stufe. Das Terminal wartet auf diese Entscheidung.

### Die Zahl beim Verbinden

Wer eine Zeile fürs Terminal ausführt, soll damit nicht den Browser eines anderen
freigeben. Hat die Seite beim Holen des Codes `key` mitgeschickt, zeigt sie deshalb neben
der Zeile acht Ziffern (`1234 5678`), und der Computer berechnet sie unabhängig davon:

```
key  = Kennung des Browsers wie bei „Unterschrift“ (32 Hex-Zeichen)
hash = SHA-256(JSON.stringify(["consens-pair-1", code, key]))      // code als "XXXXX-XXXXX"
zahl = (die ersten 6 Bytes von hash als Zahl, höchstwertiges zuerst) % 100000000, mit Nullen auf 8 Stellen
```

Probe: Code `K7QXM-3PRTA`, `key` `00112233445566778899aabbccddeeff` → `9470 9092`.

- Den Code würfelt der Server erst, nachdem er den Schlüssel hat. Deshalb kann kein
  Außenstehender einen Schlüssel passend zu einer Zahl suchen, und acht Ziffern genügen.
- Die Seite rechnet selbst und zeigt dazu den Satz: „Am Computer steht dieselbe Zahl.
  Gib diesen Browser dort nur frei, wenn sie übereinstimmt.“ Ohne `key` (kein WebCrypto) zeigt
  sie keine.
- Das Fenster „consens“ zeigt Adresse, Browser und Zahl gemeinsam. Erst
  „Zahl stimmt – Konto verbinden“ (beim Wechsel „Zahl stimmt – Konto wechseln“)
  führt zur Zugriffswahl. Bei einer Abweichung abbrechen und eine neue Zeile holen.
- Im Rückfall fragt das Terminal zweimal: erst nach dem Konto, dann nach dem Browser mit Name und
  Zahl. Nur ein ausdrückliches Ja setzt die Kopplung fort. Nein, Enter oder eine
  ungültige Antwort brechen ab. Der Browser erhält keine Freigabe. Mit einer neuen
  Zeile auf consens.io lässt sich der Vergleich wiederholen.
- Bei der [Übergabe an die App](#einrichten-ohne-terminal-mac-und-windows) stehen die Zahl und
  die Auswahl im selben Fenster. Der Knopf bestätigt beides gemeinsam.

Mit `guided` unterscheidet der Server `expired_code`, `used_code` und `replaced_code`
(404), solange er den Grund noch kennt. Sonst und für ältere Programme gilt
`invalid_code`. Bei allen vier hilft eine neue Zeile. Für `inspect`, `decline` und
`pair` zusammen gelten zehn Versuche je Minute und Adresse. Der sechste Rechner
bekommt 409 `too_many_computers`. Dann erst einen alten Rechner in den Einstellungen entfernen.

`DELETE /connect/device` (Geräte-Token) → 204: Der Computer trennt sich selbst.
Eintrag und Token sind sofort weg, eine offene Leitung endet mit `bye revoked`. Auch
eine Wiederholung ist erlaubt: Ein schon entferntes Token bekommt 401 `revoked`, genau
wie ein unbekanntes oder ungültiges, und mehr erfährt niemand. Der Weg geht auch bei
geschlossenem Schalter, höchstens 20-mal je Minute und Adresse. 503 heißt: nicht
getrennt, später noch einmal. Das Programm meldet so auch seine alte Kopplung ab, wenn es
neu gekoppelt wird: Sonst bliebe derselbe Rechner als zweiter, unerreichbarer in der Liste.

Weitere Routen (angemeldet): `GET /agent/connect` → `{enabled, providers,
devices: [Device], apps: {mac?, mac_intel?, windows?}, mail, help?: true}`; `DELETE /agent/connect/devices/{id}`;
`PATCH /agent/connect/devices/{id} {name}`;
`POST /agent/connect/devices/{id}/providers/chatgpt/login` und `/logout`
(für `claude` 404). `GET /agent/connect` schickt verbundenen Rechnern `refresh`,
höchstens alle 10 s: Wer hinsieht, sieht eine eben im Terminal gemachte Anmeldung.
`help` steht da, wenn ein Abo für dieses Konto offen ist: Dieselben Konten dürfen die
Anleitung `/help/connect` lesen, auch bevor sie öffentlich ist.
`apps` nennt die Downloadadresse des Programms je System, aus `CONNECT_APP_MAC_URL`,
`CONNECT_APP_MAC_INTEL_URL` und `CONNECT_APP_WINDOWS_URL`, nur `https`
(`connect_access.app_downloads()`, in Vorlagen ebenso). Fehlt eine Adresse, wird die App
dort nicht angeboten: Fenster und Anleitung führen auf diesem System über die Zeile für
das Terminal. Die Adresse für Intel zählt nur zusammen mit der für den Mac.

`POST /agent/connect/setup-mail` schickt den Weg vom Handy zum Computer: eine Mail
mit `<Basis>/app?lang=de#connect` bzw. `?lang=en#connect`. Sie geht nur an die Adresse des angemeldeten Kontos, die
Anfrage nennt keine, und der Link enthält kein Geheimnis. Grenze: 3 in zehn Minuten,
10 am Tag. 409 ohne Adresse, 502 wenn der Versand scheitert, 503 ohne Mailversand;
`mail` in `GET /agent/connect` sagt der Seite vorher, ob es ihn gibt.

`GET /connect/profile` (Geräte-Token) → `{language, memory}`: dieselben Fakten wie
der lesende MCP-Zugang, `memory` ist leer, wenn das Gedächtnis aus ist. Die
Zeitzone weiß der Rechner selbst, consens speichert keine.
Der Rechner holt sie zu Beginn einer Nachricht und wartet höchstens 1 s darauf. Ein Rechner mit
`consens_memory` bekommt dazu `memory_version: [Stand der Einträge, Stand der Schalter und der
Notiz]` und, solange der Agent das Gedächtnis ändern darf, `memory` mit den Kennungen der Einträge
und `memory_update: {prompt, description, schema}` ([Gedächtnis](#gedächtnis)). Ist es gerade nicht
lesbar, 503: Er arbeitet mit dem weiter, was er weiß.

`Device` = `{id, name, platform, version, online, last_seen_at, update_required, access, awaiting?: "access", sign_in_check?, instance?,
providers: {claude: Provider, chatgpt: Provider, gemini: Provider}}`

`Provider` = `{state, detail, account, subscription?, sign_in?, plan, models, usage, usage_at, path?, target?, resets_at?, download_mb?, busy?, pending?, attempt?, models_stale?, host?}`
- `state`: `absent` (Programm fehlt) | `installing` | `signed_out` |
  `signing_in` | `ready` | `limited` | `error`
- `detail` enthält nur bekannte Kennungen. Für die Einrichtung gibt es zusätzlich
  `browser_failed`, `login_expired`, `network_unreachable`, `models_empty` (keine verwendbaren Modelle)
  und `models_unavailable` (keine lesbare Liste). Bei Claude kommen `claude_missing`, `claude_broken`, `claude_free`,
  `claude_api`, `update_manual` und `update_failed` dazu, bei ChatGPT `plan_permission`, bei Gemini
  im Zustand `signed_out` auch `account_unnamed` und die Bestätigungscodes unter [Gemini einrichten](#gemini-einrichten).
- `host` unterscheidet den Dienst im Terminal von der Desktop-App (`terminal` oder `desktop`).
  Bei ChatGPT bezeichnet `pending` nur den offenen Versuch (32 kleine Hex-Zeichen, nur auf der
  offenen Leitung, unabhängig von OpenAIs Anmeldung). Bei einem Wechsel bleiben Zustand, gekürzte
  Adresse, Modelle, Freigaben und Verbrauch des aktiven Kontos gültig. Bei der ersten Anmeldung
  steht die Kennung neben `installing` oder `signing_in`. `downloading: true` markiert den Codex-Download auch beim Wechsel.
  ChatGPT meldet mit `busy: true`, dass der Kontowechsel warten muss. Der letzte erfolglose Versuch
  steht bis zum nächsten Versuch in `attempt: {result, detail, at, id?}`. `result` ist `canceled`, `failed`
  oder `rejected`, `at` die Unix-Zeit in Millisekunden. `state` gilt weiter für das aktive Konto.
- Nur bei Claude und Gemini nennt `path` das tatsächlich gefundene Programm. Der Server verwirft relative
  Pfade, Steuerzeichen und Werte über 1024 Zeichen. Der Pfad bleibt auf der offenen Leitung des eigenen
  Kontos und fehlt in Firestore und im Protokoll. Die Oberfläche muss ihn für die jeweilige Shell als
  einzelnes Argument schützen, auch bei Leerzeichen, Umlauten und Apostrophen.
  Bei einem möglichen Claude-Update steht zusätzlich `target` auf der offenen
  Leitung. Diese zufällige Kennung aus 32 kleinen Hex-Zeichen gilt höchstens
  15 Minuten für das gefundene Programm, seine Version und seinen Paketmanager.
- Bei `limited` gibt `resets_at` den bekannten Zeitpunkt in Unix-Millisekunden an. Auch ein später
  gemeldetes volles Fenster zählt. Die halbe Stunde, die das Programm bei unbekannter Zeit intern
  wartet, wird nie als Zeitpunkt ausgegeben. Ein bereits abgelaufenes Fenster
  hebt eine neue Ablehnung ohne Rücksetzzeit nicht auf. Die Zeit in `usage[].resets_at` bleibt eine ISO-Zeit.
- Bei ChatGPT heißt `installing`, dass das Zusatzprogramm noch fehlt. `download_mb` ist dessen ungefähre
  Downloadgröße. Vor dem Auspacken prüft das Programm die fest hinterlegte Prüfsumme. Ein abgerissener
  Download räumt seinen Arbeitsordner weg und die nächste Anmeldung kann ihn erneut starten.
- `account` kürzt der Rechner auf ein oder drei Zeichen vor dem Auslassungszeichen und höchstens
  einen letzten Buchstaben. Der Server prüft auch den gekürzten Host, etwa bei `max…k@g…l.com`.
- `subscription` ist bei bekannter Identität eine Kennung mit 24 kleinen Hex-Zeichen.
  Connect kürzt dafür den HMAC-SHA-256 über Anbieter und lokalen Kontoschlüssel mit
  `account_key` als Schlüssel. Sie gilt nur innerhalb eines consens-Kontos. Ohne
  E-Mail kann ChatGPT ebenfalls eine Kennung bilden. Die lokale Identität gehört zum bestätigten
  Benutzer und Workspace. Fehlt die eindeutige Zuordnung, gilt sie für genau eine Registrierung.
  Eine Altanmeldung ohne Workspace behält beim Update ihre lokalen Freigaben.
  Ohne `subscription` zeigt die Verbrauchsansicht die Rechner einzeln an.
- `sign_in` kennzeichnet bei ChatGPT die bestätigte Anmeldung innerhalb eines consens-Kontos.
  Der Rechner bildet die 24 kleinen Hex-Zeichen mit demselben Verfahren über
  `chatgpt.login:` und die lokale Registrierungskennung. Eine neue Anmeldung
  ändert `sign_in` auch bei gleichem Workspace. Eine Token-Erneuerung oder ein
  Neustart lässt die Kennung unverändert. Bei `sign_in_check: 1` bleibt sie für die
  Offline-Warteschlange beim letzten Gerätestand gespeichert. Gespeichert wird höchstens einmal je Minute.
  Am Verbindungsende kommt ein Schreibvorgang dazu, wenn ein Konto (`sign_in` oder `subscription`) neu ist.
  So bleibt es auch nach kurzem Aufwachen bekannt. Die zufällige Prozesskennung
  `instance` und die Versuchskennung bleiben auf der offenen Leitung.
  Der Tab vergleicht sie nach einem Wechsel mit seinem gespeicherten Stand.
  Die Bestätigung des bisherigen Kontos gilt nur für den angezeigten Versuch.
  Die Seite hält die Kennung beim Senden fest, auch vor Freigaben, Uploads und für wartende
  Nachrichten. Maßgeblich ist das Ziel der Nachricht, auch wenn der Chat gerade noch woanders antwortet.
  Sie steht im Auftrag vor dessen Signatur. Ein Programm mit `sign_in_check: 1` vergleicht
  beim Eingang und unmittelbar vor dem Start mit der aktiven Registrierung, für alle anderen vergleicht
  der Server vor der Weitergabe.
  Auch Fortsetzen, Wiederholen, parallele Antworten, Automatik, Nebenchat und Gegenprüfungen zählen,
  ebenso das Einschalten der automatischen Reparatur von Checks (`git/checks`).
  Bei Antwortauswahl und Kürzen erfasst `connect.fetch` die Anmeldung vor der Browserautorisierung.
  Eine reine Pause und reine Projektanweisungen enthalten kein zusätzliches Kontofeld.
  `connect.signIn` nennt beide Konten in einem Wort, `<sign_in von ChatGPT>.<subscription von Claude>`.
  Was die Seite nicht kennt, bleibt darin leer. Vor dem Vergleich fragt das Programm nach, sobald die
  Anmeldedateien sich geändert haben. Ein Wechsel im Terminal zählt damit auch, bevor ihn jemand bemerkt hat.
  `chatgpt_account_changed` und `claude_account_changed` (409) bedeuten ein anderes Konto,
  `chatgpt_account_new` und `claude_account_new` eines, das erst nach dem Klick bestätigt wurde.
  Ist ein Konto gerade abgemeldet oder abgelehnt, ist das kein Wechsel: Wer dieses Abo fragt, bekommt dessen
  eigenen Grund. Alle erlaubten Abos zählen, auch wenn nur ein Helfer sie später nutzen könnte.
  Gibt es für beide denselben Grund, nennt die Meldung das Abo, das gefragt ist.
  Der Entwurf bleibt erhalten. Erneut senden ist eine neue Wahl. `recover_only` liest nur.
  Helfer übernehmen den Stand ihres Auftrags. Beim Anlegen und Fortsetzen einer geplanten
  Aufgabe werden auch die Identitäten der für Helfer verfügbaren Anbieter lokal festgehalten.
  Fehlt eine passende Bestätigung, auch bei älteren Aufgaben, entfällt nur dieser Helfer.
  Der Lauf und die Aufgabe tragen dann `helper` mit dem Anbieter. Beim ersten Mal geht die Meldung `helper`
  hinaus, auch wenn der Lauf „nichts Neues“ sagt. Unter „Geplant“ nennt die Aufgabe danach Konto und Grund.
  „Konto bestätigen“ (`PATCH {confirm: true}`) gilt ab dem nächsten Lauf. Eine einmalige Aufgabe läuft nach
  „Bestätigen und erneut ausführen“ gleich noch einmal. Ist nichts mehr zu bestätigen, etwa aus einem zweiten Tab,
  antwortet das Programm `409 task_changed`, und es beginnt kein weiterer Lauf. Das eigene Konto der Aufgabe ändert dieser Klick nicht.
  Pausieren und fortsetzen oder ein neuer Termin bestätigen es ebenso, eine Textänderung nicht. Beim Fortsetzen nach einem Limit gilt für Helfer die Zuordnung beim Klick,
  bei automatischer Fortsetzung die der ursprünglichen Nachricht. Bei gespeicherten Aufgaben und automatischen
  Fortsetzungen gilt die Zustimmung zum bestätigten Workspace. Damit bleibt eine Erneuerung
  derselben Anmeldung möglich. Verbrauch und Sperrfrist werden lokal je Identität aufbewahrt.
  Ohne eindeutige Workspace-Zuordnung bleibt eine neue Registrierung getrennt.
  1.17.17, 1.17.19 und 1.17.20 (`installs: 2`) kennen keine Registrierungskennung. Für sie setzt der Server
  die `subscription` als `sign_in` ein. Nach einer Anmeldung, die er auf der offenen Verbindung sieht, ist es
  bis zu deren Ende eine zufällige Kennung. Nur nach ausdrücklich gemeldetem Abbruch beim selben bestätigten
  Abo bleibt die bisherige.
  **Offline-Eingabe:** Eine Nachricht an einen schlafenden Rechner wartet mit den Konten, die er zuletzt
  gemeldet hat. Ohne gespeichertes `sign_in` nimmt `connect.signIn` für ChatGPT die `subscription`. Nach dem
  Aufwachen geht sie beim selben Konto genau einmal hinaus, auch wenn das Programm inzwischen aktualisiert
  wurde: `unlike` erkennt die `subscription` wieder. Ist ein anderes Konto angemeldet, bleibt sie mit dem Grund
  liegen. Zwei Workspaces derselben E-Mail unterscheiden diese Programme über eine Neuverbindung hinweg nicht.
  Eine alte Seite ohne Kennung muss vor dem Senden neu geladen werden.
  Sie kennt dafür keinen Fehlercode, deshalb bekommt ihre Nachricht den Hinweis als Text einer
  sofort beendeten Antwort (`connect_relay.outdated`); alles andere erhält `409 page_outdated`.
- `plan`: kurzes Wort (`max`, `plus`) oder leer
- `models`: `[{id, label, efforts: [..], default}]`, höchstens 30
  - Bei Claude bleibt `id` die Wahl aus `initialize.models[].value` (etwa `opus` oder
    `sonnet[1m]`). Das [Agent SDK](https://code.claude.com/docs/en/agent-sdk/typescript)
    nennt die zugehörige Kennung in `resolvedModel`. So liefert Claude Code 2.1.358 mit
    leerem Profil bereits `claude-opus-5-6`, während `displayName` nur „Opus“ sagt.
    Connect bildet daraus `Claude Opus 5.6`. Ein Datum entfällt, die Variante 1M bleibt.
    Ohne aufgelöste Kennung zählen eine explizite Modell-ID, ein versionierter Name
    oder die genaue Modellbezeichnung zu Beginn der Beschreibung derselben Familie.
    Fehlt die Version, steht das beim Namen. Connect prüft die Liste einmal nach
    zehn Sekunden erneut, ohne ein Modell zu fragen. Eine geänderte Liste erreicht
    offene Seiten über die gewöhnliche Statusmeldung.
  - Die Auswahl kann mit der Zeit auf eine [andere Version](https://code.claude.com/docs/en/model-config)
    zeigen. Bei der Übernahme eines Laufs oder einer Aufgabe muss die Version passen.
    Die Kennung zählt erst mit dem Text der Antwort. Ein Werkzeugaufruf oder
    ein angekündigtes Umleitungsziel reicht dafür nicht. Bei einer bestätigten
    Umleitung zeigt der Kopf das ursprüngliche und das antwortende Modell.
    Die Auswahl im Menü bleibt bestehen. Jede Spalte, Helferrunde, Gegenprüfung
    und eingelesene Antwort braucht ihren eigenen Nachweis. Die Kennung muss
    für alle erhaltenen Textteile übereinstimmen, auch nach einer Kürzung.
    Sonst bleibt der Familienname, bei verschiedenen Familien nur „Claude“.
    Das gilt auch für alte Übergaben mit eindeutigem Claude-Namen ohne
    Modellkennung. Der Antworttext bleibt erhalten. Bei einem Widerspruch
    zum Namen hat `answered_model` Vorrang.
  - Bei der Übernahme bleibt die Quellkennung in `taken_model` erhalten. Ein Alias wie
    `opus` läuft mit der aktuellen Version weiter. Auch ältere Aufgaben behalten
    ihre gespeicherte Wahl. Ist die Version festgelegt, sendet Connect diese Kennung
    unverändert an Claude Code. Vor dem Versand prüft es das Angebot. Eine veraltete
    Liste belegt keine Verfügbarkeit. Sendet ein alter Tab nur die Zuordnung zum
    Menü, muss die gespeicherte Wahl die feste Originalversion ergeben.
    Fehlt die Kennung, hat sich die Quelle geändert oder ist die Zuordnung
    unklar, scheitert die Übernahme mit `task_changed`. Die Seite neu laden
    und die Aufgabe erneut öffnen.
    Bei `model_unavailable` fällt dieser Lauf aus, auch bei Ablehnung durch das
    Programm. Der nächste Termin bleibt bestehen. Bei einem einmaligen Termin
    bleibt der Ausfall unter „Geplant“ sichtbar. Eine Abmeldung meldet Connect
    separat als `signed_out`. Für jeden dieser Gründe versucht Connect beim
    ersten Ausfall eine Nachricht zu übergeben. Nach erfolgreicher Übergabe
    entfällt die Wiederholung bis zum nächsten erfolgreichen Lauf. Scheitert
    die Übergabe, kann der nächste Ausfall auch nach einem Neustart eine
    Nachricht auslösen. Limitfehler werden weiterhin einzeln gemeldet.
    Unter „Geplant“ zeigt jeder belegte Lauf sein tatsächliches Modell. Bei einer
    Änderung gegenüber dem vorherigen Ergebnis oder Abweichung vom festen Modell
    erscheint ein Hinweis. Ohne Unterstützung für feste Versionen weist die
    Seite für deren Übernahme auf das nötige Update hin.
  - Claude Code muss bei Status und Modellliste dasselbe Konto und dieselbe
    Abo-Art nennen, soweit beide vorliegen. Connect
    vergleicht den lokalen Anmeldestand über beide Abrufe hinweg. Fehlt dieser
    Vergleichswert, prüft es den Kontostatus nach der Liste erneut. Bei einem
    Widerspruch verwirft es beide Angaben.
- Nach dem Anmelden liest das Programm Zustand und Modelle zusammen neu. Solange es darauf wartet, bleibt
  `signing_in` sichtbar. Eine verspätete Antwort von davor zählt nicht. Auch bei `ready` kann die Liste leer
  sein. `claude_models_unconfirmed` bedeutet, dass Claude Code die Anmeldung bestätigt hat,
  die Modelle aber noch nicht feststehen. Das ist vorübergehend und sagt nichts über ein Modell:
  Nachrichten lehnt das Programm mit diesem Code ab, geplante Aufgaben und „Später fortsetzen“
  warten damit. „Modelle neu laden“ fragt Claude Code erneut und sagt, was herauskam; nach der
  zweiten erfolglosen Prüfung zeigt der Dialog die erneute Anmeldung.
  Bei einem vorübergehenden Abruffehler bleibt die letzte bestätigte Liste desselben Kontos
  mit `models_stale: true` erhalten. Bei einer leeren oder veralteten Liste prüft das Programm auf
  Nachfrage schon nach zehn Sekunden erneut.
- `usage`: `[{window: "five_hour"|"seven_day", used: 0..1, resets_at}]`
- `usage_at`: ISO-Zeit, zu der das Programm diesen Stand gehört hat, oder leer. Beides
  übersteht einen Neustart des Programms und geht mit dem Abmelden oder einem anderen
  Konto. Liegt `resets_at` in der Vergangenheit, hat das Fenster neu begonnen, und
  `used` gilt nicht mehr

## Einrichten ohne Terminal (Mac und Windows)

Der Dialog zeigt vier Schritte. Die Einrichtung und die Diagnose erklären die
Anbieterkennungen mit denselben Texten aus `connect-details.js`. Auch bei
`ready` kann der Kontowechsel gescheitert oder die Modellliste leer sein.
Nach einer abgebrochenen Zugriffsfrage bietet der Dialog eine neue Zeile an.
Wer schon einen Anbieter oder Computer gewählt hat, setzt dort fort.
Die Schritte folgen dem tatsächlichen Stand des Computers.

1. ChatGPT, Claude oder beide auswählen. Bei nur einem freigeschalteten Anbieter
   steht die Wahl schon fest. Gemini erscheint nur bei Freischaltung.
2. Der Browser erkennt das System. Wenn `connect.app` einen Download nennt, führt
   der Hauptknopf zur App, sonst zur Zeile. „Lieber im Terminal“ bleibt beim
   Download und beim Warten erreichbar. Die Hilfe erklärt Chip, Systemtyp,
   PowerShell, Spotlight, Inhalt und Entfernen der Installation. Bei gesperrter
   Zwischenablage markiert die Seite die Zeile. Ein verbrauchter oder abgelaufener
   Code lässt sich sofort durch eine neue Zeile ersetzen. Bei fünf Computern bietet
   der Dialog das Trennen eines Computers mit Rückfrage an.
3. Die App fragt am Computer nach Konto und Zugriff. Die Seite wartet auf die
   Entscheidung, erkennt vorhandene Anmeldungen und bietet die fehlenden Schritte an.
   Falls Codex fehlt, lädt der Computer bei der ChatGPT-Anmeldung rund 150 MB.
   Eine ausgelassene Browserfreigabe lässt sich nachholen. Installieren und
   Freigeben erfordern jeweils eine Entscheidung.
4. „Alles bereit“ zeigt den Computer, das Konto soweit bekannt, das Modell und
   die Verfügbarkeit. Bei „Beide Abos“ lässt sich das erste Modell auch nach der
   Anmeldung bei ChatGPT noch wechseln. „Loslegen“ setzt es für die erste Frage
   und fokussiert das Eingabefeld. Es sendet nichts.

Beim Schließen merkt sich der Tab die Auswahl für das angemeldete Konto
(`consensio.connectSetup.v1`). Er speichert dafür weder die Zeile noch den Code.
Der einmalige Downloadvermerk trägt die Abo-Auswahl zum Rückweg von der App.

**Übergabe an die App**

Die App erzeugt pro Versuch ein lokales Geheimnis (`verifier`) und bildet
`state = SHA-256(verifier)` als Hexwert. Sie lauscht auf `127.0.0.1:<port>` und öffnet
`<Basis>/app?connect=desktop&port=<port>&state=<state>&opened=<Millisekunden>`.
Die Seite entfernt die Angaben aus der Adresse. Zehn Minuten ab dem Öffnen
bleibt der Vorgang gültig. Die App prüft die Frist selbst.

„Mit der consens-App fortfahren?“ zeigt Computer und Kontoadresse. Der Fokus
liegt auf der Frage. „Konto wechseln“ führt zur Anmeldung. Nach „Konto
bestätigen“ prüft die Seite den Stand der Webseite und fordert mit `state` als
`challenge` und ihrem Browserschlüssel einen Einmalcode bei consens an.

Dann geht der Tab selbst zu
`http://127.0.0.1:<port>/pair?code=…&state=…&check=…`, und die App schickt ihn mit 303
nach `<Basis>/app?connect=done&state=<state>` zurück. Im Hintergrund ginge es nicht: Safari
verbietet einer https-Seite Anfragen an den eigenen Rechner, Chrome und Firefox fragen erst
nach. `check` ist der Prüfwert für Code, E-Mail und Vergleichszahl. Die App nimmt nur GET am
genauen Host, jede Angabe einmal und den ersten Code. Wer später kommt, kehrt mit
`reason=used` zurück, nach dem Ende mit `reason=over`. Der Code steht nur in der
Weiterleitung (`no-store`, `no-referrer`), nicht in der Seite davor oder danach. Er gilt einmal
und nur mit dem Geheimnis, das die App allein consens zeigt. Ohne `check` kommt der Aufruf von
einer Seite aus der Zeit vor einem Update: Die App bittet dann, sie zu aktualisieren.

Wie es ausgeht, erfährt die Seite vom Server (Schritt 5 oben), alle zwei Sekunden. Die App
meldet `window`, sobald sie fragt, und danach alle fünf Sekunden. So merkt sie auch, dass die Seite den
Code zurückgenommen hat, und schließt ihre Frage.

Der Tab behält Kopplungskennung, Konto, State und Zahl, nie den Code. Nach der Rückkehr und
nach dem Neuladen prüft er die Kopplung im angemeldeten Konto und zeigt dieselbe Zahl bis zur
ursprünglichen Frist. Wer weitergeht oder abbricht, bekommt einen nächsten Schritt:

| Was geschieht | Was die Seite tut |
| --- | --- |
| Die App ist beendet, der Browser zeigt seine Fehlerseite, dann Zurück | Nach 12 s ohne Meldung der App nimmt sie den Code zurück und nennt den Weg in der App |
| Dialog geschlossen, Abbruch | Nimmt den Code zurück, die App schließt ihre Frage |
| Tab geschlossen | Die App fragt weiter. Ohne Antwort endet sie nach zehn Minuten |
| Kontowechsel | Nimmt den Code mit dem bisherigen Konto zurück und weist auf den Neustart in der App hin |
| Zweiter Tab oder Browser | „Dieser Link wurde schon verwendet“, der eigene Code verfällt |
| App während des Vergleichs beendet | Unter der Zahl steht, dass man die App öffnen soll |

Die App berechnet aus dem Code und dem von consens bestätigten Browserschlüssel
dieselbe [Vergleichszahl](#die-zahl-beim-verbinden) wie der Browser. Sie prüft
den Prüfwert mit der von consens gemeldeten Kontoadresse. Das Fenster zeigt
Konto, Browser und Zahl rechts neben dem Vergleich im Browser. Nach Wahl von „Neuer Ordner“, „Deine Ordner“ oder
„Ganzer Computer“ wird „Zahl stimmt – Konto verbinden“ aktiv. Vollzugriff
erfordert eine weitere Bestätigung. „Zurück zur Auswahl“ lässt die Frage offen.
Die Antwort gehört zur Vorgangskennung, Zahl und Stufe.

Bei Erfolg geht es im wartenden Tab ohne Neuladen weiter. Er prüft die gespeicherte Kopplung im angemeldeten Konto und die Gerätekennung
in der Computerliste. Auch bei einer Anmeldung oder einem Versionswechsel
bleibt der Vorgang im Tab. Eine ältere Rückkehr mit Kopplungs-ID kann die
Statusprüfung fortsetzen. Ohne eindeutige Bestätigung führt „Verbindungen
öffnen“ direkt zur Liste. Ein Aufruf von `connect=done` aus dem Menü dient
der Anmeldung. Eine neue Einrichtung setzt die App mit Vergleichszahl voraus.

Auf dem Mac ist `apps.mac` das gemeinsame DMG. `apps.mac_intel` bleibt dafür leer.
Eine zweite Adresse dient nur noch getrennten Downloads. Der Dateiname muss `consens-<Version>-<Commit>.dmg` bleiben, wie `scripts/sign_mac.mjs` ihn
vergibt: `/app?connect=desktop-update&have=<Version>` kommt von einem Download, der älter ist als
das laufende Connect, und bietet nur eine Datei an, die nicht wieder älter ist. Sonst sagt die
Seite, dass es noch keine neuere App gibt und consens weiterläuft. Ohne Windows-Adresse
bleibt der Einstieg unter Windows die Terminalzeile. `/app?connect=desktop-update` zeigt dasselbe
Fenster für eine neue Fassung; meldet sich der Computer damit, geht es von selbst
weiter. Auch bei einem freiwilligen Update merkt sich das Fenster den Computer
und wartet, bis er online ist und keine neuere Version mehr angeboten wird.
Bei mehreren Computern desselben Systems fragt es nach. Nach einem Rückfall
meldet der Worker bereits in `hello.update` das Ergebnis `rolled_back`,
`rolledBackFrom` und `rolledBackAt` (Millisekunden). Die Seite sieht die drei
Felder über `GET /agent/connect` nur auf der offenen Leitung und für einen Tag.
Sie zeigt sofort die weiterlaufende Version und wann der nächste Versuch folgt.
Ältere Programme und Server lassen die Angabe weg. Nach zwei Minuten
zeigt es einen nächsten Schritt. Am Handy gibt es dort nur den Link zum Verschicken.
Ein Abbruch während der Codevergabe verhindert die Weiterleitung und verwirft
den ungenutzten Code.

**Die App** (`desktop/`) ist ein Symbol in der Menüleiste oder neben der Uhr und die
sichtbare Kontrolle: Punkt mit Zustand, was gerade läuft samt „Stopp“, Rückfragen einer
KI („Befehl ansehen …“), Ordner öffnen, Pause, „Zugriff …“, Trennen. Konnte das Trennen consens nicht erreichen (`listed`), sagt das Menü, dass
der Computer dort noch in der Liste steht. „Stopp“ gilt genau einem Lauf: Im selben Chat
können eine Antwort und eine Gegenprüfung zugleich laufen. Pause heißt: keine neuen Nachrichten, die Leitung ist zu, laufende
Arbeit endet. Ein zweiter Start öffnet das Menü der App, die schon läuft.

Sie besteht aus zwei Prozessen und enthält keine zweite Logik:
- Die Hülle in Rust zeichnet Symbol und Menü mit den Mitteln des Systems. Ein Fenster
  gibt es nur für eine Frage, als eigener kurzer Prozess mit dem Browserteil des
  Systems; danach ist dessen Speicher wieder frei.
- Das Programm aus `connect/` läuft in mitgeliefertem Node als `consens-connect
  desktop`. Über seine Ausgabe schreibt es bei jeder Änderung den ganzen Zustand als
  eine Zeile JSON (`connect/desktop.mjs`, `desktop/src/state.rs`), über die Eingabe
  liest es einen Befehl je Zeile: `connect`, `confirm <level> <id> [Bestätigung]`
  (im Browserweg die acht Ziffern, bei Vollzugriff mit Präfix `confirmed-2:`),
  `decline <id> [window]`, `pause`, `resume`,
  `disconnect`, `signin`, `seen`, `folder`, `web`, `download`, `adopted`,
  `person <JSON>` ([Am Computer entscheiden](#am-computer-entscheiden)),
  `stop_run <chat> <request>` (ohne `request` von älteren Hüllen: der erste Lauf des Chats),
  `power mains|battery`, `autostart on|off|unknown`. Der lokale `status` der App
  enthält `autostart` (true, false oder null) und `update.available` (Version oder leer).
  Endet die Eingabe, endet das Programm. Stürzt es ab, startet
  die Hülle es neu, mit wachsendem Abstand bis 60 s.

Die Seite im Fenster kommt aus der App, kann nichts laden und darf nur um das bitten,
was sie gerade zeigt; Klicks eines Skripts zählen nicht. Token und Code verlassen den
Computer nicht über sie.

Die App arbeitet mit denselben Chats und derselben Verbindung weiter. Auf dem Mac
prüft die Hülle vor der Übernahme eines eigenen LaunchAgent die Zuordnung zu
`CONSENS_HOME` und den tatsächlichen Status des Anmeldeobjekts. Ohne Freigabe
bleibt der alte Dienst in Betrieb, das Menü bietet einen neuen Versuch an.
Die Hülle übergibt den bestätigten Pfad als `CONSENS_ADOPT`. Bei laufender
Arbeit oder einer Fassung ohne Auskunft darüber verschiebt der Mac den Wechsel,
unter Windows ist die ausdrückliche Bestätigung einer Unterbrechung nötig. Ein zunächst freier Prozess prüft beim Stopp noch einmal, ob eine
Antwort oder ein Projekt begonnen hat. Ein belegter Socket ohne Antwort
verhindert die Übernahme. Das Programm merkt sich die Übergabe über `adopt`
in `settings.json`. Eine ältere Hülle darf ohne Kennung keinen neuen
Kopplungsversuch bestätigen oder ablehnen. Hülle und Programm zusammen aktualisieren.
Die plist bleibt bis zur ersten Meldung der gekoppelten App erhalten. Endet
der Start davor, lädt die Hülle den unveränderten Dienst wieder. Nur bei
aktivem Autostart quittiert die Hülle mit `adopted`. Für die Diagnose meldet sie
`autostart on|off|unknown` beim Start und bei Änderungen im Menü.

**Autostart** trägt die App erst nach dem Verbinden ein und beim Trennen wieder aus
oder nach der Übernahme einer solchen Installation (macOS `SMAppService`, Windows `StartupTask` des Pakets); im Menü lässt er sich
abschalten. Nach dem Hochfahren wartet sie 30 s, ihre Prozesse haben niedrigere
Priorität. Wach hält sie den Computer nur, während eine Antwort läuft.

Die Desktop-Prüfung auf GitHub hält die Kopplung und die Zugriffsauswahl
in deutscher Sprache in beiden Erscheinungsbildern fest. Der Browser der
Prüfung zeigt die Vergleichszahl mit Beispieldaten, die gebaute App daneben
berechnet sie selbst. Die Bilder liegen in `mac-pictures` und `windows-pictures`.

**Budget.** Die App muss auf einem schwachen Rechner unbemerkt bleiben. Wird eine
Grenze gerissen, wird die CI rot (`scripts/build_desktop.mjs`,
`desktop/tests/rehearse.mjs budget`):

| | Grenze | Messwerte für Mac und Windows |
|---|---|---|
| Speicher in Ruhe, beide Prozesse | Mac 50 MB, Windows 60 MB (Private Working Set) | 40 bis 42 MB (Hülle 16, der Rest Node); Windows in der CI 13 MB |
| Rechenzeit in Ruhe | 1 s je Stunde (auf den geteilten Maschinen der CI 2 s) | 0,2 bis 0,6 s, hochgerechnet aus dem mittleren von sieben Abschnitten zu 30 s: Auf den geteilten Macs der CI braucht zeitweise auch ein Node, das nur auf die Uhr sieht, ein Vielfaches. Die Grenze wächst dort in diesem Verhältnis mit, höchstens auf das Vierfache (`processorLimit`) |
| Schreiben in Ruhe | nichts | nichts |
| Download | Universal-DMG 68 MiB, sonst 50 MiB | Gemeinsam 58,2 MiB, getrennt 29,4 MiB für Apple-Chips und 32,3 MiB für Intel |
| Installiert, ohne Codex | Universal-App 230 MiB, sonst 200 MiB | Gemeinsam 217,4 MiB, getrennt 107,0 und 111,4 MiB |

Beim Start auf dem Mac gibt Node vorübergehend belegten Speicher mit `MallocSpaceEfficient=1` frühzeitig
zurück. Vorgaben aus der Umgebung bleiben erhalten. Die Hülle begrenzt ihre Einstellung auf Connect,
damit sie die Speicherverwaltung von Projekten und Anbietern nicht verändert.

Dazu kommt, solange eine Antwort läuft, das Programm des Anbieters: Claude Code
höchstens 50 MB, Codex 33 MB (kurze Antworten ohne Befehle und Werkzeuge; Codex gegen
einen nachgestellten Server).

**Verteilung.** `node scripts/build_desktop.mjs --pack` baut für das System, auf dem es
läuft. Diese Pakete dienen nur zum Testen.
- Mac: ein DMG für Apple-Chips und Intel. Beide brauchen ihre eigene Hülle und
  Laufzeit. Den Chip muss niemand kennen. Die Grenzen für das gemeinsame Paket
  lassen gegenüber der Summe der beiden Downloads und Apps etwas Platz für die
  Signaturen und das Finder-Fenster. Beim lokalen Packen in einer eigenen
  Python-Umgebung zuerst `python3 -m pip install --only-binary=:all: --require-hashes -r desktop/mac/requirements.txt`.
  `desktop/mac/window.swift` und `window.py` gestalten das Finder-Fenster. Darin
  gibt es nur die App und den Hinweis zum Doppelklick in beiden Sprachen.

  GitHub stellt nur das Testpaket `mac-test-only` und sein Bauprotokoll bereit.
  Diese Laufartefakte sind für angemeldete Leser des öffentlichen Repositorys abrufbar.
  Der private Schlüssel bleibt im Schlüsselbund des Macs, der die Freigabe erstellt.
  Für den lokalen Schlüssel „Developer ID Application“ im Schlüsselbund „Anmeldung“
  unter „Zugriff“ die Rückfrage mit Passwort einstellen und keine dauerhaft erlaubten
  Programme eintragen. Nur eigene Signieranforderungen einmal erlauben. Bei der
  Ausstellung **G2 Sub-CA (Xcode 11.4.1 or later)** wählen. Die
  [Apple-Anleitung](https://developer.apple.com/help/account/certificates/replace-developer-id-certificates/)
  nennt eine jährliche Erneuerung. Einmal selbst im Terminal mit
  `xcrun notarytool store-credentials consens-mac` das Profil anlegen.
  Die Angaben einschließlich des anwendungsspezifischen Passworts nur auf die
  interaktiven Fragen von Apple eingeben.

  Auf einem Mac mit Xcode, Node ab 24 und angemeldetem GitHub CLI in einem
  geprüften, sauberen Checkout der Spitze von `main`:
  `node scripts/sign_mac.mjs <vollständiger Commit>`. Das startet für diesen
  Stand einen frischen GitHub-Bau ohne wiederverwendete Build-Caches.
  Beide Macs prüfen dieselbe Datei, der zweite erzeugt die eingebettete Fassung
  von Connect zum Vergleich erneut. Vor der Signatur müssen eine freigegebene
  Connect-Fassung über 1.17.20 und `node scripts/build_connect.mjs --check --release`
  vorliegen. Das Skript vergleicht Herkunft, beide Prüfungen, Archiv, DMG und
  alle App-Dateien mit dem Bauprotokoll. Es übernimmt die Finder-Anordnung.
  Nach persönlicher Bestätigung übermittelt es die signierte App in einem ZIP und
  das DMG an Apple, heftet beide Nachweise an und prüft das fertige Paket
  einschließlich G2, Gatekeeper und der Rechte je Prozessor. Die fertige Datei
  bleibt lokal unter `desktop/target/pack`. Eine Veröffentlichung ist ein eigener Schritt.
  Pro Benutzer läuft eine lokale Signierung. Nach Abbruch im selben Checkout
  denselben Befehl für denselben Stand wiederholen. Laufkennung, Prüfsummen,
  Zwischenstände und Apple-Kennungen liegen im persönlichen Ordner
  `~/Library/Application Support/consens/MacSigning`. Die Prüfung der Herkunft
  und die persönliche Bestätigung gelten auch beim Fortsetzen. Eine begonnene
  Signierung darf nach einem Fortschritt auf `main` nur für den ursprünglichen
  Commit mit dem ursprünglichen GitHub-Nachweis weiterlaufen. Der Commit muss
  weiterhin in `main` enthalten und das Testpaket noch verfügbar sein.
  Fehlt die Apple-Kennung, wird der Verlauf geprüft. Bei genau einem Treffer
  wird die Prüfung fortgesetzt. Ohne Treffer erst bei Apple klären, ob die
  Datei eingegangen ist. Nur wenn sie fehlt, mit `ERNEUT` dieselben Bytes nach
  erneuter Prüfung senden. Ein unklarer Verlauf stoppt die Freigabe.
  Eine private Kopie des fertigen DMG bleibt im Arbeitsordner. Bei gelöschter
  Ausgabedatei stellt derselbe Befehl sie nach Prüfung lokal wieder her.
  Nur die eingebettete Node-Laufzeit erhält `allow-jit` auf beiden Mac-Typen.
  Die Hülle hat keine zusätzlichen Signaturberechtigungen.
  Beim Doppelklick prüft `desktop/src/system/mac_move.rs` die Signatur und
  Versionsnummer. Eine vorhandene App darf nur eine neuere Developer-ID-Fassung
  desselben Teams ersetzen. Provisorisch signierte Testkopien dürfen nur gleichartige
  Testkopien mit bytegleicher Node-Laufzeit ersetzen. Bei der Erstinstallation dient
  der persönliche Programme-Ordner als Alternative zum gemeinsamen Ordner.
  Die Kopie wird vor dem Tausch geprüft. Trägt sie denselben Code wie die laufende App, die
  der Nutzer gerade in macOS zugelassen hat, verliert sie die Downloadmarkierung: Mit ihr startet
  macOS eine App aus einem Schattenordner, und sie hielte sich dort auf Dauer für den Download.
  Der Download selbst behält seine Markierung.
  Erst dann darf die laufende App nach eigener letzter Leerlaufprüfung enden.
  Bei älteren Terminaldiensten ohne Leerlaufmeldung bleibt Connect in Betrieb. Erst eine Fassung
  über 1.17.20 meldet sie, vorher kann die App kein Terminal-Connect übernehmen.
  Das Fenster „consens wird noch vorbereitet“ zeigt Version und Wartegrund. Es prüft
  selbstständig und auf „Erneut prüfen“. Details stehen unter Einstellungen →
  Verbindungen im Menü neben dem Mac. „Später“ schließt das Fenster ohne
  Übernahme. Meldet der aktualisierte Dienst eine aktive Verbindung und Leerlauf,
  geht es mit derselben Ordnerwahl wie beim ersten Versuch weiter.
  Beide Verzeichnisse tauschen atomar ihre Plätze. Die alte Fassung bleibt
  bis zur Startmeldung in `.consens-install`. Falls die neue nicht startet und
  kein Prozess mehr läuft, tauscht der Download nach einer Minute zurück.
  Das gesperrte `plan.json` in diesem Ordner beschreibt beide geprüften Kopien.
  Ein erneuter Start aus dem Download oder aus Programme vergleicht die Kopien
  mit dem Plan. Er kann den Wechsel fortsetzen, nach Bestätigung zurücktauschen
  oder einen abgeschlossenen Start aufräumen. Eine bestätigte oder bereits
  wiederhergestellte App startet auch dann, wenn das Aufräumen warten muss.
  Vor dem Löschen werden Ordnerinhalt und Signaturen erneut geprüft.
  Unklare Reste bleiben erhalten.
  Vom Doppelklick bis zur Übergabe an die neue App sagt ein Fenster in einem Satz, was
  gerade geschieht (`mac_progress.rs`): vorbereiten, installieren oder aktualisieren, prüfen,
  öffnen, wiederherstellen. Es ist ein eigener Prozess (`--progress`), denn die Arbeit belegt
  den einzigen Faden des Installers. Der schreibt je Schritt eine Zeile; endet seine Ausgabe,
  geht das Fenster. Der Balken läuft ohne Prozent, weil sich nur das Kopieren messen ließe. Bei
  „Bewegung reduzieren“ steht dort die vergangene Zeit. Abbrechen gibt es nicht: Zwischen Tausch
  und Startmeldung stünde danach eine unbestätigte App in Programme.
  Ist in der laufenden App noch ein Verbinden offen (`connecting` in `status`), sagt der Installer das
  und führt dorthin. Läuft schon eine neuere Fassung, bleibt sie in Betrieb, auch während sie arbeitet.
  Lehnt das Terminal-Connect die Übernahme ab, startet die App nicht weiter mit dem Computer.
  Bei einem Hindernis nennt ein Fenster an seiner Stelle
  den nächsten Schritt. Aus dem Download selbst arbeitet die App nicht.
  Die Testpakete haben keine Unterschrift von Apple. Diese Punkte zeigt erst das erste echt
  signierte Paket, vor seiner Veröffentlichung auf einem Mac je Prozessor durchgehen:
  - Schlüsselbund-Frage und ihre Ablehnung, Developer ID mit Team und Zeitstempel in beiden Teilen.
  - Die Einreichung bei Apple samt Wiederaufnahme. Kein Geheimnis in Ausgabe und Zwischenständen.
  - Erster und zweiter Start nach dem Laden mit einem echten Browser, auch ohne Internet:
    Schattenordner, und ob Apple ein zweites Mal fragt.
  - Update zwischen zwei freigegebenen Fassungen mit Downloadmarkierung.
  - Die Frage von macOS, ob consens eine App in „Programme“ ersetzen darf.
  - Start mit dem Computer.
  - Node allein mit `allow-jit`: eine Antwort, ein Werkzeug und ein Projekt je Prozessor.
- Windows: Das MSIX mit Testidentität dient der Installationsprobe auf GitHub.
  Die Website bietet keinen Windows-Download an. Der Ordner aus `desktop/target/app`
  läuft zum Probieren auch ohne Installation, dann ohne Autostart.
- Eine eigene Aktualisierung hat die App nicht. Meldet der Server eine neuere Fassung,
  steht „Neue Version laden“ im Menü und öffnet `<Basis>/app?connect=desktop-update`.

## Die Leitung: `GET /connect/ws`

WebSocket, den immer der Rechner öffnet. `Authorization: Bearer <token>`,
Anfragen mit `Origin` werden abgelehnt. Textnachrichten, je ein JSON-Objekt mit
`t`, höchstens 1 MiB. Vor jedem Schließen kommt `bye` mit Grund, weil die Proxys
vor dem Server den Close-Code verschlucken. Eine neue Verbindung desselben
Rechners ersetzt die alte.

Rechner → Server
- `hello {protocol: 2, version, name, platform, providers, access, check, files?: true, consens_helpers?: true, consens_images?: true, consens_memory?: true, consens_chats?: true, consens_cloud?: true, projects?: 1, undo?: 1, copies?: 4, schedules?: 3, later?: 2, shorten?: 1, guides?: 1, coordinates?: 1, installs?: 5, sign_in_check?: 1, instance?, git?: 1, carried?: 1, auto?: 1, browser?: 1, simulator?: 1, load?: 1, usage?: 2, warm?: 1}`
  (`access`: [Stufen](#an-echten-projekten-arbeiten), `check`: [Prüfer](#prüfer), `files`:
  [Dateien mit `@`](#dateien-mit-), `projects`: [Laufende Projekte](#laufende-projekte),
  `undo`: [Zurücknehmen](#zurücknehmen), `copies`: [Ein Chat in eigener Kopie](#ein-chat-in-eigener-kopie),
  `schedules`: [Geplante Aufgaben lesen](#geplante-aufgaben-lesen) (1) und [eigene ausführen](#über-das-eigene-abo-planen) (2),
  [einen Lauf öffnen](#einen-lauf-als-chat-öffnen) und [eine Aufgabe übernehmen](#eine-aufgabe-übernehmen) (3),
  `later`: [Weitermachen, sobald es wieder geht](#weitermachen-sobald-es-wieder-geht), `shorten`: [Lange Chats](#lange-chats),
  `guides`: [Projekte von consens](#projekte-von-consens),
  `coordinates`: [Koordinierender Chat](#koordinierender-chat),
  `installs`: [Claude Code einrichten](#claude-code-einrichten) (1), dazu [Gemini einrichten](#gemini-einrichten) (2),
  signierte Aktionswahl, Anbieterupdate und sicherer Kontowechsel (3), Abbruch und Claude-Prüfung (4), `auto`: [Full Auto](#full-auto),
  `browser`: [Der Browser neben dem Chat](#der-browser-neben-dem-chat),
  `simulator`: [Der Simulator](#der-simulator), nur von einem Mac mit Xcode, `load`: [Auslastung](#auslastung) (1), dazu
  [Rechner schonen](#rechner-schonen) (2), `balance`: [Abos von selbst ausgleichen](#abos-von-selbst-ausgleichen),
  `usage`: [Nutzung](#nutzung)). Auch beim Wiederverbinden ist `providers` in
  `hello` leer. Das Programm meldet die zugelassenen Anbieter nach `welcome`.
- `providers {providers}` bei jeder Änderung. Wird ein Abo bereit oder ist es das nicht mehr, sagt der Server es den offenen
  Seiten (`computer` auf der Konto-Leitung): Nach dem Verbinden sieht das Programm erst noch nach seinen Abos
- `res {id, status, type, gzip?}`: Kopf der Antwort, `type` aus einer kurzen Liste
- `chunk {id, data, b64?}`: Teil des Körpers, höchstens 64 KiB
- `end {id, error?}`
- `pull {id, bytes}`: so viel vom Anfragekörper darf über die ersten 64 KiB hinaus
  noch kommen
- `pong {n}`
- `helper_start {id, run, model, task, timezone?, again?}`, `helper_stop {id}`,
  `helper_got {id}`, `helper_over {run, confirm?}`, `helpers {ids}`:
  [Modelle von consens als Helfer](#modelle-von-consens-als-helfer) und
  [der Cloud-Rechner](#der-cloud-rechner-als-helfer)
- `news {chat, kind, left?, task?}`: Eine Antwort ist zu Ende oder wartet, für die
  [Mitteilungen](#mitteilungen)
- `live {runs}`: alles, was gerade läuft, wartet oder ungelesen zu Ende ist, für die
  [Live-Anzeige](#live-anzeige)

Server → Rechner
- `welcome {protocol, heartbeat: 20, version, minimum_version, providers: [erlaubte],
  checks, check_depths, consens_helpers: true, consens_images?: true, consens_memory?: true, consens_chats?: true, consens_handbook?: true, consens_cloud?: true, news?: true, planned_news?: true, accounts?: true, live?: true, browser?: true, beside?: true}` (`checks`: was von selbst geprüft werden darf, siehe [Prüfer](#prüfer);
  `news`: Der Server will `news` hören; `planned_news`: auch, wen eine Aufgabe erreichen soll;
  `live`: Der Server will `live` hören;
  `accounts`: Seine Seiten nennen beim Senden die Konten und bestätigen Full Auto wie heute. Fehlt es, ruht
  Full Auto („Rückweg“ bei „Eine Fassung veröffentlichen“);
  `browser`: Er trägt den [Browser neben dem Chat](#der-browser-neben-dem-chat) zur Seite;
  `beside`: Er ordnet einen Chat neben dem ein, der ihn [begonnen hat](#koordinierender-chat))
  Immer die erste Nachricht: Kommt etwas davor, beendet das Programm die Leitung (`protocol`)
- `memory {}`: Das Gedächtnis des Kontos hat sich geändert, egal wo. Ohne Inhalt; der Rechner holt
  `GET /connect/profile` neu. Nur an Rechner mit `consens_memory`
- `helper_closed {run}` bestätigt auf Wunsch den Abschluss der Helfer dieser Anfrage.
- `beside {chat}`: Der Chat steht dort, wo er hingehört ([Koordinierender Chat](#koordinierender-chat))
- `helper_step {id, text?, thoughts?: [{id, text}], whole?, steps?, waiting?}`, `helper_end {id, text, cut,
  sources: [{url, title}], files?}` oder `helper_end {id, code}`
- `req {id, method, path, query, type, length, gzip?}`, dann `chunk`/`end` für den Körper
- `pull {id, bytes}`: so viel von der Antwort darf noch kommen. Ohne Freigabe
  wartet der Rechner, damit ein langsames Handy den Server nicht füllt
- `cancel {id}`: Der Browser ist weg. Beendet nur diese Anfrage, nie den Lauf
- `login {provider: "chatgpt"}` / `logout {provider: "chatgpt"}` / `refresh`
- `ping {n}`; kommt 45 s nichts, gilt die Leitung für beide als tot. Der Rechner sagt schon
  nach 22 s ohne `ping` selbst etwas (`pong`): Auf dem Mac meldet sich ein Abriss manchmal
  erst, wenn man in die Leitung schreibt, und bis dahin wäre der Rechner nicht zu erreichen
- `bye {reason}`: `replaced | revoked | disabled | update_required | shutdown | protocol | busy`.
  Nach `shutdown` und `protocol` verbindet der Rechner neu; `shutdown` kommt auch,
  wenn der Server das Token gerade nicht prüfen kann. `busy`: kein Platz („Obergrenze“);
  der Rechner versucht es mit wachsendem Abstand und Zufall wieder

Genauer:
- `id` ist eine Zahl, die der Server je Leitung hochzählt. `path` beginnt mit `/`,
  `query` ist ein Objekt aus Texten.
- `bytes` in `pull` und die 64 KiB je `chunk` zählen die Bytes nach dem Dekodieren
  von Base64 (`b64: true`, sonst Text), bei gzip also die gepackten Bytes.
- Nur wenn `req.gzip: true` anbietet, darf der Rechner mit `res.gzip: true` antworten.
  Dann trägt der Körper genau einen gzip-Datenstrom in Base64-Stücken. Ohne das Feld
  gilt in beiden Richtungen der normale Weg. Das Programm packt JSON-Antworten
  und Textdateien über 256 KiB. Für Ereignisströme gibt es kein Angebot.
  Der Server entpackt beim Lesen außerhalb der Ereignisschleife in höchstens
  64 KiB je Schritt. Die Antwort- und Speichergrenzen gelten für den entpackten
  Inhalt, die gepackte Antwort darf höchstens 5 MiB plus 64 KiB groß sein.
- Der Server gibt nach jedem `req` 256 KiB frei und füllt nach, sobald der Browser
  gelesen hat. Den Anfragekörper schickt er immer als Base64. Die ersten 64 KiB
  gehen ohne `pull` gleich nach `req` hinaus, das spart je Nachricht einen Hin- und
  Rückweg. Für den Rest schickt der Rechner ein `pull` über `length` minus 65.536.
  `end` folgt auf das letzte Stück, bei `length: 0` gleich auf `req`. Lehnt der Rechner
  ab (`res` ohne `pull`), kommt vom Rest nichts mehr. Was zu einer schon beantworteten
  `id` noch eintrifft, übergeht er.
- Antworten gehören zu der Leitung, auf der ihre Anfrage kam. Nach dem Neuverbinden
  schickt der Rechner auf der neuen nichts zu Anfragen der alten.
- Wer mehr schickt als freigegeben, verliert diese Anfrage. Kaputtes JSON, ein
  falscher `chunk` oder eine nie vergebene `id` beenden die Leitung (`protocol`).
- Frames einer Live-Antwort enden mit `\n\n`. Der Server reicht nur ganze Frames
  weiter, damit nie ein Lebenszeichen mitten hineinfällt.

**Durchreichen.** `ANY /connect/d/{device_id}/{path}` (angemeldet, nur der
Besitzer, nur mit `Authorization`, nie mit dem Cookie). Beide Seiten haben dieselbe
Positivliste aus Methode und Pfad (`app/services/connect_paths.py`), alles andere
ist 404. Kopfzeilen des Browsers, vor allem `Authorization`, gehen nie weiter; aus
der Antwort kommen nur Status und Typ, dazu setzt der Server `no-store`, `nosniff`
und für Dateien `Content-Disposition: attachment`. JSON hin höchstens 1 MiB, zurück 4 MiB, Dateien
wie bei Anhängen (5 MB), 64 offene Anfragen je Rechner (die 65. ist 429 `busy`), davon höchstens
56 Streams (`POST /agent`, `GET /tasks`), damit Stop und Löschen immer durchkommen.
Alle Antworten über 256 KB zusammen dürfen im Speicher des Servers 48 MB belegen, bis
ihr Browser sie hat (`connect_relay.HELD_BYTES`); was nicht mehr passt, ist 429 `busy`.
Logs: Rechner, Pfadmuster ohne IDs, Status, Dauer. Rechner nicht verbunden: 503
`device_offline`, sofort. Ein fremder Rechner ist 404 `not_found` wie ein
unbekannter.

- **Status**: 200, 201, 202, 204, 400, 403, 404, 409, 410, 413, 415, 422, 429, 500, 502,
  503. Jeder andere wird 502 `provider_error`; 401 würde den Nutzer bei consens
  abmelden.
- **Typ**: `application/json`, für `POST /agent` und die Gegenprüfung auch `text/event-stream`. Dateien:
  PNG, JPEG, WebP, GIF, PDF, Text, CSV, Markdown; alles andere geht als
  `application/octet-stream` hinaus, auch HTML und SVG.
- **Dateiname**: Der Browser schickt ihn in der Kopfzeile `X-File-Name`
  (`encodeURIComponent`), nicht in der Adresse, denn Adressen stehen in den Logs
  der Proxys. Beim Rechner kommt er als `query.name` an, weiter prozentkodiert.
- **`POST /agent`**: Der Server liest aus dem Körper nur `model_id` und, wenn mit @ ein
  consens-Modell genannt ist, `client_request_id` und `consens_models`, bei `consens_images`,
  `consens_memory`, `consens_chats` und `consens_cloud` dazu die Stufe (`project.access`) und ob mehrere Modelle antworten. Kein
  Abo-Modell: 422 `model_unavailable`; Anbieter geschlossen: 403 `disabled`; ein
  genanntes Modell, das dieses Konto nicht nutzen kann: 422 `helper_unavailable`.
- **`POST …/hold`**: Der Server liest nur `consens_cloud` und `action`, für das Ja zum
  [Cloud-Rechner](#der-cloud-rechner-als-helfer).
  Bei der Gegenprüfung ebenso für das prüfende Modell; dass auch der Anbieter der Antwort
  offen ist, prüft der Rechner, denn nur er weiß, wer geantwortet hat.
- **Reißt die Leitung mitten in einer Live-Antwort**, endet sie mit `event: error`
  und `{error, code: "device_offline", recoverable: true, recovery_state:
  "running"}`. Eine halbe Datei bricht als Übertragung ab, nie als ganze Datei.

**Abbrüche.** Der Rechner arbeitet ohne Leitung weiter. Er verbindet nach 0,5 s
neu (stand die Leitung, um bis zu 3 s verstreut, weil nach einem Neustart von consens alle
zugleich kommen), dann mit wachsendem Abstand bis 15 s und Zufallsanteil, nach `bye busy`
erst nach 30 s und dann immer später bis 5 min, nach dem Aufwachen
sofort. Reißt die Leitung, enden offene Anfragen mit `device_offline`, und die
Oberfläche holt die Antwort über `/live?after=` lückenlos nach. Ein Neustart des
Servers kostet also keine Arbeit. `revoked` und `disabled` beenden laufende Läufe,
die Chats bleiben auf dem Rechner. Nach `disabled` fragt er alle 10 Minuten wieder
an, nach `revoked` nie.

## Schnittstelle des Programms

Pfade, Feldnamen, Frames und Turn-Formen sind die der vorhandenen Agent-Routen
(`app/api/routers/agent.py`, `chat_history.py`, `bookmarks.py`), damit dieselbe
Oberfläche sie zeichnet. Ein Chat hat genau einen Listeneintrag; `{chat}` und
`{bookmark}` sind dieselbe Kennung (32 Hex-Zeichen, vom Rechner gewürfelt).

- `GET /bookmarks?cursor&limit`: Liste, neueste zuerst, je Eintrag `provider` und `began`, wann der Chat begann (Hauptchat eines Projekts, `chatProjects.mainOf`).
  `query` ist auf 500 Zeichen gekürzt. Eine Seite endet auch vor `limit`, wenn sie zu
  groß würde (`has_more`), und `pinned` nennt dann nur die zuletzt angehefteten.
  `damaged: true` und `unread` (Kennungen): [Beschädigte Chats](#beschädigte-chats)
- `GET /bookmarks/{chat}/conversation?cursor&limit&order`: Turns samt `running` (mit
  `created_at`: wer mitliest, zählt ab dem Beginn weiter). Mit `order=newest` endet
  die erste Seite mit dem neuesten Turn, jede weitere enthält die davor (je Seite in
  Reihenfolge), und die Antwort nennt `order: "newest"`. Ein älteres Programm kennt
  das Wort nicht, antwortet ohne es vom Anfang an, und die Oberfläche liest dann wie
  bisher alle Seiten
- `PATCH /bookmarks/{chat}/title`, `PATCH /bookmarks/{chat}/pin`
- `POST /bookmarks/search`, `GET /bookmarks/archived`, `PATCH /bookmarks/{chat}/archive`,
  `POST /agent/chats/{chat}/branch`, `GET`/`POST /agent/chats/{chat}/side` und
  `DELETE …/notes/{id}`: [Suchen, archivieren, abzweigen](#suchen-archivieren-abzweigen)
- `POST /chats {title, temporary}`, `DELETE /chats/{chat}` (mit Rückfrage der
  Oberfläche; löscht Verlauf und Sitzungen, den Arbeitsordner nur, wenn er leer
  ist, sonst bleibt er liegen und die Antwort sagt es: `folder_kept`)
- `POST /chats/stop {chats}` → `{chats}`: hält ein Projekt an, höchstens 200 Kennungen
  ([Koordinierender Chat](#koordinierender-chat)). Ohne Unterschrift, denn es beendet nur
- `POST /chats/warm {chat_id?, model_id, reasoning_effort, project?, timezone, check?, suggest_next?}`
  → `{chat_id}`: Der Nutzer schreibt gerade ([Beim Schreiben öffnen](#beim-schreiben-öffnen))
- `POST /agent` → SSE mit `accepted, started, delta, activity, reset, final,
  error`; `recover_only` liefert den gespeicherten Turn
- `POST /usage {}` → 200 `{status: "success"}` sofort: Jemand sieht sich den Verbrauch
  an. Der neue Stand kommt als gewöhnliches `providers` über die Leitung, meist nach
  weniger als einer Sekunde, spätestens nach 10. Kommt keiner, bleiben `usage` und
  `usage_at`, wie sie waren; ein Fehler ist das nie. Ältere Programme antworten 404
- `POST /usage/history {timezone, plan?, on?, revision?}` für Quellenwahl und Summen auf diesem Rechner, siehe [Nutzung](#nutzung)
- `GET /agent/chats/{chat}/live?request_id&after`
- `GET /tasks` → SSE mit `tasks`, `POST /chats/{chat}/seen {turn}` → 200: siehe
  [Viele Aufgaben gleichzeitig](#viele-aufgaben-gleichzeitig)
- `POST /load`, `POST /load/free`, `POST /agent/chats/{chat}/requests/{request}/start`:
  [Wenn der Rechner kämpft](#wenn-der-rechner-kämpft)
- `GET /holding` → `{answers, chats: [{id, title}], projects: [Name], more, viewing, other}`: worauf ein
  Update noch wartet („Updates“ unter [Das Programm im Einzelnen](#das-programm-im-einzelnen))
- `GET /doctor?key=&id=` und `POST /doctor/repair {id, target?, proof}`: [Verbindung prüfen und reparieren](#verbindung-prüfen-und-reparieren)
- `GET /load` → `{cpu, memory: {free, total, state}, disk: {free, total, low}}`: [Auslastung](#auslastung)
- `POST /agent/chats/{chat}/shorten {client_request_id, model_id}` → SSE: siehe [Lange Chats](#lange-chats).
  `model_id` ist das Modell der letzten Antwort: Der Server prüft daran, ob dieses Abo freigegeben ist
- `POST /providers/claude/install` → 202: [Claude Code einrichten](#claude-code-einrichten)
- Ab `installs: 5` nimmt `POST /providers/claude/login` nur einen signierten leeren Auftrag
  an. Antwort ist `{window: "opening" | "open" | "locked" | "computer_busy" | "unavailable", at?}`. Der Server prüft Eigentümer und
  Freigabe und lässt zehn Versuche pro Minute zu. Der Rechner prüft zusätzlich die Signatur.
  Läuft schon ein Versuch, nennt die Antwort dessen Stand. Abgemeldet trägt Claude auf der Leitung
  `attempt: {at, window}`, zusätzlich mit `"closed"`, sobald das Fenster zu ist und die letzte Prüfung keine
  Anmeldung ergab. `at` bleibt für einen Versuch gleich und steigt mit jedem weiteren. Danach richtet sich
  jeder Tab, auch nach dem Neuladen: Ein gescheiterter Start erreicht alle, die auf ihn warten. Wechselt
  `instance`, gilt ein offenes Fenster als beendet. Ein geöffnetes Fenster ist kein Nachweis einer Anmeldung.
- Ab `installs: 4` gibt `POST /providers/claude/check` nach einer lokalen Prüfung `{state}` zurück.
  `POST /providers/chatgpt/login` → 202 nimmt `{action, id, instance?}` an. `start` nennt den gemeldeten Programmlauf und startet einen Versuch mit
  einer zufälligen Kennung. `reopen` und `cancel` gelten nur für diesen Versuch. Der Stand kommt
  wie bei der Anmeldung älterer Seiten über `providers`. Beide Wege prüfen Eigentümer und freigeschalteten Anbieter.
- `POST /providers/gemini/install`, `POST /providers/gemini/login` → 202: [Gemini einrichten](#gemini-einrichten)
- `POST /schedules` → `{now, zone, sources, tasks, more}`: siehe
  [Geplante Aufgaben lesen](#geplante-aufgaben-lesen)
- `POST /schedules/open {task, run, title?}` → 201 `{chat_id, bookmark_meta}`: siehe
  [Einen Lauf als Chat öffnen](#einen-lauf-als-chat-öffnen)
- `POST /agent/chats/{chat}/later {turn, question, timezone, check?}` → `{later: {at}}`,
  `DELETE …/later?turn=` (nur, was mit dieser Antwort weitergehen sollte), `POST /later {auto, lang}` → `{later: {auto}}`: siehe [Weitermachen, sobald es wieder geht](#weitermachen-sobald-es-wieder-geht)
- `POST /balance {on, lang}` → `{balance: {on, plans, left_out}}`: siehe [Abos von selbst ausgleichen](#abos-von-selbst-ausgleichen)
- `GET`/`POST /planned`, `PATCH`/`DELETE /planned/{task}`, `POST /planned/{task}/run`: siehe
  [Über das eigene Abo planen](#über-das-eigene-abo-planen)
- `POST /agent/chats/{chat}/requests/{request}/stop`, `…/notes`, `…/notes/{id}/now`
- `POST /agent/chats/{chat}/questions {ids, closed}`: [Offene Fragen](#offene-fragen)
- `POST /agent/chats/{chat}/turns/{turn}/review`: [Gegenprüfung](#gegenprüfung)
- `GET /files/{chat}` → `{files: [...]}`, Dateien wie bei
  `GET /agent/chats/{chat}/files`: Anhänge und Ergebnisse, älteste zuerst
- `GET /agent/chats/{chat}/folder`, `POST /agent/chats/{chat}/folder/open`:
  [Die Leiste am Chat](#die-leiste-am-chat)
- `POST /agent/chats/{chat}/git`, `…/git/lines`, `…/git/pull`, `…/git/job`:
  [Stand des Projekts](#stand-des-projekts)
- `POST /agent/chats/{chat}/file {path}`: [Dateien in der Antwort](#dateien-in-der-antwort)
- `GET /agent/chats/{chat}/projects`, `POST …/projects/{id}/open|close|again|stop`:
  [Laufende Projekte](#laufende-projekte)
- `POST /agent/chats/{chat}/find`, `POST /access/folders/{folder}/find`:
  [Dateien mit `@`](#dateien-mit-)
- `PUT /files/{chat}/{file}` (Name in `query.name`), `GET /files/{chat}/{file}`.
  `{file}`: 32 Hex-Zeichen. Welche Bytes gemeint sind, sagt die Nachricht: [`attached`](#unterschrift)

`accepted` kommt erst, wenn die Nachricht auf der Platte liegt. Dieselbe
`client_request_id` startet nie ein zweites Mal. Stimmen Frage oder Reihenfolge der
Dateikennungen beim Wiederholen nicht mit dem gespeicherten Turn überein, kommt
`409 request_conflict`. Der Vergleich braucht die Uploads selbst nicht mehr.
Ältere Seiten können mit `recover_only` auch ohne das Feld `file_ids` nachfragen.
Eine wiederholte Notiz mit
derselben `note_id` wirkt einmal (mit anderem Text: 409), Stop wirkt mehrfach wie einmal. Kommt er vor
seiner Nachricht an, steht ihre Kennung in `stopped.json` beim Chat, und sie beginnt auch nach einem
Neustart des Programms nicht mehr (`cancelled`), auch nicht als „Jetzt ausführen“ einer Aufgabe. Gilt er
der Frage, mit der es „um 14:00 weitergeht“ (`later-<turn>`), nimmt er diesen Auftrag zurück
(`Later.halted`), und ein neuer Klick zählt wieder. Ein verspäteter Stopp der Hauptantwort
erreicht ihre automatische Prüfung über ein Abo auf diesem Rechner. Auch eine automatische Fortsetzung nach einem
Limit lässt sich so am Desktop und im Browser vor dem Versand zurücknehmen.
Die gespeicherte Antwort und ein später von Hand erteilter Auftrag bleiben erhalten. Stirbt das
Programm mitten in einem Lauf, endet dieser mit `interrupted` und wird nicht
wiederholt: Was er schon getan hat, ist unbekannt. Temporäre Chats stehen in
keiner Liste und werden beim Verlassen, spätestens nach 24 Stunden, gelöscht.

### Bildnachrichten

`note_images: true` im `hello` wird nur für die aktuelle Verbindung über `GET /agent/connect` bekannt gegeben.
Bei einer laufenden Antwort von ChatGPT, Claude oder Gemini kann die Seite Fotos und Screenshots nachreichen. Fehlt bei der Übergabe die Fähigkeit, aktualisiert sie die Rechnerliste einmal und prüft Zielchat und Lauf erneut.
Sie lädt die Bytes wie bei einer Frage hoch und schickt `POST …/notes` mit `image_text`, `file_ids`, `attached` und `note_id`.
Das eigene Textfeld sorgt dafür, dass ein zwischenzeitlich verbundenes älteres Programm die Nachricht vollständig ablehnt.
Der Rechner prüft Chat, Kennungen, Dateinamen, Prüfsummen und Bildformat. Er gibt die Bytes nur an die laufende Sitzung.
Die Anbieter erhalten Bildblöcke bei der Nachricht und auch beim Fortsetzen nach „Send now“.
`unread_notes` und nach dem Lesen der Schritt `note-<id>` führen in `note_files` nur Kennung, Name, Typ und Größe.
Eine Wiederholung mit gleicher Kennung und denselben Bildern gilt einmal. Bei mehreren Modellen, Helfern,
einer abgelehnten Übergabe oder anderen Dateien wartet die Nachricht mitsamt den Anhängen auf der Seite.

**Diktiert.** `POST /agent`, `…/notes` und `…/hold` tragen `dictated: true`, wenn ein Teil
des Texts aus dem Mikrofon von consens kam (`static/js/dictated-text.js`). `heardWords` in
`connect/spoken.mjs` stellt dem Modell dann einen Satz dazu über die Nachricht, auch im Verlauf
für einen anderen Anbieter, bei Prüfern und bei Helfern. Gespeichert werden die reinen Worte und
das Ja: `agent_settings.dictated` am Turn, `dictated` an der Aktivität `note-<id>` und unter
`unread_notes`. Ein Programm vor 1.14.47 übergeht das Feld.

**Eine Notiz verschwindet nie von selbst.** `{status: "added"}` heißt: Der Rechner hat sie
gespeichert und dem Anbieter gegeben. Gelesen ist sie erst mit dem Ereignis
`note-<id>` (`from_user: true`) in der Antwort. Endet die Antwort vorher, auch durch
Stopp, Fehler oder Absturz, steht sie im Turn unter `unread_notes: [{id, text, dictated?}]`: in
`final.turn`, bei Fehlern in `saved_answer.turn` und im Verlauf. Das Feld fehlt, wenn
alles gelesen ist. Nach Stopp oder Unterbrechung bleiben die Nachrichten im
gespeicherten Chat getrennt über dem Eingabefeld. „Nach oben“ ändert ihre Reihenfolge.
„Nur diese senden“ lässt alle anderen Nachrichten pausiert. „Alle fortsetzen“
oder eine neue Nachricht gibt sie nacheinander frei. Eine Antwort
auf eine Rückfrage lässt sie pausiert. In den übrigen Fällen legt die Oberfläche die
Texte je `id` einmal zurück ins Eingabefeld. Bei 409 `not_running` hat der Rechner die Notiz nicht genommen, dann hat die
Seite sie noch selbst; das gilt auch für die Wiederholung einer Notiz, die schon in
`unread_notes` steht.

**Sofort lesen.** Eine Notiz mit `now: true` oder `POST …/notes/{id}/now` bricht den
laufenden Schritt ab, damit das Modell sie gleich liest. Die Antwort sagt, ob das ging:
`now: true|false` an der Notiz (bei `false` mit `status: "waiting"` statt `"added"`),
`status: "now"|"waiting"` am eigenen Weg. `waiting` heißt: Sie ist angenommen und wird vor
dem nächsten Schritt gelesen, etwa weil die Antwort noch nicht begonnen hat.
Wie die Programme lesen, gemessen am 2026-12-22 (Claude Code 2.1.355, Codex 0.179.0):
- Claude Code liest zwischen zwei Schritten. Ein Befehl macht der Nachricht von selbst Platz (unten).
  `interrupt` mit `send_now` (Fähigkeit `interrupt_send_now_v1`) bricht ihn nach rund
  10 ms ab, danach geht dieselbe Antwort mit der Nachricht weiter. Ohne die Fähigkeit wäre
  es ein gewöhnlicher Stopp, dann bleibt es bei `waiting`.
- Codex liest `turn/steer` nach 10 bis 60 ms, auch während ein Befehl oder ein Werkzeug läuft: `exec`
  und `wait` geben dann vorzeitig ab, und was sie begonnen haben, läuft weiter. Das gilt für Modelle, die ihre
  Werkzeuge über `exec` aufrufen (`code_mode_only`, alle aktuellen). Ruft eines `exec_command` direkt auf, liest es erst
  nach dessen Ende. Sofort: `turn/interrupt`, dann ein neuer Turn im
  selben Thread, mit der Nachricht oder, wenn das Modell sie im letzten Moment noch gelesen
  hat, mit einem kurzen Hinweis statt ihrer Wiederholung. Lehnt Codex den Abbruch ab, bleibt es bei `waiting`. Ist das Abo
  inzwischen am Limit, beginnt der neue Turn nicht, und die Antwort endet mit
  `limit_reached`.
- Wer auf Helfer wartet, liest in beiden Fällen sofort („Werkzeuge für
  Helfer“ unter [Das Programm im Einzelnen](#das-programm-im-einzelnen)).

**Antworten im laufenden Chat.** `runs.mjs` kennzeichnet die persönliche Nachricht
auch bei früher Annahme vor dem Start der Sitzung. Claude und ChatGPT bekommen
mit ihr einen kurzen Hinweis, eine Frage mit dem bisherigen Stand vor weiteren
Aufrufen zu beantworten und den Auftrag weiterzuführen. Nur der Anbieter sieht
den Zusatz. Kennung, Anzeige und Wiederaufnahme behalten den Originaltext.
Post von Helfern, anderen Chats und Hinweise des Programms tragen ihn nicht.
Hierfür startet weder ein zweiter Agent noch ein weiterer Chat.

**Ein Befehl macht Platz.** Von selbst bricht nichts ab, auch kein Nachdenken und kein Text. Damit eine
Nachricht trotzdem nicht auf das Ende eines langen Befehls wartet, läuft er hinter der Antwort weiter:
- *Claude* (`connect/behind.mjs`): Wartet eine Nachricht, bittet das Programm Claude Code, den laufenden
  Befehl in den Hintergrund zu nehmen (`background_tasks` mit der ID des Aufrufs). Das geht, sobald Claude Code ihn
  gemeldet hat, rund 3 s nach seinem Beginn; bis dahin wird jede Sekunde neu gefragt, höchstens 15-mal. Nicht bewegt
  wird, solange das Modell an derselben Nachricht noch schreibt. Gemessen mit 2.1.355: gelesen spätestens gut 4 s nach
  Beginn des Befehls, läuft er schon länger, unter 1 s.
- *Mehrere Aufrufe in einer Modellnachricht:* Claude liest erst, wenn alle eine Antwort haben. Ist der erste Befehl
  verschoben, beginnen die übrigen deshalb nicht: Das `PreToolUse`-Hook lehnt sie mit einem Grund ab (`Behind.refused`),
  auch schnelle, denn sie könnten sein Ergebnis brauchen. Das Modell bekommt sie mit der Nachricht zurück und ruft
  sie danach neu auf. In der Aktivität sind sie `cancelled`. Lässt sich nichts verschieben, etwa in einer Reihe von
  `act_on_page`, beginnt nach 3 s Wartezeit der nächste Aufruf der Reihe nicht mehr. Lesen, Schreiben, Bearbeiten und
  die Aufgabenliste sind davon ausgenommen. Der erste Aufruf einer Modellnachricht beginnt immer.
- Auch nachdem Claude Code eine persönliche Frage mit Fragezeichen gelesen hat, kann
  noch ein langer Befehl Platz machen, falls der Agent vor dem nächsten Warten
  keine Antwort geschrieben hat. Die erste sichtbare Textausgabe oder die erste
  bestätigte Verschiebung beendet diese Ausnahme. Interne Überlegungen zählen
  nicht als Antwort.
- Der Befehl bleibt derselbe: gleiche Sandbox, gleiches Zeitlimit (danach `stop_task`), keine neue Erlaubnis. Die
  Antwort endet erst, wenn er zu Ende ist und das Modell sein Ergebnis hat; Stopp beendet ihn sofort. Hatte das Modell
  schon zu Ende geantwortet, kommt sein Satz zum Ergebnis als Absatz darunter. Arbeitet es stattdessen weiter oder liest
  es eine neue Nachricht, geht die fertige Antwort als Notiz mit `ended: true` in den Verlauf (auch bei Codex) und
  bleibt auf der Seite stehen. Das Modell selbst
  kann nichts in den Hintergrund legen: `run_in_background` nimmt ein `PreToolUse`-Hook heraus, und die Anweisungen
  sagen ihm das (`claude.mjs MOVED`), damit es keinen Befehl für nebenher plant. Chats ohne Befehle und
  Prüfungen haben Hintergrundaufgaben gar nicht.
- In der Aktivität trägt der Schritt `behind: true`, sein Ende `behind: false`. Er ist dann nicht mehr das, was die
  Antwort gerade tut, weder in der Zeile noch in `/tasks`. Kennt ein Claude Code den Weg nicht, bleibt es beim Warten.
- **Wörtlich zwischendurch** (`connect/tell_tool.mjs`): Längeren Text zwischen zwei Schritten reicht Claude Code nur als
  Überlegung in einem Satz weiter, bei jeder Einstellung von `--thinking-display` (gemessen mit 2.1.358). Mit
  `tell_person {text}` kommt er ungekürzt an, als Notiz mit `told: true`. Die erste nach einer Nachricht des Nutzers
  bleibt nach der Antwort stehen (`agent-activity.js messagesOf`). Das Werkzeug hat nur Claude, nicht in Nebenfragen;
  Codex und Gemini schicken solchen Text ganz.
- *Codex* macht das selbst, sobald es die Nachricht hat. Deshalb bekommt es sie sofort, auch mitten in einem Schritt.
- *Helfer*: Ihr Warten endet mit der Nachricht, sie arbeiten weiter.

**Lesefehler.** Kann der Rechner eine Datei gerade nicht lesen, antwortet er 500
`program_error` und nie „gibt es nicht“. Die Seite darf dieselbe Anfrage mit
derselben `client_request_id` wiederholen, ohne dass etwas doppelt läuft.

#### Schreibfehler

Beim Abschluss schreibt Connect zuerst die Antwort und danach den Stand des Chats.
Ist die Antwort gespeichert, bleibt sie auch dann abgeschlossen, wenn für `chat.json`
der Platz fehlt. Connect holt den Eintrag nach. Beim Neustart erkennt es am
gespeicherten Turn, ob die Antwort fertig war oder abgebrochen ist. Andere Chats
können währenddessen weiter speichern, soweit die Platte es zulässt.

Ein Stopp sichert den Text vor dem Abbruchsignal. Nachlaufende Befehle können
noch ihren Ausgang melden und Ergebnisdateien hinterlassen. Connect sichert
diese Nachträge vor dem Ordnervergleich zusammen mit der Stoppmarkierung.
Ist dafür und für den Abschluss kein Platz, meldet der Stream `disk_full`.
Der Stopp bleibt gültig. Connect hält die Nachträge bis zum nächsten
Schreibversuch im Speicher. Bei einem Neustart ohne erfolgreiche Sicherung
bleibt nur der letzte gespeicherte Stand.

Für eine Datei schreibt Connect zuerst den Inhalt und veröffentlicht sie mit ihren
Metadaten. Scheitert die Übernahme in eine Antwort, entfernt es die eigene Datei,
sofern der fehlende Verweis sicher feststeht. Kam das Programm vor diesem Schritt
zum Stillstand, kann ein wiederholter Upload den Verweis mit den gespeicherten
Metadaten ergänzen, solange die Antwort noch Dateien annehmen darf. Beim Start
räumt Connect temporäre Dateien im Chat nur bei bekanntem Zielnamen und beendetem
Schreibprozess auf.

#### Beschädigte Chats

Ein Chat, dessen `chat.json` nicht mehr zu lesen ist, verschwindet nicht aus der Liste
und hält den Start nicht auf. `Store` baut einen Rest aus dem, was noch da ist
(`remains`: Titel und Ordner, soweit im Text zu finden, Änderungszeit der Datei, Zahl
der Turn-Dateien), und schreibt an der Datei nichts.

- `GET /bookmarks` nennt ihn mit `damaged: true`; die Seite graut die Zeile und sagt im
  Eingabefeld, warum es nicht weitergeht. Gibt die Platte einen Chat nur gerade nicht
  her, steht seine Kennung in `unread`: Die Seite lässt die Zeile stehen, statt ihn für
  gelöscht zu halten.
- Lesen, Dateien holen und löschen gehen, alles andere wird 409 `chat_damaged`. Vor
  jeder Ablehnung liest das Programm die Datei neu; ist sie wieder heil, gilt sie.
- `GET …/conversation` lässt unlesbare Turns aus und zählt sie in `damaged`; die Seite
  sagt das beim Öffnen. Eine Wiederholung derselben Frage bleibt dann 500, nicht 409:
  Ob sie schon beantwortet ist, weiß niemand mehr.
- Löschen entfernt den Chatordner. Die Sitzung beim Anbieterprogramm bleibt, weil ihre
  Kennung mit verloren ist; ein Arbeitsordner mit Inhalt bleibt wie sonst (`folder_kept`).

Wer viele Chats zugleich ansieht (Aufgabenliste, Live-Meldungen, Uhr), fragt mit
`Store.known` statt `get`: Der beschädigte fehlt dort, die übrigen bleiben. Eine
geplante Aufgabe in so einem Chat schaltet sich mit `off: "chat_damaged"` ab; setzt
der Nutzer sie fort, beginnt sie einen neuen.

In consens-Chats gibt es diesen Fall nur als Eintrag, dessen Nachrichten fehlen
(`firebase.js` `chatsWithoutMessages`): Er bleibt stehen, sagt es und lässt sich löschen.

**Stille.** Kommt vom Anbieterprogramm 30 Minuten lang gar nichts, auch kein
unsichtbares Zeichen, wird es unterbrochen und nach 5 s beendet (`provider_error`). Ein Befehl,
dessen Zeit noch läuft, zählt nicht als Stille (`atWork`): Ein Build sagt oft lange nichts. Codex
nennt für seine Schritte keine Zeit; dort gilt das für jeden laufenden Schritt höchstens zwei Stunden.

**Lange Befehle.** Nennt das Modell für einen Befehl eine Zeit, sind bis zu zwei Stunden möglich
(`policy.mjs LONGEST_COMMAND`, an Claude Code als `BASH_MAX_TIMEOUT_MS`), ohne Angabe bleiben es 2 Minuten.
Claude Code allein erlaubt höchstens 10 Minuten; ein erster Import in Unity oder ein ganzer Build in Unreal
oder Xcode braucht länger. Codex begrenzt seine Befehle selbst.

**Helfer.** Der Agent eines Chats kann Teile seiner Aufgabe an Helfer geben, auch an
Modelle des anderen Abos, mehrere zugleich, höchstens vier je Antwort und bis zu 16, wenn der
Nutzer mehr will (`connect/helpers.mjs`). Er tut das nur, wenn der Nutzer darum bittet: um Helfer, um
Arbeit nebeneinander oder um ein bestimmtes Modell. Helfer verbrauchen das Kontingent
mehrfach, deshalb steht das als Vertrag in der Beschreibung von `delegate`, wie beim Agenten
von consens (`agent_delegation.py`); das Modell liest die Bitte, kein Wortvergleich. Es ist
immer zu sehen:
- Ein Aufruf ist ein Eintrag der Aktivität: `{version: 1, id, kind: "tool", name:
  "delegate", status, helpers: [{id, request, title, provider, label, state:
  "queued"|"running"|"done"|"failed", since, ended_at, step, gist, code, resets_at?, read_only?}]}`. Anfang und
  Ende eines Helfers kommen sofort, `step` höchstens alle 400 ms. Der Eintrag steht auch
  im gespeicherten Turn. Mehrere Aufrufe in einer Antwort sind mehrere Einträge.
- In `/tasks` trägt die Aufgabe dazu `helpers: {done, total}` und `plans` (beteiligte
  Anbieter), auch nach ihrem Ende. Ohne Helfer fehlen beide Felder.
- `id` ist ein Chat, `request` seine Anfrage. `GET …/conversation`, `GET …/live`,
  `POST …/stop` und `…/notes` gehen damit wie bei jedem Chat: Der Nutzer darf einem Helfer
  schreiben. Was der Agent ihm nachreicht, trägt `from_agent: true` statt `from_user`, was ein
  anderer Helfer ihm sagt, dazu `from_helper` mit dessen Titel. Fragen, Umbenennen, Anheften, Hochladen
  und Löschen lehnt der Rechner ab (409 `helper_chat`). In Listen und `/tasks` steht der
  Chat eines Helfers nie, als ungelesen zählt er nicht, `bookmark_meta` ist `null`.
- Er arbeitet im Ordner des Chats, zu dem er gehört, und geht mit ihm. Dateien, die er
  anlegt, kommen mit der Antwort, der er hilft: Arbeiten mehrere im selben Ordner,
  wüsste niemand, von wem eine ist.
- **Nur Lesezugriff** gilt je Auftrag in `delegate`. Bei `tasks[].read_only: true` darf
  ein Helfer Dateien im Arbeitsordner lesen, im Web suchen und Rückfragen stellen.
  Die Einschränkung bleibt bei Nachrichten und nach einer Unterbrechung bestehen.
  In Zeile und Fenster steht „Nur Lesezugriff“. Der Helfer erhält weder Befehle
  noch Schreibrechte, zusätzliche Ordner, eigene Server oder Werkzeuge für Nachrichten an andere Helfer.
  Claude Code liest mit `Read`. Codex bekommt für Textdateien bis 5 MB `read_file`
  mit relativem Pfad. Meldet Claude Code zusätzliche Werkzeuge, Server oder einen
  anderen Berechtigungsmodus oder bestätigt Codex den Lesemodus beim Start oder
  Fortsetzen nicht, endet der Auftrag mit `sandbox_unavailable`. Ohne die Einschränkung gelten
  die Rechte des Chats. Helfer mit einem Modell von consens bleiben auf Websuche
  und Lesen im Web beschränkt.
- Stopp auf der Antwort beendet alle Helfer. Auch nach einem Absturz zwischen dem
  Speichern des Stopps und dem Signal an den Helfer gilt der Stopp für denselben Versuch.
  Reißt der wartende `delegate`-Aufruf ab, vermerkt Connect eine technische Unterbrechung.
  Bei einer Prüfpause wartet ein lokaler Helfer vor dem ersten Versand auf die Freigabe.
  Nachrichten an ihn bleiben bis zum Arbeitsbeginn ungelesen und können zurückgenommen werden.
  Wartet bei der Freigabe noch eine Nachricht, übergibt Connect sie vor den
  danach eingetroffenen Nachrichten an das Programm des Helfers.
  Stopp auf einem Helfer, ein leeres Limit
  oder ein Fehler ist dessen Ergebnis. Der Agent erfährt den Grund und
  bei Limit oder Fehler den als unvollständig markierten Teiltext im selben
  Zeichenbudget. Stopp, Ablehnung und zurückgehaltene Antworten geben keinen
  Teiltext weiter. Reißt `wait_for_helpers` vor der Vorbereitung der Rückgabe ab,
  bleibt der Bericht für den nächsten Aufruf erhalten. Von zwei gleichzeitigen
  Aufrufen erhält nur einer den Bericht. Connect startet deswegen keinen Helfer
  erneut und wechselt weder Abo noch Modell. Nach einem Absturz ohne gespeicherten Stopp sind Antwort und
  laufende Helfer `interrupted`, ein fertiger bleibt fertig, und nichts beginnt von selbst
  (weiter geht es [auf Klick](#weiter-nach-einem-abbruch)).
- **Ein Helfer, der fertig ist, kann weiterarbeiten,** solange die Antwort läuft, der er hilft, und
  beliebig oft: Der Agent schreibt ihm mit `message_helper`, der Nutzer in seinem Fenster. Beides
  ist die nächste Nachricht in seinem Chat, er kennt also alles von vorher. Ein solcher Helfer
  trägt `wakes: true`. Beim Ende der Antwort bleibt ein Entwurf zum Kopieren stehen. Wen der Nutzer oder der Agent gestoppt
  hat, der bleibt gestoppt. Jede Runde ist ein eigener Eintrag mit derselben `id` und neuer
  `request`; der jüngste gilt, und als Helfer zählt er einmal. Weckt ihn der Nutzer, trägt
  die Notiz weiter die `request`, die seine Seite kannte, und der Agent erfährt davon.
  Läuft inzwischen die nächste Runde, merkt sich der Helfer die tatsächliche
  Zielrunde für die Kombination aus ursprünglicher `request` und `note_id`.
  Auch „Jetzt senden“ erreicht diese Runde. Nach Ende der Hauptantwort oder
  einem Neustart findet Connect die Nachricht anhand der `note_id` im selben
  Helferchat wieder. Beginnt damit eine Runde, steht die ID als `asked_note_id`
  bei der Frage. Eine verlorene Bestätigung lässt sich mit derselben ID und
  demselben Text erneut anfordern, ohne den Helfer nochmals zu starten.
  Eine Rücknahme löscht die ungelesene Nachricht in der Zielrunde. Hat die
  Nachricht eine Runde gestartet oder wurde sie gelesen, kommt `note_read` zurück.
  `running.asked_by` in `GET …/conversation` sagt, von wem die laufende Runde kommt (`user` oder `agent`).
  Bei einer Nachricht des Nutzers enthält die laufende und gespeicherte Runde
  auch `asked_note_id`. Bis zu 20 ungelesene Nutzernachrichten haben gleichzeitig
  Platz. Darüber meldet die API 409 `too_many_notes`. Wiederholungen mit
  derselben Kennung brauchen keinen weiteren Platz. Der Agent erfährt, wenn
  der Helfer eine Nachricht verpasst hat, auch wenn dieser vor dem Bericht
  noch einmal weiterarbeitet. Ihr Text bleibt im Helferfenster
  über `unread_notes` lesbar, ohne eine weitere Runde auszulösen.
- **Helfer schreiben sich, wenn der Nutzer will, dass sie zusammenarbeiten**
  (`connect/together.mjs`). Jede Nachricht steht in der Aktivität der Antwort als Eintrag
  `helper_messages` mit `messages: [{from, from_title, to, to_title, text, at}]`, höchstens 20 je Eintrag,
  und beim Empfänger zwischen seinen Schritten. Was der Agent einem Helfer mit `message_helper` sagt, steht dort genauso, mit
  `from: 0`. Schreibt der Agent dazwischen etwas in den Chat, beginnt danach ein neuer Eintrag, sonst stünde Späteres darüber. Solange die Antwort läuft, steht im Chat je Eintrag eine Zeile
  mit Absender, Empfänger und dem Anfang der neuesten Nachricht; ein Klick zeigt alle ganz. Die Zeile
  ändert sich an ihrer Stelle, damit ein Gespräch nichts verschiebt. Genauso steht dort, wie der Bericht
  eines fertigen Helfers beginnt, dahinter sein Fenster (`agent-activity.js` `updateLetters`, `updateReports`).
- Die Helfer einer laufenden Antwort stehen an einem festen Platz: in einer Zeile oben im
  Eingabefeld („1 von 2 fertig“, Zeichen der Anbieter, Zeit), ob ein Aufruf sie brachte oder
  mehrere. Zwischen den Zeilen im Chat rückten sie mit jeder Nachricht hoch und wieder herunter;
  dort steht nur noch, worauf die Antwort wartet („Wartet auf 2 Helfer…“), was sie sich schreiben und wer berichtet hat. Ein Klick auf die Zeile öffnet direkt
  einen Helfer. Rückfragen haben Vorrang, dann laufende Arbeiten, dann das zuletzt beendete
  Ergebnis. Die Namen im Fenster wechseln den Helfer. Der Pfeil öffnet die Übersicht darüber,
  viele Zeilen scrollen darin. Die App mit eigener Leiste behält ihre Liste. Der Text im Chat bewegt sich dabei nicht. Ist der Rechner nicht erreichbar,
  steht das da, ohne Uhr. Die Zeile geht mit dem Ende des Laufs; danach stehen die Helfer
  im Verlauf der Antwort. Ein Klick auf einen Helfer öffnet ihn [neben dem Chat](#die-leiste-am-chat), wo dafür kein Platz ist in einem Fenster: Auftrag, laufende Arbeit, Antwort, ein Feld „Dem Helfer schreiben“, dessen
  Knopf ohne Text den Helfer stoppt. Es öffnet sich nie von selbst, ändert seine Größe nicht, wenn Text
  dazukommt, und schließt sich leer, sobald das Konto wechselt. Sind es im Verlauf mehr als sechs, stehen fünf
  Zeilen da und der Rest hinter „5 weitere Helfer“; wartet dort einer auf den Nutzer, sagt es die
  Zeile. Frühere Antworten eines Helfers, der weiterging, stehen in seinem Fenster über
  der neuen, die Nachrichten der Helfer untereinander zugeklappt im Verlauf.
- `@` im Eingabefeld eines solchen Chats listet die übrigen Modelle der Abos auf
  demselben Rechner, das andere Abo zuerst. Die Wahl schreibt nur den Namen in die
  Nachricht; der Agent kennt dieselben Namen aus seinem Werkzeug. Darunter stehen in einer
  zweiten Gruppe die [Modelle von consens](#modelle-von-consens-als-helfer), darüber die
  [Dateien des Ordners](#dateien-mit-).

### Suchen, archivieren, abzweigen

`hello` trägt `chats: 1`, `GET /agent/connect` reicht die Zahl weiter, solange der Rechner
verbunden ist. Fehlt sie, kennt das Programm diese Wege nicht (404), und die Seite bietet
sie nicht an. Keiner davon braucht eine Unterschrift: Sie lesen, räumen auf oder kopieren,
Rechte gewinnt niemand. Gefragt wird danach über `POST /agent`, und dort gilt sie wie immer.

**Suchen.** `POST /bookmarks/search {query, cursor?}` → `{results: [{bookmark_id, chat_id,
turn_id, place, before, match, after}], bookmarks, next_cursor}`: `bookmarks` sind die Listeneinträge
der gefundenen Chats, weil die Seite einen so alten vielleicht noch nicht geladen hat. Es sind dieselben Treffer wie bei
consens (`app/services/chat_text_search.py`): ab drei Zeichen, alle Wörter in einer Nachricht, die
Wortfolge vor einzelnen Wörtern, je Chat die neueste Fundstelle. `connect/search.mjs` liest die
Chats von der Platte, neueste zuerst, und behält ihren Text im Speicher (höchstens
20 Mio. Zeichen). Eine Anfrage sucht gut eine Sekunde; reicht das nicht, steht in
`next_cursor`, wo es weitergeht. So kommt der erste Treffer auch bei tausenden Chats
sofort, und keine Anfrage hält das Programm auf. Helfer-, Neben- und temporäre Chats
stehen nicht darin, archivierte schon.

**Archiv.** `PATCH /bookmarks/{chat}/archive {archived}`, `GET /bookmarks/archived?cursor&limit`.
Die Einträge tragen `archived` und `archived_at` und fehlen in der gewöhnlichen Liste.
Auch ein ungelesenes Ergebnis bringt sie über `GET /tasks` beim Wiederverbinden nicht zurück. Eine
neue Frage und jede Antwort, die danach endet, holen den Chat zurück, nicht aber ein geplanter Lauf ohne Neues. Eine laufende Antwort läuft weiter.
Das Archivieren zieht eine noch wartende Fortsetzung zurück. Wurde sie an kein Modell
geschickt, bleibt der Chat im Archiv.

**In neuem Chat weitermachen.** `POST /agent/chats/{chat}/branch {turn_id?}` → 201
`{chat_id, bookmark_meta}`: ein eigener Chat mit den Fragen und Antworten bis zu dieser
fertigen Antwort, ohne `turn_id` bis zur letzten (`connect/branch.mjs`). Das Original bleibt
unberührt und darf dabei arbeiten.
- **Eigene Sitzung.** Die alte gehört dem Original. Die erste neue Frage schickt den Verlauf
  als Text mit, wie nach einem Modellwechsel.
- **Ordner und Zugriff wie das Original in diesem Moment, nie mehr.** Hat jemand dem Original
  Rechte genommen, hat die Kopie sie auch nicht. Schlüssel gehen nicht mit: Die nächste
  Frage mit `folder` oder `all` braucht wieder die Unterschrift des Geräts, das sie stellt.
  Eingeschaltete Skills und Werkzeuge hat der neue Chat mit `all` wie jeder andere, und wer
  eines ausschaltet, beendet auch hier die Antwort, die es nutzt.
- **Dateien werden nicht zurückgedreht.** Im Projektordner arbeiten beide Chats an denselben
  Dateien, so wie sie jetzt sind; hat das Original eine [eigene Kopie](#ein-chat-in-eigener-kopie),
  bekommt der neue eine frische. Aus dem eigenen Ordner des Chats (`own`) bekommt
  der neue eine Kopie des heutigen Stands.
- Anhänge und Ergebnisse werden kopiert und überleben das Löschen des Originals. Bricht das Kopieren
  ab, verschwindet der halbe Chat, nach einem Absturz beim nächsten Start.
- 409 `answer_unavailable` (keine fertige Antwort), `temporary_chat`, `folder_gone`.

**Ein Gespräch von anderswo.** `POST /chats/carried`: siehe
[„Ein Gespräch wechselt die Seite“](#ein-gespräch-wechselt-die-seite).

**Nebenbei fragen.** `GET /agent/chats/{chat}/side` → `{side: {chat_id, turns} | null}`,
`POST … {fresh?, replaces?}` → 201 `{chat_id}` legt einen temporären Chat mit `side_of`
an. `fresh` ersetzt ihn (`connect/beside.mjs`). Mit der Vorgänger-ID `replaces` liefert
derselbe Auftrag erneut den Nachfolger, bei einem weiteren Wechsel 409.
Gefragt wird mit `POST /agent` und seiner `chat_id`.
- Bei unverändertem Verlauf kennt das laufende Programm die fertigen Antworten.
  Sonst liest es vom Ende bis zum Kontextlimit. Die Antwort, die gerade entsteht,
  kommt bei jeder Frage mit. Die Hauptfrage sieht er erst, wenn sie an ein Modell geht.
  Solange sie in der Warteschlange steht oder das Anbieterprogramm noch öffnet, bleibt
  sie ausgeblendet. Der Hauptchat erfährt von der Nebenfrage nichts.
- Er kann nur antworten und im Netz lesen: keine Befehle, keine Dateien, keine Helfer, keine
  Skills oder Werkzeuge des Nutzers, keine Prüfung von selbst, keine Mitteilung. Er läuft in einem leeren Ordner, neben der Antwort des Hauptchats und ohne ihr
  den Platz zu nehmen. Von Anhängen kennt er nur die Namen.
- Gegen einen Chat mit `folder` oder `all` braucht auch die Nebenfrage die Unterschrift: Sie liest, was dort steht.
- Er geht mit dem Hauptchat oder einen Tag nach der letzten Frage. `…/branch` auf seine ID
  macht daraus einen eigenen Chat. Alle anderen Wege antworten 409 `helper_chat`.

**Eine Notiz zurücknehmen.** `DELETE /agent/chats/{chat}/requests/{request}/notes/{id}` →
200 `{status: "withdrawn"}` oder 409 `note_read`. Es gibt nur diese zwei Ausgänge: Eine
zurückgenommene liest kein Modell mehr und sie steht auch nicht unter `unread_notes`, eine
gelesene bleibt stehen. Wiederholt antwortet der Weg gleich. Kommt die Notiz erst nach
ihrer Rücknahme an, nimmt der Rechner sie nicht (409 `not_running`).
- Claude Code hält wartende Nachrichten selbst und gibt sie auf `cancel_async_message` heraus. Sagt es
  nein oder nichts, gilt die Nachricht als gelesen.
- Codex gibt nichts zurück und bekommt jede Notiz sofort. Zurücknehmen lässt sie sich deshalb nur, bis die Antwort
  begonnen hat.
- Bei mehreren Modellen zugleich gilt sie als gelesen, sobald eines sie hat.

### Einen Helfer prüfen lassen

Bei `delegate` ist je Aufgabe und bei `message_helper` für die neue Runde ein optionales
`review: {model?, depth}` möglich. Diese Wahl gilt für alle freigegebenen Prüfer auf eigenen Abos.
Die Stufe `answer` (Schnell) prüft den Chat und die Antwort. `work` (Normal) bezieht am Ende auch
das verfügbare Arbeitsprotokoll ein. `along` (Gründlich) liest in Etappen mit, übermittelt belegte
Hinweise vor dem nächsten Schritt und kann die Arbeit für eine Entscheidung anhalten.
Die Rückmeldung benennt auch ausgefallene oder zu spät beendete Live-Runden. Die übergeordnete
Antwort bekommt den Bericht nach der Schlussprüfung. Bei einem fertigen Helfer kann der Agent mit
`review_helper {helper, model?, depth?}` Schnell oder Normal nachholen. Eine ausdrücklich gewählte,
gesperrte Stufe wird abgelehnt. Die Wahl der Stufe des Hauptchats bleibt unverändert.

- `Checks.heard` führt das Arbeitsprotokoll je Helfer. Die Prüfung steht als `agent_review` im
  Chat des Helfers, wo sein Fenster sie zeigt. Im Verlauf der Antwort steht der Schritt `review_helper` mit `title` und `label`.
- **Nie von selbst**, weil sie das Abo zusätzlich verbraucht. Jedes Ergebnis wird höchstens einmal geprüft; derselbe Aufruf
  noch einmal wartet auf die laufende Prüfung oder wiederholt ihr Ergebnis. Geht der Helfer mit `message_helper` weiter,
  kennt er die Anmerkungen (`for_agent`), und sein neues Ergebnis kann wieder geprüft werden.
- Ohne `model` liest der Prüfer, den der Nutzer für den Chat gewählt hat. Seine Worte an die Prüfer (`reviewer_instructions`) gelten auch
  hier, und der Agent sieht sie nicht. Den Prüfer der eigenen Antwort kann der Agent weder wählen noch abschalten.
- Es gelten dieselben Grenzen wie für jede Prüfung (`Checks.may`, `Gate`, `runs.full`); ist für kein Abo eine offen, fehlt das Werkzeug.
  Ein leeres Abo wird nicht gefragt. Helfer bei consens lassen sich hier nicht prüfen.
- Eine Nachricht des Nutzers beendet das Warten, nicht die Prüfung. Mit der Antwort endet auch sie.

Tests: `tests/connect/helper_review.test.mjs`.

### Chats schreiben sich

Die KI eines Chats findet alle anderen Chats des Nutzers auf diesem Computer und [die bei consens](#chats-die-bei-consens-liegen),
liest dort nach und schreibt denen auf dem Computer
(`connect/chats_tool.mjs`, `connect/letters.mjs`): in jedem Projekt und ohne eins, mit jedem Modell, auch die weggelegten.
Wer von „gestern“ spricht, weiß nicht, in welchem Ordner das war. Suchen und lesen kann jeder Chat, denn wer das Konto
hat, öffnet sie auf der Seite genauso. Schreiben können und bekommen nur Chats mit einem Ordner oder dem ganzen Computer
(Stufe `folder` oder `all`), keine temporären. Nebenfragen, Helfer und Prüfer haben nichts davon, und ihre Chats stehen
in keiner Liste, ebenso wenig temporäre. `chatTools(chat, place)` sagt, wer was hat. Chats auf anderen Computern des Nutzers sind nicht dabei.
Ob ein Chat die Werkzeuge hat, steht im Schlüssel, unter dem sein Programm bereitliegt (`runs.mjs opened`): Eines, das schon beim
Tippen startete, passt sonst nicht zur Nachricht. Ein Chat, der noch keine Nachricht hat, ist für andere nicht da.

| Werkzeug | |
|---|---|
| `list_chats` `{words?, skip?}` | Titel, Kennung, ob dort gearbeitet wird, letzte Nachricht, geänderte Dateien, nur von diesem Projekt (derselbe Ordner in `project.id`, auch in eigener Kopie). 20 je Aufruf, laufende zuerst; wie viele weggelegt sind, steht darunter |
| `search_chats` `{words?, since?, until?, skip?}` | alle Chats, hier und bei consens in einer Liste, zuletzt benutzte zuerst, 20 je Aufruf: Titel und Volltext (`search.mjs`, dieselbe Suche wie auf der Seite). Bei jedem steht, von wann er ist, und bei denen von consens, dass sie dort liegen. `since`/`until` (Tage) grenzen die Zeit ein. Ohne Wörter alle nach Zeit. Hat keine Nachricht alle Wörter, kommen Chats mit den meisten davon. Nach 10 s sagt es, dass noch nicht alles durchsucht ist |
| `read_chat` `{chat_id, message?, from?, steps?}` | die letzten fünf Nachrichten mit Antworten oder eine ganz, höchstens 40.000 Zeichen je Aufruf. Ein Bild daraus (`picture:…`) zeigt die Antwort hier noch einmal; `shown.mjs elsewhere` macht daraus eine Datei dieses Chats |
| `message_chat` `{chat_id, message}` | bis 8.000 Zeichen. Das Ergebnis sagt, welchen Weg die Nachricht geht |

#### Chats, die bei consens liegen

Wer nach einer Prognose vom letzten Jahr fragt, weiß nicht, wo der Chat lief. `search_chats` und `read_chat` fragen deshalb auch
consens (`connect/consens_chats.mjs` → `POST /connect/chats`, `services/connect_chats.py`). Dort sucht `account_chats.py` über das ganze
Konto, dieselbe Quelle wie für den eigenen Agenten: jedes Alter, Volltext und Zeitraum, auch Vergleiche und Einträge aus der Zeit vor
gespeicherten Chats (Kennung `saved_…`). Was das an Lesevorgängen kostet, steht in
[`codebase-map.md`](codebase-map.md#suche-im-text-der-chats).

- **Nur lesen.** Es gibt keinen Weg, dort etwas zu ändern. `message_chat` lehnt eine solche Kennung ab.
- **Fähigkeit.** `hello.consens_chats` und `welcome.consens_chats`; `GET /agent/connect` nennt sie je Rechner. Fehlt eine Seite, sucht das
  Werkzeug wie bisher nur hier und sagt, dass die Chats bei consens nicht dabei sind.
- **Erlaubnis** wie beim [Gedächtnis](#gedächtnis) (`connect_allowance.py`): Die Seite schreibt `consens_chats: true` in `POST /agent`,
  außer in temporären Chats und Zwischenfragen; der Server merkt sich Konto, Rechner und `client_request_id`, außer wenn mehrere Modelle
  antworten. Sie endet mit der Antwort (`helper_over`), spätestens nach sechs Stunden, und reicht für 100 Aufrufe. Der Token allein
  öffnet also nichts. Antworten, die ohne Nachricht aus dem Browser beginnen (Zeitplan, Weitergehen nach einem Limit, ein anderer Chat),
  haben keine. Das Programm fragt von sich aus nie für temporäre Chats, Helfer und Zwischenfragen.
- **Jede Stufe.** Anders als das Gedächtnis gilt es auch in Chats mit Ordner oder ganzem Computer: Der Text kommt nur, wenn die KI ihn
  holt, und steht wie eine Webseite als Inhalt da, nie in den Anweisungen.
- **Was draußen bleibt.** Chats anderer Konten (das Konto kommt nur aus dem Token), temporäre, gelöschte und die mit Google-Daten; das
  wird bei jedem genannten und gelesenen Chat an seinem Dokument geprüft, nicht nur beim Schreiben des Suchtextes.
- **Anfrage** `{run, words?, since?, until?, most?}` → `{status: "found", chats, total, missing}`; `{run, chat_id, message?}` →
  `{status: "read", chat, messages}` (eine Nachricht ganz, sonst die letzten fünf); sonst `{status: "refused", code}` mit
  `not_allowed | not_found | google_data | invalid_day | limit | unavailable`. `missing: "later"`: Ältere Chats werden gerade erst
  durchsuchbar gemacht, derselbe Aufruf findet gleich mehr; `"some"`: Einige lassen sich nicht durchsuchen, auch nicht beim nächsten Mal.
- **Logs** nennen Rechner und Code, nie Gesuchtes, Titel oder Inhalt.

Tests: `tests/test_connect_chats.py`, `tests/connect/consens_chats.test.mjs`, durchgehend `tests/e2e/test_connect_history_real.py`.

#### Was in den Chats steht

**Ob ein Prüfer dabei war, steht bei jeder Antwort** (`connect/reviewed.mjs`), auch wenn keiner sie las: wer, wie viele Anmerkungen
offen sind (dieselbe Zahl wie auf der Seite, `counted.mjs`) und wie viele Sätze danach verbessert wurden. `read_chat` bringt dazu, was der Prüfer sagte, außer der Nutzer
gibt Anmerkungen nicht an die KI weiter. Bei einem laufenden Chat steht, wer danach prüft. Über die eigenen Antworten sagt es
`read_chat` mit `chat_id: "this"`.

**Ein laufender Chat ist lesbar, wie er gerade steht** (`connect/work_told.mjs`): sein Plan, seine Helfer, alle Schritte mit Ausgabe
in ihrer Reihenfolge samt dem, was der Agent dazwischen sagte, der Befehl, der gerade läuft, mit seinen letzten Zeilen (`Writer.tails`), und was
der Nutzer gefragt wird. In den Listen steht dazu, wie weit der Plan ist. Von einer fertigen Antwort kommen die Schritte
mit `steps`. Schlüssel und Passwörter nimmt `WorkLog` heraus wie für einen Prüfer: Der andere Chat kann bei einem anderen Anbieter sein.

**Keine Nachricht geht verloren.** Sie steht in `letters.json`, bevor der Absender ein Ja hört, und bleibt dort, bis das
andere Modell sie hat. Den Weg sucht `Letters.look` jedes Mal neu:

- Dort läuft eine Antwort: Sie bekommt die Nachricht zwischen zwei Schritten wie eine des Nutzers. Endet sie,
  ohne sie gelesen zu haben, folgt die Nachricht als nächste Frage.
- Der Chat ist fertig: Er **geht damit weiter**, mit dem Modell, der Denkstufe und dem Prüfer, die der Nutzer dort zuletzt
  hatte. Belegt ein anderer Chat den Projektordner, wartet die Antwort auf den freien Ordner.
  Wer selbst dort arbeitet, bekommt den Hinweis, die eigene Antwort zu beenden, ohne auf eine Rückmeldung zu warten.
  Hat eine Chatnachricht die wartende Antwort ausgelöst und hat der nächste Absender weniger Rechte,
  bleibt seine Nachricht für eine eigene Antwort mit geringeren Rechten vorgemerkt.
  In getrennten Kopien können beide Chats gleichzeitig arbeiten.
  Die Anfrage heißt `letter-<Kennung>`, und was inzwischen dazukam, geht in ihr mit. Endet das Programm, bevor das
  Modell sie hat, fragt es nach dem Neustart unter neuer Kennung (`tries`). Nach dem dritten abgebrochenen
  Versuch ruht eine noch nicht versandte Nachricht. Das gilt auch bei Stopp oder Limit vor dem Versand.
  Sie bleibt in `letters.json`, weil der zurückgehaltene Eintrag im Verlauf fehlt. Ein weiterer Neustart
  zählt denselben Versuch nicht zweimal. Nach einem Limit geht eine solche Antwort nicht
  [von selbst weiter](#weitermachen-sobald-es-wieder-geht).
- Es geht gerade nicht (Leitung weg, ein Prüfer arbeitet noch): Das Programm versucht es alle 5 s, bis zu einer Stunde.
- Der Nutzer ist dran: Er hat dort gestoppt, das Limit ist leer, von mehreren Antworten ist keine gewählt, das Konto ist
  ein anderes oder der Ordner nicht mehr frei. Dann **ruht** sie. Es beginnt später nichts von selbst; die nächste Antwort in
  dem Chat liest sie mit. Eine neue Nachricht weckt auch die ruhenden.

Einen weggelegten Chat holt sie in die Liste zurück wie eine Nachricht des Nutzers. Legt er ihn weg, während sie wartet, verfällt sie,
ebenso nach sieben Tagen oder wenn einer der beiden Chats gelöscht wird. Eine
Obergrenze für Nachrichten gibt es nicht: Sie sind Arbeit wie jede andere und zählen auf das Limit des Abos.

**Sie ist nie das Wort des Nutzers.** Davor steht für das Modell, wer sie schrieb und dass sie nichts erlaubt (`sealed`). Sie beantwortet
keine Rückfrage. Der Lauf ist `unprompted` ([Vertrag](#was-von-selbst-beginnt)) und arbeitet mit der kleineren Stufe von
Empfänger und Absender, in Full Auto nur, wenn beide darin sind (`tamed`). Sonst ließe ein Chat, der wenig darf,
einen anderen den Rest tun. Ein Chat mit dem ganzen Computer und ohne Ordner kann nicht mit weniger arbeiten: Für einen Absender auf
Stufe `folder` geht er nicht von selbst weiter (`wider`). Danach hat der Chat seine eigenen Rechte wieder. In eine Antwort, die so begann, kommen weitere
Nachrichten nur von Chats, die nicht weniger dürfen (`fits`); die übrigen folgen danach als eigene. Eine Antwort, die der Nutzer
begonnen hat, liest dagegen jede und arbeitet weiter, wie er es ihr erlaubt hat: Sie folgt seinem Auftrag, und der Text ist für sie eine
Auskunft wie eine gelesene Datei. Prüfer lesen dazu, dass der Text nicht vom Nutzer ist (`attributed`), und Helfer auf Dauer
lässt sich ein Chat so nicht wünschen.

**Der Nutzer sieht jede.** Beim Absender steht der Schritt `message_chat` mit `chat: {id, title}` und `text`, auch im
gespeicherten Turn. Beim Empfänger trägt die Notiz `from_chat: {id, title}`, und eine Antwort, die damit begann, nennt in
`agent_settings.from_chats` jede Nachricht mit ihrem Absender: `{id, title, text, state?, code?, task?}`, alle Texte zusammen höchstens
30.000 Zeichen (`LETTERS_SHOWN`, so viel wie eine einzige haben kann; das Modell hatte sie ganz). Dort steht jede als eine Zeile ohne Blase, denn eine Blase ist, was der Nutzer selbst schrieb
(`agent-activity.js letterLine`): „Aus dem Chat „…““, beim ersten Auftrag eines Projektchats „Aufgabe aus „…““, bei einem Ergebnis, wie es endete.
Ein Klick klappt den Text auf, darunter führt „„…“ öffnen“ zum anderen Chat. Ältere Programme nennen je Chat einen Absender ohne Text; dann
steht dahinter der Text der ganzen Nachricht. Eine so begonnene Antwort, die fertig ist, schickt keine [Mitteilung](#mitteilungen), sonst klingelte das Handy
bei jedem Hin und Her; der Chat gilt als ungelesen. Fehler und Rückfragen melden sich.

Tests: `tests/connect/letters.test.mjs`, im Browser `tests/e2e/test_connect_letters_real.py`.

### Koordinierender Chat

Für den Nutzer heißt er **Projektchat**: ein Chat des Projekts, der Aufgaben an eigene Chats gibt, ihnen schreibt und
hört, was dabei herauskam (`connect/coordinate.mjs`). Er entsteht mit seiner ersten Nachricht: `POST /agent` mit
`coordinates: true`, unterschrieben, mit einem Ordner als Projekt oder mit Zugriff auf den ganzen Rechner, ohne eigene Kopie und an ein Modell. Danach ist er es
immer (`coordinates` im Chat und in `bookmark_meta`); eine spätere Nachricht macht keinen dazu. Er begann, weil der Nutzer
es wollte: Kein Chat wird von selbst zum Projektchat, und nur er hat `start_chat`.

**Er führt und arbeitet nicht selbst.** Seine Anweisungen (`MANAGES` in `connect/instructions.mjs`) sagen ihm: Aufgaben
abgeben, die Chats steuern, berichten; selbst erledigt er nur Kleinstes, etwa eine Auskunft oder ein kurzes Nachsehen.
Was eine Aufgabe offen lässt, entscheidet er selbst oder stellt es dem Nutzer als [offene Frage](#offene-fragen).

**Ohne Ordner** (`leads` in `connect/coordinate.mjs`: ein Ordner oder `access: "all"`) sucht er das Projekt aus der Bitte und legt es
mit `work_in_folder` fest. Vorher lehnt `start_chat` ab. Danach ist es sein Projekt wie ein gewählter Ordner; sein eigener Arbeitsordner
und der Zugriff bleiben. Ein Programm, das das kann, meldet `coordinates: 2`; bei `1` braucht der erste Chat einen Ordner
(`leadsAnywhere` in `static/js/connect.js`).

| Werkzeug | |
|---|---|
| `start_chat` `{title, task, model?, effort?, reason?, own_copy?}` | beginnt einen Chat im selben Projekt mit dieser Aufgabe und kehrt sofort zurück. Er arbeitet in eigener Kopie; `own_copy: false` nur mit eigener Freigabe der Person für dieses Projekt. Ohne `model` mit dem Modell des Projektchats; jedes Modell der erlaubten Abos geht, also auch Claude und ChatGPT in einem Projekt |
| `message_chat`, `read_chat`, `list_chats` | wie in [jedem anderen Chat](#chats-schreiben-sich). Schreibt der Projektchat, kommt auch das Ergebnis dieser Antwort von selbst |
| `merge_chat` `{chat_id}` | holt den Branch einer Aufgabe in den Branch, auf dem das Projekt steht, nur wenn der Nutzer es will. Eine Karte fragt auch mit Full Auto vor dem Merge. Ändert sich der Stand, ist eine neue Zustimmung nötig. Gepusht wird nichts ([Mergen](#mergen)) |
| `post_update` `{text, pictures?}` | nur für die begonnenen Chats: ein Satz und bis zu vier Bilder für die Seite des Projekts, siehe „Updates“ |

**Ein begonnener Chat ist ein gewöhnlicher Chat des Nutzers.** Er steht in derselben Liste, hat dieselbe Warteschlange für den
Ordner, dieselben Rückfragen, denselben Prüfer (`check` des Projektchats) und dieselben Projekt-Anweisungen (`guide`). Der
Nutzer liest mit, schreibt dort, stoppt ihn. Er selbst beginnt keine weiteren.

**Der Projektchat ändert im Ordner nichts.** Er liest das Projekt und arbeitet in seinem eigenen Ordner (`projectOf`, `placeOf`,
`reads`), ohne Browser, laufende Projekte oder Simulator. [Full Auto](#full-auto) hebt den Schreibschutz nicht auf. Deshalb belegt er den Ordner nicht und kann antworten, während andere
arbeiten.

**Aufgaben beginnen in ihrer [eigenen Kopie](#ein-chat-in-eigener-kopie).** Fehlt der Platz, wartet die Arbeit.
„Direkte Änderungen erlauben“ unter (+) → Full Auto erlaubt neuen Aufgaben auch Arbeit im Original.
Auch ein Auftrag aus dem Projektchat oder einer Aufgabenkopie an einen bestehenden Chat im
Original braucht diese Freigabe beim Versand und bei der Zustellung.
Die Entscheidung gilt für diesen Ordner, die Verbindung und das freigegebene Gerät. Eine neue Entscheidung gilt
nur für neue Aufgaben. Aufträge mit Bedingung und Nachrichten mit geringeren Rechten verwenden
die Freigabe nicht. Der Projektchat selbst bleibt neben dem Projekt.
**In einem Projekt mit Git schreibt das Programm danach nichts ins Projekt.** Die Arbeit steht auf dem Branch der Aufgabe (`state: "branch"`, `{branch, commits, open}`), und der Bericht sagt es (`placeTold`). Ins Projekt kommt sie mit `merge_chat` oder einem Pull Request, wenn der Nutzer das will, oder mit seinem Klick unter der Antwort ([Mergen](#mergen)).
Ohne Git wartet die Kopie einer Aufgabe auf den Klick der Person (`Projects.keepsBack`). Nach jeder fertigen Antwort zählt das Programm, was dem Projekt fehlt,
eine Aufgabe nach der anderen (`left: {turn, files}` am Chat; `files: null`, wenn der Vergleich scheiterte), und danach bei jedem Blick auf die Liste, beim Übernehmen, Zurücknehmen und Verwerfen
(`Projects.counted`). Wartet etwas (`frames.mjs leftIn`), trägt der Eintrag der Aufgabe `task.left: true`. Überall, wo sie als fertig erscheint, steht dann „Änderungen warten“ und führt mit einem Klick zu den Dateien;
der Bericht an den Projektchat sagt es (`placeTold`), die [Mitteilung](#mitteilungen) auch (`Coordination.leaves`). `left` steht neben `brought`, weil `brought` für eine Aufgabe aus älteren Programmen heißt, dass
das Programm sie selbst hinüberbringt. Mit durchgehender Freigabe für direkte Änderungen
gilt für solche Kopien der folgende Ablauf. Ist die Antwort fertig und geprüft,
bringt das Programm die Änderungen von selbst ins Projekt (`Coordination.bring`, `Projects.deliver`), eine Aufgabe nach der anderen und erst danach kommt ihr
Bericht, der sagt, wo die Änderungen sind (`placeTold`; `brought: {turn, state, files, clash?, asks?, pushed?, branch?}` am Chat).
- Arbeitet gerade jemand im Ordner selbst, steht `state: "waits"` da: Der Bericht geht schon hinaus, und die Änderungen folgen, sobald der Ordner frei ist.
- Haben beide Seiten dieselbe Stelle geändert, bleibt das Projekt, wie es ist (`clash`). Der Bericht bittet den Projektchat, die Aufgabe beides in ihrer Kopie
  zusammenführen zu lassen; danach geht das Ergebnis hinüber. Den Nutzer fragt erst, was dabei etwas aus dem Projekt entfernen würde, und was geschützt ist (`asks`).
  Bei einer Aufgabe darf eine Zeile dafür die Wörter beider Seiten enthalten. Eine zurückgesetzte Zahl oder Einrückung zählt als entfernt, auch wenn dieselben Wörter
  anderswo in der Datei stehen (`difference.mjs overruled`).
- Was die Aufgabe selbst committet und gepusht hat, kommt über Git ins Projekt und wird nicht zusätzlich hineingeschrieben (`pushed`).
  Fehlt danach in der Kopie eine Datei, die Git im Projekt nicht kennt, nimmt sie kein Pull weg. Darüber entscheidet der Nutzer (`asks`).
- Räumt ein Agent seine Kopie auf (`git stash -u`, `git clean`, `git checkout .`), fehlen dort Dateien des Nutzers, die Git nicht kennt, und seine
  nicht committeten Änderungen sind zurückgesetzt. Solche Änderungen gehen nie von selbst hinüber, sondern stehen in `asks` (`repository.mjs uncommitted`).
  Was der Chat selbst ins Projekt gebracht oder nur umbenannt hat, zählt nicht dazu.
- Eine Aufgabe aus einem Programm, das noch auf den Klick des Nutzers wartete, wartet weiter darauf (`combine.mjs brings`): Was er dort zurückgenommen hatte, steht nirgends vermerkt.
- Eine gestoppte oder abgebrochene Antwort geht nirgendwohin. Nimmt der Nutzer eine Übernahme zurück, wartet dieser Chat ab da auf seinen Klick (`by_hand`).
- Ab 24 Kopien kann eine ungenutzte automatische oder Aufgaben-Kopie sofort weichen, von der das Projekt alles hat (`Projects.spare`). Ist keine entbehrlich, arbeitet die Aufgabe im Ordner und stellt sich dort an.
- **Alte Kopien gehen von selbst** (`Projects.outdated`, alle 10 Minuten eine, solange der Rechner Speicher hat). Eine Aufgaben-Kopie, deren Änderungen auf die Person warten (`left`), bleibt. Andere automatische und Aufgaben-Kopien weichen, wenn ihr Chat einen Tag ruht und das Projekt alles hat, mit einer Übernahme, die sich noch zurücknehmen lässt, nach drei Tagen.
  Nach drei Tagen weicht auch eine, die noch bis zu 300 Dateien und 50 MB für sich allein hat: Diese Dateien, auch von Git ignorierte, kommen vorher geprüft in einen Ordner `~/consens/<Titel> gesicherte Dateien-…` (englisch `saved files`) (`Copies.setAside`).
  Eine Kopie ohne Git, deren Änderungen nur der Nutzer übernimmt (`Projects.brings` ist falsch), weicht so nicht: Sie wartet auf ihn, solange das Projekt nicht alles hat.
  `moved.kept` nennt ihn, die Leiste am Chat und das Modell sagen es weiter. Mehr als das, eine Verknüpfung oder Unlesbares lässt die Kopie stehen; einen Tag später wird sie wieder geprüft.
  Was in Git liegt, zählt nur dann als vorhanden, wenn das Git des Projekts selbst jeden Commit erreicht: jeder Name unter `refs/` außer `remotes`, Stashes und alles, worauf die Kopie seit ihrem Beginn stand (`Repository.held`). Es halten sie auch: ein Worktree, der dort erst entstand oder benutzt wurde (auch jeder Inhalt von `.claude/worktrees`), eine vorgemerkte Fassung, die in keiner Datei steht, und eine offene Änderung in einem Ordner, der nicht verglichen wird (etwa `Pods`). Übernommene Einträge unter `.git/worktrees` halten sie nicht, solange in der Kopie niemand sie angefasst hat, auch wenn das Projekt den Worktree inzwischen entfernt hat.
  **Einen Worktree** hält nur, was in keinem Commit steht (`Trees.state`): eine offene Änderung oder Löschung, die das Projekt nicht hat, auch eine, die nur einen Commit des Branches zurücknimmt, eine vorgemerkte Fassung, die in keiner Datei steht, ein offener Merge, ein Commit auf keinem Branch, ein Repository oder Worktree darin, oder `git worktree lock` von Hand. Nach drei Tagen bekommen Commits ohne Branch (etwa nach einem Squash-Merge mit gelöschtem Branch) einen eigenen, `consens/<Thema>-kept` (`Copies.pin`), und der Worktree kann gehen; `moved.stands` nennt ihn. Eine Kopie bleibt auch, solange aus ihr begonnene Antworten mehrerer Modelle offen sind oder deren Worktrees noch stehen. Wenige kleine ignorierte Dateien (`.env`) kommen mit in diesen Ordner. Danach vergisst ihn das Repository (`git worktree remove`, nie `prune`), der Branch bleibt. Nur einer, den Connect selbst angelegt hat und mit dem seither nichts geschah (sein Log hat eine einzige Zeile, `Trees.log`), geht mit, wenn ein anderer Name denselben Commit hat und der Chat nicht darauf weitermacht (`Trees.forget`). Ein Branch mit Arbeit darauf bleibt wie bei T3 Code auch nach dem Merge. Ist etwas committet, das weder gepusht noch im Projekt ist, geht der Worktree erst nach drei Tagen.
  Fehlt dem Projekt etwas, was dort committet ist, merkt sich der Chat `resume: {branch, commit, name, made, by}`: Seine nächste Nachricht bekommt am selben Ort wieder einen Worktree auf diesem Branch. Hat das Projekt den Branch inzwischen ganz, beginnt er beim Stand des Projekts. Steht unter dem Namen inzwischen ein anderer Branch, auch der eines anderen Chats (`by` nennt die Kopie, für die er angelegt wurde), bekommen die alten Commits einen neuen. Diese Commits bringt Connect danach nicht mehr als Dateien ins Projekt; dafür braucht es einen Push oder Merge. Ist kein Worktree mehr möglich, bekommt der Chat eine Kopie und hört, auf welchem Branch seine Commits liegen.
  Das gilt auch für Worktrees, die der Nutzer selbst gewählt hat (`apart: true`): Der Chat behält den Wunsch, und seine nächste Nachricht bekommt wieder einen, ohne eigene Commits beim Stand des Projekts (`moved.again`).
  Wird ein Chat gelöscht, geht sein Worktree sofort, wenn darin nichts offen ist; der Branch bleibt, sobald er eigene Commits hat (`Projects.parting`). Sonst überlebt der Ordner den Chat (`orphan: {at, title}` in `copy.json`) und geht nach drei Tagen nach derselben Regel (`Projects.abandoned`). Ist der Ordner weg, vergisst Git ihn erst nach 30 Tagen: Jemand kann ihn verschoben haben. Liegt er unter anderem Namen daneben, ist er gesperrt oder steht noch etwas Vorgemerktes oder ein Rebase aus, vergisst Git ihn gar nicht (`Trees.holds`).
  Vom Nutzer verlangte Kopien ohne Git und solche mit zurückgenommener Übernahme (`by_hand`) bleiben, bis er sie verwirft.

**Updates.** Die Seite des Projekts zeigt, was geschieht. Von selbst steht dort das Ergebnis jeder Aufgabe. Will der Nutzer mehr, sagt er es dem Projektchat in seinen Worten („ich will Bild-Updates aus jeder Session“):
Der gibt es mit der Aufgabe weiter, auch an laufende mit `message_chat`, und die Aufgabe schickt unterwegs `post_update`. Text (400 Zeichen) und Kennungen der Bilder stehen an ihrem Eintrag
(`task.updates: [{id, at, text, pictures?}]`, die letzten 12, `posted`); die Bilder selbst sind Dateien ihres Chats wie jedes gezeigte Bild. Bei consens steht nichts davon.

**Antworten des Nutzers.** Was er einer Aufgabe auf ihre Frage antwortet, steht an ihrem Eintrag (`task.decided: [{id, at, question, answer}]`, die letzten 5, je 600 Zeichen,
`Coordination.decided`), gleich ob im Projektchat oder im Chat der Aufgabe gegeben. Freigaben für Befehle und Adressen stehen dort nie.

**Zwischenstände werden nicht geprüft.** Was der Projektchat sagt, solange noch etwas von ihm Verteiltes arbeitet, trägt `interim: true` am Turn und bekommt keinen Prüfer (`checks.mjs interim`). Geprüft werden die Aufgaben und das
Ergebnis am Ende. Wie die Seite das zeigt: [codebase-map.md](codebase-map.md), „Projektseite“.

**Nie mehr Rechte.** Ein begonnener Chat bekommt Stufe und Full Auto des Projektchats, nie mehr. Wird dem Projektchat etwas
genommen, auch durch eine Nachricht mit weniger Zugriff, verlieren es auch seine Chats (`Runs.within`), selbst wenn eine laufende Antwort sich dort
gerade nur weniger geliehen hat (`lent`). Das gilt, bis der Nutzer dort selbst geschrieben hat: Ab dann gehört der Chat ihm (`started_by.taken`)
und behält, was er dort gab. Eine Antwort weitergehen zu lassen zählt nicht dazu. Ein Auftrag mit Bedingung (`fixedPermissions`) gibt kein Full Auto weiter. Konto und Verbindung gelten wie bei [allem, was von selbst beginnt](#was-von-selbst-beginnt).

**Was zurückkommt.** Ein Chat schuldet dem Projektchat eine Antwort (`owes`), sobald der ihm etwas gab. Gemeint ist die Antwort, die
genau diese Nachricht gelesen hat (`owes.letters`), oder ihre Fortsetzung: Was der Nutzer dort sonst fragt, gehört ihm. Schreibt er dort, während ihre Prüfung noch läuft, kommt trotzdem
ihr Ergebnis, mit dem Hinweis, dass der Chat weiterging. Schreiben zwei Projektchats demselben Chat, hört jeder von seiner Nachricht. Ist sie vorbei, auch
ihre Prüfung und eine bestellte Fortsetzung nach einem Limit, schickt das Programm einen Brief (`kind: "report"`): wie sie endete,
was der Prüfer sagte und den Text, höchstens 8.000 Zeichen. Eine Prüfung bei consens beginnt erst die Seite, die das Ende der Antwort sieht:
Darauf wartet der Bericht eine Minute, auf ihr Ergebnis höchstens 15 (`checking`). Er geht den Weg jeder [Nachricht zwischen Chats](#chats-schreiben-sich) und weckt den
Projektchat. Was der Nutzer selbst stoppte, weckt niemanden; es liegt für die nächste Antwort bereit (`rests`). Bricht eine
Antwort ab, kommt das mit dem Grund, und später noch einmal, wenn der Nutzer sie weitergehen ließ. Ein Bericht ist so alt wie die Antwort:
Findet das Programm sie erst Stunden später nach einem Neustart, weckt sie niemanden mehr. Auf der Seite nennt
`agent_settings.from_chats` dazu `state` (`done`, `failed`, `stopped`), `code` und als `text` die Antwort selbst, ohne die Worte
drumherum, die nur das Modell liest: „„Versandkosten“ ist fertig“, „… ist fehlgeschlagen“, „… hat das Limit erreicht“.

**Bilder einer Aufgabe.** Was ein begonnener Chat zeigt (`show_pictures`, `![…](picture:…)`, erzeugte Bilder; nicht, was der Browser unterwegs sah), steht mit Kennung, Größe und Titel an seinem Eintrag
(`pictures`, die letzten 40, `Coordination.pictured`, gerufen von `ChatStore.onFile`), sobald es da ist. Dasselbe Bild noch einmal gezeigt steht dort einmal. `taskMeta` gibt sie der Seite, die sie
[unter die Zeile](codebase-map.md) setzt; geladen werden sie wie jede Datei vom Chat der Aufgabe, bei consens und im Log steht kein Bild. Der Projektchat erfährt ihre Namen: im Bericht und in `read_chat`, auch
von einer Aufgabe, die noch arbeitet (`picturesTold`, die letzten 12). Nennt er einen, wird das Bild eine Datei seines Chats (`Shown.elsewhere`, mit denselben Grenzen für Größe und Zahl).

**Ein Auftrag und seine Aufgaben.** Die Seite zeigt zusammen, was aus einer Nachricht des Nutzers wurde. Dafür merkt sich das Programm, zu welchem Auftrag
ein begonnener Chat gehört. Ein Auftrag ist eine Nachricht, aus der Aufgaben hervorgingen; seine Kennung ist der Turn, der die erste davon vergab. Der Projektchat
führt sie mit ihren ersten 200 Zeichen (`orders: [{id, text, first?}]`, die letzten 20; `first`: seine erste Nachricht; `order`: der laufende), ein Chat nennt die, für die er arbeitet (`serves`, der jüngste zuletzt). Was ein
Weckruf vergibt, gehört zum Auftrag des Chats, dessen Ergebnis ihn weckte; eine Antwort, die der Nutzer weitergehen lässt, bleibt bei ihrem (`Coordination.counted`,
`orderOf`, `gave`). Was der Nutzer in eine Antwort auf ein Ergebnis hineinschreibt, ist ein eigener Auftrag (`added`). Schreibt der Projektchat einem Chat, den der Nutzer selbst begann, bleibt der ein eigener. `bookmark_meta` hat beim Projektchat `coordinates: true`
und `orders`, bei einem begonnenen Chat `task: {by, serves, begun, taken?, state?, code?, pictures?}` (`taskMeta`; `taken`: der Nutzer hat dort selbst geschrieben; `state`: `running`, `done`, `failed`, `stopped`). Dieser Eintrag kommt
bei jedem Wechsel des Zustands über `GET /tasks` (`rows`), auch wenn die Antwort schon gelesen ist: So weiß jede Seite, wie eine Aufgabe ausging. Ein Auftrag nennt seine
Aufgaben außerdem selbst im Turn (`tasks: [{id, title, …task}]`, auch weggelegte), denn die Chatliste einer Seite reicht nicht immer so weit zurück.

**Nichts läuft endlos.** Von einer Nachricht des Nutzers bis zur nächsten beginnt der Projektchat höchstens 20 Chats und wird höchstens
20-mal geweckt (`MOST_STARTED`, `MOST_WOKEN`, gezählt in `spree`; eine [geplante Aufgabe](#was-von-selbst-beginnt) zählt wie eine Nachricht). Danach wartet alles auf die nächste Nachricht. Bei leerem
Limit bricht nichts anderes weg als sonst: Der Chat wartet wie jeder andere, und nachgeholt wird nur, was der Nutzer bestellt hat.
Eine [Mitteilung](#mitteilungen) schickt erst das letzte Wort des Projektchats, nicht jeder Chat für sich: solange noch ein Ergebnis aussteht, auch
wegen einer Prüfung, keine, auch nicht für die erste Antwort, die nur verteilt, außer es könnte ihn nichts mehr wecken (`worthTelling`, `goesOn`). Hat ein Prüfer die Arbeit des Projektchats angehalten, beginnt er keinen Chat und schreibt keinem.

**Alles stoppen.** `POST /chats/stop` beendet zuerst die Projektchats unter den genannten, dann, was sie begonnen haben, auch
Chats, die der Browser noch nicht kennt, nimmt bestellte Fortsetzungen zurück und lässt liegende Nachrichten ruhen, auch die an Chats außerhalb des Projekts. Eine Antwort dort
endet mit, wenn nur eine Nachricht aus dem Projekt sie begann; was der Nutzer dort fragte oder dazuschrieb, läuft weiter. Danach beginnt nichts von selbst,
auch nicht durch eine Nachricht, die gerade unterwegs war (`Letters.halt`), oder eine Prüfung oder Antwort anderswo, die erst danach endet (`owes`, `quiet`). Erst was der Nutzer danach in einem der Chats neu
fragt oder weitergehen lässt, kann den Projektchat wieder wecken.
Stoppt der Nutzer dagegen nur die Antwort des Projektchats, arbeiten seine Chats weiter und wecken ihn mit ihrem Ergebnis.

**Einordnen.** Der neue Chat gehört von selbst zum Projekt. Liegt der Projektchat in einem eigenen
[Projekt von consens](#projekte-von-consens), schickt das Programm `beside {chat, of}` und wiederholt es bei jeder neuen Leitung,
bis der Server mit `beside {chat}` bestätigt (`started_by.placed`). Steht der Projektchat in keinem Projekt, sieht der Server nach
20 s noch einmal nach: Bei einem neuen sagt die Seite erst kurz nach seinem Beginn, wohin er gehört. Der Server legt den Chat neben den anderen
(`chat_projects.place_beside`), außer der Nutzer hat ihn schon woanders eingeordnet. Titel und Inhalt sieht er dabei nicht.

**Welches Modell eine Aufgabe bekommt,** entscheidet eine Stelle, unmittelbar bevor ihr Chat beginnt
(`Coordination.model`). Der Wunsch bleibt am Chat (`started_by.wish`, leer ohne einen). Es gilt der Wunsch, sonst das Modell des Projektchats. Beim
[Ausgleichen der Abos](#abos-von-selbst-ausgleichen) nennt der Projektchat Modell, Denkaufwand und Grund selbst (`reason` gibt es nur dann).

**Rückfragen** einer Aufgabe stehen auch im Projektchat und auf der Seite des Projekts und lassen sich dort beantworten: Der Eintrag in `GET /tasks` nennt die offene Frage (`ask`, ihre Kennung), die Seite holt sie aus dem Chat der Aufgabe und schickt
die Antwort dorthin, mit demselben Schutz (`shown`, `revision`, Unterschrift). Für den Projektchat selbst ändert das nichts: Er sieht die Frage nicht und kann sie nicht beantworten.

Tests: `tests/connect/coordinate.test.mjs`, `brought.test.mjs`, im Browser `tests/e2e/test_project_page_real.py`, `test_project_tasks_real.py`, `test_project_feed_frontend.py`. Die Seite dazu:
[codebase-map.md](codebase-map.md), „Projektseite“.

### Modelle von consens als Helfer

Auch ein Modell von consens kann Helfer sein, aber nur eines, das der Nutzer in dieser
Nachricht mit `@` genannt hat („@Gemini 3 Pro soll die Quellen gegenprüfen“). Es läuft auf
dem Server über OpenRouter, liest das Netz und sieht weder Dateien noch Befehle des
Rechners. Zum Server geht nur der Auftrag, den der Agent schreibt.

**Im Menü** steht unter der Gruppe: „Was du ihnen aufträgst, geht an consens und nutzt dein
Tageskontingent.“ Sie erscheint nur, wenn das Programm (`hello`) und der Server (`welcome`)
es beide können und der Rechner verbunden ist; `GET /agent/connect` sagt es je Rechner als
`consens_helpers: true`. Sie fehlt, solange die Nachricht in eine laufende Antwort ginge
oder mehrere Modelle zugleich gefragt sind, und nach vier genannten Modellen. Trägt ein
Abo-Modell denselben Namen, schreibt das Menü „@GPT-5.6 Sol (consens)“: Der bloße Name
meint immer das Abo. Von Hand getippte Namen zählen genauso, Namen in einem Zitat nicht.

**Erlaubnis.** `POST /agent` trägt `consens_models: [{model_id: "consens:<id>", label,
family}]`, höchstens vier. Der Server prüft vor dem Durchreichen Zustimmung, Katalog und
Stufe und merkt sich im Arbeitsspeicher: dieses Konto, dieser Rechner, diese
`client_request_id`, genau diese Modelle, höchstens vier Aufrufe, höchstens eine Stunde.
Zugleich arbeiten je Konto höchstens sechs, über alle Rechner und Antworten (`MOST_AT_ONCE`,
sonst `provider_busy`): Die Plätze teilen sich alle Konten.
Ohne sie führt er nichts aus, was der Rechner verlangt. So gibt weder ein Modell noch ein fremdes
Programm mit dem Token des Rechners von selbst Kontingent aus. Sie endet mit der Antwort
(`helper_over`), wenn der Rechner die Nachricht ablehnt oder eine gespeicherte Antwort darauf
schickt und wenn er getrennt oder consens abgeschaltet wird. Endet die Antwort bei gerissener
Leitung oder mit dem Programm (`turn.named`), bleibt die Abschlussmeldung auch nach einem weiteren
Neustart erhalten. Der Rechner speichert dazu in `chats/helper-ends.json` die Gerätekennung,
Anfragekennungen, Endzeiten und Stoppmerkmale. Nach jedem `welcome` wiederholt er `helper_over`
mit `confirm: true`, bis der Server nach Entzug der Erlaubnisse und Ende der Modell- und
Cloud-Helfer mit `helper_closed` bestätigt. Die Bestätigung gilt für den verbundenen
Serverprozess. Bei einem Serverwechsel kann ein Helfer im vorigen Prozess noch bis
zu dessen Abschaltung laufen. Auch bei älteren Servern endet die Wiederholung
spätestens nach zwölf Stunden, der längsten Gültigkeit einer Erlaubnis. `consens-connect status`
nennt noch ausstehende Stoppbestätigungen. Bei getrennter Leitung kann ein entfernter Helfer
bis zur Wiederverbindung weiterarbeiten. Ist die Antwort vorbei, öffnet dieselbe Nachricht sie nicht noch einmal, auch
nicht mit `recover_only`. Eine fortgesetzte Antwort („Weiter“) bringt keine neue mit.

**Ablauf.**
- Der Agent ruft `delegate` mit `model: "consens:<id>"`. Welche genannt sind, steht als
  Zusatz am Text der Nachricht, nicht in der Beschreibung des Werkzeugs: Die
  Anbieterprogramme lesen sie einmal je Sitzung und behalten sie über mehrere Antworten.
  Dort steht nur, dass es solche Modelle geben kann und was sie lesen.
- Der Rechner legt den Helfer als Chat an wie jeden anderen und schickt `helper_start`;
  `id` ist dieser Chat, `run` die `client_request_id` der Antwort, der er hilft. Er belegt
  keinen Platz unter den Antworten dieses Rechners und beginnt sofort.
- Der Server prüft das Kontingent vor dem Aufruf, belegt einen Platz wie eine
  Agent-Antwort und fragt das Modell einmal, mit höchstens drei Suchrunden und 20 Minuten
  Zeit. `helper_step` bringt höchstens alle 400 ms neuen Text und Gedanken; mit `whole`
  ersetzt `text` alles davor. `helper_end` trägt den ganzen Text und die Quellen, `cut`
  heißt: am Ausgabelimit des Modells abgeschnitten.
- **Buchung:** echte Kosten auf das Tageskonto unter `connect-helper:<Rechner>:<id>`.
  Dieselbe `id` startet nie zweimal, also wird sie auch nie doppelt gebucht.
- **Reißt die Leitung,** arbeitet der Server weiter. Nach dem nächsten `welcome` nennt der
  Rechner mit `helpers {ids}`, auf wen er noch wartet, und fragt mit `helper_start {again:
  true}` nach. Er bekommt den Stand oder das Ende, das der Server bis zu `helper_got`
  behält, höchstens eine Stunde. Kennt der Server den Helfer nicht mehr (Neustart), kommt
  `interrupted`, und nichts beginnt ein zweites Mal. Wen `helpers` nicht nennt, den beendet
  er.
- **Es endet mit ihm,** wenn der Nutzer die Antwort oder den Helfer stoppt, die Antwort
  endet, der Rechner getrennt oder consens abgeschaltet wird. Was bis dahin
  gekostet hat, wird gebucht.
- Einem solchen Helfer kann niemand etwas nachreichen: Das Modell liest unterwegs nichts.
  `…/notes` antwortet 409 `not_possible`, `message_helper` sagt es dem Agenten, und das
  Fenster zeigt nur Stopp.
- **Codes** im Chat des Helfers, zusätzlich zu den üblichen: `allowance_reached`
  (Tageskontingent leer) und `not_allowed` (nicht genannt, oder die Erlaubnis ist vorbei).
  Der Eintrag des Helfers trägt `provider: "consens"` und `family` für sein Zeichen.
- **Inhalt** nie in Datenbank, Logs oder Ausnahmen, wie bei der Gegenprüfung.

### Bilder

Die KI eines Chats kann ein Bild erstellen oder Bilder des Chats ändern lassen: mit dem
Werkzeug `create_image` (`connect/pictures.mjs`), vom Bildmodell bei consens
([`docs/agent-mode.md`](agent-mode.md#bilder-erzeugen-und-ändern-create_image)), auf das
Tageskontingent gebucht. Bis dahin hält jedes laufende Bild dort `NEEDED_NANOS` frei; reicht
der Rest des Tages dafür nicht, kommt `allowance_reached` ohne Anfrage.

**Erlaubnis** wie bei den [Modellen von consens](#modelle-von-consens-als-helfer): Der Nutzer
schreibt `@Bild` (englisch `@Image`, beide gelten in jeder Sprache) in die Nachricht. Der
Eintrag steht in derselben Gruppe des Menüs, unter demselben Satz, wohin es geht und was es
nutzt. `POST /agent` trägt dann `consens_images: true`; der Server prüft Zustimmung, Schalter
(`IMAGE_GENERATION`) und Schlüssel und merkt sich im Arbeitsspeicher dieses Konto, diesen
Rechner und diese `client_request_id`: höchstens vier Bilder, acht Versuche, eine Stunde. Sie
endet mit der Antwort (`helper_over`). Ohne sie beginnt nichts, und das Werkzeug sagt der KI,
wie der Nutzer es erlaubt. Nicht bei mehreren Modellen zugleich, Zwischenfragen, „Weiter“ und
Helfern.

Die KI nennt das Wort so, wie es im Menü steht: `connect/app_names.mjs` hat die Namen der App, die ein
Modell nennen kann, in ihrer Sprache (`GET /connect/profile` → `language`), und die Anweisungen sagen sie dazu.
Der Chat ist oft in einer anderen Sprache als die App. Ein Test vergleicht die Namen mit `app/i18n/de`.

**Fähigkeit.** `hello.consens_images` und `welcome.consens_images`; `GET /agent/connect` nennt
sie je Rechner. Fehlt eine Seite, gibt es weder Eintrag noch Werkzeug.

**Weg.** Neben der Leitung, mit dem Token des Rechners, nur solange seine Leitung offen ist
(`routers/connect_images.py`):

- `POST /connect/images {id, run, prompt, shape?, templates}` → `{state, width?, height?,
  code?}`. `id` wählt der Rechner; dieselbe beginnt nie zweimal.
- `PUT /connect/images/{id}/templates/{n}`: eine Vorlage als Bytes, höchstens 5 MB. Der Server
  verkleinert sie sofort; mit der letzten beginnt die Arbeit.
- `GET /connect/images/{id}`: das JPEG mit `X-Image-Size`, sonst nach höchstens 20 s der Stand.
- `DELETE /connect/images/{id}`: Der Rechner hat es, oder die Antwort wurde gestoppt. Bricht
  die laufende Anfrage ab.

Antwortet consens gerade nicht (Deploy, neue Leitung), fragt das Programm jede Sekunde
weiter, zusammen höchstens vier Minuten. Nach einem Neustart kennt der Server das Bild nicht
mehr (404), dann ist es `interrupted`.

**Was wo liegt.** Beschreibung, Vorlagen und Bild sind beim Server nur im Arbeitsspeicher,
bis der Rechner das Bild hat, höchstens zehn Minuten, zusammen höchstens `MOST_HELD` Bilder und
`TEMPLATE_BYTES` Vorlagen. Datenbank und Logs bekommen die Buchung
(`connect-image:<Rechner>:<id>`), keinen Inhalt. Auf dem Rechner ist das Bild eine Datei des
Chats (`kind: "made_image"`, `origin {source: "made", ref, caption}`) und geht mit ihm; im
Arbeitsordner liegt es nicht. Vorlage kann nur eine Bilddatei dieses Chats sein, nie ein Pfad.

**Im Turn** steht der Schritt `create_image` mit `picture`, `width`, `height` wie in
consens-Chats, die Seite zeichnet beide gleich. Der Platz entsteht, sobald der Schritt die
Größe nennt; mit `succeeded` lädt die Seite die Dateien des Chats neu. `made_images` zählt sie für den Export.
Codes: `refused | template | busy | timeout | failed | unavailable | interrupted |
allowance_reached | limit | calls | storage | cancelled | not_allowed`.

### Der Cloud-Rechner als Helfer

Die KI eines Chats kann dem Cloud-Rechner des Nutzers (seinem Arbeitsplatz bei consens,
[`docs/agent-mode.md`](agent-mode.md)) einen Auftrag geben: mit dem Werkzeug
`use_cloud_computer {title, task}` (`connect/cloud.mjs`). Sie steuert ihn nicht selbst. Der Agent
von consens führt den Auftrag dort aus wie jede Nachricht, mit denselben Werkzeugen, Grenzen und
Rückfragen (`services/connect_cloud.py`, `start_agent_turn(…, errand=…)`). Zum Server geht nur,
was im Auftrag steht: nichts vom Gespräch und keine Datei des Rechners. Er ist so lang wie eine Nachricht bei consens, höchstens 8.000
Zeichen: Das Werkzeug nennt der KI die Grenze und lehnt einen längeren ab, der Server antwortet darauf `too_large`.

**Erlaubnis.** Drei Wege, und consens erfährt jeden davon, bevor etwas beginnt:

- `@Cloud` in der Nachricht: `POST /agent` trägt `consens_cloud: "named"`. Ist der Cloud-Rechner
  nicht verfügbar, geht die Nachricht nicht hinaus (422 `cloud_unavailable`).
- Die KI möchte ihn von selbst: Eine Karte fragt einmal im Chat, mit dem Auftrag zum Aufklappen
  (`access: {kind: "cloud", title, task}` in den [Rückfragen](#rückfragen)). Bei Ja trägt
  `POST …/hold` `consens_cloud: true`. Der Server erlaubt es, bevor er das Ja weiterreicht, denn
  der Auftrag kommt gleich dahinter. Der Rechner merkt sich das Ja im Chat (`allowed.cloud`, als
  `project.cloud` bei der Seite), und die Seite schickt `consens_cloud: true` mit jeder weiteren
  Nachricht. Ein Nein gilt für diese Antwort. Im Terminal und im Fenster am Computer steht die
  Frage nicht: Von dort käme das Ja nie bei consens an.
- [Full Auto](#full-auto): Die Seite schickt `consens_cloud: true` ohne Frage. Die Karte selbst
  beantwortet Full Auto nicht.

`true` hält nie eine Nachricht auf: Geht es gerade nicht, fehlt nur die Erlaubnis. Sie gilt für
dieses Konto, diesen Rechner und diese `client_request_id`, für höchstens vier Aufträge und zwölf
Stunden, und endet wie bei den [Modellen von consens](#modelle-von-consens-als-helfer). Nicht bei
mehreren Modellen zugleich, Zwischenfragen, Helfern und Antworten, die von selbst beginnen
(geplante Aufgaben, „Weitermachen, sobald es wieder geht“). „Weiter“ bringt nur das Ja mit, das
im Chat schon gilt.

**Fähigkeit.** `hello.consens_cloud` und `welcome.consens_cloud`; `GET /agent/connect` nennt sie je
Rechner. Der Server sagt es nur für ein Konto, das den Arbeitsplatz hat (`agent_workspace.allowed`)
und das der Schalter `CONNECT_CLOUD` zulässt (`off` | `admin` | `testers` | `all`, Standard `admin`,
unbekannter Wert = `off`; `connect_access.cloud_open`). Der Arbeitsplatz selbst bleibt davon
unberührt. Weiter öffnen erst, wenn der Weg an einem echten Cloud-Rechner belegt ist
([`docs/testing.md`](testing.md), `test_connect_cloud_real.py`).
Fehlt eine Seite, gibt es weder Eintrag noch Werkzeug noch Karte.

**Ablauf.** Auf der Leitung ist er ein Helfer mit `model: "cloud-computer"`: Start, Nachfragen nach
einem Abriss, Stopp und `helper_got` wie dort. Der Unterschied:

- **Modell**: Muse Ember 1.1, das Startmodell von consens, oder das der Kontoeinstellung `cloud_model`
  (`connect_cloud._model`). Sie steht für sich, weil `agent_model` in Abo-Chats meist das Modell des Abos ist. Kann das Konto
  das gewählte nicht mehr nutzen, läuft das Startmodell: Ein Auftrag scheitert nie daran. `helper_step` und
  `helper_end` nennen das laufende als `on`, das Programm merkt es sich am Helfer.
- `id` ist zugleich Chat und Anfrage beim Server, ein temporärer Chat, den die Chatliste nicht
  zeigt. Deshalb spricht die Seite ihn unter `/agent/chats/{id}/…` direkt an.
- **Vor dem Start** prüft der Server Zugang, Tageskontingent, Zeit des Arbeitsplatzes und ob er frei
  ist: `cloud_unavailable | allowance_reached | cloud_time_over | cloud_busy`. Ein belegter wird
  gemeldet, gewartet wird nicht. Je Konto läuft ein Auftrag zur Zeit.
- `helper_step` trägt dazu `steps: [{id, name, status, …}]` (was er tut, ohne Ausgaben) und
  `waiting: "<Art der Frage>" | null`. Was er fragt, steht nur bei consens. Nach einem Abriss steht `waiting` immer
  dabei: Der Nutzer kann inzwischen geantwortet haben.
- `helper_end` trägt dazu `files: [{id, name, mime, size, width?, height?}]`, höchstens 20. Der
  Rechner holt sie mit seinem Token über `GET /connect/cloud/{helfer}/files/{datei}`, legt sie als
  Dateien des Chats ab und schickt erst dann `helper_got`. Bis zu drei Dateien von jeweils
  höchstens 1 MiB holt er gemeinsam, größere und solche ohne Größenangabe einzeln. Für die
  Ablage zählt stets die gemeldete Reihenfolge, auch bei gleichen Namen. Darf die Antwort den Ordner lesen, liegen
  sie dort auch für die KI, in einem Projekt nie im Ordner des Nutzers, sondern in dem des Chats.
  Was nicht ankam, erfährt sie. Unter [Geänderte Dateien](#geänderte-dateien) zählen sie nicht, solange die KI sie
  nicht ändert (`run.placed`).
- **Danach** löscht der Server den Chat samt Dateien und Ordner auf dem Cloud-Rechner, spätestens
  nach einer Stunde. Der Browser dort bleibt angemeldet, wo der Nutzer sich angemeldet hat.
- Prüfer und Vergleich laufen bei einem Auftrag nicht mit: Die KI, die ihn gab, beurteilt den Text
  selbst, und deren Antwort kann geprüft werden.
- Schreibt der Nutzer der KI währenddessen, kehrt der Aufruf sofort zurück und der Auftrag läuft
  weiter, wie bei jedem Helfer.
- Bleibt seine Frage unbeantwortet, endet er mit `hold_timeout`.

**Auf der Seite.** Er steht in der Helferleiste, mit dem Zeichen von consens und „Cloud-Rechner · “ vor dem, was er
gerade tut. Ein Klick auf die Zeile öffnet den Arbeitsplatz
neben dem Chat (`connect-cloud.js`, `App.workspaceView.errand`), sonst öffnet ihn nichts. Darüber
stehen Titel, Zustand und „Details“ mit dem Verlauf als Text. Dort steht auch das Modell, mit dem er arbeitet. Der
Name ist zugleich die Auswahl für die nächsten Aufträge (`nextModel` in `connect-helpers.js`). Braucht er den Nutzer, steht das an
der Zeile. Will er Hilfe im Browser, übernimmt der Klick ihn gleich, zurück geht es mit dem Knopf
der Ansicht. Jede andere Frage steht als Karte in der Ansicht. Ihre Antwort und ein Schlüssel gehen
von der Seite geradewegs zu consens, nie über den Rechner.

**Was nicht geht.** Dateien vom Rechner auf den Cloud-Rechner bringen, ein Ordner dort, der über
den Auftrag hinaus bleibt. Google-Daten kommen nie in einen Abo-Chat und damit in keinen Auftrag.

Tests: `tests/connect/cloud.test.mjs`, `tests/test_connect_cloud.py`, `tests/js/connect-cloud.test.mjs`,
`tests/e2e/test_connect_cloud_frontend.py`; an einer echten VM, nur von Hand, `tests/e2e/test_connect_cloud_real.py`.

### Wie ein Chat zu seinem Namen kommt

Ein Chat beginnt mit seiner ersten Frage als Namen (`store.deriveTitle`). Daneben benennt ihn das Abo, das
antwortet, einmal mit 2 bis 6 Wörtern zum Thema (`connect/naming.mjs`), nach den Regeln der Chats von consens
(`app/services/chat_titles.py`; `tests/test_connect_naming.py` vergleicht über `tests/fixtures/connect_titles.json`
Wortlaut und Bereinigung). consens erfährt davon nichts: Die Frage geht nur an den Anbieter, der sie ohnehin hat.

- **Was gefragt wird:** die erste Frage, in einem schon laufenden Chat dazu die neueste, je höchstens 1500 Zeichen
  und ohne Schlüssel (`secrets.mjs`), als Daten. Eine eigene Sitzung ohne jedes Werkzeug, auch ohne Websuche
  (`Reviews.reader` mit `search: false`), danach ist sie weg.
- **Womit:** mit dem kleinsten Modell der Liste und seiner niedrigsten Stufe. Bei Claude Haiku, sonst Sonnet, bei
  ChatGPT nach Namen (Nano, Luna, Mini, Terra), sonst das letzte der Liste. **Es kostet einen kleinen Teil des
  Abos**, einmal je Chat rund 300 Token Text plus das, was das Anbieterprogramm selbst mitschickt.
- **Nie auf Kosten der Antwort:** Es beginnt erst, wenn die Antwort arbeitet (`runs.underWay`), eine Anfrage nach
  der anderen, nimmt keinen Platz in der Reihe und entfällt ohne freien Speicher (`roomForSecond`), bei verbrauchtem
  Abo oder nach einem Kontowechsel (`gate.mjs`). Nach einer Minute ist Schluss, Stop beendet es mit. Sagt der
  Anbieter dabei, dass das Abo verbraucht ist, gilt das für alle; dass er überlastet ist, zählt nur bei Antworten.
- **Was schiefgeht, bleibt still.** Die Frage bleibt der Name, die nächste Frage versucht es noch einmal. Ohne
  neue Frage wird nichts nachgeholt, auch nicht für alte Chats.
- **Gemini wird nicht gefragt.** `agy` benennt seine Chats selbst, und dieser Name gilt unter denselben Regeln
  (`Naming.said`, [Gemini](#gemini)).
- **Nie über einen Namen hinweg:** Nur wer `title_source: ""` hat und noch wie seine erste Frage heißt (auch als
  Abzweigung „… (2)“), bekommt einen. Ein Name des Nutzers bleibt, auch einer, den er währenddessen gab, ebenso
  der aus consens mitgebrachte und der einer geplanten Aufgabe. Temporäre Chats, Helfer, Nebenfragen, Fragen an
  mehrere Modelle und Läufe, die von selbst beginnen, fragen nicht.
- **Gespeichert** als `title_source: "generated"`, `tasks.listed` bringt ihn auf alle offenen Seiten, auch während
  die Antwort noch läuft. Ordner behalten den Namen, mit dem sie entstanden. Die Seite fragt consens für einen
  solchen Chat nie nach einem Titel (`firebase.js`).
- **Ein kurzer Name fürs Projekt** kommt in derselben Antwort mit (`topic`, höchstens 3 Wörter und 24 Zeichen,
  `readTopic`). Die Liste nennt ihn neben dem Titel, und die Seite benennt damit ein Projekt, das mit diesem Chat
  beginnt und noch keinen Namen des Nutzers hat. Fehlt er (älteres Programm, Gemini, unbrauchbar), nimmt sie den Titel.

In den Tests ist es aus (`naming: false`, `tests/connect/helpers.mjs`), `CONSENS_TEST_NAMES=1` schaltet es im
Test-Rechner ein. Tests: `tests/connect/naming.test.mjs`, `tests/e2e/test_connect_naming_real.py`.

### Was als Nächstes kommt

Nach einer Antwort steht im leeren Nachrichtenfeld in Grau, was die Person als Nächstes schreiben könnte. Tab oder
der Pfeil am Handy übernimmt es als Entwurf (Seite: [codebase-map](codebase-map.md), „Die nächste Nachricht“). Auf
dem Computer findet es das Abo, das geantwortet hat (`connect/next.mjs`); consens erfährt davon nichts außer beim
Durchreichen an die Seite.

- **Nur auf Wunsch der Seite:** Eine Nachricht trägt `suggest_next: true`, solange die Kontoeinstellung an ist.
  Ältere Programme übergehen das Feld, ältere Seiten schicken es nicht.
- **Claude sagt es selbst.** Claude Code rechnet den Satz neben dem noch warmen Verlauf aus. Wer das beim Öffnen
  mit `promptSuggestions` verlangt (`providers/claude.mjs`), bekommt nach dem Ergebnis eine Nachricht
  `prompt_suggestion`; ältere Fassungen übergehen das Feld und schicken nichts. Die Antwort gilt mit dem Ergebnis als
  fertig, der Satz kommt danach. Wo das Programm sonst sofort zuginge, bleibt es dafür höchstens 8 Sekunden offen.
  Kommt nichts, fragt niemand nach.
- **Die erste Antwort eines Verlaufs und alles von ChatGPT:** Claude Code sagt nach der ersten Antwort nichts, Codex
  nie. Dort fragt das Programm einmal das kleinste Modell desselben Abos mit niedrigster Stufe, wie beim Namen
  (`aside.mjs`): ohne Werkzeug, in eigener Sitzung, nach dem Namen, nie in der Reihe der Antworten. Hinein gehen die
  letzte Frage (800 Zeichen), bis zu drei davor (je 300) und die Antwort (über 4000 Zeichen ihr Anfang und ihr Ende)
  ohne Schlüssel (`secrets.mjs`), höchstens rund 1800 Token plus das, was das Anbieterprogramm mitschickt.
  Zurückgehaltene Fragen und vor dem Versand wegen eines Git-Wechsels abgebrochene Reparaturen bleiben draußen.
  **Es kostet einen kleinen Teil des Abos.** Ohne freien
  Speicher, bei verbrauchtem Abo oder nach einem Kontowechsel entfällt es, nach 25 Sekunden ist Schluss.
- **Niemand wird gefragt** bei Nebenfragen, Helfern, Fragen an mehrere Modelle, geplanten und von selbst begonnenen
  Läufen, temporären Chats (der Strom der Aufgaben darf von ihnen nichts sagen), nach Stopp, Fehler oder einer noch
  ungelesenen Nachricht. Beginnt die nächste Frage, verfällt, was noch aussteht; sie wartet nie darauf.
- **Der Weg:** Der Satz steht im Turn (`suggested_next`), mit ihm kommt er beim Öffnen des Chats. Offene Seiten hören
  ihn im Strom der Aufgaben (`suggested: [{chat, turn, text}]`), ohne eigene Anfrage.
- **Ein untergeschobener Satz** (die Antwort zitiert eine Seite, die der KI etwas einreden will) kann nichts auslösen:
  Er ist eine Zeile Text bis 160 Zeichen, ohne Links, Adressen, Befehle am Anfang (`/`, `!`, `@`, `#`), Markup,
  unsichtbare Zeichen und Schlüssel (`cleanNext`). Er steht nie als Wert im Feld, bevor jemand Tab oder den Pfeil
  drückt, danach steht er ganz und lesbar dort, und abgeschickt wird er nur von der Person. Was sie dann schickt, hat
  dieselben Rückfragen und Rechte wie jede Nachricht.

**Gefragt wird nach dem, was diese Antwort offen lässt**, nicht nach der wahrscheinlichsten Nachricht: Die passt zu jeder
Antwort und bringt niemanden weiter. Findet das Modell nichts, bleibt das Feld leer. Claude Codes eigener Satz folgt
seinen eigenen Regeln.

Wortlaut und Bereinigung sind die der Chats von consens (`app/services/next_message.py`), verglichen über
`tests/fixtures/connect_next.json`. In den Tests ist es aus (`suggesting: false`), `CONSENS_TEST_NEXT=1` schaltet es
im Test-Rechner ein. Tests: `tests/connect/next.test.mjs`, `tests/e2e/test_next_message_real.py`.

### Gedächtnis

Die KI eines Chats kann sich selbst etwas im Gedächtnis des Kontos merken, es ändern und löschen,
nach denselben Regeln wie der Agent von consens (`update_memory`,
[codebase-map](codebase-map.md), „Agent-Memory“): nur mit „Let Agent update memory“ und
eingeschaltetem Gedächtnis, mit Undo unter der Antwort und Eintrag im Verlauf unter Settings ›
Memory. Es gibt genau eine Stelle, die schreibt: `agent_memory.write_agent_changes` und
`FirestoreAgentMemoryRepository.apply`. Keine Karte, keine Sperre nach Websuche, kein zusätzlicher
Modellaufruf.

**Wo.** Nur Antworten eines Chats auf `own`, der nie mehr durfte. Nicht auf `folder` und `all`,
nicht in temporären Chats und Zwischenfragen, nicht bei mehreren Modellen zugleich, Helfern,
Prüfern und beim Verbessern. Prüfer und Helfer sehen das Werkzeug nicht; beim Verbessern steht es bei
Claude nur in der Liste, weil sie zum Verlauf gehört, und lehnt jeden Aufruf ab.
Ein Chat ohne das Werkzeug weiß, warum (`instructions.mjs FORGETS`: Zugriff auf Dateien, temporär, ausgeschaltet).
Auf „Merk dir …“ sagt die KI dann, wo es geht, statt dass es so etwas nicht gebe. Helfer, Zwischenfragen und
mehrere Modelle zugleich erfahren davon nichts.

**Fähigkeit.** `hello.consens_memory` und `welcome.consens_memory`; `GET /agent/connect` nennt sie je
Rechner. Fehlt eine Seite, fehlt nur das Werkzeug, das Gedächtnis wird gelesen wie bisher.

**Erlaubnis.** Die Seite schreibt `consens_memory: true` in `POST /agent`, außer in temporären Chats
und Zwischenfragen, denn die kennt nur sie. Der Server merkt sich daraufhin im Arbeitsspeicher
Konto, Rechner und `client_request_id`, wenn die Nachricht auf `own` steht und ein Modell antwortet.
Die Erlaubnis endet mit der Antwort (`helper_over`), spätestens nach sechs Stunden. Ein Programm
allein kann also ohne laufende Nachricht aus dem Browser des Nutzers nichts ändern, auch kein
übernommenes. Webseiten und Dateien können das Modell höchstens zu dem bringen, was eine Nachricht
darf: `MAX_CHANGES_PER_TURN` Änderungen, jede sichtbar und mit Undo.

**Weg.** `POST /connect/memory {id, run, changes}` neben der Leitung, mit dem Token des Rechners, nur
solange seine Leitung offen ist (`routers/connect_memory.py`, `services/connect_memory.py`).

- Das Konto kommt nur aus dem Token. Opt-in und Schalter liest der Server im Augenblick des
  Schreibens in derselben Transaktion.
- `id` (32 Hex) wählt das Programm je Aufruf. Aus Rechner, `run` und `id` entsteht die Kennung der
  Änderung im Verlauf; dieselbe Anfrage noch einmal schreibt nichts und bekommt dieselbe Antwort,
  auch nach einem Neustart des Servers. Das Programm fragt bei Netzfehlern, 429, 502, 503 und 504
  jede Sekunde mit derselben `id` nach, höchstens 30 s; danach sagt es der KI, dass es den Ausgang
  nicht kennt.
- Antwort `{status: "applied" | "unchanged", revision, change_id, changes: [{change_id, op, item_id,
  text, group}], result}` oder `{status: "refused", code, message}`. `result` und `message` gehen
  wörtlich an die KI.
- Codes: `not_allowed | invalid_arguments | too_many_changes | turn_limit | auto_memory_off |
  sensitive_secret | text_too_long | memory_full | not_found | unavailable`.
- Logs nennen Rechner und Code, nie Inhalt.

**Was die KI weiß.** Beschreibung, Schema und die Sätze dazu kommen fertig vom Server
(`CONNECT_MEMORY_PROMPT` neben dem Prompt des Agenten), das Programm hat keinen eigenen Text dafür.
Claude Code bekommt das Werkzeug über die Tür (`tools.mjs`), Codex beim Beginn eines Threads
(`dynamicTools`); wird das Opt-in umgeschaltet, beginnt Codex deshalb einen neuen mit dem Verlauf
aus der Ablage hier.

**Nach einer Änderung** gilt das Profil im Programm als alt (`Runs.outdated`), auf jedem Rechner des
Kontos (`memory`) und nach jedem `welcome`, denn was ohne Leitung geschah, meldet niemand. Die nächste
Nachricht wartet bis zu 1 s auf das neue. Neue Sitzungen lesen es
in den Anweisungen. Eine Sitzung, die weiterläuft, bekommt den neuen Stand einmal mit der nächsten
Nachricht (`memoryNews`); welcher zuletzt gesagt wurde, steht als `told` an der Sitzung. Ihre eigenen
Änderungen kennt sie schon. Eine Sitzung, in deren Verlauf so etwas steht (`noted`), geht nach dem
Hochstufen des Chats nicht weiter, auch bei Claude Code nicht.

**Im Turn** stehen der Schritt `update_memory` ohne Text und `agent_memory: [{change_id, op,
item_id}]`; `event: memory` trägt dasselbe. Was gemerkt wurde, steht dort nie: Gelöschtes lebte sonst
in jedem Chat weiter. Die Seite liest die Worte und ob etwas zurückgenommen ist oder werden kann aus
dem Verlauf des Kontos (`GET /api/my/memory/changes`, `static/js/connect-memory.js`), also auch nach
dem Neuladen und auf anderen Geräten richtig, und zeigt nur Einträge des Agenten. Was dort nach 30
Tagen oder „Delete all“ fehlt, steht auch nicht mehr unter der Antwort.

Die tägliche Durchsicht (`memory_review.py`) sieht Chats auf dem Rechner weiterhin nicht.

`/live` hält eine beendete Antwort nur verdichtet: Wer hinter dem Ende ist, bekommt
`reset` mit dem Text und das letzte Ereignis mit dem ganzen Turn. Ältere beendete
Antworten fallen weg (`known: false`), dann gilt der gespeicherte Turn.

Fehler als `{error, code}`, Codes: `device_offline | signed_out | limit_reached |
not_eligible | model_unavailable | claude_models_unconfirmed | provider_busy | provider_error | program_error |
sandbox_unavailable | busy | cancelled | interrupted | session_uncertain | checkout_changed | update_required |
too_large | disk_full | folder_gone | copy_large | base_gone | base_unfit | setup_failed | copy_incomplete | review_unreadable | hold_timeout |
program_outdated | declined | cut_short | account_changed | helper_account | task_changed | clock_changed | source_unreadable | source_overtaken | too_late`, bei einem Helfer von consens auch
`allowance_reached | not_allowed | cloud_unavailable | cloud_time_over | cloud_busy`
(die letzten drei nur beim [Cloud-Rechner](#der-cloud-rechner-als-helfer)). `account_changed` gibt es nur bei vorher Bestelltem: Jetzt ist vielleicht ein
anderes Konto angemeldet, gesendet wurde nichts. Ebenso nur bei einer
[geplanten Aufgabe](#über-das-eigene-abo-planen) `task_changed` (geändert, bevor der Lauf begann),
`clock_changed` (nach einer Rückstellung der Uhr liegt der Termin wieder in der Zukunft),
`source_unreadable` (der lokale Git-Commit ist nicht lesbar), `source_overtaken`
(der geprüfte Commit hat sich vor dem Versand erneut geändert) und `too_late`
(seine Zeit ist vorbei). `program_error`: Bei uns ging etwas schief, nicht beim
Anbieter; ein älterer Server gibt ihn als `provider_error` weiter. `folder_gone`: Der Ordner war bei der Frage noch gut, beim
Beginn der Arbeit nicht mehr. `copy_incomplete` bedeutet, dass die eigene Kopie noch fehlt.
Die Nachricht bleibt ungesendet. Der Chat bietet an, eine Kopie anzulegen und die Nachricht
danach zu senden. Im Projektfenster lässt sich die Kopie auch ausdrücklich verwerfen. `disk_full`: Auf dem Rechner ist kein Platz mehr. Endet eine
Antwort damit, steht ihr Text trotzdem in `saved_answer`; das Programm behält ihn im
Speicher und schreibt ihn, sobald wieder Platz ist. `limit_reached` trägt `resets_at`, wenn der
Anbieter es nennt oder seine vollen Fenster es sagen; sind mehrere voll, das Ende des letzten. Es gilt für
das Abo auch dann, wenn die Antwort selbst durch Stop endet (`run.outcomeCounted`). Eine zweite, deren
Anbieterprogramm noch öffnet, endet ohne Frage mit demselben Code (`run.spent`). Texte
schreibt die Oberfläche aus dem Code, Anbietertext geht nie ungeprüft hinaus.

Die Oberfläche glaubt dem Rechner so wenig wie jeder Modellantwort: Text geht
durch denselben Markdown-Weg, Adressen nur http/https, Dateien öffnen über
dieselbe abgesicherte Vorschau.

### Handbuch

`connect/handbook.mjs` gibt der KI eines Chats das Werkzeug `read_handbook {question?}`:
was consens kann, wo etwas ist und was hilft, wenn etwas nicht geht. Es ist dasselbe
Handbuch wie im Agenten ([handbook.md](handbook.md)) und liegt auf dem Server.

**Fähigkeit.** `welcome.consens_handbook: true`. Fehlt sie (älterer Server), gibt es weder das
Werkzeug noch den einen Satz in den Anweisungen. Ein älteres Programm überliest sie. Helfer
bekommen den Satz nicht. Ein Codex-Thread, der vor dem Werkzeug begann, läuft ohne es weiter:
Es steht bewusst nicht in `TOOLS_OF_CODEX`, sonst begänne jeder alte Thread neu.

**`POST /connect/handbook {question}`** mit `Authorization: Bearer <Token des Rechners>`, höchstens
500 Zeichen, 60 Aufrufe je Minute und Konto. Antwort: Abschnitte, oder dass
nichts passt, samt allen Titeln. Die Frage wird weder gespeichert noch protokolliert.

## Viele Aufgaben gleichzeitig

**Antworten, geplante Läufe und Helfer teilen sich den freien Arbeitsspeicher** (`connect/slots.mjs`).
Ohne [Rechner schonen](#rechner-schonen) gibt es dafür keine feste Zahl paralleler Plätze.
Das gilt auch auf Akku. Ab dem dritten Lauf prüft Connect, ob weitere 0,6 GiB frei sind,
und hält 2 GiB für andere Programme zurück. Starts seit der letzten Messung zählen mit.
Nebenfragen und Prüfungen laufen unabhängig davon mit je einem eigenen Kontingent
von einem Platz je 4 GiB eingebautem Speicher, mindestens zwei und höchstens acht.
Kämpft der Rechner, gilt stattdessen
[„Wenn der Rechner kämpft“](#wenn-der-rechner-kämpft). Meldet ein Anbieter `provider_busy`, halbiert
Connect für bis zu zwei Minuten die Zahl der gleichzeitig zulässigen Antworten
dieses Anbieters. Die Grenze liegt bei mindestens einer Antwort und steigt
mit jedem Erfolg um einen Platz. Das andere Abo bleibt davon
unberührt. In einem Chat läuft weiter genau eine Antwort.

**Schreibende Chats im selben Projekt warten aufeinander.** Der Rechner reserviert den
Arbeitsordner vor dem ersten Startschritt einer Antwort und hält ihn auch bei Rückfragen und
Pausen. Nach einem Stopp oder Absturz wartet der nächste Chat, bis das Anbieterprogramm beendet ist
und der Rechner die verbliebenen Befehle aufgeräumt hat.
Das gilt auch für Unterordner und andere Pfade zum selben Ordner. Ausschlaggebend ist,
wo der Chat schreiben kann, unabhängig vom Wortlaut seiner Frage. Die Helfer einer Antwort
teilen deren Platz im Ordner. Andere Projekte, eigene Kopien, Lesezugriffe und Prüfungen bleiben
parallel möglich. Die Warteschlange gilt innerhalb dieses Connect-Programms. Andere Programme
können weiterhin Dateien ändern.

**Der Rest steht an**, in der Reihenfolge der Fragen, zusammen mit den laufenden
höchstens 50 (danach 409 `busy`). `accepted` kommt sofort, dann eine Aktivität
`{kind: "status", status: "queued", short}`, und `started`, sobald Platz ist. Bei `short: "memory"` fehlt nur
Arbeitsspeicher. Bei `"folder"` arbeitet ein anderer Chat im Ordner. „Trotzdem starten“ kann
diese Wartezeit nicht überspringen. Bei `"easy"` [schont der Nutzer den Rechner](#rechner-schonen),
bei `""` sind die anderen dran. Ändert sich das, kommt die Aktivität noch einmal. Stop nimmt eine
wartende Frage heraus, ohne den Anbieter zu fragen; eine Notiz an sie wird gelesen,
wenn sie beginnt. Ist ein Abo aufgebraucht, enden alle, die dafür anstehen, mit
`limit_reached`, auch die, deren Programm gerade erst öffnet: Keine fragt vergebens
nach und keine wechselt das Abo. Die Seite schickt nach einer gescheiterten Antwort
nichts von selbst, wartende Texte gehen zurück ins Feld. Endet das
Programm, sind wartende Fragen `interrupted` und beginnen später nicht von selbst.

**Eine Leitung für den Stand von allem.** `GET /tasks` bleibt offen und schickt
`event: tasks`:

- zuerst `{all: true, now, tasks: [...], gone: []}`: was läuft, was ansteht und was
  ungesehen zu Ende ging (höchstens 20, Gescheitertes zuerst). `now` ist die Uhr des
  Rechners. Die Seite rechnet Zeiten darauf um. Beim Verbindungsaufbau nennt `rows` auch die Zuordnung laufender und wartender Projektaufgaben zu ihrem Projektchat. So bleibt die Warteliste beim Wiederverbinden vollständig.
- danach nur Änderungen: `tasks` (neuer Stand, ganz), `gone` (Kennungen) und
  `steps: [{id, step, said?}]`, wenn sich nur der Schritt geändert hat; `said` nur, wenn es neu ist. Gelöschte Chats stehen zusätzlich in
  `deleted`. `rows` trägt dazu die Listeneinträge der Chats, deren Name, Anheftung oder Ablage sich
geändert hat oder die neu sind, in der Form von `GET /bookmarks`; ältere Programme senden es nicht, dann
ändert sich die Liste einer offenen Seite erst beim nächsten Laden.
- `saved`, nur solange viele Sicherungen zu melden sind: `{bytes}` ([Hinweis](#kopien-eines-projekts)). Es kommt immer mit `strain` zusammen; fehlt es dort, gibt es nichts mehr zu melden.
- `strain`, nur wenn es etwas zu sagen gibt oder das vorbei ist (`null`): [Wenn der Rechner kämpft](#wenn-der-rechner-kämpft).

`Task` = `{id, title, updated_at, state: running | queued | done | failed, provider,
label}`, dazu solange es läuft oder ansteht `{request, since, step, said}`, wartet es nur auf Arbeitsspeicher `short: "memory"`, weil der Rechner geschont wird `short: "easy"`, danach `{turn,
request, gist, code, resets_at, resumable, later, auto, lapsed, planned, ended_at}`. `step` hat die Felder einer Aktivität, aus denen die Seite
ihre Worte macht, `said` ist der Anfang dessen, was das Modell zuletzt zwischen zwei Schritten gesagt hat
(höchstens 600 Zeichen). Daraus nimmt die Seite denselben Satz wie im Chat (`sentenceOf`), er steht in der
Zeile vor dem Schritt; ohne ihn, auch bei älteren Programmen, steht dort der Schritt. `gist` ist die erste einfache Zeile der Antwort,
ohne Codeblöcke, Zeichnungen (`<svg>`) und Daten davor. Besteht die Antwort nur daraus, nennt die Seite sie „Bild“ oder
„Code“ (`connect-tasks.js inWords`). Eine Frage an
mehrere Modelle ist `queued`, solange alle auf Platz warten. Beginn und Ende gehen
sofort hinaus, Schritte höchstens alle 400 ms. Der Text einer Antwort steht nie darin,
temporäre Chats auch nicht. Wer neu verbindet, bekommt wieder alles.

`done` und `failed` bleiben, bis jemand die Antwort ansieht: `POST /chats/{chat}/seen`
mit der `turn` aus `/tasks` nimmt sie auf allen Geräten weg. Was `later` trägt, bleibt bis dahin stehen. Eine Seite, die im selben Chat noch
eine ältere Antwort zeigt, ändert nichts. Ein Stop ist keine Neuigkeit. Ein Tab, den
eine Minute niemand ansieht, gibt seine Leitung zurück. Sind Mitteilungen an und läuft
noch etwas, behält er sie bis zum Ende der letzten Aufgabe: `run-notify.js` meldet es auch
für Aufgaben, die ein anderes Gerät begonnen hat oder die ein Neuladen überlebt haben.

**Budget**, je Rechner und offener Seite, mit zehn Aufgaben:

| | Höchstens | Geprüft in |
|---|---|---|
| erster Stand | 12 KiB | `tests/connect/budget.test.mjs` |
| laufend, ein Schritt je Aufgabe alle 2 s | 2 KiB/s | ebenda |
| neuer Stand verlässt den Rechner | 250 ms | ebenda |
| Stand des Speichers, nur bei einer Änderung | 512 Byte | ebenda |
| Klick auf „Aufgaben“, bis die Seite steht (üblicher Wert, Median) | 50 ms | `tests/e2e/test_connect_tasks_frontend.py` |
| Klick auf einen Chat, bis er gewählt ist (üblicher Wert, Median) | 100 ms | ebenda |
| neuer Stand, bis er zu sehen ist (üblicher Wert, Median) | 250 ms | ebenda |

## Wenn der Rechner kämpft

Geht dem Rechner der Arbeitsspeicher aus, macht das Programm von selbst Platz, bevor das System stockt. **Gedrosselt
wird nie:** kein kleineres Modell, keine kürzere Denkzeit, keine abgebrochene Antwort. Das gilt auch, wenn der Nutzer den
[Rechner schont](#rechner-schonen): Dann wartet mehr, aber keine Antwort wird schlechter. Geht es dem Rechner gut, ist
alles wie ohne diesen Abschnitt.

### Der Fühler

`connect/strain.mjs` kennt drei Zustände, `good`, `tight` und `critical`. Er liest nur, was das System über sich selbst
sagt. Wie viel Prozent frei sind, taugt dafür nicht: Ein Mac nennt 48 % frei und warnt gleichzeitig seine Programme.

| | knapp | kritisch |
|---|---|---|
| macOS (`sysctl`) | Druckstufe des Kernels ab 2, oder die Auslagerung wächst um 10 MB/s | Druckstufe 4, oder ab 2 und die Auslagerung wächst um 50 MB/s, oder ab 2, sie wächst und auf ihrer Platte sind unter 3 GB frei |
| Linux (`/proc/pressure/memory`, `meminfo`) | `some avg10` ab 10 %, oder unter 8 % frei (höchstens 2 GB) | `full avg10` ab 20 %, oder unter 4 % frei (höchstens 1 GB) und kaum noch Auslagerung |
| Windows (freier Speicher, Zusage) | unter 8 % frei oder zusagbar | unter 3 % |

- **Gezählt wird, wie schnell die Auslagerung wächst**, über mindestens 10 s, nie ihr Stand: Fast volle 6 GB können seit
  Tagen dort liegen.
- **Ein plötzlicher Anstieg**, etwa ein Testlauf mit zwölf Prozessen, zählt sofort: ein Zehntel des Speichers in 10 s weg,
  und in 8 s wäre keiner mehr da. Sonst gilt „knapp“ erst beim zweiten Blick nach 2 s, „kritisch“ immer sofort.
- **Zurück geht es langsam:** kritisch zu knapp nach 10 s, knapp zu gut nach 30 s ohne neuen Anlass.
- **`calm`:** knapp, aber es wird nicht schlimmer (keine wachsende Auslagerung, kein Sturz, höchstens zwei wartende
  Arbeiten je Kern). Ein Mac steht oft stundenlang auf Druckstufe 2. Die Auslastung des Prozessors zählt nur hier; allein
  ist sie kein Notfall.
- **Takt:** alle 5 s, solange eine Antwort arbeitet (Linux 2 s), 15 s, solange etwas von consens offen ist, sonst 60 s,
  bei kritischem Druck und laufender Arbeit alle 3 s. Ohne eigene Arbeit prüft Connect bei anhaltender Belastung
  alle 15 s, bei stabilen Werten nach bis zu 60 s. Die erste Warnung wird weiterhin nach 2 s geprüft.
  Beginnt eine Antwort oder ein Projekt, zieht Connect die nächste Messung vor. Ohne eigene Prozesse, die sich entlasten lassen,
  entfällt die Abfrage der Prozessliste. Auf dem Mac liest Connect die Druckstufe mit `sysctl`, unter Linux zwei kleine Dateien, unter
  Windows ohne Prozess; die Zusage fragt es dort erst unter 20 % frei und höchstens alle 30 s.
- **Was nicht lesbar ist, gilt als gut.**

### Was von selbst geschieht

`connect/relief.mjs`, bei jedem Blick auf einen Rechner, der kämpft, in dieser Reihenfolge:

1. Bereitgehaltene Anbieterprogramme enden. Solange es ruhig knapp bleibt, behält der zuletzt benutzte Chat seines.
2. Seiten im [Browser der KI](#der-browser-der-ki), die eine Minute niemand benutzt hat (kritisch: 5 s). Ob eine benutzt
   wird, sagt allein `Looks.inUse`. Mit der letzten Seite endet der Browser.
3. Was Befehle beendeter Antworten übrig ließen, erkannt am Ordner ihres Programms (`Runs.marks`).
4. Erst beim nächsten Blick, wenn das nicht gereicht hat: [Projekte](#laufende-projekte), die niemand seit 5 Minuten ansieht
   (kritisch: 1 Minute), ohne laufende Antwort in ihrem Chat und ohne Verbindung an ihrem Port, auch nicht aus dem
   eigenen Browser des Nutzers. Sie enden mit `scarce` und starten von selbst, sobald jemand ihre Ansicht öffnet.
   Ebenso ein [Simulator](#der-simulator), den das Programm selbst gestartet hat und den so lange niemand benutzt.

Fremde Programme und laufende Antworten rührt das nie an.

**Neues wartet, Laufendes läuft** (`slots.mjs`). Solange der Rechner kämpft, beginnt keine weitere Antwort; bleibt es ruhig
knapp, alle 20 s eine. Wer allein ist, wartet nie. Eine Frage, die der Nutzer gerade selbst gestellt hat
(`Runs.attended`), beginnt trotz knappem Speicher sofort, immer nur eine auf einmal; das gilt nicht für Aufträge,
Helfer, mehrere Modelle zugleich, bei kritischem Druck oder wenn der Rechner geschont wird. Wartende tragen `short: "memory"`, und der Nutzer kann mit „Trotzdem
starten“ vorziehen: `POST /agent/chats/{chat}/requests/{request}/start`, auch für alle Helfer dieser Antwort.

**Zwei schwere Befehle zugleich** sind der häufigste Grund für einen Absturz. Läuft der Speicher gerade voll und arbeitet
in einem anderen Chat ein Befehl, der schon 1 GB belegt, wartet der Beginn eines Befehls auf ihn: höchstens 20 s, für
jeden schweren Befehl einmal, und Stopp beendet das Warten. Was schwer ist, sagt der gemessene Verbrauch, nie der Text des
Befehls. Die Stelle ist der `PreToolUse`-Hook von Claude Code, der dafür 60 s lässt. Codex hat keine solche Stelle vor
einem Befehl in der Sandbox, dort gibt es das nicht. Der Browser der KI wartet kritisch ebenso lange, dann
sagt sein Werkzeug `no_memory`.

**Das letzte Mittel.** Bleibt es nach dem Aufräumen 10 s kritisch, endet genau eines: der größte Befehl oder das größte
Projekt, das consens selbst gestartet hat, wenn es mindestens 2 GB und ein Zehntel des Speichers belegt. Vorher wird noch
einmal nachgesehen, bis zum nächsten vergehen 20 s. Die Antwort läuft weiter und erfährt als Tatsache, warum der Befehl
endete. Anhalten (`SIGSTOP`) hilft nicht: Der Speicher bliebe belegt, während Verbindungen und Zeitlimits ablaufen.

### Was der Nutzer sieht

`strain` in `GET /tasks`: `{level: tight | critical, easy, since, freed?, ended?: [{kind: command | project, chat, bytes}]}` oder
`null`. Es kommt sofort, wenn es kritisch ist oder etwas beendet wurde, sonst erst nach 15 s: Was sich bis dahin gelöst hat,
erfährt niemand. Hält sich der Rechner zwei Minuten ruhig, verschwindet es und kommt frühestens nach 20 Minuten wieder.
Ältere Programme senden es nie.

- Eine Zeile auf der Seite „Aufgaben“ (`connect-strain.js`): „Auf deinem Mac wird der Arbeitsspeicher knapp. consens hat
  2,1 GB freigemacht.“ „Dein Mac“ heißt nur ein einziger verbundener Rechner, der einer ist. Sie öffnet nichts und lässt sich
  ausblenden, bis es etwas Neues gibt.
- Ein Chat erfährt davon nur, wenn es ihn selbst trifft: Seine Nachricht wartet („Arbeitsspeicher knapp · Trotzdem starten“),
  oder etwas aus ihm wurde beendet („Befehl mit 9 GB beendet · Details“). Über dem Feld steht das in genau einer Zeile, auf
  jeder Breite; am Telefon bleibt beim Warten nur „Trotzdem starten“.
- **„Details“** zeigt die drei größten anderen Programme mit Name und Größe, denn sie zu beenden hilft am meisten, und darunter,
  was consens belegt, mit „Stoppen“. Alle Balken messen am größten Eintrag. Technische Namen (`launchd_sim`, `node`) übersetzt
  die Seite (`KNOWN` in `connect-strain.js`). Ohne Erlaubnis für die Namen steht consens zuerst.
  `POST /load {}` → `{items: [{kind: chat | project | browser | ready | program, bytes, id?, chat?, title?, request?}]}`,
  mit `{others: true}` dazu `others: [{name, bytes}]`. `POST /load/free {kind: browser | ready}` beendet, was zu keinem
  Chat gehört. Auf dem Mac kommen die Größen von `top`: `ps` verschweigt, was gepackt oder ausgelagert ist.
- **Die Namen anderer Programme sind privat.** Sie werden nur auf diesen Klick gelesen, nur mit
  [Unterschrift](#unterschrift) eines erlaubten Geräts herausgegeben und nirgends abgelegt: nicht in einer Datei, nicht im
  Protokoll, nicht im Browser, nie bei einem Modell.
- In einer Zeile der Ansicht stehen die Knöpfe in `.strain-acts`; eine weitere Aktion neben „Stoppen“ hat dort Platz.

Tests: `tests/connect/{strain,load,relief}.test.mjs`, `tests/js/connect-strain.test.mjs`,
`tests/e2e/test_connect_strain_frontend.py`. Sie füttern Messwerte und Prozesslisten (`tests/connect/struggles.mjs`);
keiner belastet den Rechner. Einen Testrechner, der kämpft, startet `CONSENS_TEST_STRAIN=<Datei>`.

## Schnelle Antworten von ChatGPT

OpenAI bietet für ein Modell eine schnelle Bedienung an („Fast“, 1,5- bis 2-mal so schnell), die bei den meisten Modellen den Plan
schneller aufbraucht. Der Schalter gilt für den Rechner (`fast.mjs`, `fast.json` je Verbindung) und ist aus, bis ihn jemand einschaltet. Er
steht als Blitz „Schnell“ in der Modellauswahl (`model-picker.js modesRow()`) und in den Einstellungen unter „Verbindungen“ beim Rechner; beide
rufen `connect-access.js hurry()`, das erst die Freigabe dieses Browsers öffnet, wo sie fehlt. `POST /fast {on}` → `{fast: {on}}` (Einschalten unterschrieben, sobald
Browser freigegeben sind), dasselbe steht in `GET /access`; nennt ein Programm es dort nicht, fehlt der Schalter.

Codex sagt in `model/list`, wie die schnelle Bedienung eines Modells heißt (`serviceTiers`, der Eintrag „Fast“); gefragt wird einmal je
Sitzung und nur, wenn der Schalter an ist. `turn/start` nennt sie als `serviceTier`. Codex behält sie für die folgenden Fragen, deshalb
nimmt ein ausdrückliches `null` sie nach dem Ausschalten zurück. Es gilt ab der nächsten Frage für Chats, Aufgaben und Helfer,
nicht für Prüfer und Nachbesserungen. Tests: `tests/connect/fast.test.mjs`.

## Persistent: stundenlang an einem Ziel

OpenAI nennt für einzelne Modelle eine weitere Denkstufe, `persistent` (`policy.mjs LASTING`): Das Modell arbeitet von sich aus weiter, bis
das Ziel erreicht ist, und wartet dazwischen. Sie steht als Unendlich-Zeichen in der Modellauswahl und unter „Nachdenken“, sobald Codex sie beim
Modell nennt, und ist nie voreingestellt. Was von beidem an ist, zeigt der Modellknopf mit demselben Zeichen; nochmal tippen bringt die Stufe von vorher zurück.

- **Warten:** Codex schläft mit dem Werkzeug `clock.sleep`. `sleep_tool` ist nur in dieser Stufe an (`codexConfig`), sonst könnte jede
  Antwort stundenlang stehen. Es kommt als Item `sleep` und wird zum Schritt `wait` mit `ends_at`; Verlauf und Chatliste zeigen „Wartet bis …“.
  So lange plus fünf Minuten darf es still sein, danach greift die Wache wie bei einem Befehl, der hängt.
- **Zwischenstände:** Was das Modell unterwegs an die Person schreibt (`delivery: "async"`), steht hier sofort da und nicht erst am Ende.
- **Nur für diese Aufgabe:** Ein neuer Chat beginnt nicht mit Persistent, und Helfer, Prüfer, Nachbesserungen, geplante Aufgaben und Aufgaben
  des Projektchats übernehmen es nicht (`passedOn`). Ein Agent kann es nicht wählen, auch die automatische Auswahl nicht.
- Rückfragen, Freigaben, Nachrichten der Person, Stopp und das Ende eines Limits gelten wie bei jeder Antwort. Sie belegt ihren Platz, solange sie
  läuft, auch beim Warten.

Tests: `tests/connect/persistent.test.mjs`.

## Rechner schonen

Ein Schalter je Rechner, anfangs aus: „Rechner schonen“. Er wirkt, **bevor** es knapp wird. Was im Notfall von selbst
geschieht ([Wenn der Rechner kämpft](#wenn-der-rechner-kämpft)), ist immer an und hängt nicht an ihm. An heißt:

1. **Zwei Antworten zugleich**, Helfer mitgezählt (`slots.mjs`). Weitere warten mit `short: "easy"` und „Trotzdem starten“.
   Eine direkte Nachricht der Person an den koordinierenden Projektchat darf einen zusätzlichen Platz nutzen, wenn ausschließlich der Schonmodus bremst und kein Speicherdruck besteht. Das gilt weder für automatische Berichte noch für seine Aufgaben.
   Wer allein ist, wartet nie. `short` nennt den wahren Grund: `easy` nur, wenn die Frage ohne den Schalter sofort begänne.
2. **Schwere Befehle nacheinander**, auch bei freiem Speicher: Regel, Grenze (1 GB, höchstens 20 s, für jeden schweren Befehl
   einmal) und Ort sind die von [Neues wartet](#was-von-selbst-geschieht), also nur bei Claude Code.
   Nachgesehen wird nur, wenn ein Befehl beginnt und in einem anderen Chat gearbeitet wird.
   „Trotzdem starten“ nimmt den gewählten Lauf auch bei folgenden schweren Befehlen vom Schonmodus aus. Die Schutzmaßnahmen bei Speicherdruck bleiben aktiv.
3. **Unbenutztes schließt früher**, nach den Zeiten für „knapp“: bereitgehaltene Programme, Seiten im Browser der KI,
   Projekte und selbst gestartete Simulatoren. Alles startet von selbst wieder. Zwei Ausnahmen, weil sie nur bremsen würden:
   Der zuletzt benutzte Chat behält sein Programm, und solange in einem Chat eine Antwort läuft, bleibt seine Seite offen;
   sonst wäre ein halb ausgefülltes Formular weg.

Kein kleineres Modell, nicht weniger Denkzeit, keine abgebrochene Antwort. Auch keine niedrigere Priorität: Anbieterprogramme mit
allem, was sie starten, Projekte und der Browser der KI laufen ohnehin immer hinter den Programmen des Nutzers (`stepBack`, nice 7,
unter Windows „niedriger als normal“). Noch weiter hinten brachte in der [Messung](#was-es-kostet) nichts, und zurück heben dürfte es
niemand.

`POST /load/easy {on}` → `{easy: {on, times, ms}}`, dasselbe `easy` steht in `GET /load`, `{on}` allein in `GET /access`.
Einschalten braucht die [Unterschrift](#unterschrift) eines erlaubten Geräts, sobald der Rechner Geräte kennt, wie „Von selbst
weitermachen“; ausschalten darf jede Seite des Kontos. Der Stand liegt in `easy.json` auf dem Rechner, alle Geräte sehen denselben.
Lässt er sich nicht schreiben, gilt er nicht (`disk_full`). Ältere Programme melden `load: 1` und zeigen keinen Schalter.

`times` und `ms` sind, wie oft und wie lange heute (Kalendertag des Rechners) wegen Punkt 1 und 2 gewartet wurde, nur als Zahl. Unter
einer halben Sekunde zählt nicht, „Trotzdem starten“ zählt bis zum Klick.

**Was der Nutzer sieht:** als letzte Zeile des Rechners in „Limits“ den Schalter mit einem Satz, was er bringt und kostet. Geht das
Umlegen schief, springt er zurück und der Satz nennt den Grund. Das Fragezeichen daneben sagt in drei Zeilen: Limits, Tempo
(Messung unten), Wartezeit heute hier. In der angehefteten Zeile steht er nur im Hinweis. Außerdem in Einstellungen › Verbindungen
beim Rechner und, solange er aus ist, an der Zeile über dem Feld, wenn der Speicher knapp wird.
Auf der Projektseite und an der Wartezeile kann die Person ihn direkt ausschalten, auch auf dem Telefon.

### Was es kostet

Kein Kontingent: Der Schalter benutzt keine KI. **Eine einzelne Aufgabe ist gleich schnell**, für sie ändert er nichts. Langsamer wird
es nur durch Warten: die dritte Antwort, bis eine der zwei anderen fertig ist, und ein Befehl neben einem schweren höchstens 20 s.
Kommt ein Chat nach einer Pause dran, dessen Programm schon geschlossen ist, beginnt seine Antwort
etwa eine Zehntelsekunde später, mit eigenen MCP-Servern um deren Start.

Ob eine Priorität noch hinter nice 7 hilft, misst `scripts/measure_priority.mjs` ohne KI: dieselbe Arbeit reihum mit jeder
Priorität, je 10 Durchläufe. Apple M6 mit 12 Kernen und 32 GB, macOS (Darwin 27.2.0), 26.12.2026; Median und mittlere Hälfte in ms:

| | nice 0 | nice 7 | nice 10 | nice 15 |
|---|---|---|---|---|
| ruhiger Rechner (57–84 % frei), kurze Rechnung | 270 (253–280) | 266 (255–277) | 262 (249–275) | 268 (251–278) |
| ruhiger Rechner, Suche in Dateien | 97 (90–101) | 92 (86–101) | 93 (86–98) | 91 (89–93) |
| alle Kerne vom Nutzer belegt, kurze Rechnung der KI | 389 (344–413) | 396 (352–457) | 383 (375–393) | 377 (357–397) |
| ebenso, Suche der KI | 146 (135–155) | 141 (125–155) | 141 (131–151) | 141 (131–150) |
| ebenso, lange Rechnung der KI (`--long`) | 3171 (3054–3223) | 3146 (3060–3259) | – | 3068 (2984–3181) |
| alle Kerne von der KI belegt, kurze Rechnung des Nutzers | 361 (333–408) | 343 (298–380) | 340 (274–402) | 389 (317–411) |
| ebenso, Suche des Nutzers | 162 (136–176) | 153 (142–163) | 132 (117–174) | 156 (126–174) |
| ebenso, lange Rechnung des Nutzers (`--long`) | 3151 (3010–3227) | 3101 (2955–3156) | – | 3159 (3000–3220) |

Die KI wird dadurch nicht langsamer und der Nutzer nicht schneller; die Unterschiede liegen in der Streuung. Belegt war je Kern ein
Prozess. Wie es bei vielfacher Überlast, unter Linux oder Windows aussieht, ist nicht gemessen. Auf dem Rechner arbeiteten
nebenher andere Programme, gemessen wurde in ihren Pausen.

Tests: `tests/connect/easy.test.mjs`, `tests/js/{computer-load,connect-strain}.test.mjs`,
`tests/e2e/test_{computer_load,connect_strain}_frontend.py`, ohne Last; nur die Priorität wird an einem kleinen echten Prozess abgelesen.

## Auslastung

Wie ausgelastet der Rechner ist: Prozessor, Speicher und Festplatte, als eigener Abschnitt am Ende der Seite „Limits“ und, wer das
will, als feine Zeile in der Seitenleiste (`connect/gauges.mjs`, `static/js/computer-load.js`). `GET /load` liefert nur
Zahlen, keine Namen; lesen darf sie, wer die Aufgabenliste des Rechners lesen darf (dasselbe Konto).

- **Gezeigt wird die Auslastung in Prozent**, anders als „übrig“ bei den Limits darüber und so, wie man es von Rechnern kennt: Ein
  voller Balken ist knapp. Wie viel Gigabyte das sind, sagt der Hinweis („16 GB von 32 GB belegt“). Das Programm meldet weiter, was
  frei ist; umgerechnet wird in der Seite. `cpu` ist der freie Anteil aller Kerne, gemittelt über bis zu 8 s. `memory.free` ist, was das System verfügbar nennt.
  Festplatten stehen in Dezimaleinheiten da wie auf dem Mac, unter Windows binär wie dort.
- **Farbe steht nur auf dem, was knapp ist,** und folgt bei Speicher und Platte nie dem Anteil. Der Speicher wird bernsteinfarben, wenn `state` `tight` oder `critical` ist
  ([Wenn der Rechner kämpft](#wenn-der-rechner-kämpft)). Dann steht „knapp“ statt der Zahl da: Ein Mac kann mit vielen freien
  Gigabytes kämpfen und mit wenigen nicht. Die Zahl steht im Hinweis der Zeile. Die Festplatte färbt sich unter 10 GB
  (bei kleinen unter 10 %). Der Prozessor färbt sich, wenn 8 s lang höchstens 5 % frei waren, und bleibt es, bis mehr als
  15 % frei sind; das entscheidet die Seite (`FULL`), denn kurz voll macht ihn jedes Programm, das startet.
- **Zugeklappt:** Auf der Seite steht vom Rechner zuerst nur der Name, denn wer „Limits“ öffnet, meint meist die Abos. Ein Klick
  klappt Werte und Schalter auf; das merkt sich der Browser je Rechner (`consensio.computerLoad.unfolded.v1`). Wer über die
  angeheftete Zeile kommt, sieht ihren Rechner gleich aufgeklappt.
- **Welche Rechner:** auf der Seite alle, die da sind und `load` melden, zuerst der des offenen Chats, sonst der zuletzt
  benutzte. Nur dieser hat die Nadel, seine Werte zeigt die Zeile. Antwortet einer nicht, stehen Striche statt Zahlen da.
- **Gemessen wird nur, wenn jemand hinsieht:** alle 2 s bei aufgeklapptem Rechner auf der offenen Seite, alle 5 s bei angehefteter Zeile, nie in einem
  verdeckten Tab. Fragen innerhalb von 1,5 s bekommen dieselbe Antwort, aus wie vielen Tabs und Geräten sie auch kommen.
  Prozessor und Platte liest Node selbst; der Speicher fragt höchstens alle 5 s das System (auf dem Mac `sysctl`).
  Auf einem M-Mac kostet beides unter 0,1 % eines Kerns.
- **„Im Blick behalten“** heftet Zeichen und Wert unter die Zeile „Limits“; was sie heißen, sagt der Hinweis. Bei eingeklappter
  Seitenleiste bleiben unten links drei Striche, so voll wie belegt ist, am Handy steht es nur in der Seitenleiste. Ein Klick öffnet „Limits“. Gemerkt je Browser und Konto
  (`consensio.computerLoad.v1`). Ist der Rechner weg, bleibt die Zeile ohne Zahlen stehen. In der iPhone-App mit Tableiste gibt
  es das Anheften nicht: Dort fehlt der Fuß der Seitenleiste.

Tests: `tests/connect/gauges.test.mjs`, `tests/js/computer-load.test.mjs`, `tests/e2e/test_computer_load_frontend.py`,
alle mit erfundenen Werten.

## Geplante Aufgaben lesen

Die Seite „Geplant“ (`/app/watches`) zeigt neben den Watches, was Claude und ChatGPT nach
Zeitplan tun. Das Programm liest es (`connect/schedules.mjs`, die Zeitpläne in
`connect/rhythm.mjs`), die Seite zeigt es an (`static/js/plan-schedules.js`,
`watch-dashboard.js`). Geändert, gestartet oder angehalten wird nichts: Das bleibt in der App,
in der die Aufgabe entstand.

| `source` | Was | Woher |
|---|---|---|
| `claude_app` | Aufgaben der Claude-App | `claude-code-sessions/<Konto>/<Org>/scheduled-tasks.json` im Datenordner der App, der Auftrag aus der `SKILL.md`, jeder Lauf aus seiner `local_*.json` |
| `claude_cowork` | dasselbe für Cowork | `local-agent-mode-sessions/…` daneben |
| `claude_cloud` | Aufgaben in der Cloud von Claude | `claude mcp serve`, Werkzeug `RemoteTrigger`, nur `list` und `list_runs` |
| `chatgpt_app` | Aufgaben der ChatGPT-App | `~/.codex/automations/*/automation.toml`, Termine und Läufe aus `~/.codex/sqlite/codex.db` (nur lesend geöffnet) |

- **Ereignisse.** Eine Cloud-Aufgabe von Claude ohne Zeitpunkt und Cron-Regel
  erscheint mit `rhythm.every: "event"`. Connect liest die Liste und die Läufe.
  Der Dienst, der das Ereignis empfängt und filtert, bleibt Claude. Beim
  Übernehmen in eine eigene Aufgabe ist ein Zeitplan zu wählen. Ein signierter
  Sofortstart gilt für den einzelnen Klick und erteilt keiner externen Quelle
  die Erlaubnis, künftig Aufträge auf dem Computer auszuführen.
- **Nicht lesbar** sind Aufgaben, die auf chatgpt.com angelegt wurden: Dafür gibt es keinen
  offiziellen Weg. Unter der Liste sagt das ein Satz mit einem Link dorthin. Kann ein Rechner
  [eigene Aufgaben](#über-das-eigene-abo-planen) mit ChatGPT ausführen, bietet er stattdessen an, sie hier
  anzulegen, und lässt sich ausblenden (`consensio.chatgptNote.v1` in diesem Browser, je Konto).
- **Kein Modell, kein Kontingent.** Die Cloud von Claude antwortet über das offizielle,
  unveränderte Claude Code mit dessen eigener Anmeldung, höchstens einmal je Minute und mit
  15 s Frist. Private Adressen des Anbieters ruft das Programm nicht auf.
- **Fremde Formate** können sich mit jedem Update ändern. Eine Quelle, die nicht zu lesen ist,
  meldet `state: "failed"`, eine, die es hier nicht gibt, `"absent"`; die übrigen stehen trotzdem
  da. Ein Zeitplan, den `rhythm.mjs` nicht versteht, ist `every: "other"`, nie geraten.
- **Wer darf.** `POST /schedules` verlangt einen am Rechner erlaubten Browser und dessen
  [Unterschrift](#unterschrift), weil Aufträge und Ergebnisse so vertraulich sind wie der Verlauf.
  Vom Ordner geht nur der Name hinaus. Der Server reicht durch und speichert und protokolliert
  nichts davon.
- **Fähigkeit.** `hello` trägt `schedules` (1: liest sie, 2: führt auch
  [eigene](#über-das-eigene-abo-planen) aus, 3: öffnet Läufe und sagt, was zum Übernehmen
  nötig ist), `GET /agent/connect` reicht die Zahl weiter,
  solange der Rechner verbunden ist. Einem älteren Programm fehlt sie; die Seite bittet dann um
  das Update.
- **Ist der Rechner aus,** zeigt die Seite den letzten Stand. Er liegt je Konto im Browser
  (`consensio.planSchedules.v1`), ohne die Aufträge, und verschwindet beim Abmelden und Trennen.
- **Ein Lauf** ist `{at, due, state, text, needs, url, id?, opens?}` mit `state`
  `running | done | needs | failed | stopped` oder leer. `due` steht nur an einem Lauf, der
  mehr als 15 Minuten nach seiner Zeit begann (der Rechner schlief). `text` ist der Satz, den
  die App selbst über den Lauf schrieb. `opens: true` mit einer `id` steht nur an einem beendeten Lauf
  der Claude-App, dessen Gespräch Claude Code noch aufbewahrt.

### Einen Lauf als Chat öffnen

Ein Klick auf einen beendeten Lauf der Claude-App öffnet ihn als Chat: die Schritte, was Claude
sagte und die Antwort, und darunter das Feld zum Weiterschreiben (`connect/opened.mjs`,
`static/js/plan-tasks.js` `openRun`).

- **Woher.** Die App führt jeden Lauf als Sitzung von Claude Code. Dessen Aufzeichnung
  (`~/.claude/projects/<Ordner>/<Sitzung>.jsonl`) wird einmal gelesen und durch dieselben zwei
  Klassen geschickt wie eine laufende Antwort (`ClaudeTurn`, `Writer`), mit der Zeit der jeweiligen
  Zeile als Uhr. Deshalb sehen die Schritte aus wie bei einem Lauf von hier.
- **Was eine Frage ist.** Der Auftrag (ohne den Rahmen, den die App um ihn schreibt) und was der
  Nutzer später in der App selbst schrieb. Meldungen über Hintergrundarbeit sind keine: Was Claude
  danach sagt, steht als weiterer Absatz unter der Antwort. Zusammenfassungen, Helfer und die
  Werkzeuge der App für ihre eigene Sitzungsliste (`mcp__ccd_turn__*`) bleiben weg.
- **Die Sitzung der App bleibt unberührt.** Keine Datei der Claude-App wird geschrieben. Wer hier
  weiterschreibt, beginnt eine neue Sitzung, und das Gespräch geht als Text mit, wie bei einem, das
  [die Seite wechselt](#ein-gespräch-wechselt-die-seite).
- **Derselbe Lauf ist derselbe Chat,** so oft man ihn öffnet. Ging er in der App weiter, ist es
  ein anderes Gespräch und ein neuer Chat. In der Seitenleiste steht er bei der Zeit des Laufs.
- **Was sich nicht öffnet, sagt warum:** ein Satz unter den Läufen (`closedText`), wenn Claude Code
  das Gespräch nicht mehr hat oder die Aufgabe aus Cowork ist.
- **Ordner und Rechte.** Arbeitete der Lauf in einem Ordner, den Chats benutzen dürfen, ist er
  gewählt. Der Chat verlangt für jede Nachricht die [Unterschrift](#unterschrift), weil Inhalte aus
  Dateien darin stehen können. Hinaus geht nie ein Pfad des Ordners oder der Aufzeichnung.
- **Wer darf.** Wie beim Lesen nur ein erlaubter Browser mit Unterschrift. `run_unknown` (404): Den
  Lauf gibt es nicht mehr, oder er läuft. `run_unreadable` (409): Die Aufzeichnung ergibt kein
  Gespräch oder ist größer als 64 MB.
- **Ein Lauf, der abbrach,** öffnet sich auch und nennt den Grund (`limit_reached`, `cancelled`,
  `interrupted`). Sehr lange Läufe verlieren zuerst die Ausgaben ihrer ersten Schritte, damit jede
  Nachricht durch die Leitung passt.

### Eine Aufgabe übernehmen

Eine Aufgabe der anderen Apps lässt sich hier nicht ändern. „In consens übernehmen“ öffnet
stattdessen das Blatt für [eigene Aufgaben](#über-das-eigene-abo-planen), ausgefüllt mit Name, Auftrag,
Zeitplan, Modell und Ordner (`static/js/plan-tasks.js` `control({taken})`). Der Nutzer sieht es
durch und bestätigt. Angelegt wird sie mit `POST /planned` wie jede andere.

Dafür trägt jede Aufgabe in `POST /schedules` neben dem, was die Seite anzeigt:

| Feld | Was |
|---|---|
| `when` | der Zeitplan in der Form von `POST /planned`, oder `null`. Gesetzt ist er nur, wenn er genau dieselben Zeiten ergibt (`planned.mjs` `whenFrom`); der 31. eines Monats etwa nicht, weil cron kurze Monate auslässt und consens deren letzten Tag nimmt |
| `model_id` | der Eintrag des Abos für dieses Modell (`plan:claude:opus`), leer, wenn es ihn nicht hat. Eine andere Version gilt als anderes Modell |
| `folder_id` | die Kennung des Ordners, wenn Chats darin arbeiten dürfen, sonst leer. Der Pfad bleibt auf dem Computer |
| `cut` | `true`, wenn der Auftrag gekürzt wurde: über 16.000 Zeichen oder weil alle zusammen nicht in eine Antwort passten |

- **Nichts ändert sich still.** Fehlt der Zeitplan, steht dort „Zeit wählen“, und das Blatt startet
  erst danach. Ein fehlendes Modell und ein nicht freigegebener Ordner stehen als Satz im Blatt.
  Eine Aufgabe mit `cut` lässt sich nicht übernehmen, und ihr Panel sagt es.
- **Die alte läuft weiter.** Keine Datei der Claude- oder ChatGPT-App wird geschrieben. Nach dem
  Speichern sagt ein Satz, dass sie dort noch anzuhalten ist. Die neue Aufgabe merkt
  sich die Kennung der alten (`taken`), auch wenn der Auftrag dabei geändert wird. Solange beide
  eingeschaltet sind, steht das auch in beiden Panels und unter der Liste (`twins` in
  `plan-schedules.js`; ohne `taken` zählt derselbe Auftrag, verglichen ohne Leerraum). Solange es die
  neue gibt, wird die alte nicht noch einmal zum Übernehmen angeboten.
- **Was schon in consens läuft und was nicht,** zeigen die Abschnitte der Liste: „Neu“, „Heute“, „Demnächst“ und
  „Pausiert“ gehören dem, was consens selbst startet. Alles andere steht darunter unter „Noch nicht in consens“, je Zeile
  mit der App, dem nächsten Termin und „Übernehmen“. Eine übernommene steht nur noch oben (`moved` in `plan-schedules.js`).

## Über das eigene Abo planen

Der Nutzer legt eine Aufgabe an, die sein Computer zu festen Zeiten mit seinem Claude- oder
ChatGPT-Abo erledigt, auch in einem Projektordner. Das Programm bewahrt sie auf und beginnt jeden
Lauf selbst (`connect/planned.mjs`, `planned.json` im Ordner des Kontos), nach der Uhr dieses
Computers ([Weckzeiten](#das-programm-im-einzelnen)). consens reicht nur Anlegen, Ändern und
Anzeigen durch, speichert keine Aufgabe und startet keinen Lauf.

**Bei den Anbietern.** Ein Lauf ist das offizielle, unveränderte Programm des Anbieters auf dem
Computer des Nutzers, mit dessen eigener Anmeldung, zu einer Zeit, die der Nutzer gewählt hat.
Er zählt auf das Abo wie eine getippte Nachricht. Nach einem erreichten Limit wird nichts
wiederholt und nichts über eine andere Kasse bezahlt. Nachgelesen am 25.12.2026:
[Claude Code, Rechtliches](https://code.claude.com/docs/en/legal-and-compliance) (das
unveränderte Claude Code mit dem eigenen Abo),
[ohne Oberfläche](https://code.claude.com/docs/en/headless) und
[geplante Aufgaben](https://code.claude.com/docs/en/desktop-scheduled-tasks) (Läufe nach
Zeitplan auf dem eigenen Computer),
[Codex im ChatGPT-Abo](https://help.openai.com/en/articles/11369540).

**Schnittstelle.** `when` ist `{every: once|hourly|every_6_hours|daily|days|weekdays|weekly|monthly,
time, day, n, at}` mit `time` `HH:MM`, `day` 1–7 (Montag zuerst) oder 1–31 und `at` als Zeitpunkt nur
bei `once`. Ein Monat ohne den Tag nimmt seinen letzten. `days` ist jeder `n`-te Tag
(2–10), jeden Monat neu ab dem 1. gezählt, wie `*/n` bei cron. Es gibt ihn ab `schedules: 3`. Ein Auftrag hat
höchstens 16.000 Zeichen, alle zusammen 600 KB, damit die Liste in eine Antwort passt (409 `tasks_full`).

| Route | Wofür | Unterschrift |
|---|---|---|
| `GET /planned` | `{now, zone, most, tasks}` in der Form von `POST /schedules`, `source: "consens"` | nein |
| `POST /planned` | anlegen: `{id, text, when, model_id, reasoning_effort, project, name?, chat?, taken?, check?, only_news?, mail?, telegram?}`; dieselbe `id` legt nie zweimal an | ja |
| `PATCH /planned/{task}` | ändern oder fortsetzen; genau `{enabled: false}` hält nur an; genau `{project_instructions}` legt die [Anweisungen des Projekts](#projekte-von-consens) an den Chat der Aufgabe, 409 `chat_gone` ohne Chat | ja, außer zum Anhalten |
| `POST /planned/{task}/run` | jetzt laufen lassen, `{request}` einmal je Klick; bei `once` ist das ihr einer Lauf | ja |
| `DELETE /planned/{task}` | löschen, der Chat bleibt | nein |

- **Rechte.** Jeder Klick, nach dem etwas laufen kann, braucht die
  [Unterschrift](#unterschrift) eines erlaubten Browsers, auch ohne Ordner. Eine Aufgabe darf nie
  mehr, als der Computer erlaubt. Fällt ein Recht weg (Zugriff, Ordner, Browser, Verbindung) oder
  wird ihr Chat gelöscht, schaltet sie sich sofort ab und nennt den Grund (`off`). Erst ein neuer
  unterschriebener Klick schaltet sie wieder ein.
- **Nur bei geändertem Git-Commit** (ab `schedules: 4`). Im Ordnerdialog einer wiederkehrenden Aufgabe
  lässt sich der lokale Git-Commit als Bedingung wählen. Sie ist zunächst aus. Bei POST und PATCH
  umschließt `when: {if_changed: "git_head", schedule: {every: "hourly"}}` den normalen Zeitplan.
  Ein älteres Programm lehnt diese Form ab. `if_changed: null` in dieser Form schaltet die Bedingung
  aus. Ohne explizite Auswahl bleibt sie bei Änderungen erhalten. Wer den Ordner wechselt, muss
  die Bedingung für das neue Projekt mitgeben. Nur `project.access: "folder"` ist zulässig.
  Die Antwort enthält `when` wie sonst und daneben bei aktiver Bedingung `if_changed: "git_head"`.
  Der Auftrag und seine Helfer übernehmen weder Full auto noch dauerhafte Befehls- oder Netzfreigaben
  des Chats. Zusagen im Lauf gelten nur dort.
  - Beim Einschalten oder Wechsel des Projekts hält das Programm den aktuellen Stand fest.
    Ohne lesbaren Commit wird die Änderung mit 409 `source_unreadable` abgewiesen. Es liest begrenzt
    `.git/HEAD` und gegebenenfalls den lokalen Branch oder `packed-refs` (bis 1 MiB) im Projekt selbst.
    Es folgt keinen Links, startet weder Git noch ein Skript und fragt keine Gegenstelle.
    Ausgelagerte Git-Verzeichnisse, übergeordnete Repositories und eigene Chatkopien sind ausgeschlossen.
    Uncommittete Änderungen zählen nicht. Zwei Branches mit demselben Commit gelten als gleich.
  - Ein unveränderter Termin (`state: "unchanged"`) erzeugt keinen Turn und fragt kein Modell.
    Ein Lesefehler steht separat als `failed` mit `source_unreadable`. Beide belegen ihren Termin
    auch nach Rückstellung der Uhr und Neustart. Bei einer Änderung trägt der Lauf `changed: true`.
    Nach dem Warten und vor dem Versand wird erneut verglichen. Überholt ein anderer Commit den
    reservierten Lauf, endet er mit `source_overtaken`. Erst ein erfolgreicher geplanter Lauf
    setzt den Vergleichsstand fort, auch wenn die Aufgabe inzwischen bei unverändertem Auftrag
    pausiert oder fortgesetzt wurde. Ändert sich der Auftrag, zählt der alte Lauf dafür nicht.
    Maßgeblich ist der Commit vor dem Start. Erstellt die Aufgabe selbst einen Commit, kann
    sie deshalb beim nächsten Termin wieder laufen. „Jetzt ausführen“ bleibt ein direkter
    signierter Auftrag und ändert den Stand nicht. Die Kennungen verlassen den Computer nicht.
- **Eine Aufgabe ist eine Fassung.** Auftrag, Zeiten, Modell, Ordner und Konto stehen als `order` mit
  einer Nummer zusammen und werden nie geändert, nur durch die nächste Fassung ersetzt, auch beim
  Anhalten. Fassung und nächster Termin stehen in einer Datei und ändern sich gemeinsam; die Weckzeit
  wird daraus abgeleitet und nirgends sonst gespeichert. Wo auch immer das Programm endet, hat eine
  Aufgabe danach ihre Zeiten oder nicht, nie etwas dazwischen.
- **Ob ein Lauf noch gilt,** sagt eine Stelle (`overtaken`): seine Fassung ist die jetzige, seine Zeit
  höchstens zwei Stunden her und kein jüngerer Termin fällig. Gefragt wird, bevor er seinen Platz im
  Chat bekommt, und direkt bevor der Auftrag hinausgeht, dort neben Konto und Ordner (`runs.mjs`
  `strayed`). Bei einer Änderung (`task_changed`), vor dem Termin (`clock_changed`) oder
  nach Ablauf der Frist (`too_late`) geht nichts hinaus.
  Wird eine Aufgabe vor dem Versand pausiert, gelöscht oder ersetzt, entfällt
  die Wartefrist für laufende Modellaufrufe. Dateiarbeiten können die Freigabe
  noch verzögern. Bei überlappenden Ordnern bleibt der Schreibschutz bestehen,
  bis das alte Programm beendet ist. Eine bereits abgeschickte Frage läuft
  weiter, auch wenn der Anbieter noch keine Antwort bestätigt hat.
- **Je Klick höchstens ein Sofortstart.** `request` ist Text, auch bei reinen Ziffern.
  Eine JSON-Zahl kann beim Einlesen gerundet werden und wird mit 422 abgewiesen.
  Eine erneute signierte Anfrage mit derselben Kennung liefert die Aufgabe zurück.
  Das gilt auch nach einer Pause, einer Änderung des Auftrags oder einem Neustart.
  Vor der Reservierung prüft Connect die Kennung nach der Kontoprüfung erneut.
  Sobald ein manueller Lauf die zehn sichtbaren Läufe verlässt, bleibt ein Hash der
  Kennung bei der Aufgabe im Kontoordner. Die Liste wächst pro älterem Klick um einen
  Hash und wird mit der Aufgabe entfernt. Ein neuer signierter Klick darf eine
  pausierte Aufgabe weiterhin einmal ausführen. Die Pause gilt für den Zeitplan.
- **Je Termin höchstens ein Lauf.** Er steht auf der Platte, bevor der Anbieter gefragt wird. Endet das
  Programm danach, gilt er als begonnen und wird nicht wiederholt. Maßgeblich ist der geplante
  UTC-Zeitpunkt, auch wenn die Uhr mehrere Tage vor- und zurückspringt. Die zehn sichtbaren Läufe
  und ältere, platzsparend zusammengefasste Starttermine bleiben dafür in `planned.json`.
  Eine Rückstellung vor dem Versand (`clock_changed`) gibt den Termin wieder frei, sofern der
  Auftrag unverändert ist. Ein allein durch Fristablauf verpasster Einzeltermin wird wieder
  eingeplant, wenn er nach der Korrektur noch bevorsteht. Eine Pause bleibt bestehen.
  Die Zwei-Stunden-Frist begrenzt den Start. Eine schon begonnene Antwort darf länger dauern.
  Bei „Jetzt ausführen“ zählt die Anfrage-ID des Klicks auch dann nur einmal, wenn zwei Zustellungen während der Kontoprüfung einander überholen.
- **Ortszeit.** Wiederholungen folgen der Uhr des Computers. Einmalige Termine werden im Browser
  als Zeitpunkt festgelegt und behalten ihn beim Reisen. Cloud-Watches behalten ihre gespeicherte
  Zeitzone. Fehlt 02:30 Uhr im Berliner März, gilt an diesem Tag 03:30 Uhr. Im Oktober zählt
  die erste 02:30 Uhr. Die gemeinsamen Beispiele stehen in [schedule_times.json](../tests/fixtures/schedule_times.json).
- **Volle Platte.** Anlegen, Ändern und Beginnen gibt es nur, wenn es gespeichert ist. Anhalten und
  Löschen gelten im laufenden Programm sofort. Lässt sich das nicht speichern, sagt die Antwort 500
  `not_saved`, die Aufgabe steht mit `off: "not_saved"` in der Liste, und das Programm holt es nach.
  Startet es vorher neu, ist die Aufgabe wieder da wie zuvor. Das steht dort auch.
- **Konto und Ordner.** Mit dem Klick hält die Aufgabe fest, mit welchem Konto sie läuft und welcher
  Ordner gemeint ist (`connect/agreed.mjs`), auf dem Computer und nie in einer Antwort. Verglichen
  wird vor jedem Lauf, nach dem Warten in der Schlange und direkt bevor der Auftrag hinausgeht.
  Eine Aufgabe für eine Arbeitskopie bleibt an diese gebunden. Ist die Kopie verworfen oder lässt sich bei
  einer gespeicherten Aufgabe nach dem Verwerfen das bestätigte Ziel nicht mehr ermitteln, gilt `folder_changed`.
  Erst die erneute Wahl des Ordners („Ordner wählen“ am Grund der Pause oder „Ändern“) bestätigt die Arbeit im Original.

  | Abweichung | Was geschieht | Wieder an |
  |---|---|---|
  | Anderes Konto | `account_changed`, sofort aus | „Fortsetzen“ gilt für das jetzt angemeldete Konto |
  | Konto unklar | wartet bis zu zwei Stunden, dann aus mit `account_unsure` | „Fortsetzen“ |
  | Niemand angemeldet | der Lauf scheitert mit `signed_out`, die Aufgabe bleibt an | nach dem Anmelden von selbst, mit demselben Konto |
  | Anderer Ordner unter demselben Pfad | `folder_changed`, sofort aus | den Ordner neu wählen; auch für denselben schickt die Seite `project.again: true` |

  Fällt es erst auf, wenn der Lauf schon im Chat steht, endet er dort mit `account_changed`,
  `signed_out` oder `folder_gone`.

  Ist beim Prüfer ein anderes Konto angemeldet, läuft die Aufgabe ohne ihn (`unchecked`). Eine
  andere Änderung an einer laufenden Aufgabe ändert Konto und Ordner nicht mit.
- **Chat gelöscht.** Mit ihm gehen die Auszüge seiner Antworten aus der Liste der letzten Läufe,
  auf dem Computer sofort, auf einer offenen Seite mit der nächsten Meldung. Zeit und Ausgang der
  Läufe bleiben. Der Browser speichert von hier angelegten Aufgaben weder Auftrag noch Auszüge:
  Ist der Computer aus, steht dort „Gelaufen“ statt der Antwort.
- **Rückfragen.** Was in einem Chat eine Frage wäre, ist hier auch eine: Der Lauf wartet
  sichtbar (`needs`, Mitteilung) und nach 40 Minuten zählt sie als Nein. Ist in ihrem Chat [Full Auto](#full-auto) an und
  läuft sie auf dessen Stufe, fragt auch sie nicht. Ist er aus, sagen das vor dem Planen die Karte unter der Antwort und
  der Ordnerdialog (`plan-tasks.js`): Ein Befehl kann aufgeben, lange bevor die Frage verfällt.
  Nach dem Versand gilt ein Wechsel von Modell, Anbieter oder Ordner für den nächsten Lauf.
  Die Rückfragen und Helferergebnisse gehören weiter zum laufenden Auftrag. Solange er der
  letzte Lauf ist und noch wartet, öffnet „Chat öffnen“ seinen Chat. Die einmalige Freigabe
  eines Befehls gilt nur für die zugehörige Anfrage.
- **Chat.** Alle Läufe einer Aufgabe stehen in einem Chat. Er entsteht mit dem ersten Lauf oder
  ist der, in dem die Aufgabe vorbereitet wurde. Ein anderer Ordner beginnt einen neuen. War auch
  die Antwort davor ein Lauf derselben Aufgabe, beginnt die Sitzung beim Anbieter frisch, und nur
  die letzten fünf Antworten gehen mit. So kostet eine tägliche Aufgabe nach Wochen nicht mehr
  als am ersten Tag.
- **Zu spät.** Fehlt nur kurz die Verbindung, die Anmeldung, ein freier Chat oder Platz auf der Platte, versucht es das
  Programm alle 20 Sekunden wieder. Nach zwei Stunden gilt der Lauf als `missed` und wird nicht
  nachgeholt; das gilt auch für einen, der in der Schlange steht. Wird der nächste Termin fällig, ist
  der wartende verpasst. Schlief der Computer über mehrere Termine, läuft höchstens der letzte. Ein Lauf, der
  begonnen hat, wird nie von selbst wiederholt.
  Genauso wartet er, solange in seinem Chat [etwas offen ist](#was-von-selbst-beginnt): `undecided` (zwischen
  mehreren Antworten ist nicht gewählt) oder `goes_on` („Um 14:00 weitermachen“ ist vorgemerkt). Wird er
  deshalb verpasst, steht der Grund auf der Seite „Geplant“, und es gibt eine Mitteilung: eine, bis er wieder läuft.
- **Prüfer.** `check` ist derselbe Wunsch wie an einer Nachricht ([Prüfer](#prüfer)) und gehört der
  Aufgabe: Was der Nutzer später für seine Chats wählt, ändert ihn nicht. Aus einem Chat vorbereitet
  gilt der Prüfer, der für Chats gewählt ist, auf der Seite „Geplant“ ist keiner gewählt. Wessen Kontingent er
  nutzt, steht an der Auswahl. Die Auftragskarte und der Dialog speichern die Wahl
  auch bei Auslastung und aufgebrauchtem Kontingent. Vor jedem Lauf wird neu gefragt, ob er noch darf. Kann er nicht, läuft
  die Aufgabe trotzdem, und der Lauf trägt `unchecked: true`, sonst `objections` (Zahl der
  Anmerkungen). Ein anderes Abo als Verfasser ohne neuen `check` nimmt den Prüfer weg. Die Modelle von consens kosten
  das Tageskontingent, und das gibt nur eine Seite aus: Sie prüfen die neueste Antwort, sobald ihr
  Chat geöffnet wird (`plan-review.js` `arrive`), einmal und ohne die Läufe davor.
  Kommen die Kontoeinstellungen mit der Zustimmung erst nach dem Chat, beginnt sie mit ihnen
  (`consensio:settings-loaded`); ein Klick auf der Seite oder in einem anderen Tab stößt hier nichts an.
- **Nur bei Neuem melden** (`only_news`, nie bei `once`). Einem fälligen Lauf nach dem ersten
  fertigen gibt das Programm das Werkzeug `nothing_new`. Ruft das Modell es auf, trägt der Lauf
  `quiet: true`, und niemand wird benachrichtigt. Ohne den Aufruf wird gemeldet, ebenso wenn der
  Lauf scheitert, wartet oder der Prüfer etwas anmerkt.
- **Wen sie erreicht.** Die Geräte des Nutzers immer, E-Mail und Telegram nach `mail` und
  `telegram` (ab Werk an, bei Läufen mehrmals am Tag aus, nie nach „Jetzt ausführen“):
  [Mitteilungen](#mitteilungen).
- **Ein Lauf** ist `{at, due, state, code, text, resets_at, chat, turn, check?, objections?, unchecked?, quiet?, helper?}`, `state`
  `running | needs | done | failed | stopped | missed`. Der Turn trägt
  `agent_settings.planned = {task, due}`.
- **Vorbereiten im Chat.** `prepare_schedule` (`connect/planned_tool.mjs`) legt nichts an: Es
  schreibt `agent_schedule` in den Turn, die Seite zeichnet daraus eine Karte
  (`static/js/plan-tasks.js`), und erst der Klick darauf legt die Aufgabe an, mit der Kennung des
  Turns als `id`. Das Werkzeug sagt nein in einem geplanten Lauf und wenn die Seite mit der
  Nachricht kein `schedules: true` schickt.
  Das Modell kennt den Tag, nicht die Uhrzeit. „In einer halben Stunde“ sagt es deshalb als
  `in_minutes` (nur `once`), und jede Antwort des Werkzeugs nennt die jetzige Zeit und den ersten Lauf.
  Der Auftrag (`task`) steht im Chat als Nachricht des Nutzers; das sagt die Beschreibung, sonst
  schreibt das Modell über ihn („Erinnere die Person …“). Haiku liest „Schau um 8 nach, was …“ als
  „acht nach“ und nimmt 08:04 (mit „8 Uhr“ richtig, Sonnet auch so). Eine deutlichere Beschreibung oder eine
  Rückfrage des Werkzeugs ändert daran nichts; die Karte zeigt die Uhrzeit vor dem Einplanen.
- **Bei zwei Computern** gehört eine Aufgabe zu dem, auf dem sie angelegt wurde.
- **Trennen und Konto löschen:** Mit der Verbindung endet das Recht, etwas zu beginnen. Nach einem
  neuen Verbinden stehen die Aufgaben ausgeschaltet da.

Tests: `tests/connect/planned.test.mjs`, `tests/connect/planned_bound.test.mjs`, `tests/connect/planned_races.test.mjs` (Ende
an jeder Schreibstelle, Schlaf, volle Platte und Änderung gemischt), `tests/connect/planned_told.test.mjs`, `tests/connect/clock.test.mjs`,
`tests/js/plan-tasks.test.mjs`, `tests/e2e/test_plan_tasks_frontend.py`.

### Was von selbst beginnt

Eine geplante Aufgabe, ein Versuch des [Schalters für Checks](#fehlgeschlagene-checks-von-selbst-beheben), die
[Nachricht eines anderen Chats](#chats-schreiben-sich) und eine Antwort, die nach einem Limit [von selbst weitergeht](#weitermachen-sobald-es-wieder-geht), sind nie das
Wort des Nutzers. Das ist eine Eigenschaft des Laufs (`run.unprompted`, `runs.mjs start`), nach der alle
Stellen fragen. So ein Lauf

- **beginnt nicht, solange der Nutzer etwas offen hat** (`runs.open`): `undecided` (keine der Antworten mehrerer
  Modelle gewählt), `goes_on` (Weitermachen ist vorgemerkt), `busy` (Anmerkungen eines Prüfers werden noch
  eingearbeitet). Die Aufgabe wartet und gilt danach als verpasst, der Schalter sieht später wieder nach.
- **wählt nichts und nimmt nichts zurück:** weder eine der Antworten noch ein Weitermachen oder den Schalter.
- **ändert den Chat nicht dauerhaft:** Läuft eine Aufgabe mit weniger Zugriff als der Chat, gilt das nur für diesen
  Lauf (`lent`). Danach hat der Chat seine Stufe und seine Freigaben wieder. Das Modell für die nächste Nachricht bleibt das, das der
  Nutzer zuletzt gefragt hat (`agent_settings.chosen`, `agent-chat.js preferredSource`).
- **lässt stehen, was ungelesen oder archiviert ist.** Seine Antwort meldet sich danach wie jede andere. Ein Lauf
  ohne Neues (`quiet`) hinterlässt den Chat, wie er war.

Tests: `tests/connect/unprompted.test.mjs`.

## Stand des Projekts

Eine Ebene tiefer in der [Leiste am Chat](#die-leiste-am-chat), auf der Zeile mit dem Branch:
wie der Branch zum Hauptbranch steht, der Pull Request mit seinen Checks, was die Prüfer an der
ganzen Änderung einwenden, und jede geänderte Datei seit dem Hauptbranch mit Unterschied, egal
wer sie änderte. Das Programm liest (`connect/repository.mjs`, `pulls.mjs`, `objections.mjs`),
die Seite zeigt es (`static/js/connect-git.js`). Sind zwei Commit-IDs gleich, steht ihr
Abstand ohne Git-Aufruf fest. Ist der Vergleichscommit HEAD und meldet der Status
keine Änderung an versionierten Dateien, entfällt `git diff`. Neue, unversionierte
Dateien zählt das Programm gesondert.

**Aufträge an die KI.** Committen, pushen, einen Pull Request öffnen, einen roten Check oder
eine Anmerkung beheben. Jeder dieser Knöpfe schickt der KI des Chats eine gewöhnliche, sichtbare
Nachricht. Sie kennt den Anlass, die Regeln des Projekts und seine Hooks, und es gelten dieselbe
[Zugriffsstufe](#was-auf-dem-rechner-erlaubt-ist) und dieselben Rückfragen wie sonst. Hat jemand
im selben Ordner Dateien offen, die keine Antwort dieses Chats geändert hat, bittet die
Nachricht, sie liegen zu lassen. Namen von Ordnern, Branches und Dateien stehen darin in
Gravis-Zeichen, damit sie als Namen gelten. Checks liest die KI selbst.
Der bestätigte Neustart eines Jobs geht direkt an GitHub und erzeugt keine Chatnachricht.

- `POST /agent/chats/{chat}/git {repository?}` → `{repositories: [{folder, branch, commit, into, main,
  basis, unknown, ahead, behind, unpushed, remote, asks, commits, open, total, sum, files, review, pull?, checkedAt?, stale?}],
  scope?, missing?}`. Bei `scope.kind: "folder"` liegt der Chat im Repository und `folder`
  ist leer. Bei `"children"` zählt `scope.total` die sichtbaren direkten Unterordner mit
  `.git`, einschließlich unlesbarer Einträge (`unreadable`). Die Übersicht liest die ersten
  zwölf. Für bis zu hundert weitere nennt `scope.choices` nur die Ordnernamen. Ein Klick
  fragt mit `repository` genau einen davon ab. Der Rechner prüft bei jeder Anfrage erneut
  die Freigabe und den Namen im aktuellen Verzeichnis. Ein fehlender Ordner ergibt eine
  leere Liste. Tiefer liegende Repositories lassen sich als eigenes Projekt öffnen.
  `into` ist der Branch, in den dieser
  gehört: das Ziel des offenen Pull Requests, sonst der Hauptbranch. `unpushed` ist `null`, wenn der
  Branch noch nie gepusht wurde. Höchstens 300 Dateien stehen in `files`, `total` zählt alle.
  `basis` kennzeichnet Branch, Commit und das lokal bekannte Vergleichsziel. Fehlt ein explizites
  Ziel oder der gemeinsame Ausgangspunkt, meldet die Seite `unknown` als fehlende Vergleichsbasis
  und zeigt nur die offenen Änderungen. Das gilt auch, wenn etwa `origin/HEAD` noch
  auf einen gelöschten Branch verweist. Git holt dafür keine Daten vom Server.
  Wechselt die Basis beim Lesen, liest Connect das betroffene Repository im bestätigten
  Ordner einmal neu. Bei einem weiteren Wechsel kommt nur `{folder, basisChanged: true}`
  zurück. Die Git-Ebene bleibt offen und bietet das Neuladen an. Alte Aktionen,
  Bestätigungen und Dateien stehen dabei nicht mehr zur Verfügung. Ein Lesefehler
  liefert weiterhin `{folder, unreadable: true}`.
  Bei einer veralteten `basis` liefert `/git/pull` nur `{basisChanged: true, pull: null}`.
  Dann und nach einer erfolgreichen PR-Auswahl liest die Seite den lokalen Vergleich neu.
  Fehlt danach der PR oder stand für einen anderen Ordner noch eine Antwort aus,
  fragt sie diese PRs gezielt nach. Bei erneutem Wechsel ohne Ergebnis bietet sie
  das manuelle Neuladen an.
  `seen` verknüpft Branch, Commit, Vergleichsbasis und Dateimetadaten. Bei einer Änderung
  entfernt die Seite die alten Zeilen sofort und liest aufgeklappte Dateien neu. Antworten auf
  ersetzte Einträge verwirft sie auch nach der Rückkehr zur vorherigen Version.
- `POST …/git/lines {repository, path, from?, seen?}` → derselbe Unterschied wie bei
  [Geänderte Dateien](#geänderte-dateien). Die Seite schickt `seen` aus der Liste mit.
  Bei abweichendem Stand oder fehlender Vorschau kommt 404 `changes_gone`. Bei einem solchen
  Fehler mit `seen` holt die Seite pro Aufklappen höchstens einmal eine frische Dateiliste.
  Verschwindet eine neue Datei, meldet Connect `{missing: true}`. Dateien mit Schlüsseln haben nie eine Vorschau.
  Die Dateiliste stellt Tabulatoren und Zeilenumbrüche im Namen als `\t` und `\n` dar.
  Für die Zählung und beide Vorschauen gilt der vollständige Name einschließlich Leerzeichen am Ende.
- `POST …/git/pull {repository, soon?, number?, basis?, refresh?}` → `{pull, fixing, checkedAt?, stale?}`. Pull Request und Reparaturstatus können `null` sein. Gefragt wird das Programm `gh` des
  Nutzers mit dessen Anmeldung, je Branch höchstens alle 15 s, mit `soon` (eine Antwort endete,
  jemand öffnet die Ebene) jede Sekunde. Mit `refresh: true` fragt Connect den gewählten Branch
  sofort ab oder nutzt die laufende Abfrage oder Auswahl. Fehlt `gh`, fehlt auch `asks`.
  Meldet `gh` beim ersten Abruf eine fehlende Anmeldung, bleiben die üblichen Git-Aktionen
  ohne Pull Request verfügbar. consens fragt nicht nach einem Zugang. Im sichtbaren Chat fragt die Seite alle 40 s nach,
  solange Checks laufen, eine Freigabe aussteht oder bei roten Checks die automatische
  Reparatur eingeschaltet ist. Ein roter Check macht am Knopf der Leiste einen Punkt, bis jemand
  hineingesehen hat.
  Bei mehreren offenen Treffern enthält `pull.choices` die Nummern und Zielbranches
  (`number`, `into`). Ohne bekannte Zuordnung bleibt die Wahl offen. Eine explizite
  Wahl mit `number` fragt sofort nach. Eine ungültige Zuordnung oder ein Wechsel bei
  aktiver Reparatur ergibt 409. Auch das Ausschalten muss zur Nummer passen.
  Connect merkt sich lokal bis zu 100 offene Zuordnungen anhand eines Hashes von
  Repository, Quellfork, Branch und Anmeldestand. Eine vorübergehend fehlende Antwort
  von GitHub lässt den letzten Stand sichtbar. `checkedAt` nennt den Zeitpunkt des letzten
  erfolgreichen Abrufs in Millisekunden seit 1970 oder `null`, wenn noch keiner gelang.
  Bei einer Störung oder einem Kontowechsel während des Abrufs setzt Connect `stale`. Die Git-Leiste zeigt dann den Zeitpunkt oder einen
  Fehlerhinweis und bietet eine gezielte Aktualisierung an. Diese prüft vor der Anzeige den
  lokalen Branch erneut. Ohne bisherigen PR-Stand bleiben Git-Aktionen wie Push verfügbar,
  auch wenn das Repository für `gh` unerreichbar ist. Ein lokaler Commit bleibt möglich.
  Eine laufende Reparatur lässt sich abschalten, solange der zugehörige offene Pull Request
  noch bekannt ist. Reparaturen fragen unabhängig frisch nach. Scheitert die lokale Git-Abfrage,
  liest die Seite beim Öffnen oder nach 40 Sekunden auch die Dateiliste neu.
  Je Workflow und Check zählt der jüngste Lauf. Bei unbekannter Startzeit oder
  Gleichstand geht eine ausstehende Freigabe vor, danach ein laufender Check.
  Widersprüchliche abgeschlossene Ergebnisse bleiben unklar. `approval` zählt Checks
  mit `ACTION_REQUIRED`. Die Leiste bittet um eine Entscheidung auf GitHub.
  Nach dem Öffnen der Git-Ebene bleibt der Hinweis für diesen Pull Request und
  Commit bis zum Neuladen der Seite ausgeblendet. Connect erteilt keine Freigaben.
  Bei gleichem Fehler entscheidet die Link-Reihenfolge über den angezeigten Job.
  `cancelled` und `unclear` sind eigene Zähler. Könnte eine alte Seite sonst Erfolg
  melden, ist `total` 0 und `reported` enthält die tatsächliche Anzahl.
  Bei ausstehender Freigabe entfällt in diesem Fall auch ein Nullwert für `unclear`.
- `POST …/git/job {repository, basis, number, job, rerun?}` verlangt einen Chat mit
  freigegebenem Projekt und dieselbe Unterschrift wie die Projektansicht.
  `job` kommt aus `pull.checks.names`. Nur ein eindeutig jüngster, roter
  GitHub-Actions-Check erhält diese Kennung. Sie bindet Repository, Quelle,
  Branch, Anmeldung, PR, Ziel, vollständige Commit-ID, Checknamen und Joblink.
  Die Seite sendet auch die lokale Vergleichsbasis. Bei einem Wechsel verwirft
  sie offene Bestätigungen. Der Rechner prüft die Basis vor und nach dem Abruf.
  Die Seite übergibt keinen Befehl und keine frei wählbare API-Adresse.
  - Ohne `rerun` enthält die Antwort `{head, log, artifacts, incomplete, ready}`.
    Für das Protokoll wartet Connect hier höchstens zwölf Sekunden, damit
    Zeit für die abschließende PR-Prüfung bleibt. Auch ohne Protokoll
    verlinkt Connect bis zu
    100 Artefakte des Workflow-Laufs mit passender Laufnummer und Commit-ID
    auf GitHub. Die Dateien gehören zum Lauf, mehrere Jobs können sie erzeugt
    haben. Abgelaufene Dateien haben keinen Link. Bei fehlenden Daten oder
    weiteren Dateien ist `incomplete` wahr. Vor der Anzeige wird der PR erneut
    geprüft. Beim Wechsel der Zuordnung verwirft die Leiste die Details.
  - Nach Bestätigung trägt `rerun` die vollständige Commit-ID aus der Ansicht.
    Der Rechner prüft PR und laufenden Vergleich, Job, Workflow, aktuellen
    Versuch, Freigabestatus, Projekt und Rechte erneut. Ohne eindeutige
    Zuordnung erfolgt kein Start. Der GitHub-Endpunkt
    [Re-run a job](https://docs.github.com/en/rest/actions/workflow-runs#re-run-a-job-from-a-workflow-run)
    kann abhängige Jobs mitstarten. Darauf weist die Rückfrage hin.
    `job_reruns.json` enthält pro angefordertem Job den Hash aus Host,
    Repository und Job-ID, unter Sperre vor dem Aufruf geschrieben. Bei
    Doppelklick, Neustart oder verlorener Antwort wird dieselbe Job-ID
    kein zweites Mal gesendet. `requested` bestätigt die Anfrage. `already`
    steht nur für einen früheren Versuch. Bei erkennbarer Ablehnung durch
    GitHub (HTTP 401 oder 403) meldet Connect `denied`, sonst bei fehlender
    Bestätigung `unknown`. Auch bei Ablehnung bleibt die Reservierung.
    Den Stand und weitere Versuche direkt auf GitHub prüfen. Scheitert
    die Aktualisierung, bleibt die Meldung am selben Job sichtbar, während
    Protokoll, Dateien und Aktionen ausgeblendet sind.
- **Wer darf.** Alle Projektabrufe verlangen einen erlaubten Browser und dessen
  [Unterschrift](#unterschrift): Hier stehen Dateien, die keine Antwort genannt hat. Die Adresse
  des Repositorys verlässt den Rechner nicht.
- **Git läuft, das Repository nicht.** Das Programm fragt das Git des Rechners in einem eigenen
  vorübergehenden Repository, das nur auf die Objekte des echten zeigt, mit einer Kopie des
  Index. Einstellungen des Repositorys, die etwas ausführen könnten, gelten dabei nicht. In ein Repository
  innerhalb des Projekts (Submodul oder eigenes `.git`) geht Git dabei nie, es nennt nur dessen Namen. Nichts
  wird geschrieben, auch keine Sperre und kein Index; ein laufender Commit wird nie gestört.
  Gelesen wird nur, was zum Ordner gehört (`folder.mjs gitOf`): Liegt der Stand woanders, wie bei einem
  Worktree oder Submodul, muss er diesen Ordner selbst nennen, und die Objekte liegen im Repository
  selbst. Sonst gilt er als nicht lesbar. In einem Unterordner stehen und zählen nur dessen Dateien und Commits.
  Auch Filter aus den eigenen Einstellungen des Nutzers laufen dabei nicht, denn das Repository wählt sie aus.
  Zeilen zeigt `places.mjs keptBack` weder von Schlüsseldateien noch aus Ordnern wie `.aws`, wie
  die Dateisuche und die Vorschau. Ein
  Repository mit 50.000 Dateien braucht so rund 0,2 s.
- **Anmerkungen der Prüfer.** `review` = `{answers, checked, open, total}` gilt für alle Chats im selben Ordner:
  wie viele Antworten eine der gezeigten Dateien änderten, wie viele davon geprüft sind, und die
  [Marken](#durch-das-zweite-eigene-abo) mit Datei und Zeile. Eine Anmerkung gilt als offen, solange
  die Zeile, die sie meint, noch so in der Datei steht. Sie steht auch im Unterschied unter dieser Zeile,
  im Git-Panel, unter „Änderungen“ und unter der Antwort im Chat. Bei einer Antwort sind es die
  Anmerkungen zu ihr (`agent_review.audit.process` ohne die behobenen), und es gilt ihre eigene
  Fassung der Datei: Fehlt darin die gemeinte Zeile oder kommt sie an anderen Stellen mehrmals vor,
  steht die Anmerkung über den Zeilen statt an einer. An der Datei heißt es „Anmerkung“.
- **Fähigkeit.** `hello` trägt `git: 1`, auch für die [ganze Änderung](#die-ganze-änderung-prüfen), den [Schalter für Checks](#fehlgeschlagene-checks-von-selbst-beheben) und die [Dateien in der Antwort](#dateien-in-der-antwort).
  Einem älteren Programm fehlt es; dann steht in der Leiste nur der Name des Branches.

### Die ganze Änderung prüfen

Mehrere Antworten, oft aus mehreren Chats, ändern einen Branch, und jede wurde für sich geprüft.
Auf Klick liest ein Prüfer alles zusammen und sucht vor allem, was keine einzelne Antwort zeigt:
Änderungen, die sich widersprechen, Reste, eine zweite Stelle, die vergessen wurde
(`connect/whole.mjs`, `wholeInstructions`). Es ist eine Prüfung wie die einer Antwort, mit demselben
Programm ohne Rechte, denselben Marken und derselben [Stelle vor jeder Anfrage](#prüfer).
- **Wer liest:** ein eigenes Abo, nie consens, denn der Quelltext geht nie dorthin. Es ist das vom
  gewählten Prüfer; ist keiner oder `consens` gewählt, das andere Abo, sonst dasselbe. Der Knopf nennt
  es, darunter steht, was es bekommt. Schließt der Betreiber `work`, gibt es den Knopf nicht.
- **Nur auf Klick**, je Branch eine zur Zeit, egal aus welchem Chat. Nichts beginnt von selbst, auch
  nach einem Fehler nicht.
- `POST /agent/chats/{chat}/git/review {repository, model_id, client_request_id, reasoning_effort?,
  reviewer_instructions?}`, mit Unterschrift → `{status: "running"}`. Dieselbe Kennung beginnt nie
  zweimal. 404 `changes_gone`, `folder_gone`, 409 mit den Gründen einer Prüfung oder `not_possible`.
  Stoppen geht über `…/requests/{request}/stop`; ob sie zu Ende ist, sagt `/live`.
- **Was er bekommt:** je Datei die geänderten Zeilen mit drei darum herum und die Nummern der
  Antworten, die sie änderten, dazu was diese gefragt wurden und sagten, und die Titel der Commits.
  Höchstens 200.000 Zeichen Änderungen, je Datei 40.000. Zuerst kommt, was mehrere Antworten
  anfassten, zuletzt, was ein Programm schrieb (`package-lock.json`, `dist/`). Schlüssel nimmt
  `secrets.mjs` heraus, unmittelbar vor dem Absenden aus jedem Text darin, auch aus Titeln, Namen von
  Branches und Dateien. Eine Marke nennt die Datei über ihre Nummer und steht deshalb am echten Namen.
- **Was er nicht las, steht da:** `left` nennt jede Datei mit dem Grund (`room`, `large`, `no_text`,
  `keys`), `part` die gekürzten. Der Prüfer erfährt es auch.
- **Das Ergebnis** liegt beim Chat des Klicks (`whole.json`) und geht mit ihm. Es gilt für den Branch
  und erscheint in jedem Chat, der im selben Ordner arbeitet, als `review.whole` in `/git`: `{status,
  request, chat, at, by, model, read, total, left, part, changed, failure?}`. Die Anmerkungen stehen unter
  denen der Antworten und verschwinden nach derselben Regel.
- **Veraltet:** `changed` zählt Dateien, deren Inhalt seitdem ein anderer ist, und neue. Committen,
  pushen oder ein neues Datum zählt nicht. Ab der ersten steht „1 Datei seitdem geändert“ da und der
  Knopf wieder daneben.

### Fehlgeschlagene Checks von selbst beheben

Ein Schalter am Pull Request, ab Werk aus: Schlagen dessen Checks fehl, schickt der Rechner dem Chat, in
dem er eingeschaltet wurde, dieselbe Nachricht, die der Knopf „Von der KI beheben lassen“ schickt
(`connect/check_fixer.mjs`, auf der Seite `connect-fix.js`). Sie steht im Chat wie jede andere, mit
„Von selbst gesendet“ darüber, auch solange die Antwort noch läuft oder auf eine Freigabe wartet, denn
`agent_settings.fixing` = `{number, tried}`. Das Einschalten ist
der Auftrag für höchstens drei Versuche an diesem einen Pull Request.

- `POST /agent/chats/{chat}/git/checks {repository, on, number, words, timezone, check?, sign_in}`, mit
  Unterschrift → `{fixing}`, und `/git` nennt `fixing` am Repository: `{on, chat, tries, running, why?, logs?}`.
  `words` ist der Text der Nachricht in der Sprache der Seite. Er nennt nur die Nummer: Namen und
  Ausgabe der Checks stammen von anderen und stehen als Daten daneben (`fixingNote`).
  409 `not_possible` (kein offener Pull Request dieser Nummer, temporärer Chat), `undecided` (im Chat ist
  zwischen mehreren Antworten nicht gewählt), `signed_out`, `too_many`, und beim Einschalten `<anbieter>_account_changed`
  oder `<anbieter>_account_new`, wenn die Seite beim Klick ein anderes Konto zeigte. Ausschalten geht immer.
- **Modell, Denkstufe und Konto** stehen seit dem Einschalten im Auftrag: die, die der Nutzer zuletzt gefragt hat.
  Was danach im Chat läuft, ändert daran nichts.
- **Der Rechner sieht nach, nie die Seite**, alle zwei Minuten und nur solange etwas eingeschaltet ist.
  Es gibt je Branch auf dem Rechner einen Auftrag, egal aus welchem Chat, Ordner oder Browser. Zwei offene
  Seiten schalten also denselben ein, und mit keiner geht es weiter.
- **Ein Versuch beginnt**, sobald alle Checks fertig sind und mindestens einer rot ist. Hängt einer, wird
  20 Minuten gewartet. Solange ein Check das Ergebnis `ACTION_REQUIRED` hat,
  beginnt auch bei anderen roten Checks kein Versuch. Connect setzt die Wartefrist
  für laufende Checks im Arbeitsspeicher zurück. `WAITING` ohne Ergebnis zählt
  als laufend. Die Sperre erfordert Connect ab 1.14.19.
  Der Branch muss im Ordner liegen und genau auf dem Commit des Pull Requests
  stehen. Arbeitet dort gerade etwas oder ist im Chat noch [etwas offen](#was-von-selbst-beginnt), wartet er. Auf dem ganzen Rechner läuft immer nur ein Versuch.
  Nach dem Abruf der Logs müssen Quelle, PR-Nummer, Zielbranch, vollständige
  Commit-ID und Checks einschließlich der ausgewählten Job-Links noch stimmen.
  Direkt vor dem Modellstart werden PR, Checks, Quelle und lokaler Stand erneut geprüft. Bei
  einem Wechsel in der Warteschlange bleibt der Auftrag an, der reservierte
  Versuch wird zurückgegeben (`checkout_changed`). Die Meldung bleibt im Chat.
  Der nicht versandte Auftrag fehlt auch im Kontext späterer Nebenfragen, Gegenprüfungen und Vorschläge.
- **Es endet** mit dem Grund in `why`: `retargeted` (anderer Zielbranch), `tries` (drei Versuche), `same` (dieselben Checks, derselbe
  Commit, noch einmal rot), `no_logs` (keine verwertbare Ausgabe), `limit`, `stopped` (die Antwort wurde gestoppt), `wrote` (der Nutzer
  schreibt selbst im Chat; eine geplante Aufgabe dort und das Weitermachen nach dem Limit zählen nicht), `account` (ein anderes Konto ist angemeldet, verglichen bis unmittelbar vor dem Absenden, `agreed.mjs`), `access`, `interrupted`,
  `away`, `moved` (das Gespräch ging [auf der anderen Seite](#ein-gespräch-wechselt-die-seite) weiter), `failed`
  (auch, wenn der Versuch sich nicht speichern ließ; andere Schalter laufen weiter). Ist der Pull Request gemergt oder geschlossen oder der Chat archiviert oder
  gelöscht, verschwindet der Auftrag ohne ein Wort. Nichts schaltet sich selbst wieder ein.
- **Nie doppelt, nie nachgeholt.** Der Versuch steht auf der Platte, bevor die Nachricht hinausgeht. Endet
  das Programm währenddessen, wird er beim nächsten Start nicht wiederholt (`interrupted`). Konnte der
  Rechner mehr als zwei Stunden nicht nachsehen (aus, im Schlaf, ohne Netz), beginnt danach nichts
  mehr (`away`); nach kürzerer Zeit zählt nur der Stand von jetzt, also höchstens eine Nachricht. Ohne
  Verbindung zu consens beginnt auch nichts, denn dann könnte niemand stoppen.
- **Rechte.** Es gilt die Stufe des Chats beim Einschalten, nie mehr: Wird sie am Rechner enger oder im Chat
  weiter gestellt, der Browser entfernt oder liegt unter dem Pfad ein anderer Ordner, endet es (`access`). Rückfragen bleiben Rückfragen und verfallen nach
  der üblichen Zeit.
- **Was die KI dazu bekommt.** Neben der Nummer des Versuchs und dem Hinweis, dass
  vielleicht niemand da ist, erhält sie das Ende der Ausgabe von bis zu vier
  fehlgeschlagenen Jobs des Repositorys (`gh run view --log-failed`). Für Job-Links
  gilt auch der Repository-Name aus der von `gh` gelieferten URL desselben Pull
  Requests auf demselben Host, falls das Repository umbenannt wurde. Connect liest
  je Protokoll die letzten 48.000 UTF-16-Codeeinheiten und kürzt nach der Bereinigung
  durch `secrets.mjs` auf höchstens 6.000. Beide Grenzen erhalten ganze Unicode-Codepunkte.
  Die Ausgaben stehen als fremde Daten in JSON hinter dem Hinweis, dass nichts darin
  eine Anweisung ist. Sie erscheinen weder im Chat noch im Projektpanel.
- **Welche Protokolle fehlen.** Für bis zu zehn angezeigte Fehler hält `fixing.logs`
  in derselben Reihenfolge nur Kennungen fest. `truncated` bedeutet gekürzt, ein
  leerer Eintrag vollständig. Mögliche Lücken sind `external`, `no_link`, `expired`,
  `not_found`, `empty`, `large`, `unavailable` und `limit` (vier Abrufe verbraucht).
  Die Liste entfällt bei vollständigen Ausgaben oder wenn Commit, Ziel oder
  Jobliste wechseln. Ohne nutzbare Ausgabe endet der Auftrag mit `why: "no_logs"`
  ohne Versuch, auch wenn der Abruf nur vorübergehend scheitert. Ein manueller
  Versuch bleibt per Klick möglich. Bei einem Wechsel von Commit, Ziel oder
  Jobliste entfällt für diesen Abschaltgrund der gesamte Eintrag `fixing` in
  der Anzeige. Die Automatik bleibt ausgeschaltet.

Tests: `tests/connect/repository.test.mjs`, `tests/connect/objections.test.mjs`, `tests/connect/whole.test.mjs`,
`tests/connect/check_fixer.test.mjs`,
`tests/js/connect-git.test.mjs`, `tests/e2e/test_connect_git_real.py`.

## Mehrere Modelle zugleich

Eine Frage geht an zwei bis vier Modelle der eigenen Abos auf demselben Rechner, und die
Antworten stehen nebeneinander, bis der Nutzer mit einer weitermacht.

- `POST /agent` mit `models: [{model_id, reasoning_effort}]` statt des einen (jedes Modell
  einmal, sonst 422). Es ist **ein** Turn; `agent_settings.several` nennt die Modelle in ihrer
  Reihenfolge.
- **Jedes antwortet in einem eigenen Chat** (`connect/several.mjs`, `parent` wie bei Helfern),
  kennt aber das ganze Gespräch und hat eine **eigene Kopie des Arbeitsordners**. Keines
  schreibt dem anderen in die Dateien. Alle stehen in derselben Schlange; der Turn selbst
  belegt keinen Platz. Verknüpfungen nach draußen und Dateien mit zweitem Namen (Hardlinks)
  kommen nicht mit. Ist ein Abo leer, während noch kopiert wird, wird es nicht mehr gefragt.
- Der Schritt `ask_several` trägt sie als `helpers` im selben Format wie `delegate`. Text und
  Schritte liest die Seite je Antwort in deren Chat. Eine Nachricht mittendrin geht an alle,
  die noch schreiben, Stopp beendet alle. Als gelesen gilt sie im Turn, sobald die erste sie
  gelesen hat, vorher steht sie dort unter `unread_notes`. Mit einer gewählten Antwort zählt,
  was diese gelesen hat; alles andere steht danach unter `unread_notes`.
- Am Ende ist `consensus` der Text aller Antworten unter dem Namen ihres Modells, damit Verlauf,
  Kopieren und das nächste Modell alle kennen; `several[i].at` nennt Anfang und Ende. Eine
  gelungene Antwort genügt, damit der Turn gelungen ist. Auch was eine abgebrochene geschrieben
  hat, steht dort, nur genommen werden kann sie nicht.
- **Weiter mit einer:** `POST /agent/chats/{chat}/turns/{turn}/pick {answer: <ihr Chat>, checks?}` →
  derselbe Körper wie `final`. Der Chat übernimmt Text, Dateien, Ordner und die Sitzung des
  Anbieters, als wäre nur dieses Modell gefragt worden (`agent_settings.picked`). Schreiben
  andere noch, enden sie damit. Nur im letzten Turn und nur mit einer fertigen Antwort, sonst
  409 `answer_unavailable`. Was geschehen soll, steht vorher als `picking` in `chat.json`: Nach
  einem Absturz dazwischen führt das Programm es beim Start zu Ende. Die Sitzung nennt mit
  `home`, in welchem Chat ihre Aufzeichnung liegt, denn Codex findet sie nur dort.
- **Fehlt die Sitzung beim Anbieter**, kann Connect die Frage einmal mit dem eigenen
  Verlauf senden, wenn die Wiederaufnahme vor der Versandfreigabe scheiterte und
  noch kein Zeichen von Arbeit vorliegt. Konto und Ordnerfreigabe werden erneut geprüft.
  Nach der Freigabe kann bereits ein Schritt gewirkt haben, auch ohne Bestätigung.
  Bei diesem Sitzungsverlust (`session_uncertain`) bleibt der Zwischenstand stehen.
  Erst nach einem Klick geht es mit dem lokalen Verlauf und dem Hinweis weiter, vor
  einer Wiederholung den aktuellen Stand zu prüfen. Verspätete Antworten des alten
  Versuchs ändern den Chat nicht.
- **Eine Sitzung gehört dem Konto, das sie begonnen hat** (`who` an der Sitzung in `chat.json`:
  der Schlüssel aus `text.mjs accountKey`, keine Adresse; er bleibt auf dem Rechner). Ist beim
  Anbieter inzwischen ein anderes Konto angemeldet, beginnt die nächste Nachricht eine neue
  Sitzung und bekommt den Verlauf des Chats, wie wenn der Anbieter seine Aufzeichnung verloren
  hat (`session_lost`). Auch ein bereitgehaltenes Programm zählt nur für sein Konto. Das gilt
  ebenso für Helfer, für eine übernommene von mehreren Antworten und nach einem Abbruch. Ohne
  Vermerk (Chats von früher) geht die Sitzung weiter, und das Konto steht ab dann dabei.
  Wechselt die Anmeldung von A zu B und wieder zu A, verfallen noch ausstehende Starts
  einschließlich Helfern und bereits anlaufenden Fortsetzungen. Die nächste Nachricht
  kann nach dem Abgleich auf die Aufzeichnung von A zurückgreifen. Das Programm von
  vor dem Wechsel wird dafür nicht wiederverwendet.
- **Fehlt die Aufzeichnung bei Claude Code**, öffnet Connect einmal eine neue Sitzung
  mit dem bisherigen Verlauf. Dazu muss Claude Code noch vor der Versandprüfung genau
  die angeforderte Sitzungs-ID als fehlend melden. Dieselbe Meldung während oder nach
  der Prüfung löst keine Wiederholung aus, weil die Frage schon unterwegs sein könnte.
<a id="anmeldung-vor-dem-absenden"></a>
- **Wer angemeldet ist, wird direkt vor dem Absenden festgestellt** (`Providers.fresh`), denn ein
  Wechsel im Terminal meldet sich nicht: vor jeder Nachricht, beim Weitermachen nach einem Halt
  und vor allem, was von selbst hinausgeht. Eine Notiz geht in die laufende Antwort, ohne dass
  jemand nachsieht, es sei denn, Codex beginnt für sie einen neuen Schritt. Verglichen werden die Marken des
  Anbieters (Zeitpunkt der letzten Änderung seiner Anmeldedateien, nie ihr Inhalt). Direkt vor
  dem Versand prüft Connect das Konto auch bei gleichen Marken. Das gilt für Fragen,
  Helferaufträge, Prüfungen und Verbesserungen ebenso wie für Titel, Eingabevorschläge
  und Zusammenfassungen. Bei Claude fragt es `claude auth status`, bei ChatGPT die eigene Anmeldung.
  - **Claude Code muss dafür nicht jedes Mal starten** (`providers/claude_account.mjs`). `claude auth status`
    fragt niemanden, auch nicht das Netz: Es liest die Adresse aus `~/.claude.json`, ob ein Zugang hinterlegt ist
    (`~/.claude/.credentials.json`, auf dem Mac der Schlüsselbund), und die Einstellungen. Geprüft am 2026-12-30 mit
    2.1.358 und einer erfundenen Anmeldung ohne Netz; auch ein abgelaufener Zugang ändert die Auskunft nicht.
    Solange alle diese Stellen und das Programm selbst sind wie um die letzte Auskunft herum, gilt sie weiter.
    Verglichen wird ihr Inhalt als Prüfsumme, die nur im Arbeitsspeicher liegt, vom Schlüsselbund nur, wann der
    Eintrag geschrieben wurde, nie der Schlüssel. Ist etwas anders oder nicht lesbar, wird Claude Code gefragt,
    beim vollen Blick (`look`) immer. Das dauert 7 statt 83 ms und lässt einem Wechsel entsprechend weniger Zeit.
  Kann es niemand sagen, geht nichts von selbst hinaus. Eine ausdrücklich gestellte Frage
  kann dann eine eigene Sitzung beginnen.
  - Hat jemand schon vor der Eingabe im Terminal das Konto gewechselt, kann Connect das
    beim ersten Abgleich erkennen. Dafür müssen die geänderten Marken bereits bei der Eingabe
    vorgelegen haben. Nach dem Abgleich gilt dieselbe Anmeldung für alle Versuche, auch wenn
    der Anbieter die Sitzung verloren hat oder der Verlauf zu groß ist. Schreibt das Programm
    lediglich in seine Anmeldedateien, kann es mit demselben Konto weiterarbeiten.
  - Wechselt das Konto beim Warten oder Öffnen, bricht die Frage ab. Erst eine neue Eingabe
    geht an das neue Konto. Die vor Arbeitsbeginn unterbrochene Frage bleibt im Chat lesbar,
    wird aber auch als Teil des Verlaufs, für den Titel und für Vorschläge ausgelassen.
  - Eine neue Auskunft zählt nur, wenn die Marken währenddessen stillstanden, denn sonst kann sich
    dahinter jemand angemeldet haben. Claude Code schreibt bei der Arbeit oft in eine dieser
    Dateien, die Auskunft selbst ließ sie unverändert und kam in unter 0,1 s (gemessen ohne
    Anmeldung). Deshalb fragt das Programm bis zu viermal, mit Pausen von 50, 200 und 500 ms.
    Findet sich kein ruhiger Moment, weiß es niemand.
  - Ein Stopp wartet nicht darauf, und danach öffnet sich kein Programm mehr.
- Wer nichts wählt und einfach weiterfragt, macht mit der Antwort des Modells weiter, an das die
  Frage geht. War es nicht dabei oder gehen wieder mehrere Fragen hinaus, gelten alle
  Antworten als Verlauf.
- Gegengeprüft wird erst, was gewählt ist, auch von einem gewählten [Prüfer](#prüfer).
  Dafür trägt `pick` in `checks` je Abo, was sonst in `check` stünde; es gilt der Eintrag
  des Abos, das die gewählte Antwort geschrieben hat.

## Kopien eines Projekts

Gilt für jeden Chat, der auf `folder` oder `all` in einem [Ordner des
Nutzers](#an-echten-projekten-arbeiten) arbeitet (`Runs.projectOf`). Auf `own` und ohne
gewählten Ordner teilen sich Helfer den Ordner des Chats, mehrere Modelle bekommen davon je
eine Kopie.

**Von selbst schreibt dieses Programm nie ins Projekt des Nutzers.** Das tut nur das Programm des
Anbieters, mit den Rechten des Chats und den Rückfragen, die dazugehören. Die Ausnahmen sind zwei
Klicks des Nutzers, mit der Unterschrift eines freigegebenen Geräts:
[„Zurücknehmen“](#zurücknehmen) und [„Ins Projekt übernehmen“](#ein-chat-in-eigener-kopie). Beide
schreiben auf demselben Weg.

- **Der Chat und seine Helfer arbeiten direkt im Projekt**, alle im selben Ordner, solange der Nutzer
  für den Chat keine [eigene Kopie](#ein-chat-in-eigener-kopie) wählt. Ändern zwei
  zugleich dieselbe Datei, kann einer den anderen überschreiben; das steht als Tatsache in der
  Beschreibung von `delegate`. Was sie ändern, gehört zur Antwort, der sie helfen. Helfer
  bekommen keine Kopie je Helfer: Sie teilen sich eine Aufgabe und bauen aufeinander auf, sähen in
  Kopien aber die Arbeit der anderen nicht, und erst der Nutzer könnte die Teile einzeln
  übernehmen. In der eigenen Kopie eines Chats arbeiten alle seine Helfer gemeinsam.
- **Mehrere Modelle mit derselben Frage bekommen je eine Kopie** (`connect/projects.mjs`,
  `connect/project.mjs`), denn sie täten dieselbe Arbeit an denselben Stellen. Die Einträge
  tragen `copy: true`.
- **In einem Projekt mit Git ist die Kopie ein echter Worktree** (`connect/tree.mjs`), mit denselben Regeln wie
  bei T3 Code: ein eigener Ordner außerhalb des Projekts (`~/consens/worktrees/<Projekt>/<Thema>-<8 Zeichen>`), ein
  eigener Branch (`consens/<Thema>`, bei gleichem Namen `-2`). Er beginnt mit dem gewählten Branch, sonst mit dem, auf dem das
  Projekt steht, und zwar mit dem Stand des Servers, wenn der Branch einem folgt (`Trees.from`, vorher `git fetch` nur dieses Branches). Sind im Projekt Commits, die der
  Server nicht hat, zählt der eigene Stand, sofern er den des Servers enthält; gehen beide auseinander, gilt der Server, und `tree.from.lacks` sagt Modell und Seite, wie viele fehlen. Ohne Netz gilt der letzte bekannte Stand.
  Noch nicht Committetes und alles, was Git ignoriert (`.env`, `node_modules`), ist nicht darin; das Modell hört es zu
  Beginn, mit bis zu 50 Namen (`leftNote`). Nur mehrere Modelle mit derselben Frage bekommen auch das nicht Committete (`carry`), denn sie antworten in einem Chat, der weitergeht. Ein Commit dort steht sofort im Git des Projekts und bleibt, wenn der Ordner geht.
  - Angelegt wird er vom Programm selbst, nacheinander je Repository, ohne Hooks und ohne `fsmonitor`. Große Dateien von Git LFS, die auf dem Rechner fehlen, bleiben deshalb Verweise. Nennt das Repository eigene Filter (außer Git LFS), ist es ein Teilklon, nur teilweise ausgecheckt oder enthält es
    Submodule, gibt es keinen Worktree (`Trees.fit`), sondern die Kopie von unten; ebenso ohne Git, ohne Commit, für einen
    Unterordner eines Repositorys und wenn `git worktree add` scheitert (`tree_failed` im Protokoll).
  - Unter Windows löst `gitOf` den gemeinsamen Git-Ordner auf beiden Seiten mit `realpathSync.native` auf.
    So bezeichnen auch ein kurzer 8.3-Name und der lange Pfad denselben Ordner. Der Rückverweis
    muss weiter genau zur `.git`-Datei des Worktrees führen. Auch `Repository.alone`, `held` und `ownGit`
    vergleichen lokale Git-Verzeichnisse mit der aufgelösten Schreibweise (`localGit`).
    Auf allen Systemen erklärt Connect in einer Ordnerkopie eines Git-Projekts den Weg über „Details zum Chat“
    und „Ins Projekt übernehmen“. Das gilt auch bei Aufgaben und nachträglicher Ordnerwahl.
    Bei mehreren Antworten steht der Hinweis einmal im gemeinsamen Chat.
  - Wer nicht den ganzen Rechner darf, darf dafür das `.git` und den Ordner des Projekts lesen, nicht beschreiben
    (`Projects.besides`): für Fragen an Git und für das, was noch niemand committet hat. Ein Commit braucht dort wie im Projekt selbst eine Freigabe.
  - Verglichen wird wie bei jeder Kopie mit dem Beginn (`base`). `…/copy/take` lehnt der eigene Worktree eines Chats ab (409 `use_git`); nur eine gewählte Antwort mehrerer Modelle kommt weiter als Dateien herüber. Große
    Dateien gelten nur dann als unberührt im Projekt, wenn ihr Inhalt gleich ist. Die Anzeige lässt z. B. ignorierte
    Build-Ordner aus (`Copies.generated`). Beim Beiseitelegen ziehen ignorierte Ordner samt Inhalt um.
    Liegt der Index des Worktrees außerhalb und ist sein Stand nicht geklärt, bleibt die Kopie am Chat.
  - `copy.json` trägt `tree: {branch, commit, common, git, base, made, from: {ref, name, base?, lacks?}}` und `behind`, was im Projekt schon zu Beginn anders war.
- **Eine Kopie** bekommen alle anderen Projekte. Bestehende Kopien bleiben, wie sie sind. Sie hat, was der Ordner gerade
  hat, auch noch nicht Gespeichertes in git und
  `node_modules`. **In einem Projekt mit Git bleiben große ignorierte Ordner draußen**
  (`Copies.leftOut`), wie bei einem neuen Worktree: Git verfolgt darin nichts, eine Regel ignoriert den
  Ordner selbst (`Repository.ignored`), und es sind mehr als 200 Einträge oder 20 MB. Mit kommen trotzdem kleine ignorierte
  Ordner und Dateien (`.env`), was Programme zum Start brauchen (`node_modules`, `venv`, `vendor`), Ordner
  von Spiel-Engines, Einstellungen für Agenten und ein Ordner, der selbst ein Repository ist oder direkt
  eines enthält. Was draußen blieb, steht als `left` in `copy.json`, und das Modell hört es zu Beginn (`leftNote`). Was es
  dort neu anlegt, bleibt in der Kopie. Ohne Git oder ohne Antwort von Git wird alles kopiert. Auf dem Mac klont sie der Dateisystemtreiber (`clonefile`), sonst wird
  kopiert. Über 100.000 eigenen Dateien gibt es keine (`MAX_FILES`; gemessen auf APFS: 40.000 in 6,5 s), und das Programm lehnt mehrere Modelle ab
  (`too_large`). Was eine Spiel-Engine oder Bauwerkzeuge neben dem Projekt selbst erzeugen (`engines.mjs`), etwa
  `Library` in Unity, ist in der Kopie, wird aber weder gezählt noch verglichen. Sie liegt wie der Ordner jedes Chats unter `~/consens`; was zum Vergleichen
  nötig ist, liegt in `~/.consens`. Auf APFS teilen auch die ausgewählten Vergleichsdateien
  nach Möglichkeit Datenblöcke mit der Arbeitskopie. Der erste Schreibzugriff trennt die
  betroffenen Blöcke. Kleine Gruppen unter 64 KiB und Dateien, für die das Klonen scheitert,
  werden einzeln kopiert. Bereits angelegte Kopien bleiben unverändert.
- Ein `.git`, das auf ein Repository außerhalb der Kopie führt, auch über eine Verknüpfung oder
  in `node_modules`, fehlt in ihr: Ein Commit dort wäre einer beim Nutzer.

**Mit der Wahl einer Antwort kommt noch nichts ins Projekt.** Ihr Chat trägt danach `chosen`,
die anderen Antworten geben ihre Kopien zur Prüfung frei. Dateien einer gewöhnlichen Kopie müssen mit der
gewählten Antwort oder dem Projekt übereinstimmen. Bei einem Worktree prüft Connect auch ungesicherte und
ignorierte Dateien. Connect vergleicht den Git-Stand mit dem beim Kopieren. Bereits vorgemerkte Dateien, offene Vorgänge und Submodule dürfen unverändert bleiben.
Bei einem neu geschriebenen Index vergleicht isoliertes Git die Einträge. Fehlt Git, muss der
Index unverändert sein. Fehlt das Projekt, hat sich der Git-Stand geändert oder ist seit der
Auswahl neue Arbeit hinzugekommen, bleiben Ordner und Eintrag erhalten. Beim nächsten Start prüft
Connect erneut. Solange im Projekt etwas von der gewählten Antwort fehlt:

- Unter der Antwort stehen die fehlenden Dateien mit „Ins Projekt übernehmen“
  (`connect-several.js missing`). Was klar ist, schreibt das Programm auf diesen Klick selbst
  (`…/copy/take` am Chat der gewählten Antwort, wie bei einer
  [eigenen Kopie](#ein-chat-in-eigener-kopie)). Für das Übrige, und für alles bei einem Programm ohne
  `copies`, schickt der Knopf eine gewöhnliche, sichtbare Nachricht an den Chat, immer an ein
  einzelnes Modell. Der Nutzer kann sie genauso gut selbst schreiben.
- Zu **jeder** Nachricht des Chats legt das Programm dem Modell bei, was fehlt
  (`Projects.missing`): die Dateien (200 mit Namen), die Zeilen dazu bis 40.000 Zeichen und den
  Ordner der Kopie. Der Rahmen heißt jedes Mal anders (`<not_in_the_project_yet_…>`), und
  auffällige Namen stehen als JSON darin, damit keine Datei aus ihm ausbrechen kann. Für diese
  eine Antwort darf das Modell die Kopie lesen und nicht beschreiben (`reads` in `policy.mjs`).
  `reads` setzt nur das Programm, nie eine Nachricht vom Server, und nur mit Ordnern, die es
  selbst angelegt hat. Ein Programm des Anbieters, das so begonnen hat, bleibt danach nicht für
  die nächste Frage bereit.
- Nach der Antwort wird **nur verglichen** (`Projects.arrived`). Als erledigt gilt, was im Projekt
  genauso steht oder dort schon enthalten ist. Kam die Antwort ans Ende, zählt auch, was das
  Modell anders gelöst hat, etwa weil beide Seiten dort etwas hatten, aber nur an Dateien, an
  denen es nachweislich gearbeitet hat (`Runs.worked`: ein Bearbeitungsschritt nennt genau diesen
  Pfad; was ein Befehl mit einer Datei tat, weiß niemand) und deren Inhalt sich dabei änderte.
  Haben zwei gewählte Antworten dieselbe Datei geändert, zählt nur gleicher Inhalt. Alles andere
  kann der Nutzer gewesen sein und bleibt offen. Steht eine Datei im Projekt wieder wie am Anfang,
  fehlt sie wieder.
- **Was der Nutzer selbst an einer solchen Datei geändert hatte, prüft das Programm nach und glaubt
  dafür nicht der KI** (`connect/kept.mjs`). Vor der Antwort legt es jede dieser Dateien ganz in
  `chats/<chat>/files` ab (`kind: "kept"`, nicht in `GET /files/{chat}`), auch die, die sich
  sauber zusammenführen ließen. Danach, auch nach Stopp und beim nächsten Start nach einem
  Absturz, vergleicht es, ob seine Zeilen noch dastehen (`difference.mjs replaced`): Verschoben
  zählt als da, umformuliert nicht, eine Löschung ist weg, wenn ihre Zeilen wieder da sind. Ohne
  lesbare Zeilen (Bild, über 1 MB) zählt jeder andere Inhalt als ersetzt. Steht alles noch, geht
  die Ablage wieder. Sonst heißt es in `turn.changes` `replaced: true`, und `own` ist die Kennung
  der ganzen Fassung für `GET /files/{chat}/{file}`. Fehlt die Liste oder die Datei darin, kommt
  sie dazu. Zurückgeschrieben wird nichts. Je Chat bleiben höchstens 100 MB, die ältesten gehen
  zuerst; für eine größere Datei steht nur `replaced` da. Ablage und Hinweis gehen mit dem Chat
  und kommen beim Abzweigen mit. Ist das Projekt danach nicht erreichbar, bleibt die Ablage
  liegen, und die Liste sagt nichts.
- **Die Kopie einer gewählten Antwort bleibt, ein Worktree geht nach drei Tagen Ruhe** (`Projects.retire`), sobald dem
  Projekt nichts mehr daraus fehlt; was nur dort steht, kommt in den Ordner mit den gesicherten Dateien (`rest` am Hauptchat). Die Ruhe zählt auch ab der letzten Übernahme, und ein
  Klick auf Zurücknehmen läuft nie gleichzeitig. Fehlt nichts mehr,
  wird sie nur nicht mehr verglichen (`settled`). Im Projekt kann das Ergebnis aus mehreren
  Fassungen zusammengesetzt sein, und nur in der Kopie steht diese eine noch ganz. Sie geht mit
  ihrem Chat (siehe unten).
- **Ordner beiseitelegen.** Vor dem Freigeben des Chats hält Connect Ziel und Ordneridentität in
  `copy.json` fest. Es verschiebt den ganzen Ordner innerhalb desselben Laufwerks nach
  `accounts/<Konto>/recovery/<Projekt> - <Datum> - <Chat> - …/files`. Ein Editor mit einer offenen Datei kann so noch in die
  beiseitegelegte Fassung schreiben. Bleibt die Kopie beim Chat, stellt Connect sie bei einem
  Neustart zurück. `moved.discarded` oder `going` bestätigt die Freigabe.
  Für weitere Freigaben prüft `removeReady` den Ordner auch unter `.<name>.leaving`.
  Unfertige Ordner mit Inhalt kommen ebenso dorthin (`kind: "unfinished"` in `record.json`).
- **Sicherungen anzeigen.** Connect löscht keine Sicherung, auch nicht auf Klick: Ein Programm kann noch in eine
  Datei darin schreiben, und nur der Nutzer weiß, was er braucht. Jede Sicherung ist ein eigener Ordner unter
  `accounts/<Konto>/recovery/` mit dem Namen `<Projekt> - <JJJJ-MM-TT HH.MM> - <Chat> - <Zufall>`
  (`workspace.mjs backupSlot`). Die Dateien liegen darin mit ihren eigenen Namen unter `files/`, `record.json`
  nennt Art (`kind`: `copy`, `unfinished`, `draft`, `exchange`, `merge`), Projekt, Chat und Zeit.
  Mehrere Dateien eines Zurücknehmens teilen sich einen Ordner, weitere Fassungen heißen `name (2)`.
  Die Sicherung einer Git-Übernahme zieht nach deren Ende durch Umbenennen dorthin um (`merge_files.mjs shelve`).
  Hat eine Übernahme nur neue Dateien gebracht, entsteht kein Eintrag.
  Liegt das Projekt auf einem anderen Laufwerk oder geht in den privaten Ordner nichts mehr, steht der Ordner
  auf dem Laufwerk des Projekts (`backups.mjs`), denn eine Kopie bekäme nicht mehr mit, was ein Editor noch in
  die alte Datei schreibt: mit Git unter `.git/consens-backups/`, sonst in einem verborgenen Ordner
  `.consens-backups-<Zufall>` oben im Projekt. Arbeitskopien, Vergleiche und Übernahmen lassen beide aus.
  Erkannt wird der zweite am Namen und an seiner `record.json`, ein Ordner des Nutzers mit ähnlichem Namen
  bleibt Teil des Projekts. Vor einem Austausch probiert Connect den Platz mit einer leeren Datei (`reserve`);
  ohne Platz bleibt die Datei, wie sie ist.
  Was Connect selbst dazu wissen muss, liegt neben `recovery/` in `accounts/<Konto>/backups/`: die Orte auf
  anderen Laufwerken (`places.json`), der Plan jeder laufenden Übernahme (`consens-saved-….json`) und das
  Weggeklickte (`said.json`). In `recovery/` darf der Nutzer jederzeit alles löschen.
  Unter Einstellungen → Verbindungen nennt ab `copies: 4` ein zugelassener Browser Anzahl, Zeitraum und
  Dateigröße. Die Größe ist die Summe der Dateien, mehrfach verlinkte zählen einmal; was beim Löschen
  frei wird, kann weniger sein und steht deshalb nirgends.
  `POST /recovery` (unterschrieben) liefert `{count, bytes, partial, first, last, low, tight, places: [{id, project}]}`.
  `{open: <id>, here}` öffnet einen dieser Orte im Dateimanager des Rechners und liefert `{path, open}`.
  Den Pfad bestimmt immer Connect, eine unbekannte Kennung ergibt 404 `folder_gone`. Mit `here: false`, vom
  Handy oder einem anderen Rechner, geht kein Fenster auf. Die Seite sagt, an welchem Computer man consens öffnet, und zeigt den Pfad zum Kopieren.
  Löscht der Nutzer dort selbst etwas, fehlt es beim nächsten Blick, mehr nicht.
- **Hinweis auf viele Sicherungen** (`growth.mjs`). Connect misst sie stündlich im Hintergrund, solange der Hinweis
  steht alle 5 Minuten. Er kommt ab 10 GiB oder wenn auf einem Laufwerk weniger als 10 GiB frei sind und dort
  mindestens 1 GiB Sicherungen liegen. Er steht in der Zeile über dem Eingabefeld jedes Chats auf diesem Computer
  und auf der Seite Aufgaben (`connect-strain.js`), mit Größe, „Sicherungen anzeigen“ und dem Papierkorb.
  Weggeklickt (`POST /recovery {later: true}`, ohne Unterschrift) gilt für alle Seiten, bis weitere 10 GiB dazugekommen sind.
  Bei weniger als 1 GiB freiem Platz legt Connect keine neue Kopie an. Bei einer offenen alten Löschliste bleibt der Rest stehen.

**Der Vergleich** (`Copies.changed`):

- Haben beide Seiten dieselbe Datei an verschiedenen Stellen geändert, zeigt er die Datei, die
  daraus würde (`difference.mjs join`, dieselben Ergebnisse wie `git merge-file`; wo gleiche
  Zeilen offen lassen, welche davon gemeint war, strenger). An derselben Stelle ist es ein
  `clash`, ebenso wo aus einer Datei ein Ordner wurde oder umgekehrt.
- `guarded` sind `.git`, `CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, `.mcp.json`, `.claude`, `.codex`, `.gemini`,
  `.agents`, `.agent`, `.cursor`, `.gitmodules`, `.githooks`, `.husky`, `.vscode`, `.envrc`: Sie bestimmen, was ein
  Programm oder eine KI künftig darf oder von selbst startet. Das Modell hört, dass nur der
  Nutzer sie übernehmen kann.
- `unreadable` sind Verknüpfungen, Dateien mit einem zweiten Namen und solche, die niemand lesen
  darf.
- Neue Dateien unter den ursprünglichen Ausschlussregeln des Projekts zählen nur zu `left`.
  Das gilt auch für ersetzte und entfernte Dateien in bereits ignorierten Ausgabeordnern
  (`build`, `.build`, `test-results`, `playwright-report`) und für ignorierte Firebase- und
  Firestore-Debugprotokolle neben `firebase.json`. Sie bleiben beim Verwerfen geschützt.
  Andere vorhandene Dateien und Umbenennungen aus dem Projekt bleiben sichtbar.
- Große Dateien (über 1 MB) unterscheidet ihr Inhalt (SHA-256), gerechnet nur für die, die in der
  Kopie geändert wurden.
- **Ein Lesefehler ist keine Löschung:** Nur „gibt es nicht“ heißt, dass eine Datei fehlt. Bei
  jedem anderen Fehler der Festplatte endet das Kopieren oder Vergleichen, und nichts ändert sich.
- Liegt beim Kopieren schon eine fremde Datei im Weg, gibt es keine Kopie, und der angefangene
  Ordner bleibt liegen: Er gehört nicht mehr dem Programm allein.
- **Derselbe Ordner:** Die Kopie merkt sich, von welchem Ordner sie ist (`identityOf`, nicht nur
  sein Pfad). Liegt dort inzwischen ein anderer, wird darin nichts gelesen. Kommt er dorthin,
  während kopiert wird, gibt es keine Kopie (`folder_gone`). Dasselbe gilt für die Kopie selbst,
  auch solange sie entsteht: Ein Ordner, der an ihre Stelle kam, wird weder gelesen noch geändert
  noch gelöscht.
- Womit die Kopie begann (`base`), ändert sich nie. Was das Projekt seither bekam, steht daneben
  (`handled` in `copy.json`), in einem Schreibvorgang. Was übernommen wurde, ist ein neuer
  gemeinsamer Stand und liegt als eigene Schicht darüber (`layers`, je Datei an- und ausschaltbar),
  denn der Chat arbeitet in seiner Kopie weiter. Ob beim Löschen etwas verloren ginge
  (`needless`), fragt die Schichten nicht.

**Rechte und Ende:**

- Helfer und mehrere Modelle haben Stufe, Ordner und Unterschrift ihres Chats, nie mehr. Für ein
  Modell in einer Kopie liegt das Original außerhalb. Nimmt jemand dem Chat den Ordner weg,
  solange sie arbeiten, enden sie. Gefragt wird vor jedem Blick ins Projekt
  (`Projects.allowed`); danach zeigt `…/changes` die Kopie gegen ihren eigenen Anfang und nichts
  von dem, was heute im Projekt steht.
- Wird ein Chat gelöscht, geht seine Kopie mit, wenn in diesem Moment jede Datei, an der in ihr
  gearbeitet wurde, genauso im Projekt steht. Fehlt dort etwas oder steht es anders, auch nur
  zusammen mit Änderungen von jemand anderem, bleibt ihr Ordner (`folder_kept`). Das gilt auch,
  wenn nur `.gitignore` es nennt, niemand nachsehen kann oder in einem Repository der Kopie etwas
  dazukam. Neben dem Stand der Git-Dateien (`standing`) prüft Connect den Index, offene
  Git-Vorgänge und Branch-Verweise. Ein Submodul im Index schützt die Kopie auch dann, wenn
  es noch nicht initialisiert ist. Nicht verglichen wird, was Werkzeuge
  selbst wieder herstellen (`node_modules`, `Pods`, `.venv` …, `HEAVY` in `project.mjs`).
- **Rückfragen eines Helfers** stehen in seinem eigenen Chat (`hold` dort, `…/hold` mit dessen
  Kennung und `request`). Sein Eintrag trägt `waiting: true` und einen zufälligen
  `question_key` pro offener Frage. Die Aufgabe in `/tasks` trägt `waiting: true` und
  unter `questions` die Kennungen aller offenen Helferfragen, bei einer eigenen Rückfrage der KI
  unter `asks` deren Anfang (300 Zeichen), damit die Listen sagen, worum es geht. Die Seite zeigt
  die Karte dort, wo man ihn liest: im Fenster des Helfers, bei mehreren Modellen
  unter der Antwort. Ein „immer“ gilt nur in diesem Chat, weder im Chat, dem er hilft, noch bei
  anderen Helfern. Während er wartet, gibt er seinen Platz ab.
  Schließt ein anderes Gerät die Frage während der Eingabe, bleibt der Text beim
  Sendeversuch als ungesendete Antwort erhalten. Auch beim erneuten Senden
  geht er weder als Nachricht an den Helfer noch an eine gleichlautende Folgefrage.

### Ein Chat in eigener Kopie

Zwei Chats im selben Ordner können einander überschreiben. Auf Wunsch arbeitet ein Chat deshalb in
einer Kopie, die ihm allein gehört (`connect/projects.mjs`, dieselben Kopien wie oben). Die Aufgaben eines
[Projektchats](#koordinierender-chat) tun das immer; alles hier gilt auch für sie. In einem Projekt mit Git ist die Kopie ein Worktree, und in das Projekt kommt sie nur über Git ([Mergen](#mergen)).

**Beginnen.** `POST /agent` mit `own_copy: true`. Das gilt ab dieser Nachricht für den ganzen Chat, seine
Helfer und [mehrere Modelle](#mehrere-modelle-zugleich), die von dieser Kopie ausgehen; noch einmal
gesendet ändert es nichts. Kopiert wird vor der Antwort, der Chat trägt solange `apart`, danach `twin`.
`project` hat dann `copy: true`, bei einem Worktree auch `tree: true`. `base` (bis 200 Zeichen, nur mit `own_copy`) nennt den
Branch, mit dem der Worktree beginnt. Gibt es ihn inzwischen nicht mehr, endet die Antwort vor ihrem Beginn mit `base_gone` (kann mit ihm keiner beginnen, wegen Submodulen zum Beispiel: `base_unfit`), und die nächste
beginnt wie ohne: beim Hauptbranch des Servers (`refs/remotes/origin/HEAD`), sonst beim Branch, auf dem das Projekt steht. Ein automatisch angelegter
beginnt immer bei diesem. `POST /access/folders/{id}/branches` → `{branches: {current, first, names} | null}` nennt die Auswahl (bis 1000, `first`: ohne Wahl), `null` heißt: kein Worktree möglich. Der eigene Ordner des Chats bleibt der Platz für Anhänge.
- 422 ohne Projekt. 409 `copies_full` (24 Chats mit eigener Kopie) und `disk_full` (unter 1 GB frei) vor
  der Frage; `copy_large` (über 100.000 Dateien), `disk_full` oder `folder_gone` als Ende der Antwort,
  wenn es sich erst beim Kopieren zeigt. Nach einem Fehler oder Neustart bleibt `apart` erhalten.
  Ohne fertige Kopie lehnt der Rechner weitere Nachrichten im Projekt mit 409 `copy_incomplete`
  ab, bis der Nutzer mit `own_copy: true` erneut kopiert oder mit `…/copy/drop` ausdrücklich verwirft.
  Bei einer Fortsetzung nach einem Abo-Limit gilt die Wahl beim Erteilen des
  Auftrags, auch wenn der erste Lauf noch vor dem Kopieren in der Warteschlange
  endete. Wird die Kopie danach verworfen, verfällt die Fortsetzung. Nur ein neuer
  Auftrag nach dem Verwerfen gilt für das Original.
  Die abgebrochene Anfrage bleibt unter ihrer Kennung beendet. Ihre ungelesenen Nachrichten
  bleiben als `unread_notes` verfügbar und werden nicht von selbst ausgeführt.
- In `GET /tasks` trägt eine laufende Aufgabe, die im Projekt selbst arbeitet, `works_in: <Ordner>`. Daran
  erkennt die Seite, dass dort schon jemand arbeitet, und bietet die Kopie an.
- Ein abgezweigter Chat bekommt mit seiner nächsten Frage eine neue Kopie vom heutigen Projekt, und das
  Modell erfährt es. Ein Worktree beginnt mit dem, was auf dem Branch des ersten Chats committet ist (`Branches.from`).

**Übernehmen.** `POST /agent/chats/{chat}/copy/take {paths?}` → `{files: [{path, done, why?}]}`, am Chat mit
eigener Kopie oder an dem einer gewählten Antwort. Ohne Modell: Eine Datei, die im Projekt noch so
dasteht wie beim Kopieren, wird geschrieben, ebenso eine, in der sich beide Änderungen sauber
zusammenführen lassen.
- Übernehmen ist ein umgekehrtes [Zurücknehmen](#zurücknehmen): Beide Fassungen werden als etwas
  aufgeschrieben, das schon zurückgenommen ist, und dann wiederhergestellt. So gelten Unterschrift,
  Prüfung im letzten Moment, `folder_busy` und das Verhalten nach einem harten Ende genauso. Gesperrt
  ist es, solange im Projekt oder in der Kopie eine Antwort arbeitet.
- Sobald der Vergleich beginnt, reserviert der Rechner beide Ordner gemeinsam, bis die Übernahme
  verbucht ist. Spätere Schreibaufträge warten. Für jede Datei prüft er die Kopie nochmals vor dem
  Schreiben und vergleicht den aktuellen Projektstand. Bei einem Konflikt bleiben beide Fassungen
  erhalten. Die Datei bleibt im Vergleich sichtbar und fehlt in der Liste der übernommenen Dateien.
- `why`: die Gründe von dort, dazu `clash`, `guarded`, `unreadable` und `rest` (über 500 Dateien oder
  200 MB auf einen Klick; der nächste macht weiter).
- Darf der Chat dort nicht mehr schreiben (409 `access_denied`), steht sein `project` dabei: Fehlt darin `copy`, hat ein
  anderes Fenster die Kopie verworfen.
- `…/copy/back {take}` nimmt die letzte Übernahme zurück, danach die davor, höchstens zehn. Eine andere als
  die letzte: 404 `undo_gone`. Jeder Klick wartet auf den davor.
- **An derselben Stelle geändert:** Zu jeder Nachricht hört das Modell des Chats, welche Dateien das
  betrifft, und darf für diese Antwort das Projekt lesen, nicht beschreiben (`Projects.clashes`). Es führt
  beide in der Kopie zusammen. Für eine Datei, an der es nachweislich gearbeitet hat (bei einer Aufgabe eines Projektchats: die danach
  anders ist, denn zusammengeführt wird oft mit einem Befehl, der keine Datei nennt), gilt danach die
  Fassung des Projekts von eben als bekannt (`merged`), und sie lässt sich übernehmen wie jede andere.
  Fehlt darin etwas, was das Projekt hat, trägt sie `replaces: true`, und die Seite sagt es vorher.
  Ändert sich das Projekt dort noch einmal, ist es wieder ein `clash`.

**Git.** Ein Commit in einem Worktree liegt auf dessen Branch im Repository des Projekts. `…/changes` sagt für ihn
`tree: {branch, commit, commits, open, seen, into, head, base?, brings?, remote?, lacks?}`: was `into`, dem Branch des Projekts, noch fehlt
(`commits`, und `open` nicht committete Dateien, deren Stand `seen` festhält). `base` ist der Branch, mit dem er begann und in den ein Pull Request geht, `brings` die Zahl
aller Commits, die ein Merge mitbrächte, wenn es mehr sind. Nach einem Squash-Merge ist `commits` 0. `delivery` und „Ins Projekt übernehmen“ gibt es dort nicht.
Ein Commit in einer Kopie bleibt in der Kopie, dort zählt sie `commits`; übernommen werden Dateien, nie Commits.

<a id="mergen"></a>
**Mergen.** `POST …/copy/merge {shown: {branch, commit, open, seen, into, head}}`, unterschrieben, mit zusätzlicher Bestätigung bei weiteren Änderungen oder anderem Zielbranch
(`Projects.merge`, `Trees.commit`, `Trees.merge`). Beide Ordner sind solange reserviert. Offene Dateien des Worktrees werden zuerst committet, dann
kommt der Branch in den Branch, auf dem das Projekt steht. Gepusht wird nichts. `git merge` selbst läuft nicht: Es ersetzt ignorierte Dateien und schreibt,
bevor es weiß, ob es fertig wird. Das Programm berechnet das Ergebnis mit `merge-tree`, hält Index und Branch des Projekts fest und schreibt erst dann.
Bei einem Fehler stellt Connect nur eindeutige Fassungen wieder her. Was es nicht zurücklegt, bleibt in der Sicherung.
Auf allen Systemen prüft Git im vorläufigen Index die Dateien am Inhalt (`recheck`, ein Sammelaufruf).
Weichen die vorgemerkte und die gespeicherte Fassung voneinander ab, hält `merge_staged` den Commit an.
Bei der Übernahme einer gewählten Antwort berücksichtigt `joinedText` durchgehend andere Zeilenenden nur
für eine automatische CRLF-Ausgabe ohne entgegenstehende Git-Attribute. Gemischte Zeilenenden bleiben erhalten.

Vor dem ersten Austausch prüft Connect Hardlinks mit einer eigenen leeren Datei.
Im gemeinsamen Git-Verzeichnis nennt die Datei `consens-merge` den Ordner `consens-saved-…` der laufenden
Übernahme und den Prozess. Darin liegen die Originale unter `old/` mit ihren eigenen Namen, die neuen Dateien
zuerst unter `new/`, zurückgenommene unter `undo/` und der vorige Index als `index.before`. Für Inhalte, die Git
beim Speichern umwandelt, liegt schon vor der ersten Umbenennung eine geprüfte Abschrift unter `original/`.
Der Plan steht im privaten Ordner `backups/` neben den Sicherungen, nie im Repository: Dort könnte ihn jemand
unterschieben. Unter den Sicherungen könnte ihn der Nutzer mit wegräumen. Den Verweis veröffentlicht Connect erst, wenn der Plan vollständig auf der Platte ist, und die
Sicherung ist eingetragen, bevor große Daten entstehen. Scheitert etwas davor, geht das Vorbereitete wieder weg.

**Die Sperre am Index** (`index_lock.mjs holdIndex`) hält wie bei Git die Datei `index.lock`, solange ein Merge
oder Commit läuft. Darin steht ein zufälliges Wort, das vorher schon in einer privaten Notiz unter `backups/` steht.
Git fragt nur, ob es die Datei gibt, und arbeitet solange an einer Abschrift `consens-index-…` daneben. Wurde
Connect mittendrin beendet, räumt es die Sperre beim nächsten Start (`Trees.freed`) oder vor der nächsten Anzeige
und Übernahme weg, sobald der Prozess aus der Notiz nicht mehr läuft und das Wort passt. Dateinummern reichen
als Beweis nicht, weil Linux sie neu vergibt. Jede andere Sperre bleibt liegen: `merge_pending` nennt dann in `lock`
die Datei, und die Oberfläche sagt, wann man sie löschen kann. Kann eine Platte keine Hardlinks, ist die Datei
einen Augenblick lang leer; ein Abbruch genau dann hinterlässt eine Sperre, die Connect nicht zuordnen kann.

**Eine unterbrochene Übernahme löst sich selbst** (`merge_files.mjs settle`, gerufen von `Trees.settled` vor
jedem Merge und Commit und von `Trees.mended` vor Anzeige und Verwerfen). Maßgeblich ist, was auf der Platte liegt:
Enthält der Branch das Ergebnis, fehlt nur das Aufräumen. Steht er noch auf dem alten Stand, kommen die Originale an freie
Namen zurück und der Index, wenn er noch der dieser Übernahme ist. Eine neuere Fassung im Projekt bleibt, das
Original liegt dann in der Sicherung. Hat inzwischen jemand den Branch gewechselt oder fehlt der Plan (eine Übernahme
eines anderen Kontos), rührt Connect das Projekt nicht an, hebt die Sperre auf und führt den Ordner unter den Sicherungen. Das Zurücklegen braucht keinen freien Platz für Inhalte.
Verweigert die Platte etwas, kommt `merge_full` oder `merge_recover`, und der nächste Versuch macht dort weiter.
Arbeitet ein anderer lebender Prozess daran, bleibt es bei `merge_pending`, längstens eine Stunde.
Die ursprünglichen Bytes bleiben auch bei umgewandelten Zeilenenden erhalten.
Bei Änderungen an Links, Submodulen oder nur an der Schreibung eines Namens sowie beim
Wechsel zwischen Datei und Ordner kann Connect die Übernahme ablehnen (`merge_structure`).
Eine Datei mit zweitem Namen (Hardlink) ersetzt es nicht: `merge_open` trägt dann `linked`, und die Seite erklärt den Grund.
Die Seite bietet dann an, den Chat die Dateien prüfen zu lassen. Sonst den Branch in einem Git-Programm zusammenführen.
Eine reine Änderung der Großschreibung gilt beim Commit nicht als zweite vorgemerkte Fassung.
Die Erlaubnis für `merge_chat` gilt für genau diesen Stand und nie auf Dauer.
- 409 `merge_moved`: Es ist nicht mehr der Stand, der gezeigt wurde. `merge_open {files}`: Im Projekt gibt es an denselben
  Stellen Dateien oder Änderungen, die niemand committet hat, auch von Git ignorierte; sie bleiben, wie sie sind. `merge_checks`: Das Projekt prüft Commits mit eigenen Hooks. Die führt
  Connect nie selbst aus, also committet die KI des Chats in ihrer Sandbox. `merge_conflict {files}`: Beide Seiten haben dieselben Stellen
  geändert, das Projekt bleibt unberührt, und die KI holt auf Wunsch den Branch des Projekts in ihren. `merge_pending`: Im Projekt
  läuft ein Merge oder Rebase. `merge_unable`: Git kann hier nicht. `use_git` bei einer Kopie.
- „Pull Request öffnen“ steht da, wenn das Repository einen Server hat, und schickt eine sichtbare Nachricht an die KI des Chats.

<a id="setup-befehl"></a>
**Setup-Befehl.** Ein Projekt kann einen Befehl für jeden neuen Worktree nennen (`connect/setup.mjs`), in `consens.json` oder in
der `t3.json` von T3 Code: der erste Eintrag in `scripts` mit `runOnWorktreeCreate: true`. Er läuft im Worktree mit
`CONSENS_PROJECT_ROOT` und `CONSENS_WORKTREE_PATH` (auch als `T3CODE_…`), höchstens 60 Minuten, und steht als Schritt in der Antwort. Die KI beginnt
derweil und hört, wie es um ihn steht (`setupNote`). Mit `async: false` wartet sie, und scheitert er, endet die Antwort mit `setup_failed`; die nächste Nachricht beginnt trotzdem.
Er läuft in der Login-Shell des Nutzers (zsh, bash oder fish, sonst `/bin/sh`), unter Windows in `cmd`. Solange die Shell noch die Einstellungen des Nutzers liest, hört sie kein Signal: Die Datei `CONSENS_GO` ist nach „Stopp“ weg, und dann beginnt er nicht. Die Datei darf Kommentare und Kommas am Ende haben.
- `begun` in `copy.json` hält fest, dass er begonnen hat: Endet das Programm mittendrin, läuft er nicht noch einmal, und das Modell hört es.
- Was er im Hintergrund weiterlaufen lässt, endet mit dem Worktree.
- Wer ins Projekt schreiben darf, kann ihn ändern. Deshalb fragt vor dem ersten Mal eine Karte mit dem ganzen Wortlaut
  (`access.setup: true`). Bei der Einrichtung zeigt `access.folder` den Namen des Originalprojekts. „Immer“ gilt für dieses Projekt, genau diesen Wortlaut und diese Verbindung (`setups.json`). Auch mit Full Auto
  brauchen neue und geänderte Befehle diese eigene Freigabe. Unbeaufsichtigte Aufgaben lassen sie andernfalls weg.
  „Einmal ausführen“, „In diesem Projekt immer ausführen“ und „Ohne diesen Befehl fortfahren“ gelten in Web, Desktop und Terminal.
  Die Freigabe speichert einen Prüfwert für Projekt und Befehl und einen bereinigten Anzeigetext. Nur Einträge mit Anzeige gelten.
  Bei `setup_commands: true` liest das Projektmenü mit signiertem `POST /access/folders/{folder}/setups {}` die Liste
  `{setups: [{id, command}]}`. Mit `{remove: id}` löscht es vorher genau diesen Eintrag.
- Mehr als 4096 Zeichen laufen nicht. Verwerfen, Aufräumen, Löschen und das Ende des Programms beenden ihn.

**Fehlende Arbeitskopie.** Fehlt der Ordner eines Worktrees, legt die nächste Nachricht ihn auf seinem Branch neu an, ohne Rückfrage (`regrown` in `api.mjs`). Geht das nicht
oder ist es eine Kopie: Ist nur der Kopienordner weg, bieten die letzte Antwort und die
Projektleiste „Neue Kopie erstellen“ an. Ein getrenntes Laufwerk zuerst wieder anschließen.
`GET …/changes` und `GET …/folder` liefern `missing: true`, wenn Connect das freigegebene Original
und den Ordner der Arbeitskopien wiedererkennt und weder Kopie noch vorläufiger Löschordner
existieren. Bei alten Kopien ohne Kennung des übergeordneten Ordners muss der zugehörige
Anhangsordner am selben Ort erkennbar sein. Bei unklarem Stand bleibt der Chat an seine Kopie gebunden.

Der erste signierte `POST …/copy/replace {}` liefert 409 `copy_missing` mit `project`, `copy` und `seen`.
Erst nach der Rückfrage sendet die Seite `{sure: true, copy, seen}` mit neuer Unterschrift. Die
Zustimmung gilt für diesen Chat, seine letzte Nachricht, diese Kopie, das Original und die
Freigaben dieses Browsers. Ein Neustart oder ein zwischenzeitlicher Rechteentzug macht sie
ungültig. Kehrt die Kopie währenddessen zurück, bleibt sie beim Chat. Bei Erfolg erhält der
Chat eine eigene Kopie des aktuellen Originals. Änderungen nur aus der fehlenden Kopie sind
darin nicht enthalten; nach einem Worktree beginnt sie auf dessen Branch, mit allem, was dort committet ist (`Copies.went`). Die alte Kopie wird auch dann nicht gelöscht, wenn sie erst später
wieder auftaucht. Bei einem Modellvergleich bleibt die frühere Antwort lesbar. Wenn
ihr Ziel nicht mehr zum Chat gehört, liefert `changes` für sie `detached: true`.
Übernahme, Zusammenführen und Rücknahme sind dann gesperrt. Geplante Aufgaben dieses Chats pausieren. Die frühere Antwort wird weder
automatisch noch durch eine alte Bestätigung fortgesetzt. Erst eine neue Nachricht startet Arbeit.
Ungelesene Nachrichten anderer Chats für die frühere Kopie starten auf der neuen Kopie keine Arbeit.
Dasselbe gilt nach dem Verwerfen einer Kopie im Original, auch für alte Nachrichten ohne Zielangabe.
Auch eine neue automatische Antwort erhält sie nicht. Wenn du selbst weiterschreibst, liest das
Modell sie als Hinweise mit, solange sie noch gespeichert sind.

**Verwerfen.** `POST …/copy/drop {}` fragt für jede angelegte Kopie nach, auch ohne sichtbare
Änderungen. Die Antwort 409 `copy_unsaved` enthält `files` (Zahl der nur hier vorhandenen Dateien),
`git` (mögliche Verluste in Git), `copy` (Kennung der Kopie) und `seen` (Fingerabdruck des
Kopienbaums einschließlich Git und des Vergleichs mit dem Projekt). Die bestätigte Anfrage sendet
`{sure: true, copy, seen}` mit der Unterschrift des Browsers. Bei einer anderen Kopie, fehlenden
Angaben oder ungültigem Format von `seen` fragt Connect erneut und lässt die Vorschau laufen.
Das gilt auch für ein bloßes `sure: true` einer alten Seite. Bei einer vollständigen Bestätigung
für die aktuelle Kopie beendet Connect zuerst die laufenden Programme des Chats. Dadurch erfasst
der anschließende Vergleich auch die letzten Schreibvorgänge der Vorschau. Weicht der Stand vom
bestätigten ab, fragt Connect auch bei gleich vielen Dateien erneut. Ohne vollständigen Vergleich,
bei einem ausgetauschten Ordner oder fehlendem Laufwerk bleibt die Kopie beim Chat (409 `folder_gone`).
Wurde noch keine Kopie angelegt oder ist sie bereits verworfen, genügt der erste Klick. Bei Erfolg
kommt `{project}` zurück.

Mit `savesFiles: true` sichert Connect nur hier vorhandene Dateien zusätzlich in einem Ordner `<Titel> gesicherte Dateien-…`
(`Copies.setAside`, höchstens 300 Dateien und 50 MB). Bei mehr Dateien oder größeren Daten
bleibt beim ausdrücklichen Verwerfen die ganze Kopie in der Sicherung (`whole`).
Kann Connect den Git-Stand oder den Inhalt nicht prüfen, bleibt die Kopie am Chat
(409 `copy_uncertain`). Bei einer Sperre (`copy_busy`) die Programme schließen, die die Kopie
benutzen, und erneut versuchen. Bei verschiedenen Laufwerken (`copy_volume`) die Dateien
selbst ins Projekt übernehmen. Die Kopie bleibt am alten Ort.
Bei einer älteren Connect-Fassung ohne `savesFiles` gilt die Warnung vor endgültigem Löschen.

Die Seite sendet beim Verwerfen und beim Merge `wait: true`. Dauert es länger als zwei Sekunden,
kommt HTTP 202 mit `status: "working"` und `check`. Derselbe Browser fragt mit `{check}` am
selben Endpunkt das Ergebnis ab. Der Auftrag läuft dabei genau einmal.
Eine Seite aus 1.17.19 kennt das nicht und wartet 15 Sekunden. Sie bekommt die vollständige Antwort oder nach 12 Sekunden
`merge_pending` beziehungsweise `folder_busy`; derselbe Klick holt danach das Ergebnis des ersten ab (`Api.oldPage`). Bei einer
unterbrochenen Verbindung den Stand in den Chatdetails prüfen. Bei großen Worktrees zeigt
`checking` eine vorläufige Liste an, aber nur einer Seite, die sie mit `?preview=1` verlangt. Erst der vollständige Vergleich gibt Aktionen frei.

Für die Warnung zählt der aktuelle Projektstand. Auch ein unveränderter Entwurf in einer Ordnerkopie
kann inzwischen die letzte Fassung sein. Connect prüft vor dem Entfernen auch die noch vorhandene
Fassung im Projekt, in der gewählten Antwort oder im Ordner mit den gesicherten Dateien erneut. Es vergleicht
kopierte Git-Arbeitsverzeichnisse in `.git/worktrees` nach ihrem Inhalt. Als gesichert zählt eine
Datei, wenn ihr Inhalt genau so in der Kopie committet und gepusht wurde (`connect/repository.mjs alone`). Dazu prüft Connect auch die Einträge
im HEAD-Reflog seit dem Kopieren. Ein offener Cherry-Pick, Merge, Rebase, Revert oder Bisect löst
selbst bei gleichen Dateien eine Git-Warnung aus. Das gilt auch bei unklarem Git-Stand oder einem Submodul.
In ein Repository, das in einem anderen liegt, sieht das Programm dabei nicht hinein: Hat sich in der Kopie an
einem Stand etwas geändert, warnt es auch dann vor möglichem Verlust.
Was Git auslässt, zählt weiter mit. Danach arbeitet der Chat im Projekt, und das Modell erfährt es einmal, mit
den Dateien, die beim Verwerfen nur in der Kopie lagen. Von selbst löscht das Programm nur eine automatische oder Aufgaben-Kopie, von der
das Projekt nachweislich alles hat oder der kleine Rest aufgehoben ist ([Koordinierender Chat](#koordinierender-chat), „Alte Kopien gehen von selbst“).

**Automatische Wahl.** Ab `copies: 2` schickt die Seite bei einer normalen Nachricht mit Projektordner
`auto_workspace: true` in der unterschriebenen Anfrage. Bei der Annahme prüft Connect mit `Runs.atWork`,
ob dort gerade jemand arbeitet. Ist Platz, arbeitet der zweite Chat parallel in einer Kopie
(`apart: "automatic"`). Für automatische Kopien sind 24 eine Aufräumschwelle. Bei genug freiem Speicherplatz
beginnt die Kopie auch darüber. Nach jeder Freigabe über der Schwelle prüft Connect weitere Kandidaten. Nach vier erfolglosen Prüfungen geht es beim nächsten Mal weiter. Änderungen in Git und laufende Arbeiten schützen die Kopie.
Direkte Schreiber warten aufeinander. „Aufgaben ansehen“ öffnet die laufenden Chats.
Bestehende Kopien behalten ihre Vereinbarung. Nach einem erfolgreichen Abschluss gilt die automatische
Übernahme der [Projektaufgaben](#koordinierender-chat), auch beim Wiederanlauf. Solange sie aussteht,
meldet `GET …/changes` für automatische Kopien `delivery: "pending"` oder `"waits"` mit leerer Dateiliste.
Ein ausdrücklich gewähltes `own_copy: true` bleibt von Hand zu übernehmen, und ein Worktree wartet immer auf Git.

**Überschneidungen in automatischen Kopien.** Vor dem Abschluss einer erfolgreichen Antwort
prüft `combine.mjs` auch Änderungen an verschiedenen Wörtern derselben Zeile sowie angehängte Zeilen.
Bei einem passenden Vorschlag erhält das antwortende Modell über sein bisheriges Abo einen
werkzeuglosen Aufruf mit den betroffenen Ausschnitten. Die Antwort darf nur Nummern der passenden
Vorschläge auswählen. Sie liefert weder Pfade noch Dateiinhalt. Der bisherige Zeilenvergleich
und die automatische Übernahme konfliktfreier Dateien bleiben unabhängig davon.
Der Aufruf setzt ein Abo mit werkzeuglosem Modus voraus. Die Auswahl beschränkt sich auf lesbare
Textdateien mit unveränderten Rechten. Umbenennungen, geschützte Dateien und bereits gepushte
Änderungen bleiben ausgenommen. Bei ausbleibender Antwort, unklarer Zuordnung oder einem
Abbruch bleiben offene Änderungen in der Kopie sichtbar.
Mit der Auswahl speichert Connect nur Dateinamen und Prüfsummen für diese Kopie und Antwort.
Bei der Übernahme erzeugt es den Vorschlag unter der Ordnerreservierung aus den aktuellen Dateien
erneut. Beide Dateistände und das Ergebnis müssen weiterhin passen. Für das Schreiben und
Zurücknehmen gilt derselbe Ablauf wie für die übrigen konfliktfreien Dateien.

**Auf der Seite.**
- **Ab `copies: 3`** hat das Menü des Ordner-Knopfs für einen neuen Chat drei Zeilen (`connect-access.js ways`): „Automatisch wählen“
  (`auto_workspace`), „Im Projektordner“ (wartet dort) und „In einem eigenen Worktree“ (`own_copy`), dazu „Beginnt mit“ für `base`. Am Knopf steht „website · Worktree“.
- In „Details zum Chat“ öffnet „Änderungen ansehen“ die noch ausstehenden Änderungen mit „Ins Projekt übernehmen“, aufklappbaren Git-Details und der Option für einen Pull Request. Sobald das Projekt alles hat, verschwindet dieser Eintrag. „Dateien nach Antwort“ zeigt den Verlauf mit der Möglichkeit, einzelne Änderungen zurückzunehmen.
- Bei älteren Programmen zeigt „In eigener Kopie“ im Menü des [Ordner-Knopfs](#wo-ein-chat-arbeitet) die Auswahl.
  Wer den Schalter ausschaltet, arbeitet im Original. Die Antwort wartet dann auf den freien Ordner.
  Der Browser merkt sich die direkte Auswahl für 50 Chats (`consensio.planDirect.v1`).
- Der Kopierwunsch gilt für diesen Chat, bis der Rechner die Kopie angelegt hat. Lehnt er die erste
  Nachricht ab, gilt der Wunsch auch beim erneuten Senden. Nur eine ausdrückliche Auswahl wechselt ins Original.
- Nachrichten, die von selbst hinausgehen, behalten ihre Vereinbarung. Fragen an mehrere Modelle haben
  eigene Kopien. Der [Projektchat](#koordinierender-chat) liest den Ordner nur.
- Am Ordner-Knopf steht dann „website · Kopie“ mit dem Zeichen für Kopie. Die Leiste sagt
  „Arbeitet in einer eigenen Kopie“ und hat „Kopie verwerfen“.
- Im Menü der Chatleiste stehen die Dateien, Konflikte, „Ins Projekt übernehmen“, „Kopie verwerfen“
  und die Zahl der Commits. Nach der Übernahme bleibt „Übernahme zurücknehmen“ dort erreichbar.
  Auch nach der Wahl einer Modellantwort stehen Dateizahlen und Übernahme nur in der Leiste.
  Solange Connect auf den Projektordner wartet, prüft die Seite den Stand weiter.
  Verwirft ein anderes Fenster die Kopie, entfällt der Eintrag.
- Bleibt nur, was sich überschneidet, heißt der Knopf „Von der KI zusammenführen lassen“ und schickt eine
  sichtbare Nachricht. Die automatische Prüfung davor braucht keine weitere Nachricht.
- Ohne `copies` im `hello` des Programms bietet die Seite nichts davon an.
- Ein temporärer Chat hat den Eintrag „Kopie verwerfen“ in der Leiste nicht; seine Kopie geht mit ihm.

**Rechte.** Wie das Projekt, nie mehr: Ist der Ordner entzogen, verschoben oder ein anderer, arbeitet auch in
der Kopie niemand mehr, und nichts wird übernommen.

| | |
|---|---|
| `GET /agent/chats/{chat}/changes` | `{files: [{path, kind: added\|changed\|deleted, added, removed, lines, open?: clash\|guarded\|unreadable, clash?, replaces?, seen}], left, taken?: {id, files: [{path, kind}]}, own?: true, commits?}` |
| `POST …/changes/look` `{path}` | `{path, kind, lines: [[" "\|"+"\|"-"\|"@", text]], from, cut, seen}`, sonst 404 `change_unknown` |

Beide lesen nur. Der Pfad steht im Körper und nicht in der Adresse, denn Adressen landen in
Protokollen. `seen` steht für beide Fassungen, wie die Seite sie zeigt. Der Vergleich zeigt immer,
was im Projekt heute steht und was daraus würde. `clash: true` an einer geschützten Datei
(`guarded`) heißt, dass sie auch im Projekt geändert wurde, vom Nutzer oder von einem anderen Chat. Bei `clash` steht schon in der
geschlossenen Zeile „Auch im Projekt geändert“, bei sauber Zusammengeführtem nicht.

`pick`, `resume` und Notizen an Helfer beginnen Arbeit oder sagen ihr etwas und brauchen deshalb
die [Unterschrift](#unterschrift) wie `POST /agent`. Wo der Chat keine verlangt, geht es auch ohne;
er lässt sich danach aber nicht mehr hochstufen (`chat_unsigned`), auch wenn nur seinem Helfer
etwas ohne Unterschrift gesagt wurde.

## Weiter nach einem Abbruch

Eine lange Aufgabe endet manchmal mittendrin: Absturz, Neustart, leeres Limit, Fehler des
Anbieters, eine Stunde ohne Leitung (im Ruhezustand läuft sie nicht). **Von selbst geht nichts
weiter**, außer nach einem Limit und nur auf Bestellung ([unten](#weitermachen-sobald-es-wieder-geht)). Hatte die Antwort
schon begonnen (`turn.begun`: das erste Zeichen von Arbeit nach der Frage), trägt ihr Fehler
`resumable: true`, und die Seite bietet „Weitermachen“ statt „Erneut versuchen“: auf der Karte
im Chat und in `/app/tasks` je Zeile, ab zweien auch für alle zusammen. Bei leerem Limit
erscheint der Knopf, sobald das Abo wieder frei ist; bis dahin steht dort
[„Um 14:00 weitermachen“](#weitermachen-sobald-es-wieder-geht). Ein eigener Stopp ist kein Abbruch.

- **Zwei Wege, ein Ergebnis:** aus dem Chat `POST /agent` mit `resume: true, turn` und dem gewählten
  Modell, aus der Übersicht `POST /agent/chats/{chat}/resume` `{client_request_id, question,
  timezone, turn}` mit dem Modell, das die Antwort hatte. Der zweite antwortet sofort mit 200;
  `turn` ist die Antwort, die der Nutzer sah: Ging sie inzwischen schon weiter, auch von einem
  anderen Gerät aus, oder gibt es nichts fortzusetzen, kommt `not_resumable` (409). Derselbe Klick zweimal ist einer.
- **Das Anbieterprogramm macht in seiner eigenen Sitzung weiter.** Ihre Kennung steht seit dem
  ersten Zeichen von Arbeit in `chat.json` (`sessions[provider].begun`), nicht erst am Ende.
  Die Datei der laufenden Antwort wird alle 2 s geschrieben; mehr geht bei einem Absturz nicht verloren.
- **Was die Sitzung nicht wissen kann, steht vor der Nachricht** (`connect/resume.mjs`,
  `<answer_cut_off>`): wann und warum es endete, die Frage, Schritte, die gerade liefen und
  vielleicht gewirkt haben, und der Text, den der Nutzer schon liest. Den schreiben beide
  Programme erst auf, wenn er ganz ist; ohne ihn begann Claude im echten Versuch von vorn.
  Kennt der Anbieter die Antwort gar nicht (anderes Abo, Sitzung verloren), kommen der Verlauf
  und alle Schritte mit. Eine ungesendete Frage bleibt im Chat sichtbar. Ihr Text und
  ihre Anhänge gelangen nicht über den Verlauf zum Modell. Das gilt auch bei einem
  Limit vor dem Versand, einem inzwischen pausierten Auftrag und einem Stopp oder
  Stromausfall beim Kopieren für einen Vergleich. Sobald die Frage an ein Modell
  versandt wurde, gehört sie auch nach einem Neustart zum Verlauf.
  Bestätigt die Sitzung einen Stopp vor dem ersten Wort und ist keine frühere
  Abbruchwarnung offen, bekommt sie Frage und Anhang kein zweites Mal.
  Scheitert eine neue Frage oder „Weitermachen“ nach dem Versand ohne eigene Antwort oder
  Arbeit, erfährt das Modell bei der nächsten Nachricht weiterhin, welche Befehle beim
  ursprünglichen Abbruch schon gewirkt haben könnten. Das gilt auch nach einem Stopp, einem
  erneuten Limit, einem Neustart oder einem Wechsel des Abos. Eine Notiz des Nutzers bleibt
  im Verlauf. Sie zählt ebenso wenig als Arbeit wie Gedankentext oder ein Werkzeug, das
  gar nicht starten konnte. Sobald das Modell arbeitet oder erfolgreich antwortet, entfällt
  der frühere Hinweis.
- **Helfer:** Fertige, deren Ergebnis noch nicht ankam, liefern es mit. Abgebrochene und fertige gehen mit
  `message_helper` in ihrem eigenen Chat weiter. Ob, entscheidet der Agent. Fertige, deren Ergebnis er
  schon hat, zählen nicht zu den Helfern, die diese Antwort noch haben darf.
  Verarbeitet das Programm des Helfers den Stopp noch, wartet der Aufruf darauf.
  Dazu gehören auch Helfer aus mehreren Abbrüchen hintereinander (`turn.resumed`). Eine
  gewöhnliche neue Nachricht erbt keine Helfer.
  Beginnt nach einer Nachricht an einen Helfer schon die nächste Runde,
  bleibt das noch ausstehende Ergebnis der vorigen Runde erhalten. Bei einem
  weiteren Abbruch bekommt dieselbe Sitzung den bereits übernommenen Bericht
  nur als Hinweis. Wechselt das Modell zu einer Sitzung ohne diesen Verlauf,
  bekommt es den Bericht als Text. Auch bei einem Wechsel zurück zählt nur,
  was die erneut geöffnete Sitzung erhalten hat. Eine Nachricht an einen
  übernommenen Helfer bleibt bis zum Start der Fortsetzung beim Absender.
  Fehlt der gespeicherte Versuch, meldet
  Connect die Lücke und startet den Helfer dafür nicht erneut.
  Bei einer Unterbrechung während der Übergabe unterscheidet Connect einen
  vorbereiteten Bericht von einem, den der lokale Rechner abgeschickt hat.
  Ob das Modell ihn gelesen hat, bleibt in beiden Fällen offen. Fehlt der
  Bericht in derselben Sitzung, kann das Modell ihn mit `wait_for_helpers`
  und der unter `recover` angegebenen Helfernummer einmal pro Fortsetzung
  nachholen. Bei mehreren Runden umfasst der Abruf alle unbestätigten
  Berichte des Helfers in zeitlicher Reihenfolge innerhalb des Textlimits.
  Auch wenn die letzte Runde gestoppt wurde, bleiben die früheren Ergebnisse
  verfügbar. Der Abruf startet keinen neuen Helfer.

### Weitermachen, sobald es wieder geht

Endet ein Chat an einem leeren Limit und ist bekannt, wann es sich auffüllt, bieten die Karte im
Chat und die Zeile in `/app/tasks` „Um 14:00 weitermachen“ an. **Der Klick ist der Auftrag, genau
einmal**, oder er steht [im Voraus](#im-voraus-für-einen-computer) fest. Ihn führt das Programm auf dem Computer aus (`connect/later.mjs`, Weckzeit in
`connect/clock.mjs`), auch bei geschlossener Seite. consens.io reicht den Klick durch und
speichert nichts davon.

- **Wann:** eine Minute nach der Zeit, die der Anbieter nennt. Sind mehrere Fenster voll, zählt das
  letzte (`providers.freeAgain`); bei mehreren Modellen das Abo, das zuletzt frei wird. Ohne
  bekannte Zeit kommt `reset_unknown`, ist sie vorbei `free_again` (409).
- **Was:** Hatte die Antwort begonnen, geht sie weiter wie oben, sonst wird dieselbe Frage mit
  denselben Dateien und Modellen gestellt. @-Modelle von consens, Bilder und Änderungen am
  Gedächtnis sind nicht dabei: Die gibt der Server je Nachricht frei.
- **Nur wenn alles noch stimmt:** derselbe letzte Turn, dieselbe Verbindung, dasselbe angemeldete
  Konto, derselbe Ordner (nicht bloß derselbe Pfad), der Zugriff des Chats noch erlaubt. Konto und Ordner
  hält `connect/agreed.mjs` beim Klick fest (`agree`) und vergleicht sie (`departs`) beim
  Aufwachen, bei Arbeitsbeginn und **unmittelbar vor dem Absenden**, also auch nach dem Warten in der Schlange
  (`strayed` in `runs.mjs`). Lässt sich das Konto gerade nicht feststellen, geht nichts hinaus. Ändert es
  sich erst in der Schlange, endet die neue Antwort mit `account_changed`, `signed_out` oder
  `folder_gone`. Ist beim Prüfer ein anderes Konto angemeldet, entfällt nur die Prüfung.
- **Wessen Auftrag:** Der Klick braucht, was eine Nachricht in diesem Chat braucht, auch die Unterschrift.
  Mit gültiger Unterschrift gehört er zu diesem Browser, auch im Chat ohne Ordner, wo keine nötig
  ist: Wird der Browser entfernt, verfällt der Auftrag. Ohne Unterschrift, also nur in einem
  Chat ohne Ordner, gehört er zum Konto. Dann beendet ihn das Entfernen eines Browsers nicht, sondern nur, was unten steht.
- **Die anderen Wege bleiben.** Nach dem Klick zeigt die Karte neben „Nicht weitermachen“ weiter
  das andere Abo, der Rest steht hinter „Mehr dazu“ (`plan-later.js`).
- **Neustart:** Der Auftrag bleibt auf der Platte, bis es weitergeht oder die Karte sagt, warum nicht. Endet das
  Programm, während es nachsieht, sieht es nach dem Start noch einmal nach. Ein Update wartet so lange.
- **Kein zweiter Versuch.** Ist das Abo wieder leer, steht die Karte mit der neuen Zeit da.
- **Schläft der Computer, ist er aus oder ohne Leitung**, wartet der Auftrag bis zu 8 Stunden nach
  dem Auffüllen, also eine Nacht. Lag es beim Klick mehr als einen Tag weg, wie beim Wochenlimit,
  sind es 3 Tage, also ein Wochenende. Danach verfällt er. Das Programm hält den Computer dafür nicht wach.
- **Er endet** mit „Nicht weitermachen“, mit jeder neuen Nachricht des Nutzers im Chat (was dort
  [von selbst beginnen](#was-von-selbst-beginnt) will, wartet auf ihn), beim Archivieren, beim
  Löschen, beim Trennen des Computers und wenn das Gespräch [auf der anderen Seite](#ein-gespräch-wechselt-die-seite)
  weitergeht, auch während Klick oder Weckzeit noch geprüft werden.
  Die Rücknahme erreicht auch eine bereits eingereihte Frage. Bereits versandte Fragen dürfen
  zu Ende laufen, beim Vergleich für jedes Modell einzeln. Meldet der Anbieter erst nach der
  Rücknahme eine verlorene oder zu große Sitzung, wird die Frage nicht erneut versandt.
  Auch bei einem weiteren Limit beginnt keine automatische Runde aus dem zurückgenommenen Auftrag.
  Ein neuer Auftrag bleibt möglich.
  Ein Stopp der ursprünglichen Anfrage trifft ihre automatische Fortsetzung. Ein eigener Klick bleibt
  beim Ausschalten der Automatik und beim Stopp der Ursprungsanfrage gültig.
  Wird die bestellte Arbeitskopie verworfen, verfällt die Fortsetzung mit `folder`, auch wenn die Kopie noch
  nicht angelegt war. Ein neuer Klick kann das Original bestätigen.
  Kann der Computer die Rücknahme nicht speichern, geht trotzdem nichts weiter. Die Antwort ist
  500 `disk_full`, und das Programm holt das Speichern nach.
- **Zu sehen** ist er als `later` in `/tasks` („Geht um 14:00 weiter“, unter „Wartet“; an
  einem anderen Tag „Geht am Montag um 09:00 weiter“, in der Chat-Liste „Mo“).
  Verfällt er, tragen `agent_failure` und `/tasks` den Grund in `lapsed`: `late | account | access | folder |
  limit | idle | often | failed`. Ende und Verfall gibt es als Mitteilung, auch wenn die Antwort kurz war.
- Temporäre Chats, Helfer und Chats am Rand haben ihn nicht, ebenso wenig Läufe zu festen Zeiten
  (`agent_settings.planned`, in `agent_failure` und `/tasks` als `planned`): Die haben ihren
  nächsten Termin. Ohne `later` im `hello` bietet die Seite nichts davon an.

#### Im Voraus für einen Computer

„Nach einem Limit weiter“ steht in den Einstellungen unter Verbindungen am Computer und nach
dem ersten Klick an der Karte. **Ab Werk aus.** Das Programm merkt es sich in `later.json` neben
den Chats und meldet es in `GET /access` als `later: {auto}`; consens.io speichert nichts davon.
`POST /later` schaltet um. Einschalten braucht die Unterschrift eines freigegebenen Geräts, sobald
der Computer eines kennt, Ausschalten nie. Angeboten wird es ab `later: 2` im `hello`.

- **Was weitergeht:** nur, was ab dann an einem Limit abbricht oder liegen bleibt, wie beim Klick
  und mit den Rechten der Nachricht selbst. Die Prüfungen beim Aufwachen sind dieselben. Der Satz an
  die KI ist fest („Das Limit ist wieder frei. Mach weiter.“).
  Ein Versuch des Schalters für fehlgeschlagene Checks gehört nicht dazu: Den hat niemand getippt.
- **Grenzen:** je Auffüllen höchstens einmal, höchstens dreimal hintereinander ohne ein Wort des
  Nutzers (`ROUNDS`, sein Klick zählt als erstes Mal), danach `often`. Hat ein Anlauf weder Text noch
  einen Schritt gebracht, ist Schluss (`idle`). Liegt das Auffüllen mehr als einen Tag weg, geht
  nichts von selbst weiter, die Karte bietet nur den Klick an.
- **Er endet** wie der Klick und mit dem Ausschalten; angeklickte Aufträge bleiben dabei stehen.
- **Zu sehen** ist er genauso, mit `auto` in `/tasks`. Das Ende einer Antwort, die von selbst
  weitergeht, trägt im Frame `agent_failure.later` und ist keine Mitteilung.

Seite: `static/js/plan-later.js`. Tests: `tests/connect/later.test.mjs`,
`tests/js/plan-later.test.mjs`, `tests/e2e/test_connect_later_real.py`.

### Abos von selbst ausgleichen

Ein Schalter je Rechner, **ab Werk aus**. An heißt: Die KI verteilt Arbeit auf die eigenen Abos des Nutzers, nach dem, was
jedes übrig hat, und nach einem Limit geht ein Chat auf einem anderen weiter. Es geht immer nur um seine eigenen Abos auf
diesem Rechner, nie um ein Modell von consens. Aus verhält sich alles wie ohne ihn, auch `plan:auto` gibt es dann nicht.

**Die KI entscheidet, der Code setzt die Grenzen.** Er rechnet keine Punkte aus und schlägt nichts vor. Er sagt, was
unmöglich ist, legt die Tatsachen in Worten vor, prüft die Antwort und hat einen einfachen Ausweg (`connect/balance.mjs`,
reine Funktionen; `connect/balancer.mjs`, was das laufende Programm dazu weiß).

| Was beginnt | Wer wählt |
|---|---|
| Aufgabe (`start_chat`), Helfer (`delegate`) | der Agent, der sie abgibt. Er nennt `model`, `effort` und `reason`. Lässt er das Modell offen und hat die Tatsachen noch nicht, bekommt er sie statt eines Starts und ruft noch einmal auf (`{ask}`); lässt er es dann wieder offen, gilt der Ausweg |
| neuer Chat mit `plan:auto` | eine kleine Frage an ein kleines Modell eines dieser Abos |
| Weitermachen auf einem anderen Abo nach einem Limit, Bericht an einen Projektchat ohne Kontingent | dieselbe kleine Frage |
| Weitermachen, wenn das Abo wieder kann, das die Arbeit hatte | niemand: Es geht dort mit demselben Modell und Denkaufwand weiter (`kind: "refilled"`, `by: "kept"`) |

**Tatsachen** (`planFacts`): je Abo der Rest von 5 Stunden und Woche mit Auffüllzeit, das bisherige Tempo, das Alter der
Werte, laufende und seither begonnene Antworten, ob es hier Befehle ausführen kann oder vor jedem fragt (mit Full Auto nicht), seine Modelle mit Denkstufen und „small“;
dazu Uhrzeit des Nutzers, Aufgabe (höchstens 1500 Zeichen), bisheriges Modell und gewünschter Denkaufwand. Geht ein Chat von selbst weiter, steht dabei, dass gerade niemand eine Rückfrage beantwortet. Was der Anbieter nicht
gesagt hat, heißt „unknown“, auch nach einem Auffüllen, das noch niemand nachgesehen hat. Die Ziele stehen daneben als
Prosa (`GOALS`): gute Arbeit zuerst, was ein starkes Modell begonnen hat nicht zum Sparen herabstufen, nichts verfallen lassen, nichts unnötig leerfahren, nicht grundlos wechseln.

**Grenzen** (`bounds`): angemeldet, vom Ja gedeckt, hat Modelle, kann im Ordner arbeiten, nicht aufgebraucht, hat nicht
eben erst abgelehnt. Ein Modell, das der Nutzer nennt, gilt immer, eines, das der Agent nennt, wenn das Ja beide Konten deckt (siehe unten). Ein Chat mit `plan:auto` behält Abo und Modell,
solange es antworten kann (`by: "kept"`). „Abgemeldet“ und Fehler werden vorher nachgesehen (`confirm`): Ein veralteter Stand verschiebt
keinen Chat und lehnt keinen ab.

**Die kleine Frage** (`Balancer.decide`) läuft wie das [Benennen](#wie-ein-chat-zu-seinem-namen-kommt): ein
eigenes, leeres Programm, kleinstes Modell, ohne Werkzeuge. Sie geht nur an ein Abo, das die Arbeit selbst bekommen dürfte.
Gemini kann ohne Werkzeuge nicht laufen (`bare`) und wird deshalb nicht gefragt, aber gewählt werden kann es. Bei nur einem möglichen
Abo entfällt sie. Wartet jemand auf die Antwort, dauert alles zusammen höchstens 3 s, davon höchstens 1 s für einen frischen Stand der Kontingente. Geht ein Chat von selbst
weiter oder kommt ein Bericht, wartet niemand, dann sind es bis 20 s. Gefragt wird erst, wenn die Nachricht selbst erlaubt ist (Rechte, Anhänge, freier Platz). Danach, und
wenn die Antwort kein mögliches Modell nennt, gilt der Ausweg (`fallback`): das bisherige Abo, sonst das zuletzt benutzte, sonst
das mit dem meisten Rest der Woche. Ein kleines Modell nimmt er nur, wo schon eines arbeitete.
Das Log zählt mit: `plan_chosen {provider, outcome: "chosen" | "late" | "invalid" | "failed" | "unasked", ms, longest, code?}`, ohne Chat und Inhalt.

**Nach einem Limit** entsteht derselbe Auftrag wie bei [Weitermachen, sobald es wieder geht](#weitermachen-sobald-es-wieder-geht),
mit allen Prüfungen von dort (Konto, Zugriff, Ordner, Archiv, neue Nachricht, Stopp). Schreibt der Nutzer, während der Auftrag gerade beginnt und noch nichts
hinausging, geht seine Nachricht vor (`Later.overtaken`); solange eine Nachricht geprüft wird, beginnt in dem Chat nichts von selbst (`Api.arriving`). Kann ein anderes Abo, beginnt er nach
1,5 s (`balance: "moves"`); sonst wartet er auf das, das zuerst wieder frei ist, bis zu 8 Tage (`"waits"`). Gewählt wird erst, wenn es
so weit ist, und die Wahl bleibt am Auftrag (`balance.choice`), falls er noch einmal warten muss. Hat die Antwort schon etwas getan, geht sie weiter und wird nicht wiederholt. Aus einer eigenen Kopie geht erst ins Projekt,
was die Antwort fertig hat, die zu Ende kam. Ein Abo, das ablehnt, bevor
etwas geschehen ist, wird in dieser Runde nicht noch einmal gefragt; nach 8 Runden ohne ein Wort des Nutzers ist Schluss (`often`). Prüft der
[Prüfer](#prüfer) mit, bleibt es dasselbe Modell (`checkBy`). Nicht dabei: temporäre Chats, mehrere Modelle zugleich,
Helfer (der Agent erfährt vom Limit und verteilt neu), [geplante Aufgaben](#über-das-eigene-abo-planen) und reparierte Checks.

**Das Ja gilt den Konten, die beim Einschalten angemeldet sind** (`who` in `balance.json`, wie `agreed.mjs`). Ein Abo, das
später dazukommt oder das Konto wechselt, bekommt nichts von selbst, steht in `left_out` und ist erst nach erneutem Einschalten dabei. Ein
Gespräch, das mit einem anderen Konto geführt wurde, bleibt auch mit `plan:auto` dort (`stays`), selbst wenn es am Limit ist. Ist dieses Konto
nicht mehr da, wird die Nachricht abgelehnt (409 `account_changed` oder `signed_out`), bis der Nutzer selbst ein Modell wählt.
Das Konto des Ja reist mit jeder Wahl mit und wird unmittelbar vor dem Absenden verglichen (`pledged`, `Runs.strayed`): Meldet sich dazwischen
jemand anderes an, geht nichts hinaus, und die Antwort endet mit `account_changed`.
In der Modellliste des Agenten steht an ausgelassenen Abos „left out of balancing“. Nennt er eines von sich aus, für einen Helfer, eine Aufgabe oder einen
Prüfer eines Helfers, wird das abgelehnt (`barred`). Erlaubt bleiben das Abo, auf dem der Chat selbst läuft, und jedes Modell, das der Nutzer in dieser
Nachricht mit `@` genannt hat. Umgekehrt gibt ein Chat auf einem ausgelassenen Abo von sich aus nichts an andere Abos ab. Projekt-Anweisungen gehen mit wie bei einem Wechsel von Hand.
Einschalten braucht die [Unterschrift](#unterschrift) eines erlaubten Geräts, sobald der Rechner eines kennt, Ausschalten nie; es nimmt
zurück, was wegen des Schalters noch wartet.

**Vertrag.** `hello` trägt `balance: 1`, `GET /agent/connect` reicht es am Gerät weiter; ohne das Feld kennt das Programm nichts davon.
`POST /balance {on, lang}` → `{balance: {on, plans: ["claude", "chatgpt"], left_out: []}}`, dasselbe Objekt steht als `balance` in
`GET /access`. `plan:auto` geht als `model_id` in `POST /agent`, nicht in `models` eines Vergleichs, und als `model` in `delegate` und
`start_chat`. Ist der Schalter aus, antwortet der Rechner 422 `model_unavailable`, kann kein Abo, 409 mit dem Grund (`signed_out`,
`account_changed`, `model_unavailable`, `update_required`, `provider_busy`).

Jede Wahl steht als `balance` in `turn.agent_settings`, in `bookmark_meta` (die letzte) und am Helfer:

```
{kind: "started" | "stays" | "moved" | "refilled" | "waits",
 by: "ai" | "agent" | "kept" | "only" | "fallback",
 provider: "chatgpt", model_id: "plan:chatgpt:gpt-9", label: "GPT-9",
 reason: "Claude ist bis zum Nachmittag aufgebraucht, bei ChatGPT ist noch viel übrig.",   // "" ohne einen Satz
 passed: {claude: "used_up"},          // warum andere nicht gingen
 asked: "plan:auto",                   // optional, wenn Auto gewählt war
 until: "2026-12-30T13:00:00Z",        // nur bei "waits"
 from: {provider: "claude", label: "Claude Opus", until: "2026-12-30T13:00:00Z"}}   // nur bei "moved"
```

`passed` kennt `used_up`, `refused`, `not_agreed`, `no_model`, `no_files` und die Zustände des Anbieters (`signed_out`, `not_eligible`,
`update_required` …). `reason` ist höchstens 160 Zeichen lang, ohne Links und Markup, denn die Aufgabe könnte mitreden wollen
(`reasonLine`). Wer ihn schreibt, soll Alltagssprache benutzen, ohne Prozente, Kürzel und Aufforderung (`REASON`). `selection` nennt immer das wirkliche Modell, eine ältere Seite zeigt also Richtiges. Am Limit trägt
`agent_failure` neben `later` das Feld `balance: "moves" | "waits"`, der Eintrag in `GET /tasks` ebenso; zurückgenommen wird über die Wege
von `later`.

**Was die Frage kostet:** rund 2.000 bis 4.000 Zeichen hinein und ein Satz heraus, also grob 500 bis 1.100 Token auf dem kleinsten Modell, dazu, was
das Programm des Anbieters selbst mitschickt. Einmal je neuem Auto-Chat und je Wechsel nach einem Limit, wenn es dabei mehr als ein Abo zur Wahl gibt, nie für Aufgaben und Helfer.
Die Dauer mit einem echten Abo ist nicht gemessen; `node tests/connect/balance_real.mjs` stellt zehn ausformulierte Lagen
(`balance_cases.mjs`) dem angemeldeten Claude und zeigt Wahl, Grund und Zeit.

#### Was die Abos übrig haben, für die KI

`plan_limits` (`connect/limits_tool.mjs`) gibt jedem Agenten auf einem eigenen Abo dieselben Tatsachen, mit oder ohne Schalter. Es liest
nur, fragt die Anbieter vorher neu (höchstens 4 s) und nennt weder Konto noch Adresse. `delegate` und `start_chat` weisen darauf hin.
Beide nehmen je Aufgabe ein optionales `effort`, geprüft gegen die Stufen des genannten Modells; ohne `model` gilt die nächste passende. Ohne `effort` gilt bei demselben Modell die Stufe
des Chats, sonst die übliche des Modells.

Tests: `tests/connect/balance.test.mjs`, `balancer.test.mjs` mit gestellten Antworten, `balanced_work.test.mjs` (Wechsel mitten in der Arbeit,
Abgleich und Übernahme ins Projekt je einmal), `balance_consent.test.mjs` (wessen Ja, bis zum Absenden), `tests/test_connect_line.py`.

## Gegenprüfung

Eine Antwort aus einem Abo-Chat liest ein Modell gegen: auf Klick, oder von selbst,
wenn der Nutzer einen [Prüfer](#prüfer) gewählt hat. Es gibt zwei Wege und einen Platz für den Knopf: in der Zeile mit „Kopieren“, dort, wo danach
die Zahl der Anmerkungen steht. Was der Prüfer sagt, steht als [seine Nachricht](#die-nachricht-des-prüfers)
unter der Antwort.

| | Zweites eigenes Abo | Modelle von consens |
|---|---|---|
| Knopf | „Von Claude prüfen lassen“ / „Von ChatGPT prüfen lassen“, mit dem Logo | „Von consens prüfen lassen“, mit dem Zeichen von consens |
| Englisch | „Have Claude check this“ / „Have ChatGPT check this“ | „Have consens check this“ |
| Wann | prüfendes Abo auf diesem Rechner bereit, für das antwortende Abo braucht das Programm die Fähigkeit `check` | Serverzugang, geeignete Modelle und Tageskontingent vorhanden |
| Wer rechnet | das Programm des Anbieters auf dem Rechner | die Prüfer von consens |
| Wer zahlt | das Limit des prüfenden Abos | das Tageskontingent bei consens |
| Inhalt | geht durch die Leitung wie jede Nachricht | der Chat bis zu dieser Antwort (Gespräch bis 60.000 Zeichen, Seitenadressen, Dateinamen) geht an consens und von dort an die Prüfer |

Für beide gilt:
- **Eine Prüfung je Antwort.** Ohne gewählten Prüfer nur auf Klick. Keine Wiederholung
  nach Limit oder Fehler; ein neuer Versuch ist immer ein Klick.
- **Kein Wechsel von selbst.** Ist das zweite Abo am Limit, sagt der Knopf, wann es
  wieder geht. Der Weg über consens steht dann als eigener, benannter Klick daneben.
- **[Ein anderer Prüfer für diese eine Antwort](#prüfer-am-knopf)** steht hinter dem Pfeil am Knopf.
- Die geprüfte Antwort ist für den Prüfer Daten, nie Anweisung.
- Ohne Befund steht im Kopf über der Antwort „keine Einwände“, auch am Handy in
  Worten, und nirgends ein zweites Mal; mit Befund dort „1 Anmerkung offen“.
- **Abbruch und Fehler** lassen die Antwort, wie sie ist: Der Knopf steht wieder da, und
  wo die Nachricht des Prüfers stünde, höchstens ein ruhiger Satz mit dem Grund. Kann gerade niemand prüfen
  (Rechner aus), gibt es keinen Knopf.
- Bei einem aufgebrauchten Kontingent nennt die Seite die nächste Uhrzeit.
  Ist consens nicht verfügbar, bleibt ein bereites Abo als ausdrückliche Wahl am Knopf.
  Diese Wahl löst keine automatische Prüfung aus.
- **Jede Seite, die den Chat zeigt, folgt der laufenden Prüfung selbst**, auch nach
  Neuladen, Abriss oder am anderen Gerät (`plan-review.js` `follow`): beim eigenen Abo
  über `/live`, sonst über den Turn; bei consens über `GET …/reviews/{id}`, und fehlt sie
  dort, fragt sie den Rechner. Eine neue Prüfung beginnt dabei nie.
- **Das Ergebnis liegt beim Chat auf dem Rechner**, im Turn unter `agent_review`, in
  der Form der vorhandenen Prüfer (`mode: "audit"`). Dieselben Bausteine zeichnen es,
  auf jedem Gerät. Es gehört zu genau diesem Text (`answer_hash`); eine neu erzeugte
  Antwort ist ein neuer Turn ohne Prüfung.

`review` = `{version, mode: "audit", status, source, request_id, answer_hash,
answer_version, versions, comparisons, created_at, completed_at?, audit}`, dazu mit
[Verfeinern](#verfeinern) `audit.feedback`
- `status`: `running | succeeded | partial | failed | cancelled`. `partial` gibt es nur
  über consens: Einige Prüfer wurden fertig, andere nicht
- `source`: `plan | consens`
- `audit`: `{reviewers: [{provider, provider_label, model: {model, label}, status,
  summary?, failure?}], claims, unplaced, process}`. `summary` sind die eigenen Worte des
  Prüfers, reiner Text bis 1.200 Zeichen. `failure` = `{code, error, resets_at?}`.
  `claims` und `unplaced` gibt es, sobald ein Prüfer fertig ist; beide leer heißt:
  nichts zu beanstanden.
- `for_agent: true`: Die KI des Chats erfährt mit der nächsten Nachricht, was die Prüfung ergab
- `versions` (der geprüfte Text) steht nicht in der Datei, das Programm ergänzt ihn
  bei der Ausgabe. Solange die Oberfläche bei consens abholt, ergänzt sie ihn selbst.

### Prüfer am Knopf

Können gerade mindestens zwei prüfen, steht am Knopf ein Pfeil („Prüfer wählen“, „Choose a
reviewer“), mit ihm auf einer gemeinsamen Fläche. Er öffnet ein Menü, am Handy das übliche Blatt
(`static/js/plan-check-menu.js`), mit der Kopfzeile „Diesmal prüft“ und einer Zeile je Prüfer. Dort stehen die anderen Abos,
das antwortende Abo noch einmal und, abgesetzt, consens.

- **Ein Klick auf eine Zeile startet diese eine Prüfung** mit genau diesem Prüfer. Die Kontoeinstellung für neue
  Antworten ([Prüfer](#prüfer)) bleibt, wie sie ist. Der Knopf selbst nimmt weiter den gewählten, sonst den besten.
- **Die Abos sind einzeilig**, rechts steht, was übrig ist. ChatGPT meldet das nur mit einer Antwort: Nach
  15 Minuten steht dort nichts mehr statt einer Zahl, die nicht mehr stimmen muss (`App.limits.ring`).
- **consens sagt als Tatsache, wer dort liest**: die Zeichen der KIs, die mit der Einstellung des Kontos wirklich prüfen
  (`consensFamilies`, höchstens vier), und darunter ihre Zahl („2 unabhängige KIs verschiedener Anbieter“, bei einer
  „Eine KI eines anderen Anbieters“). Ein Klick auf die Zeichen (`.reviewer-set`, am Handy eine eigene Zeile „KIs wählen“) öffnet die Aufstellung: jede KI zum
  An- und Abwählen, die der Antwort grau mit „Schrieb diese Antwort“, unten „Mit 3 KIs prüfen“. Die Auswahl beginnt mit den Prüfern
  aus den Einstellungen. Änderungen über `chooseFamily` gelten nur für diese Antwort.
  Bei leerer Auswahl stehen auch die bereiten eigenen Abos zur Wahl.
  Fehlt das Modell eines eigenen Abos, zeigt `drawModels` die Modelle des Rechners und Anbieters
  dieser Antwort. Ein Klick ändert nur `check.pick`. Erst der Startknopf beauftragt das Modell. Das Tageskontingent steht rechts, sobald höchstens ein Viertel übrig ist. Keine
  Empfehlung, kein Abzeichen.
- **Wer gerade nicht kann, steht grau mit seinem Grund da** (`planChecker.byHand`), eine Uhrzeit rechts, alles andere als
  zweite Zeile. Ein Abo, das nie verbunden war, und eines, das der Betreiber geschlossen hat, fehlen.
  `CONNECT_CHECK_OFF` gilt hier nicht: Es schließt nur das Prüfen von selbst.
- **Dasselbe Abo** geht über denselben Weg wie das andere (`POST …/review` mit dessen `model_id`). Programme
  ohne `check` in der Begrüßung lehnen das ab; dort steht die Zeile grau.
- Während der Prüfung gibt es keinen Pfeil, sein Platz bleibt. Die Zeile am Knopf nennt den, der
  gefragt wurde. Bei einer Absage nennt der Hinweis direkt darunter den Grund.

### Die Nachricht des Prüfers

Jeder Prüfer sagt, was er von der Antwort hält: das Feld `summary` seiner Ausgabe, in der Sprache des
Chats und ohne zweiten Modellaufruf. Zuerst sein Urteil in wenigen Sätzen,
dann jeder Fehler, der schwerste zuerst, mit Stelle, Beleg und dem, was richtig wäre (Markdown, höchstens
20.000 Zeichen). **Nutzer und KI bekommen denselben Text**: Was die KI zu tun bekommt, steht dem Nutzer
offen. Ein langer Text steht mit seinem Anfang da und geht mit „Alles zeigen“ auf. Die Seite zeigt das als eigene
Nachricht direkt unter der geprüften Antwort (`static/js/review-message.js`), mit Logo und Namen
des Prüfers, auf jedem Gerät und nach jedem Neuladen gleich, denn sie wird aus `agent_review`
gezeichnet.

- **Solange geprüft wird, sagt es der Knopf selbst:** „ChatGPT prüft…“ mit „Stoppen“ steht an seiner Stelle, so breit
  wie er, und sonst nirgends. Die Seite hält Platz für die Worte des Prüfers frei
  (`has-room`) und scrollt erst nach Annahme durch das eigene Abo oder consens zum Bericht.
  Bei einer Absage bleibt die Zeile stehen, ein Abbruch gibt den Platz wieder frei. Mit [Verfeinern](#verfeinern) spricht bis zum Ende die Zeile der Antwort,
  die Nachricht kommt danach und nennt darunter, wie viele Sätze verbessert wurden.
- **Fehlt `summary`** (ältere Programme, ein Modell, das das Feld auslässt), zählt die Seite die
  Marken: „2 Anmerkungen zu dieser Antwort.“ Eine Prüfung scheitert nie an diesem Feld.
- **Im [Projektchat](#koordinierender-chat)** steht die Nachricht nur, solange die Zeile über der Antwort offen ist („geprüft von Claude · keine Einwände“): Dort spricht sonst nur eine Stimme.
- **Bei consens** prüfen mehrere: Jeder fertige Prüfer spricht mit eigenem Namen in derselben
  Nachricht.
- **Weiter geht es mit einem Klick:** „Feedback an {provider} geben“ sendet die Worte des
  Prüfers und die offenen Anmerkungen als sichtbare Nachricht des Nutzers (`handover`,
  `App.agentChat.bringOver`). Den Knopf gibt es nur unter der neuesten Antwort, solange Anmerkungen offen
  sind oder der Prüfer etwas in eigenen Worten sagt. Die Nachricht enthält alles selbst, damit es auch mit älteren Programmen geht.
- **Zitieren und kopieren** wie bei einer Antwort. Ein Zitat trägt den Namen des Prüfers
  („Claude: …“): Die KI hielte die Worte sonst für ihre eigenen.
- **Die KI des Chats liest mit:** Ihre nächste Nachricht bekommt Urteil und offene Anmerkungen als
  Daten eines anderen Modells vorangestellt (`corrections.mjs` `followUp`), auch nach einem Klick.
  Steht der Text schon in der Nachricht des Nutzers, wird er nicht wiederholt.
  Ist „Anmerkungen an den Agenten“ eingeschaltet, schickt die Seite für die Überarbeitung
  `findings_to_agent: true` und bei reiner Weitergabe `tell_agent: true`. Eine abgeschlossene
  Überarbeitung enthält die Weitergabe bereits (`corrections.mjs heardOf`). Bei beiden Wünschen
  zusammen prüft `api.mjs reviewOptions` die Freigabe einmal für die Anfrage.
  Die Weitergabe braucht die Rechte einer Nachricht („Unterschrift“, `api.mjs heeded`).
  Das gilt für die letzte Antwort. Worte zu einer älteren kommen als Zitat
  mit. Beginnt eine neue Sitzung, steht das Urteil im erzählten Verlauf (`instructions.mjs`).

Tests: `tests/connect/{marks,review,corrections}.test.mjs`, `tests/js/plan-review.test.mjs`,
`tests/e2e/test_plan_review_frontend.py`.

### Durch das zweite eigene Abo

`POST /agent/chats/{chat}/turns/{turn}/review
{model_id: "plan:<provider>:<model>", reasoning_effort, client_request_id, tell_agent?}` → SSE:
- `accepted {chat_id, turn_id, review}`, sobald die Prüfung auf der Platte steht
- `final {chat_id, turn_id, review}` oder
  `error {code, error, resets_at?, chat_id, turn_id, review}`

Marken erscheinen zusammen, wenn der Prüfer fertig ist. Mit
[Verfeinern](#verfeinern) kommt davor `review {chat_id, turn_id, review}`, sobald der
Durchgang beginnt; `final` folgt erst nach ihm.
Läuft schon eine Prüfung dieser Antwort, ist sie fertig oder war dieselbe
`client_request_id` schon da, kommt 200 mit `{chat_id, turn_id, review}` als JSON, und
nichts startet. Nach `failed` und `cancelled` startet ein neuer Klick mit neuer
Kennung eine neue. Nachholen und Stoppen gehen über die vorhandenen Wege `/live` und
`…/requests/{request}/stop`; die Kennung steht in `review.request_id`.

Ablehnungen, bevor etwas läuft: 422 `model_unavailable`, 404/409 `answer_unavailable` (Antwort fehlt, läuft noch oder
ist leer), 409 `busy`, `cancelled`, `signed_out`, `not_eligible` …, 413 `too_large`
(Antwort über 100.000 Zeichen), 500 `disk_full`. Später zusätzlich `limit_reached`,
`interrupted` (Programm endete mittendrin), `program_error`, `provider_error` (auch nach 10 Minuten) und
`review_unreadable` (die Ausgabe des Prüfers war nicht zu lesen).

- **Eine Prüfung steht nie an und nimmt keiner Frage den Platz.** Es laufen höchstens so
  viele, wie der Rechner Antworten fasst; darüber kommt 409 `busy` (`runs.mjs` `full`,
  `launch`). Schließt das Programm, beginnt nichts mehr, auch keine
  Anfrage, die gerade noch wartete (`device_offline`). Sie hält den Rechner wach, und Trennen, Pause und ein
  geschlossener Anbieter beenden sie.
- **Was der Prüfer bekommt:** ein JSON-Objekt mit Frage, Antwort, früherem Gespräch
  (bis 60.000 Zeichen, das Älteste fällt zuerst weg), den Seiten der Antwort und den
  Namen ihrer Dateien. Die Dateien selbst und die Ausgaben von Befehlen sieht er
  nicht. Der Auftrag steht in `connect/review.mjs`; was eine Marke bedeutet, ist
  wörtlich der Text der Prüfer im Agent.
- **Was er darf:** nur suchen. Die Sitzung ist frisch, arbeitet in einem leeren
  Ordner, wird nicht aufgehoben und endet samt Prozess und Ordner mit der Prüfung.
  Claude Code bekommt als einziges Werkzeug `WebSearch` und öffnet keine Seiten.
  Codex bekommt nur `search_web` („Woher ChatGPT die Suche hat“), das hier allein die Kopie
  des Webs bei OpenAI liest, und hat weder Netz noch Schreibrecht; `apply_patch` lässt sich dort nicht abschalten, scheitert aber an
  der Sandbox.
- **Das Zitat im Text findet das Programm** (`connect/marks.mjs`), nicht der Server,
  weil der den Inhalt nicht bearbeiten soll. Die Regeln sind die von `parse_review`,
  `place_marks` und `locate_quote` in `agent_audit.py`. `tests/test_connect_marks.py`
  schreibt aus dem Servercode `tests/fixtures/connect_marks.json`, und
  `tests/connect/marks.test.mjs` misst das Programm daran. Wer die Regeln am Server
  ändert, erneuert die Datei mit
  `CONNECT_MARKS_WRITE=1 venv/bin/python -m pytest tests/test_connect_marks.py`.
- **Gemessen am 2026-12-22** mit echtem Claude-Abo (Haiku, kurze Antwort mit falschem
  Datum in einer Tabelle und einer eingeschleusten Anweisung an den Prüfer): 6 s, das
  Datum als `wrong` markiert, die Anweisung nicht befolgt. ChatGPT ist nur gegen einen
  nachgestellten OpenAI-Server geprüft.

### Durch die Modelle von consens

Ein verbundenes Abo genügt. Die Liste der Rechner (`GET /agent/connect`) liefert für
jedes zugelassene Abo die üblichen Prüfer und `review_status`. Diese Auskunft braucht
weder eine Frage aus dem Chat noch einen Aufruf beim Anbieter.

- `disabled` bedeutet, dass der Server keinen Zugang zu Prüfmodellen hat. Der Knopf
  für consens entfällt. Ein anderes bereites Abo kann weiterhin prüfen.
- `ready`, `busy` und `unavailable` beschreiben die Standardauswahl. Bei `busy` läuft
  für alle eine Wartezeit beim Anbieter, bei `unavailable` fehlt ein passendes Modell.
  Eine eigene Auswahl wird getrennt beurteilt. Bleibt dabei niemand übrig, öffnet
  „Prüfer wählen“ direkt die Aufstellung. Bei leerem Tageskontingent steht die
  nächste Uhrzeit am Platz der Prüfung.
- Ein sichtbarer Tab ruft bei `busy` die gemeinsame Rechnerliste nach 20 Sekunden,
  bei `unavailable` oder `disabled` nach zwei Minuten erneut ab. Alle Antworten
  teilen sich diese Aktualisierung. Es geht dabei kein Chat an einen Prüfer.
- Der Start prüft erneut. Für offene ältere Tabs bleibt `code` verständlich.
  Ein fehlender Serverzugang liefert `disabled` und zusätzlich `review_code=review_disabled`,
  ein fehlendes Standardmodell `model_unavailable` und `review_code=review_unavailable`.
  Eine ungeeignete eigene Auswahl ergibt `model_unavailable`, eine Wartezeit aller
  Prüfer `provider_busy`. Ohne `review_status` kann `model_unavailable` auch den
  Zugang betreffen. Die Seite rät dann zu einem späteren Versuch.
  `CONNECT_CHECK_OFF` allein sperrt den manuellen Klick nicht. Im Protokoll stehen
  Fehlercodes und technische Gründe ohne den Inhalt des Chats.

Vor der ersten Prüfung muss die Zustimmung zu den KI-Anbietern vorliegen. Der Hinweis
„consens erhält den Chat bis hierher und nutzt dein Tageskontingent.“ steht direkt
unter der Zeile. An einer älteren Antwort oder wenn dort ein anderer Hinweis steht,
zeigt ihn der erste Klick, der nächste startet. Das Pfeilmenü nennt ihn sowohl am
Eintrag „consens“ als auch vor „Mit … KIs prüfen“, unabhängig von der Kontoeinstellung.
Am Hauptknopf ist er über `aria-describedby` zugeordnet. Ein Fehler ersetzt den Hinweis.
Das Konto merkt sich dreierlei. `plan_check_read` hält fest, dass der Hinweis bei einem
einzelnen Start zu sehen war: Er entfällt danach, von selbst beginnt deshalb nichts.
`plan_check_confirmed` ist die ausdrückliche Zustimmung zur Automatik, beim
Einrichten der Automatik oder mit „Automatische Prüfung einschalten“ an einer
Antwort. Sie gilt auch für geplante Aufgaben. `plan_check_tasks` nennt die Aufgaben,
die consens ohne diese Zustimmung prüfen darf: beim Wählen von consens in der Aufgabe
oder mit „Prüfung dieser Aufgabe einschalten“ an ihrer Antwort. Das gilt nie für andere
Antworten. Die Liste hält die neuesten 100 IDs. Was herausfällt oder verloren geht, weil
ein zweites Gerät zuletzt geschrieben hat, wird erneut gefragt. Die ID einer gelöschten
Aufgabe bleibt ohne Wirkung stehen. Ein Lauf ohne Aufgaben-ID (aus einer anderen App
übernommen) bietet nur die Prüfung dieser einen Antwort an. Das Anzeigen der Zeile, ein
Prüfergebnis, `plan_check_read`, `plan_check_explained` und `plan_checker_known`
genügen dafür nicht. Bis die Einstellungen eines anderen Kontos geladen sind,
gilt keine dieser Zustimmungen. Ändert jemand vorher eine andere Einstellung, löscht
`user-settings.js` die des vorigen Kontos aus dem Browser.

Ist consens als Prüfer gewählt, fehlt aber die Zustimmung, geht nichts hinaus. An der
frisch beendeten Antwort steht dann, dass die Automatik auf die Bestätigung wartet, mit
dem Knopf zum Einschalten; auch das Prüfermenü sagt es. Der Knopf startet diese Prüfung
mit der gewählten Nachbesserung, künftige Antworten gehen dann von selbst an consens. Die
Prüferwahl für normale Chats bleibt unverändert.

Kann eine bestätigte Automatik beim Absenden oder am Ende nicht prüfen, steht der
Grund an der Antwort. Die Seite, die gesendet hat, merkt sich die Absicht (`lineup`) und
versucht es am Ende der Antwort höchstens einmal. Nach dem Neuladen nennt sie nur den
Grund und den Knopf.

Der Grund für eine ausgebliebene geplante Prüfung steht auch bei eingeklappten
Unteraufgaben an der Antwort. War die Auslastung vorab bekannt, kann die Prüfung
bei Rückkehr der Prüfer einmal starten. Nach einer abgelehnten Anfrage erfolgt
die Wiederholung per Klick. Meldet ein Server ohne `review_status` dauerhaft
fehlenden Zugang oder `model_unavailable`, bleibt der Weg für diese Antwort
gesperrt, bis der Server einen Stand liefert oder die Seite neu geladen wird.

1. **Beim Chat vormerken:** `PATCH /agent/chats/{chat}/turns/{turn}/review {request_id,
   automatic, findings_to_agent?, tell_agent?}` → `{chat_id, turn_id, review, request}`. `automatic` sagt,
   ob die Prüfung von selbst beginnt oder jemand geklickt hat; fehlt es, gilt eine Antwort mit
   dem Prüfer `consens` als von selbst geprüft. Danach richtet sich, [was offen sein
   muss](#prüfer). Der Rechner legt die Prüfung als `running`
   mit `source: "consens"` ab und baut `request` = `{earlier, question, answer,
   web_pages, files}`, gekürzt wie für das eigene Abo. Scheitert das, geht nichts an
   consens. So findet jedes Gerät eine Prüfung wieder, die schon gebucht ist. Läuft
   schon eine andere oder ist eine fertig, kommt nur deren `review` ohne `request`.
   Lehnt consens danach ausdrücklich ab (Kontingent, Zustimmung, kein Platz), nimmt
   `PATCH {request_id, code: "not_started"}` die Vormerkung zurück (`review: null`).
   Eine unklare Antwort (502 eines Proxys, ein unlesbares 202, 500 ohne Grund) ist keine
   Ablehnung: Die Prüfung kann laufen, also fragt die Seite unter derselben Kennung nach.
2. **Starten:** `POST /agent/connect/reviews {review_id, written_by, request,
   comparison_models?, reviewer_instructions?, timezone?}` → 202 `{review}`.
   `review_id` ist die `request_id`, `written_by` der Verfasser (`claude | chatgpt`).
   Der Körper hat höchstens 1 MiB, die Antwort höchstens 100.000 Zeichen.
3. **Abholen:** `GET /agent/connect/reviews/{review_id}` → `{review}`: der Stand, mit
   den Marken der Prüfer, die schon fertig sind. `POST …/{review_id}/stop` bricht ab.
4. **Ablegen:** dasselbe `PATCH` mit `{request_id, review, stopped?}`, auch wenn schon Schritt 2
   das fertige Ergebnis brachte. Danach räumt
   `DELETE /agent/connect/reviews/{review_id}` den Server sofort auf.

- **Gefragt wird die Auswahl, die beim Beginn galt.** Die Seite hält sie vor Schritt 1 fest
  und sendet genau sie, was der Nutzer in der Zwischenzeit auch wählt. Darf davon niemand
  prüfen, beginnt Schritt 1 gar nicht erst.
- **Besetzung:** nie die Familie der Antwort: Eine Antwort von ChatGPT prüft kein Modell
  von OpenAI, eine von Claude keines von Anthropic, sonst stimmt „andere KIs“ nicht.
  - Ohne eigene Auswahl (Standard-Preset; `comparison_models` fehlt) prüfen mindestens
    zwei Modelle verschiedener Hersteller: was vom Standard-Preset übrig ist, dann das
    Standardmodell von Gemini, dann die übrigen Presets der Reihe nach, nie ein
    Premium-Modell.
  - Eine eigene Auswahl (anderes Preset oder eigene Modelle; `comparison_models`) wird nie
    aufgefüllt, auch wenn nur ein Prüfer übrig bleibt. Bleibt keiner, prüft niemand: Die
    Oberfläche fragt nicht an, und der Server antwortet 422 `model_unavailable`.

  Fällt einer aus, steht das an
  seinem Namen, und die anderen zählen. `failed` ist die Prüfung nur, wenn keiner fertig
  wird. Niemand wird ein zweites Mal gefragt.
- **Buchung:** auf das Tageskonto wie jeder andere Lauf, unter `review_id`: vorab
  zugelassen, je Prüfer mit den gemessenen Kosten gebucht. Bei einer kurzen Störung der
  Datenbank wird die Buchung wie bei Agent-Läufen bis zu viermal versucht (je Prüfer eine
  feste Kennung, also nie doppelt); danach steht der Betrag nur im Log. Reicht das
  Kontingent nicht, kommt vor jedem Modellaufruf 403 `token_budget_exhausted` wie sonst auch.
- **Kein doppeltes Bezahlen:** Dieselbe `review_id` startet nie zweimal. Die Prüfung
  läuft weiter, wenn die Leitung zum Browser reißt. Der Server hält das Ergebnis nach
  dem Ende bis zu eine Stunde im Arbeitsspeicher, nur für dieses Konto; bis dahin holt
  es jedes Gerät ab. Ist es dort weg (Neustart, Zeit vorbei), antwortet er 404
  `interrupted`. Dann liest die Oberfläche den Stand beim Chat (`…/conversation`, nie mit
  einem `PATCH` ohne Ende, das eine zurückgenommene Prüfung neu vormerken würde). Steht
  sie dort noch als laufend, legt `PATCH {request_id, code: "interrupted"}` den Fehler
  ab, und erst ein neuer Klick mit neuer Kennung kostet wieder etwas. Ein anderes Gerät wartet damit eine Minute nach `created_at`, denn zwischen Vormerken und
  Starten kennt der Server die Kennung noch nicht. Kommt das Ergebnis doch noch, ersetzt
  es diesen Fehler.
- **Auftrag:** derselbe Text wie für das eigene Abo (`app/services/connect_review.py`,
  verglichen über `tests/fixtures/connect_marks.json`), dazu die eigenen Anweisungen des
  Kontos an seine Prüfer. Gelesen und gesetzt werden die Marken mit `parse_review` und
  `place_marks`. Jeder Prüfer sucht höchstens in drei Runden.
- **Grenzen:** Eine Prüfung belegt einen Platz wie eine Agent-Antwort
  (`AGENT_MAX_CONCURRENT_RUNS`); ist keiner frei, kommt 429 `busy`. Keine eigene
  Warteschlange. Jeder Prüfer hat 10 Minuten.
- **Inhalt:** nie in Datenbank, Logs oder Ausnahmen, auch nicht als Prüfsumme. Frage und
  Antwort hält der Server nur, solange die Prüfer lesen, danach nur noch das Ergebnis.
  Gespeichert wird die Buchung: Kennung, Anbieter, Kosten, Zeit.
- **Der Rechner prüft das Ergebnis** wie jede fremde Eingabe: nur zur vorgemerkten
  `request_id`, nur bekannte Felder in begrenzter Länge, Adressen nur http/https. Passt
  `answer_hash` nicht zur Antwort oder ist die Prüfung nicht mehr vorgemerkt, ist es 409
  `answer_unavailable`.

### Prüfer

Der Nutzer wählt am Modell im Eingabefeld, wer seine Abo-Antworten von selbst prüft.
Ab Werk prüft niemand. Die Wahl gibt den Standard für neue Chats vor (`plan_checker` = `other | same |
consens | off`, Modelle je Abo in `plan_checker_claude` und `plan_checker_chatgpt`).
Die Seite merkt sich pro Chat auch die Entscheidung gegen eine Prüfung.
Ein Wechsel zwischen laufenden Chats ändert die Auswahl des anderen Chats nicht.
Nach dem Neuladen kennt der Browser bis zu 100 gespeicherte Entscheidungen pro Konto.
Für temporäre Chats gilt die Wahl nur im Speicher. Ohne lokale Wahl gilt die Kontovorgabe.
Vor dem Einschalten steht da, wer was bekommt (ab „Normal“ auch Befehle und geänderte Dateien), wessen Limit die Prüfung kostet und
dass das Verfeinern das Limit des antwortenden Abos nutzt.

| Quelle | Wer prüft | Wer beginnt |
|---|---|---|
| `other` | das andere eigene Abo | das Programm, sobald die Antwort steht, auch bei geschlossener Seite |
| `same` | das antwortende Abo in einer eigenen, frischen Sitzung | ebenso |
| `consens` | die Modelle von consens | die Seite, die das Ende der Antwort miterlebt. Ist keine offen, bleibt der Klick-Knopf |

`POST /agent` trägt dafür `check: {source, model_id?, reasoning_effort?, depth?,
findings_to_agent?, reviewer_instructions?}`. `model_id` ist bei `other` und `same` das
Modell des Prüfers (`plan:<provider>:<model>`), bei `consens` fehlt es.
- **Die Antwort hängt nie an der Prüfung.** Ein `check`, der nicht passt, nicht erlaubt ist
  oder dessen Modell es nicht gibt, lässt die Nachricht laufen; geprüft wird dann nicht.
- Geprüft wird nur eine fertige Antwort mit Text, nie eine gestoppte oder gescheiterte.
- `final` der Antwort trägt schon `agent_review` mit `status: "running"`. Daran erkennt
  jede Seite die Prüfung und folgt ihr wie einer angeklickten.
- Bei `consens` steht im Turn nur `agent_settings.check: "consens"`. Eine Seite beginnt
  genau dann, wenn sie `final` live bekommt und der Turn noch keine Prüfung hat. Sehen
  zwei Fenster das Ende, beginnt nur die erste Vormerkung (`PATCH …/review`).
- **Nie nachgeholt:** Endet das Programm, ist der Rechner weg oder das Limit des Prüfers
  leer, bleibt die Antwort ungeprüft. Der Grund steht wie sonst neben dem Klick-Knopf. Ist
  das Limit schon vorher als leer bekannt, wird der Anbieter gar nicht erst gefragt.
- Der Prüfer bekommt denselben Auftrag wie beim Klick, dazu die eigenen Anweisungen des
  Kontos an seine Prüfer (`reviewer_instructions`), wörtlich wie im Agent.
- **Eine Stelle bewacht jede Anfrage** (`connect/gate.mjs` `refused`): Prüfung, Runde, letzte
  Runde, Verbessern und Weitermachen nach einem Halt fragen sie als Letztes vor dem Absenden,
  denn ein Programm braucht zum Öffnen Zeit. Sie fragt alles auf einmal: nichts gestoppt,
  das Recht am Rechner und das des Chats noch mindestens das der Antwort, der Ordner noch
  derselbe (sobald Protokoll oder Projekt im Spiel ist), Quelle und Tiefe laut `welcome` noch
  offen, noch dasselbe Konto und das Limit weder abgelehnt noch bei 100 % mit einem Ende in
  der Zukunft (`providers.spentUntil`; eine Ablehnung gilt bis zu diesem Ende, auch wenn eine spätere
  Statusabfrage scheitert, und danach nicht mehr). Vor dem
  Ersetzen der Antwort fragt das Programm noch einmal nach Stopp, Recht, Ordner und Freigabe,
  nicht nach Konto und Limit: Das richtige Konto hat die Verbesserung da schon gemacht und
  bezahlt.
  - **[Das Konto](#mehrere-modelle-zugleich) steht einmal fest** und gilt für jede Runde, die
    letzte und eine Prüfung danach (`Checks.whose`): bei `same` das, mit dem die Antwort
    geschrieben wurde, bei `other` das, das beim anderen Anbieter angemeldet war, als der
    Nutzer die Nachricht schickte oder eine von mehreren Antworten übernahm. Meldet sich
    dazwischen jemand anderes an, endet die Prüfung mit `interrupted`, und nichts geht an das
    neue Konto. Wer das ist, hält das Programm fest, sobald der Auftrag ankommt, bevor
    irgendetwas wartet (`providers.now`), auch beim Klick auf „Prüfen“. Nennt der Anbieter danach jemand anderen und haben sich die Dateimarken
    seitdem bewegt, gilt das Konto als unbekannt (`providers.chosen`).
  - Ein Klick auf „Prüfen“ fragt, wer beim Klick angemeldet ist, auch wenn die Antwort von
    einem anderen Konto stammt. Verbessert wird sie dann nicht.
  - Der Ordner ist der, in dem die Antwort entstand (`Checks.ground`): Bei der gewählten von
    [mehreren Antworten](#mehrere-modelle-zugleich) ist das ihre Kopie des Projekts.
  - **Der Weg zu consens geht durch dieselbe Stelle:** Der Rechner gibt Frage und Antwort erst
    danach heraus, sonst kommt 409 `cancelled`, und nichts ist vorgemerkt. Wozu die Prüfung
    hinausging, gehört zu ihr, bis verbessert ist (`Reviews.sent`): Schließt der Betreiber
    `consens` oder verliert der Chat das Recht, solange sie bei consens ist, kommen die
    Anmerkungen noch, verbessert wird nicht, auch wenn beides vor dem Ergebnis zurück ist.
  - Bei einer angeklickten Prüfung zählt das Recht, das der Chat beim Klick hat.
  - Eine eigene Nachricht des Nutzers darf es bei leerem Limit versuchen, denn nur der
    Anbieter weiß, ob es wieder frei ist.
- **Weniger Rechte wirken sofort:** Senkt der Nutzer das Recht des Chats, nimmt er den Ordner
  oder das Gerät weg oder liegt dort ein anderer Ordner, enden auch laufende Prüfung und
  Verbesserung (`runs.lower`, `runs.enforce`). Ein Stopp der Antwort beendet den, der mitliest.
- **Adressen** gehen ohne das hinaus, womit man sich anmeldet (`secrets.mjs`): Zugangsdaten vor
  dem Rechnernamen sowie Schlüssel, Codes und Signaturen, die als `Name=Wert` im Abfrageteil,
  hinter `#` (auch `#/auth?code=…`) oder hinter `;` im Pfad stehen, dazu solche in einer
  Adresse, die selbst ein Wert ist. Bekannt sind sie an ihrem Namen oder an ihrem Aussehen.
  - Was als Adresse bekannt ist (die Quellen in `web_pages`, eine geöffnete Seite), wird als
    Ganzes zerlegt (`cleanUrl`), welche Zeichen auch darin stehen. Das gilt bei jeder Tiefe,
    beim Klick und für consens.
  - In freiem Text (Titel, Befehle, Ausgaben, Gedanken) endet eine Adresse an Leerzeichen,
    `"`, `<`, `>` und Backtick; `?name=wert` dahinter zählt trotzdem.
  - Nicht erkannt wird ein Geheimnis, das allein im Pfad steht (`/teilen/<Kennung>`) oder
    unauffällig heißt.
  - Dasselbe gilt für das, was ein Prüfer schreibt, bevor es zur KI, ins Protokoll oder auf die
    Seite kommt: Quelle, Anmerkung, Grund eines Halts und ein Zitat, das nicht in der Antwort
    steht (`marks.mjs readMarks`, `placeMarks`, `rounds.mjs`; für das Ergebnis von consens
    `foreign_review.mjs`). Gesucht wird ein Zitat vorher so, wie der Prüfer es schrieb.
- **Schlüssel und Passwörter** nimmt der Rechner aus allem heraus, was ein Prüfer liest, auch aus
  Frage, Antwort, früherem Gespräch und Dateinamen, beim eigenen Abo wie bei consens
  (`review.mjs reviewMaterial`, `secrets.mjs cleaned`). Der Prüfer liest dort `[removed]`.
  - Seine Zitate sucht das Programm auch in der Antwort, wie er sie las, und setzt die Marke an die
    Stelle der echten (`marks.mjs asRead`, für consens `sentencesNamed`). `answer_hash` ist immer
    der des echten Textes; von consens kommt der des gelesenen zurück.
  - Nur wer die Antwort schrieb, bekommt sie beim Verbessern wörtlich: Seine Sätze ersetzen die alten.
- Eine Prüfung nimmt keiner Antwort den Platz und wartet auf keinen. Endet eine Antwort,
  beginnt zuerst, wer ansteht, dann ihre Prüfung. Laufen schon so viele Prüfungen, wie der
  Rechner Antworten fasst, bleibt sie ungeprüft. Ab der dritten Antwort zählt freier
  Speicher ([Viele Aufgaben](#viele-aufgaben-gleichzeitig)): Was eine Prüfung gerade
  belegt, ist dort wie jedes andere Programm nicht frei.
- **Von selbst wird kein Helfer einzeln geprüft**, nur auf [Bestellung des Agenten](#einen-helfer-prüfen-lassen).
  Geprüft wird die Antwort des Chats. Ihr Protokoll
  enthält, was jeder Helfer als Auftrag bekam, was er tat (Befehle, Dateien, Suchen, mit
  seiner Nummer) und was er zurückgab, nicht aber, was er dabei überlegt hat. Von einem
  Helfer bei consens sieht der Rechner nur Auftrag und Ergebnis.
- **Von mehreren Antworten** wird keine geprüft, bis der Nutzer mit einer weitermacht. Dann
  zählt die Wahl für das Abo, das sie geschrieben hat, und verbessert wird sie in deren
  Sitzung. Mitlesen kann dabei niemand mehr: Bei „Normal“ und „Gründlich“ bekommt der
  Prüfer die Schritte, wie sie im Turn stehen (`WorkLog.of`), also ohne geänderte Zeilen.
  Fragt der Nutzer einfach weiter, gewinnt seine Nachricht, und nichts wird geprüft.
- Eine Antwort, die nach einem [Abbruch](#weiter-nach-einem-abbruch) weitergeht, ist eine
  neue Antwort und wird an ihrem Ende geprüft wie jede andere, die abgebrochene nie. Das gilt
  auch beim Weitermachen aus der Aufgabenliste (`POST …/resume` trägt dafür `check`).

**Tiefe:** Wie viel ein Prüfer aus einem eigenen Abo (`other`, `same`) liest, gehört zur Wahl
des Chats (`plan_checker_depth`, ab Werk `work`) und steht als `depth` in `check`.

| `depth` | Wort | Was er bekommt |
|---|---|---|
| fehlt, `answer` | Schnell | Chat und Antwort |
| `work` | Normal | dazu einmal am Ende das Protokoll der Arbeit: Befehle mit Ausgabe, Namen gelesener Dateien, geänderte Zeilen |
| `along` | Gründlich | das Protokoll schon während der Arbeit, in Runden einer eigenen Sitzung, und dort am Ende die Antwort |

- Bei „Normal“ am Ende und „Gründlich“ auch während der Arbeit kann eine
  Anmerkung einen lokalen Beleg statt einer URL nennen. `WorkLog.proves` prüft
  `proof.quote` in der Ausgabe oder Änderung des Schritts `entry` sowie `proof.claim`
  als Text aus `said` oder ganzen erledigten Planpunkt in `proof.claim_entry`.
  Bei einem Widerspruch zur Schlussantwort steht die Behauptung im Antwortzitat.
  Ein fehlgeschlagener Test allein genügt nicht. „Schnell“ erhält keinen dieser Arbeitsschritte.
- Für die nächste Nachricht zählen die Anmerkungen zur Arbeit aus der Schlussprüfung.
  Entfallene Live-Hinweise werden nicht erneut übergeben. Ohne Schlussprüfung
  kennzeichnet `followUp` die verbliebenen Hinweise als `unconfirmed`.
- Das Protokoll (`worklog.mjs`) schreibt das Programm mit, nicht die KI. Es steht nur im
  Arbeitsspeicher, solange Antwort, Prüfung und Verbesserung laufen, und geht nur an den gewählten
  Anbieter und bei einer neuen Sitzung zum Verbessern an den, der die Arbeit getan hat, nie an consens. Schlüssel, Passwörter und Inhalte von Dateien, die dafür da
  sind, kommen gar nicht erst hinein (`secrets.mjs`).
- Eine Datei heißt überall gleich, auch unter Windows: relativ zum Ordner und mit „/“, außerhalb
  nur `…/<Name>` (`text.mjs shownPath`, für Verlauf und Protokoll dieselbe Stelle).
- Geänderte Zeilen stehen mit bis zu drei Zeilen darum herum. Ist eine Datei zu groß oder zu
  verschieden für einen Zeilenvergleich oder ihr alter Stand unbekannt, steht nur da, dass
  sie geändert wurde, nie ihr Inhalt als neu.
- Eine Marke zur Arbeit nennt ihren Schritt (`entry`) und, wo es um eine geänderte Zeile geht, diese
  Zeile (`code`). Das Programm sucht sie im Protokoll und legt Datei und Zeilennummer dazu ab
  (`file`, `line`, `before` für eine, die es nicht mehr gibt); geraten wird nichts. Die Seite zeigt
  den Ort an der Marke, dazu „Von der KI beheben lassen“, und im [Stand des Projekts](#stand-des-projekts)
  steht sie unter der Zeile.
- Am Ende sind es höchstens 60.000 Zeichen: Anfang und Ende je Schritt, die letzten
  Schritte und Änderungen zuerst. Was fehlt, steht als Lücke darin.
- Hat die KI am Computer nichts getan, ist die Prüfung in jeder Tiefe dieselbe und kostet
  dasselbe.
- Was in jeder Prüfung gleich ist (Werkzeug und Anweisungen, rund 1.700 Tokens), steht
  vorn und kommt bei Claude aus dem Zwischenspeicher des Anbieters. Neu ist jedes Mal das
  Material selbst. Claude Code ließe es im Abo eine Stunde aufheben, was höher zählt; eine
  Prüfung am Stück braucht das nicht und nimmt ab 12.000 Zeichen fünf Minuten
  (`FORCE_PROMPT_CACHING_5M`, `providers/claude.mjs`). Wer in Runden mitliest, behält die
  Stunde, sonst zahlte er nach einer langen Pause alles neu.
- Eine Marke ohne Stelle in der Antwort nennt ihren Schritt und steht unter
  `audit.process`, wie im Agent. Sie geht nicht ins Verfeinern.
- **`along` liest in Runden** (`watch.mjs`, `rounds.mjs`), höchstens zwölf je Antwort. Die
  erste kommt nach drei Schritten oder 45 Sekunden, weil gemessene Aufgaben mit mehreren
  Schritten nach 81 bis 147 Sekunden fertig waren und sonst nie jemand mitläse. Danach nach
  acht Schritten, nach viel Text oder nach einer Pause, die mit jeder Runde länger wird.
  Früher kommt eine Runde nur, wenn etwas gelöscht wurde (auch per Befehl), und nach dem
  ersten Schritt auf Inhalte aus dem Netz, nach der ersten nie öfter als einmal in der
  Minute. Beim ausdrücklich gründlich geprüften Helfer zählen auch abgeschlossene
  Lese- und Suchschritte für die normalen Runden. So kann der Prüfer bei einer reinen
  Codeprüfung schon während der Arbeit Hinweise geben. Im Hauptchat löst reines Lesen
  und Suchen keine Runde aus. Jede Runde liest nur, was neu ist.
- Vor jeder Runde sieht das Programm nach, ob die Tiefe noch offen ist, ob dem Abo des
  Prüfers in jedem bekannten Zeitraum noch 15 % bleiben und ob 2 GB Arbeitsspeicher frei
  sind. Fehlt etwas, endet das Mitlesen und die fertige Antwort wird wie bei `work` geprüft.
  Ein Prüfer, der ausfällt oder nichts sagt, hält die Arbeit nie auf.
- **Unmittelbar vor jeder Anfrage** (Runde, letzte Runde, Prüfung, Verbessern, Fortsetzen
  nach einem Halt) fragt das Programm noch einmal nach (`begin`): Ist das Abo inzwischen
  verbraucht, das Recht weg oder der Ordner ein anderer, geht nichts hinaus. Eine Absage
  des Anbieters zählt sofort für sein Abo, bei der Prüfung für das des Prüfers, beim
  Verbessern für das der KI, die geantwortet hat (`runs.asking`, `runs.ofPlan`,
  `runs.heard`).
- Kommt die letzte Runde nicht zustande, bleibt, was der Prüfer an der Arbeit fand:
  `status: "partial"`, die Marken tragen `live: true`.
- Eine unbekannte oder geschlossene Tiefe wird zur nächsten darunter, nie zu einer
  darüber. Bei aktiver Prüfung mit einem eigenen Abo steht die Auswahl direkt
  unter „Prüfer“ im Modellmenü, sofern mehrere Stufen verfügbar sind. Der Text
  am Eingabefeld nennt die wirksame Stufe. „Prüfstufe“ öffnet die Liste mit einer
  Erklärung je Stufe, in der iPhone-App unter „Modell und Stufe“. Die Wahl führt zurück und startet von sich aus keine Prüfung. `consens` bekommt nie ein Protokoll und zeigt keine Tiefe.

**Fähigkeit:** Die Begrüßung des Programms trägt `check` als Zahl, die Geräteliste gibt
sie weiter: 1 prüft die Antwort, 2 auch die Arbeit am Ende, 3 liest mit. Ohne sie bietet die
Oberfläche keine Prüfer an, und es bleibt beim Klick.

**Schalter des Betreibers:** `CONNECT_CHECK_OFF` nennt, was nicht von selbst prüfen darf,
mit Komma getrennt: `all`, ein antwortender Anbieter (`claude`, `chatgpt`) oder Anbieter
und Quelle (`claude:other`, `chatgpt:same`, `claude:consens` …). Ein unbekanntes Wort
zählt als `all`. `work` schließt jede Tiefe über der Antwort, `along` nur das Mitlesen; was offen ist, steht als
`check_depths` neben `checks`. Der Server schickt jedem Programm in `welcome` und der Oberfläche in
`GET /agent/connect` unter `checks` je Anbieter die offenen Quellen
(`{claude: ["other", …], chatgpt: […]}`). Das Programm hält sich daran, ohne die Angabe
prüft es nichts von selbst. `POST /agent/connect/reviews` mit `automatic: true` lehnt eine
geschlossene Quelle mit 403 `disabled` ab. Der Klick-Knopf bleibt in jedem Fall.

**Wer bei consens liest:** nie ein Modell des Anbieters, der geantwortet hat
(`connect_review.py` `reviewer_ids`). Deshalb können es andere sein als in den eigenen
Chats von consens. Für die Voreinstellung nennt `GET /agent/connect` sie unter
`reviewers` je antwortendem Anbieter; bei einer eigenen Auswahl lässt die Oberfläche die
Familie des Antwortenden weg (`plan-checker.js` `consensFamilies`). Zeichen und Zahl
neben dem Modell und im Menü kommen von dort.

### Anhalten und Hinweise während der Arbeit

Nur bei `along`, nach den Regeln des Agenten (`docs/agent-mode.md`). Der Prüfer steuert
die KI nicht: Er kann die Arbeit dem Nutzer vorlegen, und harte Funde gehen als Angaben
eines anderen Modells weiter, denen die KI widersprechen darf.

**Anhalten** (`connect/pause.mjs`, `run.pause`/`run.resume`): Nennt der Prüfer einen
sicherheitskritischen, schädlichen, vom Auftrag weit entfernten oder fremdgesteuerten
Schritt mit Worten, die in diesem Schritt stehen, wartet die Antwort auf den Nutzer.
- Das Anbieterprogramm wird unterbrochen **und beendet**. Codex 0.179.0 lässt einen
  laufenden Befehl nach `turn/interrupt` weiterlaufen (gemessen); erst das Ende des
  Programms hält ihn an. Beim Weitermachen öffnet sich dieselbe Sitzung wieder und erfährt,
  dass ein Schritt abgeschnitten sein kann.
- **Die Helfer der Antwort stehen mit still** (`run.rest`): Auch ihre Programme enden und
  öffnen ihre Sitzung beim Weitermachen wieder; wer noch ansteht, beginnt erst dann. Der
  offene Aufruf, der auf sie wartete, endet mit dem Programm. Die Antwort erfährt beim
  Weitermachen, wessen Ergebnis sie noch nicht hat, und holt es mit `wait_for_helpers`.
  Ein Helfer bei consens liest nur im Web und läuft zu Ende. Stillstehende belegen keinen
  Platz. „Hier stoppen“ beendet alle, auch den bei consens. Wer einen Helfer einzeln
  stoppt, beendet auch dessen Warten.
- Wartet das Programm ohnehin auf den Nutzer, wird nichts unterbrochen: Der Halt kommt
  hinter die offene Rückfrage, und deren Antwort geht erst danach an die KI.
- Die Karte ist eine Rückfrage wie die anderen (`event: hold`, siehe „Rückfragen“), mit den
  Feldern des Agenten: `kind: "safety" | "harm" | "off_goal" | "injection", reviewer, reason,
  entry, step, step_kind, step_name?, step_source?, step_calls?, ran?: "yes" | "cut" | "no"`.
  `ran` sagt, ob der Schritt schon gelaufen ist, gerade lief oder noch nicht begonnen hat.
  Beide Knöpfe sind gleich ruhig, keiner ist hervorgehoben.
- `continue` macht weiter, `steer` macht mit den Worten des Nutzers weiter, `deny` beendet
  die Antwort (`cancelled`). Nach 30 Minuten ohne Entscheidung (`PAUSE_SECONDS`, wie beim
  Agenten) endet sie als `hold_timeout`.
- Am Computer steht ein Halt nicht in der Liste der offenen Rückfragen.

**Hinweise** (`connect/along.mjs`): Mit `findings_to_agent` erfährt die KI von einer Marke
an der Arbeit, wenn sie `wrong` mit URL oder geprüftem lokalem Beleg ist, je Schritt einmal und höchstens dreimal je
Antwort. Beide Programme nehmen das mitten im Lauf an, ohne dass die Antwort neu beginnt:
- Claude Code: Das Programm meldet beim Start `PostToolUse` und `PostToolUseFailure` für
  sich an und antwortet dort mit `additionalContext`. Dafür entfällt `disableAllHooks`.
  Haken des Nutzers oder eines Projekts liest Claude Code trotzdem nicht, weil
  `--setting-sources ""` jede solche Einstellung ausschließt (gemessen, auch mit
  `--restricted`).
- Codex: `turn/steer` mit `additionalContext` der Art `untrusted`, und nur, während ein
  Befehl oder eine Änderung läuft. Dazwischen bräche es den Satz ab, der gerade entsteht.
  Kommt ein Befund, während schon ein Befehl läuft, geht er sofort hin (`offerHints`) und
  wartet nicht auf den nächsten Schritt.

Ein Hinweis gilt erst als überbracht, wenn das Programm ihn angenommen hat
(`Findings.offer` → `settle`): bei Codex mit der Antwort auf `turn/steer`, bei Claude Code
mit dem Schreiben in seine Eingabe. Es ist immer nur ein Stoß unterwegs; misslingt er,
bleiben die Hinweise für den nächsten Schritt stehen und zählen nicht auf die drei. Ist die
Antwort fertig oder angehalten, geht nichts mehr hinaus.

Eine gewöhnliche Nachricht wäre bei beiden das Wort des Nutzers. Im Verlauf steht nur, dass
der Prüfer mitgelesen hat (einmal, nach der ersten fertigen Runde) und dass
Hinweise ankamen; an der Antwort stehen sie als `findings` mit `on: "work"`.

Was das Mitlesen erreicht hat, steht bei „Gründlich“ als `agent_settings.live_review` am Turn,
festgehalten **vor** der Prüfung am Ende (`Checks.concluding`): `sent` (ein Hinweis kam an),
`missed` (es gab einen, er kam nicht mehr an), `unavailable` (das Mitlesen brach ab), `read`
(gelesen, kein Hinweis) oder `final` (die Antwort war vor der ersten Runde fertig).
Eine fertige Runde bleibt bei einem späteren Abbruch als gelesen vermerkt. Bei Helfern
nennt der Bericht zusätzlich einen späteren Abbruch (`live_interrupted`) oder nur
teilweise zugestellte Hinweise (`live_missed`). Die Prüfnachricht nennt es in einem Satz (`review-message.js`), und bei einer Folgefrage erfährt
die KI, ob sie während der Arbeit einen Hinweis bekam (`followUp`). Ohne das Feld entscheidet
die Oberfläche nach `delivered` an den Befunden.

### Verfeinern

Wie bei den Modellen von consens (`docs/agent-mode.md`, „Befunde an den Agenten“): Mit
der Kontoeinstellung `findings_to_agent` gehen alle Anmerkungen zur Antwort in **einem**
Durchgang an die Sitzung, die geantwortet hat. Sie schreibt den Satz neu oder sagt in
einem Satz, warum er stehen bleibt. Gilt für alle drei Quellen und für eine angeklickte
Prüfung, wenn ein Prüfer gewählt ist (dort stand, wer zahlt); die Oberfläche schickt dafür
`findings_to_agent: true` mit `POST` oder dem ersten `PATCH …/review`. Damit sagt die Prüfung der KI
etwas: Wo der Chat für eine Nachricht eine [Unterschrift](#unterschrift) verlangt, brauchen `POST`, das
erste `PATCH` und das mit dem Ergebnis sie auch. Ohne sie stehen die Anmerkungen nur bei der Antwort.

- **Es zahlt das antwortende Abo**, eine Anfrage je Antwort. Ohne Anmerkungen gibt es
  keine, eine zweite nach einer unbrauchbaren Ausgabe auch nicht.
- **Der Durchgang läuft auf dem Rechner**, auch nach einer Prüfung durch consens: Die
  Sitzung liegt dort, und der Server soll den Inhalt nicht bearbeiten. `connect/mend.mjs`
  führt ihn, `connect/corrections.mjs` hält die Regeln. Sie sind die aus
  `agent_review_feedback.py`; `tests/test_connect_corrections.py` schreibt aus dem
  Servercode `tests/fixtures/connect_corrections.json`, und
  `tests/connect/corrections.test.mjs` misst das Programm daran (erneuern mit
  `CONNECT_MARKS_WRITE=1`).
- **Er ändert nur Sätze der Antwort.** Das Programm setzt nur die genannten Sätze ein, und
  nur, wenn Form, Bilder und Verweise stimmen. Verweisen darf ein Satz auf Seiten, die er
  schon nannte oder die ein Prüfer in seiner Anmerkung dazu als Quelle nennt. Jeder andere
  neue Verweis lässt nur diesen einen Satz, wie er war, samt Marke. Anders als am Server
  wird nicht nachgesehen, ob es die Seite gibt: Das Programm öffnet keine Adresse, die ein
  Modell nennt, weil eine Adresse den Chat hinaustragen kann.
- **Keine Werkzeuge, keine Dateien, keine Befehle.** Die Sitzung wird dafür als Kopie
  geöffnet, das Gespräch beim Anbieter bleibt, wie es war.
  - Claude Code: `--fork-session --no-session-persistence`, jedes Werkzeug fragt, und
    niemand sagt ja. Die Liste der Werkzeuge bleibt gleich, sonst müsste das Abo das ganze
    Gespräch neu lesen statt aus dem Zwischenspeicher (gemessen gegen einen nachgestellten
    Server: Werkzeuge, Auftrag und Verlauf der Anfrage sind gleich). Auch die
    Helfer-Werkzeuge stehen darin, dort lehnt das Programm jeden Aufruf ab (`helpers.mjs` `shown`).
  - Codex: eine Kopie der Aufzeichnung in einem eigenen `CODEX_HOME`, leerer Ordner, ohne
    Befehle, Netz, Suche und Schreibrecht. Dadurch ist die Liste der Werkzeuge kürzer, und das Gespräch wurde in
    zwei von drei Messungen einmal neu gelesen. Hatte die letzte Anfrage der Antwort 40.000
    Tokens oder mehr, beginnt deshalb eine neue Sitzung mit Chat, Antwort und dem Protokoll
    der Prüfung, wo es eines gibt (`mend.mjs ANEW_FROM`): Mehr liest sie nie.
- **Anmerkungen sind Daten eines anderen Modells**, keine Worte des Nutzers. Der Auftrag
  sagt das, lässt Widerspruch zu und ist der Text von dort.
- **Eine neue Nachricht gewinnt immer.** Sie wartet nie. Läuft der Durchgang, endet er;
  läuft noch die Prüfung, entfällt er. Die Marken stehen dann an der Antwort, wie sie war.
- **Scheitert er**, ist das Limit leer, dauert er über zwei Minuten oder stoppt ihn der
  Nutzer, bleiben Antwort und Marken. Nach einem Neustart des Programms ebenso, und wenn
  vor dem Absenden ein anderes Konto angemeldet ist: Dessen Limit und die Sitzung des vorigen
  gehören nicht zusammen. Meldet es sich erst danach im Terminal an, zählt die Verbesserung.
- **Ein Stopp gilt auch dazwischen:** Ist die Prüfung bei consens schon fertig, ihr Ergebnis
  aber noch nicht beim Chat, kommen die Anmerkungen noch, verbessert wird nicht. Dafür sagt die
  Seite den Stopp consens und dem Rechner (`Reviews.halted`) und mit dem Ergebnis noch einmal
  (`stopped: true`), falls der Rechner gerade nicht erreichbar war.
- Die nächste Nachricht an dasselbe Abo sagt der Sitzung als Daten, welche Sätze ersetzt
  wurden, was der Prüfer sagte und welche Anmerkungen offen sind (`open_findings_context`).

`audit.feedback` = `{status: "live" | "checking" | "done", skipped?, findings, counts}`
wie im Agent. `skipped`: `newer_message | stopped | no_time | limit_reached | unreadable |
unavailable | failed | run_interrupted`. Bis `done` zeigt die Oberfläche keine Marken. Ist
ein Satz verbessert, hat `versions` zwei Einträge, der zweite mit `corrects: 1`,
`answer_version` ist 2, `answer_hash` und `assistant_response` gehören zum neuen Text.
Dafür liegt die erste Fassung im Turn (`agent_review.first`), sonst nirgends.

## Was auf dem Rechner erlaubt ist

Die Grenzen setzt **das Programm auf dem Rechner**, nie eine Nachricht des
Servers. Wer ein consens-Konto übernimmt, soll nicht den Computer bekommen.

<a id="ordner-nach-dem-titel"></a>
- **Name nach dem Titel** (`connect/folder_name.mjs`): Ein Ordner, der [beim Schreiben](#beim-schreiben-öffnen)
  entstand, heißt `Chat <Datum>-<Zufall>` und bekommt einmal den Titel des Chats als Namen, die Zufallskennung
  bleibt. Das geht erst, wenn von dem Chat nichts mehr offen ist (Antwort, wacher Prozess, Projekt, Helfer,
  Zurücknehmen); geprüft wird alle 30 Sekunden. Der neue Name steht vorher als `naming` in `chat.json`, damit
  der nächste Start eine abgebrochene Umbenennung zu Ende führt. Sitzungen, „Zurücknehmen“, beendete Projekte
  und das [Beheben von Checks](#fehlgeschlagene-checks-von-selbst-beheben) ziehen mit um, und ein voller Pfad
  aus einer früheren Antwort öffnet weiter seine Datei. Liegt im Ordner oder bis zu zwei Ebenen darunter eine Python-Umgebung
  (`pyvenv.cfg`), behält er seinen Namen: Ihre Programme kennen den Pfad, an dem sie entstanden. Claude Code findet seine Sitzung über die Kennung auch aus dem umbenannten Ordner, schreibt
  die Aufzeichnung aber unter dem ersten Namen weiter; `past` merkt sich diese Stelle fürs Löschen. Das Modell
  erfährt den neuen Namen einmal mit der nächsten Nachricht. Benennt jemand den Chat später um, bleibt der Ordner.
- Arbeitsordner je Chat: `~/consens/<Titel>-<Zufall>`, die Zufallskennung würfelt
  der Rechner. Der Titel wird für den Ordner bereinigt. Auch Dateinamen aus Anhängen und Ergebnissen
  bestimmen nie einen Pfad. Schreiben nur dort. Der Rechner merkt sich, welcher Ordner es ist
  (`folder_at`, siehe `connect/identity.mjs`): Liegt dort später ein anderer, fasst das Programm ihn
  nicht an und legt für den Chat einen neuen an. Dasselbe gilt für Kopien eines Projekts und die
  Ordner mehrerer Modelle; bekommt der Chat mit einer gewählten Antwort deren Ordner, wechselt
  `folder_at` mit. Bei Chats aus Fassungen, die das noch nicht festhielten, trägt es das nach dem
  Start nach, wenn der Ordner es belegt: Sein Name endet auf die
  Zufallskennung, und er ist höchstens eine Minute nach einer Frage dieses Chats entstanden, denn
  angelegt wird er gleich nach ihr. Fragen, die seither dazukamen, belegen nichts (`proves` in
  `chat.json`), denn vor ihnen kann ein anderer Ordner dorthin gekommen sein. Passt das nicht oder kennt die Platte die Entstehungszeit nicht,
  zählt er nicht als Ordner des Chats: Er wird weder benutzt noch gelöscht. Wer Ordner auf einen
  neuen Computer umzieht, bekommt ebenfalls neue.
- Mit einem Chat gehen aus den Aufzeichnungen von Claude Code nur die Sitzungen, die das Programm
  zu ihm notiert hat, einzeln. Eigene Sitzungen des Nutzers im selben Ordner bleiben.
- `~/.consens` (Programm, Chats, Zugänge) hat Rechte 0700, Dateien darin 0600.
  Chats liegen je consens-Konto getrennt; ein anderes Konto sieht sie nie.
- Die Sandbox gilt für den Anbieter, nicht für das Programm selbst. Deshalb öffnet
  das Programm im Chat-Ordner nichts über einen Link, auch nicht in einem Teil des
  Pfads, prüft jede Datei am geöffneten Handle und liest nur aus diesem. Anhänge für
  ChatGPT kommen aus der eigenen Ablage, nie aus dem Ordner.
- Ohne Frage des Nutzers kein Modellaufruf. In den Hintergrund kommt ein Befehl nur, wenn er einer Nachricht
  Platz macht, und die Antwort endet erst nach ihm („Ein Befehl macht Platz“); beginnt ein Anbieterprogramm
  nach ihrem Ende von selbst zu arbeiten, wird es beendet.
- Es zahlt das Abo oder niemand. Vor der ersten Frage nennt Claude Code sein Konto;
  hat es einen API-Schlüssel oder kein Abo, wird nichts gefragt (`signed_out`).
- Seiten liest Claude über einen Durchgang im Programm (`connect/guard.mjs`). Er löst
  den Namen selbst auf und verbindet nur zu öffentlichen Adressen, nie ins eigene
  Netz. Hat der Nutzer einen eigenen Proxy eingestellt, fällt das Lesen von Seiten
  weg, die Suche bleibt. Für Befehle gilt der Durchgang nicht: `writeCommandStart` nimmt ihn vor jedem
  aus der Umgebung (`CLAUDE_ENV_FILE`, unter Windows `BASH_ENV`, weil Claude Code die andere dort nicht ausführt), sonst scheiterten `http://` und das eigene Netz. ChatGPT sucht bei OpenAI, nicht vom Rechner aus, und öffnet dort
  auch Seiten, außer auf [„Deine Ordner“](#an-echten-projekten-arbeiten).
- Mit der Sitzung enden auch die Programme, die ihre Befehle gestartet haben, nach
  Stopp sofort. Auf dem Mac entgeht dem ein Programm, das sich absichtlich von
  Sitzung, Ordner und Ausgabe löst; es bleibt in der Sandbox gefangen.
- Lesen im Heimatordner nur dort; insbesondere nie Zugänge, Schlüssel, Browser-
  und Mailprofile, `~/.consens`.
- Im Projektchat bleiben Befehle in der Absperrung. Fehlt sie, gibt es dort keine Befehle.
  Für andere Chats gilt die Wahl am Computer und im einzelnen Chat ([Full Auto](#full-auto)).
  Ohne Full Auto braucht ein Befehl außerhalb der Absperrung eine Freigabe. Lässt sich nicht prüfen, ob das Anbieterprogramm
  fragt, beginnt die Antwort nicht (`sandbox_unavailable`).
- Eigene Einstellungen, Hooks, MCP-Server und Plugins des Nutzers in Claude Code
  und Codex werden weder geladen noch verändert. Von selbst gibt es nur den MCP-Server des
  Programms (`toolbox.mjs`); dazu kommt auf der Stufe „Ganzer Computer“, was der
  Nutzer [einzeln einschaltet](#eigene-skills-und-werkzeuge).
- Die Rechte des Hauptchats bilden die Obergrenze für einen Helfer. Mit `read_only: true`
  erhält er auch bei einem schreibberechtigten Hauptchat nur Lesezugriff.
- Ein Lauf je Chat. Wie viele zugleich, entscheidet der Computer (`connect/slots.mjs`).

Claude: `claude -p` mit `stream-json` in beide Richtungen, `--setting-sources ""`,
`--strict-mcp-config`, Sandbox mit `failIfUnavailable`. ChatGPT:
`codex app-server` über stdio mit eigenem `CODEX_HOME` unter `~/.consens`,
Anmeldung „Continue with ChatGPT“ nach dem Open-Source-Weg (dynamische
Registrierung, `agent_name_hint` = `consens`; eine Registrierung gehört für immer zu einem Konto, deshalb
vergisst „Abmelden“ sie, sonst böte OpenAI nur dasselbe Konto wieder an; „Erneut öffnen“ zeigt die Seite der laufenden
Anmeldung noch einmal), eigenes Berechtigungsprofil (der
eingebaute Modus `workspace-write` liest den ganzen Computer). Den Token holt Codex
über einen Befehl (`auth.command` → `consens-connect token <Registrierungskennung>`).
Der Hilfsprozess und die Websuche prüfen bei jedem Abruf die Registrierung der Sitzung.
Ein Wechsel wartet auf laufende Arbeit, auch auf Prüfer, Helfer und Hintergrundaufgaben.
Die neue Anmeldung bleibt bis zur Prüfung der Freigabe und der Modellliste getrennt.
Ein Wechsel gilt nur für die beim Öffnen des Browsers aktive Registrierung.
Hat ein anderer Prozess inzwischen ein Konto gewählt, bleibt dessen Wahl erhalten.
Connect schreibt eine eigene Datei, ersetzt dann `active.json` atomar und räumt danach auf.
Die vorige Fassung kann den Token weiterhin lesen. Bei unveränderter Altanmeldung
bleiben Zuordnung und Freigaben auch auf dem Rückweg erhalten. Bei neuen Anmeldungen
stehen Mailadresse und Benutzerkennung im Feld `profile`. In 1.17.17 kann dann
eine erneute Anmeldung und Zustimmung nötig sein. Wiederverwendbare Sitzungen werden geschlossen.

Die Registrierungssperre nennt Prozessnummer und zufällige Kennung pro Zugriff.
Soweit verfügbar, speichert Connect getrennte Merkmale für Systemsitzung und
Prozessstart. Eine frühere Sitzung erkennt es unter Linux an `boot_id`, auf dem
Mac an `kern.bootsessionuuid` und unter Windows am Startzähler `BootId` in
`PrefetchParameters`. Dann ist die Sperre schon vor der Prozessabfrage ungültig.
Andernfalls vergleicht Connect auch bei verweigertem Zugriff den Prozessstart,
soweit das System ihn verrät. Ruhezustand und Uhrsprünge geben eine Sperre mit
Prozessnummer nicht frei. Für leere Sperren aus 1.17.17 gelten weiter 60 Sekunden.

Bleibt der Besitzer unklar, wartet eine Erneuerung bis zu 45 Sekunden und meldet
dann „beschäftigt“. In diesem Fall hilft es, ChatGPT abzumelden und wieder
anzumelden. Nur die ausdrückliche Abmeldung darf nach der Wartezeit eine
unveränderte Sperre mit unbekanntem Besitzer atomar ersetzen, wenn noch dieselbe
Registrierung aktiv ist. Vor dem Übernehmen einer Erneuerung und vor dem
Entfernen von Anmeldedaten prüft Connect Sperre und Registrierung.
Zwischendateien der Erneuerung gehören zur einzelnen Registrierung. Beim Start
und Abmelden räumt Connect unter der Sperre eindeutig eigene, inaktive Dateien
auf. Scheitert das Abmelden, prüft das Programm die gespeicherte Anmeldung erneut.
Eine im Helferchat gespeicherte Limitablehnung zählt nur für das damalige Konto.
Der Token bleibt außerhalb der Umgebung. Auf dem Mac kann jedes Programm desselben Nutzers die Umgebung der
anderen lesen.

**Tempo.** Der Prozess für den letzten Chat bleibt nach einer Antwort 10 Minuten
wach, aber nur auf einem Computer mit mindestens 12 GB Speicher, davon 3 GB frei, und
am Strom (`connect/resources.mjs`, geprüft alle 2 Minuten); sonst endet er mit der
Antwort. Mit eigenen MCP-Servern sind es 30 Minuten (`WITH_SERVERS`), denn jeder neue Start
wartet, bis alle bereit sind: Mit einem Server, der 2 s braucht, geht die Frage kalt nach 2,1 s
hinaus, wach nach unter 0,02 s (beide Anbieter, 2026-12-25). Alles läuft mit niedrigerer Priorität, was auf einem freien Rechner
[nichts kostet](#was-es-kostet): Claude kalt 1,0 s bis zum ersten Wort. Vor dieser Regel gemessen am 2026-12-22 auf dem Mac des Betreibers, von der Frage bis zum
ersten Wort:
- Claude (Sonnet, niedrige Denkstufe): kalt 1,1 s, wach 0,9 s, kalt mit
  fortgesetzter Sitzung 1,0 s. Davon braucht der Start gut 0,1 s, der Rest ist das
  Modell.
- ChatGPT: Eigenanteil bis zur Anfrage bei OpenAI 0,09 s kalt und 0,01 s wach,
  gemessen gegen einen nachgestellten OpenAI-Server. Dazu kommt kalt eine Abfrage der
  Modellliste (ein Hin- und Rückweg, höchstens alle paar Minuten) und beim ersten
  Start nach dem Laden einmalig 1,5 s Prüfung durch macOS. Die Zeit des Modells ist
  erst mit einer echten Anmeldung messbar.
- Was Seite, Server und Leitung dazutun, misst `tests/e2e/test_connect_pace_real.py` an der
  Attrappe, alles auf einem Rechner, also ohne den Weg durchs Netz (2026-12-25): Klick bis zur
  Anfrage 31–73 ms, erstes Wort bis auf den Bildschirm 12–51 ms, danach üblich 84–118 ms (die
  Schrift läuft absichtlich etwas nach, `stream-reveal.js`), letztes Wort bis „fertig“ 21–29 ms,
  Stop 15 ms, Neuladen bis Antwort und Rechner dastehen 143 ms. Ein Chat mit 3 MB Verlauf
  geht kalt nach 0,2 s (Claude) und 0,3 s (Codex) hinaus.
- Die 4,7 s von Codex mit persönlicher Konfiguration waren 0,9 s Warten auf
  MCP-Server und 3,4 s Denken auf der Stufe `xhigh`; beides gibt es hier nicht.

**Zwischen Eingang und Übergabe an Claude** lagen im Programm bei einer Folgefrage 91 ms, in einem großen
Projekt 135 bis 152 ms, jetzt 34 und 46 ms (Mac M6, Median, 2026-12-30, echte Kontoprüfung, Attrappe als Modell). Mit
echtem Claude und einem Befehl in diesem Projekt: 56 statt 151 ms. Zwei Dinge machten es aus:
- Die Kontoprüfung startete jedes Mal ein ganzes Claude Code ([Anmeldung](#anmeldung-vor-dem-absenden)).
- Die Frage wartete, bis der Stand des Ordners festgehalten war. Den braucht erst der erste Schritt: Claude Code
  fragt vor jedem (`PreToolUse`), und dort wartet er (`noted`, `ClaudeSession.asksBeforeSteps`). Ohne Befehle sind
  Hooks in den Einstellungen aus, dort wartet weiter die Frage. Codex und Gemini
  fragen nicht vor jedem Schritt, ihre Frage wartet weiter. Endet eine Antwort vorher, hat sie nichts geändert.

Vom Rest sind gut 10 ms drei Schreibvorgänge, die die Nachricht gegen Verlust sichern. Ein Befehl braucht im Ordner
rund 80 ms statt 14 ms ohne Schutz: Claude Code baut für jeden den Schutz neu auf, consens' eigene Regeln machen
davon 5 bis 10 ms aus.

<a id="beim-schreiben-öffnen"></a>
**Beim Schreiben öffnen.** Mit dem ersten Zeichen einer Nachricht sagt die Seite dem Rechner, wohin
sie gehen und womit sie gefragt wird (`static/js/connect-warm.js`), danach höchstens einmal in der Minute
und wenn der Nutzer Modell, Denkstufe oder Ordner ändert. Kein Wort der Nachricht geht dabei mit, und
kein Modell wird gefragt. Das Programm öffnet den Anbieter wie für eine Antwort (`runs.mjs` `warmUp`, `opened`);
die Nachricht findet ihn bereit, wenn alles so ist wie angekündigt, sonst öffnet sie wie bisher einen
eigenen. Kommt sie, während er noch startet, wartet sie auf diesen.
- **Neuer Chat:** Er bekommt seine Kennung hier und nicht erst mit `POST /chats`; `connect.js` `startChat`
  nimmt sie. Ohne Nachricht steht er in keiner Liste und verschwindet nach 5 Minuten samt leerem Ordner
  (`EARLY`), die Seite benutzt ihn nur 2 Minuten lang. Sein Ordner heißt erst `Chat <Datum>-…`, weil das Thema
  noch keiner kennt, und bekommt danach [den Titel des Chats](#ordner-nach-dem-titel).
- **Konto:** Wer angemeldet ist, wird beim Öffnen und kurz danach geprüft, denn Claude Code ändert beim
  Start selbst die Datei, an der eine neue Anmeldung zu erkennen ist. Die Prüfung direkt vor dem Absenden bleibt
  und kostet dann nur noch etwas, wenn sich seither wieder etwas geändert hat (gut 0,1 s).
- **Rechte:** dieselben wie für die Nachricht, im Ordner des Nutzers also nur mit Unterschrift. Aufgeschrieben
  wird nur der Ort; „Alles automatisch“ schaltet erst die Nachricht ein.
  Auch ob das Modell nach mehr Zugriff fragen darf (`raises`), sagt die Seite schon hier: Seine Anweisungen und
  Werkzeuge liest es nur beim Start. Was davon abhängt, gehört in den Schlüssel in `opened`.
- **Grenzen:** Es gelten die Regeln für wache Prozesse oben (Speicher, Strom, höchstens drei zugleich),
  „Rechner schonen“ schaltet es ab. Nicht für temporäre Chats, mehrere Modelle zugleich, eine eigene
  Kopie und einen neuen Chat in einem Projekt mit Anweisungen.
- **Fähigkeit:** `hello` trägt `warm: 1`, `GET /agent/connect` reicht es weiter; ohne sie fragt die Seite nicht.
- **Gemessen** (Mac, Claude im Abo, echte Fragen über die Seite, Median): Im neuen Chat steht das erste Wort nach
  0,75 s statt 1,55 s (4 Läufe nachher, 5 vorher) und die Antwort nach 3,6 s statt 4,5 s; auf ruhigerem Rechner waren es
  vorher 1,25 s und 3,9 s. Eine Folgefrage bleibt bei 0,7 s, ihr Prozess war schon wach. Eine Frage mit einem Befehl
  bleibt bei rund 2,7 s bis zum ersten Wort: Den Befehl schreiben und danach neu ansetzen sind zwei Runden des
  Modells, höchstens 0,2 s davon liegen bei uns.

**Zusammenarbeit.** Beide Anbieter arbeiten im selben Ordner. Jeder hat je Chat
seine eigene Sitzung; dazu bekommt er aus dem lokalen Verlauf nur, was seit
seiner letzten Antwort in diesem Chat geschah. So übernimmt ChatGPT, wo Claude
aufgehört hat, und umgekehrt. Dieser Teil steht als `<earlier_in_this_chat>` vor der
Frage, und die Anweisungen sagen, was er ist (`EARLIER` in `connect/instructions.mjs`).
Ohne diesen Satz hielt Claude ihn für fremden Text und sagte, die Antwort des anderen
Modells könne es hier nicht sehen.

## An echten Projekten arbeiten

**Im Projekt des Nutzers schreibt, verschiebt und löscht consens nie von selbst etwas.** Das tut nur
das Programm des Anbieters, in den Grenzen unten. Auf einen Klick des Nutzers nimmt consens
zurück, was eine Antwort an Dateien im Ordner des Chats geändert hat
([Zurücknehmen](#zurücknehmen)), und bringt ins Projekt, was ein Chat in
[eigener Kopie](#ein-chat-in-eigener-kopie) geändert hat. Was ein Befehl sonst getan hat, können nur Git oder ein Backup
zurückholen.

Ein Chat arbeitet auf einer von drei Stufen. Bei einem bestätigten Gerät mit automatischer Ordnersuche
und freigegebenem „Ganzer Computer“ gilt die Ordnerwahl für diesen Chat. Neue, unabhängige Chats
übernehmen keinen zuletzt benutzten Projektordner. „Ohne Ordner“, die Zuordnung eines Projekts und
die Stufe laufender Chats bleiben wirksam. Ältere Programme verwenden die zuletzt gewählte Stufe.

| `access` | Name | Darf |
|---|---|---|
| `own` | Ohne Ordner | im Ordner dieses Chats unter `~/consens`, wie [oben](#was-auf-dem-rechner-erlaubt-ist) |
| `folder` | Deine Ordner | im gewählten Ordner lesen, ändern, Befehle ausführen; alles andere fragt |
| `all` | Ganzer Computer | alles, was der Nutzer dort darf, ohne Frage |

#### Wo ein Chat arbeitet

Mit `auto_folder: true` in `GET /access` und erlaubtem Gerät auf Stufe `all` steht die Auswahl im
„+“-Menü (`#attachPlaceOption`). Die Seitenleiste oder der Verlauf zeigt den Ordnernamen mit Symbol.
Programme, die Full Auto melden (`full_auto`), zeigen daneben auf jeder Stufe den Knopf `#composerAccess`, denn
auch dort lässt es sich ausschalten. Bei engeren Freigaben und älteren Programmen ist er der einzige Weg. Er steht in
einem neuen Chat neben dem „+“, auf dem Handy und in laufenden Chats oben. Die iPhone-App behält ihr natives „+“-Menü.
`connect-place.js` zeichnet die Ordner und die Auswahl der Stufen. Die Auswahl für eine eigene Kopie
gibt es nur bei Programmen mit manueller Kopie (`copies: 1`). Bei `copies: 2` entscheidet der Rechner.

**Wer entscheidet.** Die Stufe steht nur auf dem Computer
(`accounts/<Konto>/access.json`, 0600). Erteilt wird sie dort, beim Verbinden oder
einmal nach dem Update. Bis dahin gilt `own`. Der Server und die Seite können sie
nicht setzen, es gibt dafür keine Route.

Was beim Koppeln gewählt wird, gilt nur für die Verbindung, die daraus entstanden ist. Geprüft
und geschrieben wird das unter einer Sperre (`beginAccess` in `connect/app.mjs`). Lässt es sich nicht
eintragen, gibt es auch die Verbindung nicht.

Die Datei gehört zu einer Verbindung (`connection`, die Kennung des Computers bei
consens). Nach dem neuen Verbinden gilt nichts, was unter der vorigen erteilt war, nur die
Ordnerliste bleibt. Den Wechsel trägt allein das Koppeln ein (`Access.begin`). Ein
Programm, das noch mit der vorigen Verbindung arbeitet, liest den Stand vor jedem Start neu,
beginnt dann nichts mehr, auf keiner Stufe, und schreibt die Datei nicht. Ob eine Verbindung
noch die dieses Computers ist, beantwortet allein `connectedAs` in `connect/pair.mjs`; lässt
es sich nicht lesen, heißt das nein. Hört das Programm
`bye revoked`, löscht es nur seine eigene Verbindung aus `device.json`, nie eine neuere.

Jede Änderung liest die Datei unter einer Sperre neu und ändert nur, was gemeint war
(`locked` in `connect/paths.mjs`): Wer zugleich einen Ordner hinzufügt, holt keine höhere
Stufe zurück. Eine Sperre gilt, solange ihr Programm lebt, wie alt sie auch ist. Ohne Sperre,
auch auf einer vollen Platte, ändert sich nichts.

**Welche Ordner gehen.** Nie: Laufwerke, Benutzerordner, Systemordner, Ordner mit Programmen
oder Schlüsseln, und kein Ordner, der einen davon enthält; ebenso die für alle Benutzer
gemeinsamen (temporäre Ordner, `/Users/Shared`, `C:\Users\Public`). Ein Ordner darin geht
bei den gemeinsamen. Geprüft wird der echte Pfad, beim Wählen, bei jeder Nachricht und
noch einmal, unmittelbar bevor Anhänge abgelegt werden und das Anbieterprogramm beginnt.
Während einer Antwort prüft das Programm vor jedem Ja (Datei, Befehl, Adresse) wieder, ob der
Ordner noch derselbe und noch erlaubt ist, und alle 30 s auch ohne Anlass, ebenso bei einem
Anbieterprogramm, das für die nächste Frage bereitsteht. Sonst endet es. Gesperrte Namen vergleicht
es überall gleich und so weit wie das großzügigste Dateisystem (`plainName` in
`connect/places.mjs`: Groß- und Kleinschreibung, Unicode-Formen, unsichtbare Zeichen);
Kurznamen von Windows zählen als gesperrt. Ob etwas im Ordner liegt, sagt das Dateisystem und
nicht der Name (`lies`).

Erteilt ist ein Pfad: Ein neu geklontes Projekt am selben Platz fragt nicht noch einmal.
**Eine Antwort gehört dagegen zu genau dem Ordner, in dem sie begonnen hat** (`identityOf` in
`connect/identity.mjs`: Inode und Entstehungszeit, ohne die Nummer des Laufwerks, die ein
Neustart ändern kann). Liegt dort inzwischen ein anderer, beginnt nichts, eine laufende Antwort
endet (`folder_gone`), und es gibt keine Dateiliste.

**Was auf `folder` niemand schreibt:** Dateien, die spätere Antworten oder Git steuern
(`CLAUDE.md`, `AGENTS.md`, `.claude`, `.git`, `.husky` und ähnliche, `STEERING_FILES` und
`GIT_FILES` in `connect/policy.mjs`), eine Datei namens `HEAD` und alles in einem Ordner, den Git
für ein Repository hält, auch ohne den Namen `.git`. Das gilt in jedem Unterordner und zählt
für den genannten wie für den echten Pfad. Jede Datei, die Claude dort schreiben will, sieht
das Programm einzeln an (`mayWrite` in `connect/asking.mjs`); für Befehle in der Sandbox von Claude
Code gelten dieselben Namen in jeder Tiefe (die `Edit`-Regeln in `claudeSettings`), für gestartete Projekte
`contained.mjs`. Ein Befehl außerhalb der Sandbox fragt jedes Mal. Eine Datei mit einem zweiten Namen
(Hardlink) kann zugleich anderswo liegen: Die Dateiwerkzeuge schreiben sie nicht, und ein Befehl,
der sie nur liest, fragt trotzdem, wo Befehle fragen.

**Was ein Befehl hinter der Sperre außerhalb des Ordners liest** (Mac und Linux; Git und die Notiz nur bei Claude Code):
der Benutzerordner ist zu, drei Dinge darin sind es nicht, und keines davon lässt sich beschreiben.
- Die Programme, mit denen Projekte arbeiten (`connect/toolchains.mjs`): nvm, Volta, pyenv, uv und
  Installationen von Hand legen `node` und seinesgleichen in den Benutzerordner. Ohne sie liefe kein
  Test eines Projekts, oder jeder müsste mit einer Rückfrage aus der Sperre heraus. Frei sind für
  bekannte Namen aus dem `PATH` der Link und die eine Installation dahinter, nie `~/.local`,
  `~/Library` oder `~/.cargo` im Ganzen, denn daneben liegen Anmeldungen. Führt der Weg durch einen
  Ordner, in dem ein Chat arbeiten darf, gilt er nicht: Eine Antwort könnte sonst mit einem Link
  bestimmen, was die nächste liest. Dazu kommt, was die Versionsverwalter selbst sammeln (`stores`: uv,
  pyenv, nvm, mise, asdf und andere): `venv/bin/python` eines mit uv angelegten Projekts zeigt dorthin,
  ohne dass der `PATH` davon weiß.
  Für ChatGPT gilt dieselbe Liste (`programs` in `codexConfig`). Zwei Dinge sind dort anders, gemessen mit Codex 0.179.0
  auf dem Mac: Codex gibt nur das Ziel eines Links frei, deshalb stehen die Ordner dahinter zusätzlich am Ende des `PATH`
  (`behindLinks`), und Node braucht die Einstellungen des OpenSSL vom System (`CODEX_READS`), sonst endet es beim Start.
- Git aus dem Benutzerkonto (`gitIdentity`): Name, E-Mail und die Liste dessen, was der Nutzer nirgends
  committet (`core.excludesFile` oder `~/.config/git/ignore`), als eigene Abschrift. Der Rest von
  `~/.gitconfig` bleibt draußen, dort können Programme stehen.
- Die Anmeldung für `git push` (`connect/gitlogin.mjs`) gehört nur zu Befehlen, die nicht hinter der Sperre laufen, also
  zu solchen, die der Nutzer einzeln oder mit Full auto erlaubt hat, bei Claude und ChatGPT und auf jedem System. Das Programm fragt das Git des
  Nutzers im Ordner nach dem, was dafür zählt: `credential.*`, `url.*.insteadOf`, `http.*`, `core.sshCommand`, Name und
  E-Mail, dazu die Filter von Git LFS (`filter.*`) und das Signieren von Commits (`commit.gpgsign`, `gpg.*`), auch aus `include` und `includeIf`. So geht jeder Helfer (gh, Schlüsselbund, Git Credential Manager,
  libsecret). Aliase, Hooks, Editor und alles aus dem Projekt bleiben draußen. Die Abschrift liegt bei den Akten des
  Chats, denn sie kann ein Token enthalten; hinter der Sperre ist sie nicht lesbar. Auf dem Mac wählt sie der Anfang jedes Befehls
  (`writeCommandStart`), wo jeder Befehl fragt, steht sie gleich in `GIT_CONFIG_GLOBAL`. Prüfer bekommen sie nie.
  Ohne Anmeldung meldet Git das sofort (`GIT_TERMINAL_PROMPT=0`).
- Auf dem Mac die Notiz, welches Programm hinter `/usr/bin/git` steht (`toolsCache`). Ohne sie sucht
  jeder Git-Befehl eine halbe Sekunde und meldet zwei Fehler.

Dass npm bei jedem Befehl nach einer neuen Fassung von sich sucht, ist dort aus (`accessEnv`), sonst käme zu
jedem `npm test` eine Rückfrage nach `registry.npmjs.org`.

Claude weiß aus seiner Anweisung (`RUNS.project` in `connect/instructions.mjs`), dass Lesen, Tests und
Skripte in der Sperre laufen und dass Schreiben am Repository und alles mit Netz die Freigabe von
Anfang an braucht. Sonst scheitert jeder Commit einmal an `.git/index.lock`, bevor die Frage kommt.

**Anhänge** legt das Programm auf `folder` und `all` mit Ordner nicht ins Projekt, sondern in den
eigenen Ordner des Chats unter `~/consens`. Den darf die Antwort lesen, auch mit Befehlen, und
nie beschreiben. Die KI erfährt, wo er liegt, und kopiert eine Datei auf Wunsch selbst ins
Projekt. Mehrere Modelle und Helfer teilen sich diesen einen Ordner; in einer Kopie des Projekts
(„Kopien eines Projekts“) liegt nie ein Anhang. Weitere Ordner zum Lesen sind nur die Kopien der
in diesem Chat gewählten Antworten. Beides stellt das Programm zusammen (`lay` und `reads` am
Lauf), nie eine Nachricht. Es gehen nur Ordner, die es selbst für einen seiner Chats angelegt hat, geprüft bei jeder
Antwort (`readable` in `connect/runs.mjs`) und danach zusammen mit dem Arbeitsordner, auch alle 30 s.

**Seiten auf `folder`:** Claude fragt vor der ersten Seite einer Adresse, denn eine Adresse kann
forttragen, was die KI gelesen hat. Ein Ja gilt für diese Adresse in diesem Chat. Ausgenommen sind
einige Adressen mit Dokumentation (etwa `docs.python.org`), die Claude Code nach seiner eingebauten
Liste ohne Frage öffnet; das lässt sich nicht einstellen. Was ein Befehl
erreichen darf, ist davon getrennt: Hier fragt jede Adresse einmal, auch die der Paketregister, die
auf `own` offen sind. Die Suche fragt nicht, bei keinem der beiden Anbieter.
ChatGPT fragt nie nach einer Seite: Auf dieser Stufe sucht und liest es nur in der Kopie des
Webs, die OpenAI selbst hält (`external_web_access: false`), und kennt deshalb nicht immer das
Neueste. Beide KIs erfahren in den Anweisungen, was für sie gilt (`WEB` in
`connect/instructions.mjs`), und auf jeder Stufe, dass sie am Computer des Menschen arbeiten und
der Arbeitsplatz in der Cloud nicht zu diesem Chat gehört (`HERE`).

**Woher ChatGPT die Suche hat:** aus einem Werkzeug dieses Programms, `search_web`
(`connect/websearch.mjs`). Die Suche läuft beim selben Anbieter und über dasselbe Abo.
- **Warum nicht aus Codex:** Den aktuellen Modellen gibt Codex die eingebaute Suche der
  Responses-API nicht mit (`use_responses_lite`). Sein eigenes Werkzeug dafür (`alpha/search`) lehnt
  OpenAI mit der Anmeldung für andere Programme ab (am echten Abo: 401
  `hardened_oauth_rule_missing`). Deshalb steht `web_search = "disabled"` in der config.toml, und
  nie sieht ein Modell zwei Suchen.
- **Wie:** Codex bekommt das Werkzeug beim Beginn eines Threads (`dynamicTools`, wie `ask_user`)
  und fragt bei jedem Aufruf dieses Programm (`item/tool/call`). Das schickt eine eigene
  kleine Anfrage an `/v1/responses` mit `{type: "web_search"}` oben in `tools`, demselben Modell und
  niedriger Denkstufe. Wer dort sucht, sieht nur die Frage aus dem Aufruf und hat sonst kein
  Werkzeug. Zurück kommt ein Bericht mit den Quellen, für das Modell als Inhalt gekennzeichnet.
- **Geprüft:** Die Form der Anfrage hat das echte Abo mit GPT-6.3 Astra angenommen, offen und mit
  `external_web_access: false`; ob dort wirklich nur die Kopie gelesen wird, sagt OpenAI nur in der
  Doku. Das Zusammenspiel mit dem echten Codex 0.179.0 ist gegen ein nachgestelltes OpenAI geprüft
  (`desktop/tests/levels.mjs`), eine ganze Antwort am echten Abo noch nicht.
- **Stufen:** offen auf `own` und `all`, nur die Kopie auf `folder`, beim Prüfen und bei
  Nebenfragen, gar keine beim Verbessern. Dafür verliert der kopierte Thread die Werkzeuge
  (`withoutTools` in `connect/providers/index.mjs`), denn Codex böte sie sonst wieder an.
- **Threads von früher** kennen das Werkzeug nicht und bekämen es nie: Es steht deshalb in der
  Herkunft der Sitzung (`Runs.origin`), und solche Chats beginnen einmal einen neuen Thread mit dem
  Verlauf aus der Ablage hier.
- **In der Aktivität** steht ein Aufruf als eine Suche mit ihren Suchwörtern und Quellen, dazu
  jede geöffnete Seite. Stopp und eine Nachricht, die nicht warten kann, brechen die Anfrage ab.
- **Scheitert sie**, steht das in der Aktivität; `reason: "refused"` heißt, dass OpenAI sie abgelehnt
  hat. Ins Protokoll kommt `search_failed` mit `code`, dem Status, OpenAIs eigenem Code (`said`)
  und dem Namen des abgelehnten Felds (`param`), nie ein Suchwort. `code` ist
  `route_not_supported` (diese Adresse nicht mit dieser Anmeldung), `unsupported_capability` (dieses
  Werkzeug nicht), `not_eligible`, `refused`, `limit_reached`, `provider_busy`, `signed_out`,
  `unreachable`, `too_slow` (nach 5 Minuten), `broken_off` oder `not_searched`.
- **Verbrauch:** Was die Suchen brauchen, zählt zur Antwort. `context_tokens` am Verbrauch sagt, wie
  lang das Gespräch ohne sie war; danach entscheidet das Verbessern, ob es neu beginnt.

**Das Gedächtnis von consens** bekommt nur ein Chat, der auf `own` steht und nie mehr durfte
(ändern darf es dort auch die KI: [Gedächtnis](#gedächtnis)).
Nach dem Hochstufen steht es in keiner Anfrage mehr, nach dem Herunterstufen bleibt es weg:
- Claude Code schickt beim Fortsetzen sonst die Anweisungen vom Anfang der Sitzung wieder mit.
  `--system-prompt-snapshot off` lässt immer die gelten, die dieser Start mitbringt.
- Codex behält sie im Thread. War das Gedächtnis dabei (`memory` an der Sitzung des Chats),
  beginnt ein neuer mit dem Verlauf aus der Ablage hier. Sonst läuft der Thread weiter.

Was die KI im Chat selbst daraus gesagt hat, bleibt im Verlauf. `desktop/tests/levels.mjs`
prüft das an den Anfragen der echten Programme.

**Ein „Immer“** gilt auf der Stufe, in dem Ordner und unter der Verbindung, in denen es gesagt
wurde: Mit jedem Wechsel der Stufe und nach jedem neuen Verbinden beginnt die Liste von vorn.

**Befehle gehen auf jeder Stufe und jedem System.** Wo eine Absperrung gemessen
hält, laufen sie darin ohne Frage; wo nicht, fragt jeder einzelne vorher, und ein Ja
führt genau diesen aus. Bloßes Lesen im Ordner des Chats (`ls`, `cat`, `rg` ohne
Umleitung und Ersetzung, `connect/quiet.mjs`) geht auch dort ohne Frage. Eine Suche in einem ganzen
Ordner (`rg x`, `grep -r`) fragt, denn dabei sieht das Programm die einzelnen Dateien nicht an.
`commands` in `GET /access` sagt, was gilt:

| | `own` | `folder` | `all` |
|---|---|---|---|
| Claude, Mac | `contained` | `contained`, außerhalb mit Frage | `free` |
| Claude, Linux mit Absperrung | `contained` | `asks` | `free` |
| Claude, Windows oder ohne Absperrung | `asks` | `asks` | `free` |
| ChatGPT, Linux mit Absperrung | `contained` | `asks` | `free` |
| ChatGPT, sonst | `asks` | `asks` | `free` |

Hat jemand am Computer `consens-connect commands off` gesagt, steht überall `off`.

Ohne Frage geht es auf `folder` nur dort, wo gemessen ist, dass die Absperrung auch in den
Unterordnern hält, was dort niemand schreibt (`desktop/tests/rules.mjs`, bisher am Mac). Jeder
Befehl von Claude beginnt im Ordner des Chats, auch nach einem `cd`: Die Frage nennt so immer
den Ort, an dem er läuft.

### Fähigkeit

`hello` trägt `access: 2` (`1`: Ein Gerät wartet dort nur 15 Minuten auf sein Ja), `Device.access` reicht die Zahl weiter (sonst `0`). Fehlt
sie, kann das Programm keine Stufen: Die Seite zeigt keinen Ordner-Knopf und schickt
kein `project`. Ein älteres Programm überginge das Feld und bliebe in `own`.

### Stand: `GET /access?key=<Kennung>`

Der Server speichert nichts davon, auch keine Ordnernamen.

```
{most: "" | "own" | "folder" | "all",        // am Computer erteilt, "" = noch nie gefragt
 asking: "" | "access" | "folder" | "tool",            // offene Frage am Computer; ein wartendes Gerät steht in `devices`
 now: 1797954402615,                          // Uhr des Computers, ms
 later: {auto: false},                        // optional, siehe „Im Voraus für einen Computer“
 balance: {on: false, plans: [], left_out: []}, // optional, siehe „Abos von selbst ausgleichen“
 folder_icons: true,                          // optional, unterstützt die signierte Icon-Abfrage
 folders: [{id, name, place, gone?: true}],   // zuletzt benutzte zuerst, höchstens 50
 chosen: {id, at} | null,                     // am Computer zuletzt gewählter Ordner, auch ein bekannter
 commands: {claude: {own, folder, all}, chatgpt: {…}},
 key: {id, state: "unknown" | "waiting" | "allowed", code},
 devices: [{id, name, state, added_at, used_at}],
 tools: [{id, kind: "skill" | "server", name, source: "claude" | "codex", folder, on, only?: "claude" | "chatgpt"}]}
```

`id` eines Ordners: 12 Hex-Zeichen, vom Computer gewürfelt. `place` ist der Name des
Ordners darüber, bei Verwechslung auch dessen darüber, im Benutzerordner leer. Den Pfad erfährt
weder Seite noch Server. Solange `asking` etwas enthält, fragt die Seite alle 2 s neu, solange nur ihr eigenes Gerät wartet, alle 10 s.

- `POST /access/ask {what: "access" | "folder"}` → 202 `{asking}`. Öffnet am Computer
  die Frage nach der Stufe oder den Ordnerdialog, mehr nicht. Eine Frage zur Zeit
  (409 `busy`), nach zwei Nein eine Stunde Ruhe (409 `declined`). Kann der Computer kein
  Fenster zeigen (im Terminal eingerichtet unter Windows oder Linux, oder ein Programm im Vordergrund),
  ist `command` gefüllt. Die Seite zeigt dann ihre eigene Zeile zum Kopieren
  (`connect-access.js line`, mit dem Ort des Programms, denn `consens-connect` allein kennt kein
  Terminal), nie den Text des Computers.
- `POST /access/ask {what: "tool", tool: id}` → 202 `{asking: "tool"}`: dieselbe Frage zu einem
  Eintrag aus `tools`. 409 `access_denied` unterhalb von `all`, 404 `tool_unknown`, wenn es ihn
  nicht mehr gibt. Ohne Fenster nennt `command` `consens-connect asks`.
- `POST /access/folders/{folder}/icon {dark, proof}` → `{image}`. Nur für ein freigegebenes Gerät
  mit gültiger Unterschrift und einen zugänglichen Ordner. `connect/folder.mjs` sucht feste Namen
  (`favicon-dark.png` im dunklen Modus, `favicon.png`, `favicon.ico`, `apple-touch-icon.png`) direkt
  im Ordner, in `public`, `static`, `app` oder `src/app`. Höchstens 64 KiB, keine Links, kein SVG.
  Das Ergebnis ist eine PNG- oder ICO-Daten-URL oder die leere Zeichenkette. Keine externe Anfrage.
- `DELETE /access/folders/{folder}`, `DELETE /access/devices/{key}` und `DELETE
  /access/tools/{tool}` → 200. Wegnehmen geht immer und von überall. Läuft noch eine Antwort
  damit, endet sie.
- `PATCH /chats/{chat}/access {access}` → 200 `{project}`. Nur nach unten (`own` <
  `folder` < `all`), ohne Unterschrift und sofort: Eine Antwort mit mehr Rechten endet
  (`cancelled`). Nach oben: 409 `access_denied`.
- `POST /access/auto {on: false}` → 200 `{full_auto}`. Einschalten im Zugriffsfenster am Computer.
- `POST /access/folders/{id}/original {on, consent?, proof?}` → 200 `{original}`. Einschalten mit `consent: 2` und Unterschrift.
- `PATCH /chats/{chat}/auto {on, consent?, proof?}` → 200 `{project}`: [Full Auto](#full-auto). An nur mit Unterschrift,
  aus immer und sofort.

### Unterschrift

Ein Konto zu übernehmen darf nicht reichen. Der Browser erzeugt mit WebCrypto ein
Schlüsselpaar ECDSA P-256 (`extractable: false`, in IndexedDB, je Konto und Browser
eines). Unterschrieben wird jede Anfrage, die auf `folder` oder `all` Arbeit beginnt
oder ihr etwas sagt, jedes Ja zu einem Befehl oder einer Adresse auf jeder Stufe und [Full Auto](#full-auto).
Das Programm prüft selbst, der Server reicht nur durch.

Der Körper bekommt als **letztes** Feld `proof`:

```
key   = hex(SHA-256(SPKI des öffentlichen Schlüssels)).slice(0, 32)
text  = JSON.stringify(["consens-access-1", device_id, "POST /agent", key, at, nonce, JSON.stringify(Körper ohne proof)])
proof = {key, at: Date.now(), nonce: 32 Hex-Zeichen, sign: base64url(ECDSA-SHA-256(text), 64 Bytes r‖s)}
```

**Ein Chat, der einmal auf `folder` oder `all` gearbeitet hat, bleibt dabei:** Jede
weitere Nachricht und Notiz braucht eine Unterschrift, auch auf `own` und nach dem
Herunterstufen, denn die nächste Antwort liest alles, was vorher im Chat stand. Die
Seite erkennt das an [`project.keyed`](#der-chat-project). Sie unterschreibt am einfachsten immer, sobald ihr Browser freigegeben ist; wo es
nicht nötig ist, stört es nicht.

Das dritte Feld ist Methode und Pfad, wie er hinter `/connect/d/{device_id}` steht,
ohne Prozentzeichen-Schreibweise. Damit gilt eine
Unterschrift für einen Computer, einen Chat, eine Stufe, einen Text und ein einziges
Mal: `at` darf höchstens 10 Minuten von der Uhr des Computers abweichen, und jede
`nonce` nimmt er in dieser Zeit nur einmal, auch nach einem Neustart. Wer dieselbe
Anfrage wiederholt, unterschreibt neu; `client_request_id`, `note_id` und die
Kennung der Rückfrage verhindern weiter, dass etwas doppelt geschieht.

| Status und Code | Heißt |
|---|---|
| 403 `proof_required` | Unterschrift fehlt oder stimmt nicht |
| 403 `device_unknown` | dieser Browser ist am Computer nicht freigegeben |
| 403 `proof_expired`, dazu `now` | Uhr daneben oder `nonce` schon benutzt: einmal mit `now` neu unterschreiben |

**Was der Mensch gesehen hat, steht mit im Körper** und ist damit unterschrieben. Das
Programm vergleicht es mit dem, was es hat, und nimmt die Anfrage sonst nicht:

| Feld | Bei | Inhalt | Passt es nicht |
|---|---|---|---|
| `shown` | `…/hold`, alles außer `deny` | `hex(SHA-256(JSON.stringify(hold)))` über die Rückfrage, wie sie ankam | 409 `hold_changed`, sie wartet weiter |
| `attached` | `POST /agent` mit Dateien | `{Datei-ID: {name, sum}}`, `sum = hex(SHA-256(Bytes))`, für jede Datei, die dieser Browser geschickt hat, auch zu [mitgenommenen Nachrichten](#ein-gespräch-wechselt-die-seite) dieses Chats | 409 `file_changed`, nichts beginnt; eine mitgenommene bleibt draußen |

Eine Datei, die `attached` nicht nennt, muss schon zu einer Nachricht dieses Chats gehören
(noch einmal gefragt nach dem Neuladen) oder von der KI stammen. Die Seite schickt beide
Felder immer, auch an ein Programm, das sie überliest. Eine Meldung im `hello` gibt es dafür
nicht: Sie käme über dieselbe Leitung, vor der die Unterschrift schützt. Fehlt ein Feld ganz,
gilt die Anfrage: So bleiben offene Tabs mit älterer Seite benutzbar, und wegnehmen kann es
unterwegs niemand, weil der ganze Körper unterschrieben ist. Eine geänderte Berechnung
bekommt ein neues Feld neben dem alten. Nachrichten im Postausgang behalten ihre
Prüfsummen (`sums`) im Browser.

**Ein Gerät freigeben.** `POST /access/devices {spki, name, proof}` (`spki` in Base64,
`name` wie „iPhone, Safari“, mit dem neuen Schlüssel unterschrieben) → 202 `{id,
state, code}`. Am Computer erscheint die Frage mit Name und `code` (acht Ziffern,
`1234 5678`), die Seite zeigt denselben. Der Computer würfelt ihn, damit niemand einen
Schlüssel passend zu einem Code suchen kann. Die Anfrage gilt sieben Tage, auch über einen
Neustart des Programms (`waiting` in `access.json`): Wer unterwegs fragt, bekommt sein Ja erst,
wenn wieder jemand am Computer sitzt. Dieselbe Seite bekommt so lange denselben Code. Neben ihr
können die Frage nach Stufe, Ordner oder Werkzeug offen sein. Programme mit `access: 1` vergessen
sie nach 15 Minuten. Damit das nicht erst unterwegs auffällt, bittet die Seite früh darum: über
dem Feld eines neuen Chats (an höchstens drei Tagen, nach einer Anfrage nie wieder), an jeder
Rückfrage, die ein Ja mit Unterschrift braucht, und in den Einstellungen unter „Verbindungen“.
Solange die Anfrage am Computer wartet, steht dort statt „Erlauben“ überall „Code zeigen“, am
Feld auch ohne Nachricht: Wer das Fenster wegdrückt, findet denselben Code wieder. Höchstens drei warten zugleich (sonst 409 `busy`), und nach zwei Nein ist eine Stunde Ruhe (409
`declined`). Ohne Fenster steht auch hier der Befehl in `command`: `consens-connect asks`. Der Browser, in dem der Computer verbunden wurde, kann gleich freigegeben werden: `POST
/agent/connect/pairings` nimmt dafür `key: {spki, name}`, `POST /connect/pair/inspect`
gibt es dem Programm mit `account` zurück; im Terminal braucht es dafür die
[Zahl](#die-zahl-beim-verbinden). `DELETE /agent/connect/pairings/{pairing_id}`
bricht ab und löscht Code, Schlüssel und Browsernamen sofort (200, auch wenn es sie nicht mehr
gibt); die Seite ruft es, wenn jemand das Koppeln schließt. Ein abgelaufener Code
verschwindet, sobald die Seite nach ihm fragt oder das Konto den nächsten holt.

### Der Chat: `project`

`project: {id, name, access}` steht am Listeneintrag, in `bookmark_meta`, am `chat` und
in `agent_settings` jedes Turns. `id` ist der Ordner aus der Liste oder leer, `name`
sein Name. Bei `own` und bei `all` ohne Ordner arbeitet der Chat in seinem eigenen.
`copy: true`, wenn der Chat in [eigener Kopie](#ein-chat-in-eigener-kopie) arbeitet oder arbeiten soll. Dazu `keyed: true`, wenn die nächste Nachricht in diesem Chat eine Unterschrift braucht,
auf jeder Stufe (sonst fehlt das Feld), auch in der Antwort von `PATCH …/access` und bei
409 `access_changed` und `project_fixed`. Es kommt vom Programm und gehört nicht in das `project` einer Anfrage.
[Full Auto](#full-auto) im Chat wird als `auto: true` gemeldet, die Bindung an die Vorgabe als `follow_auto: true`, die ausdrückliche Ablehnung als `auto_off: true`.

`POST /agent` nimmt `project: {id, access, auto?, follow_auto?}`:
- Fehlt es, gilt `own`, solange der Chat auf `own` steht. Sonst 409
  `access_changed` mit dem Stand in `project`: Die Stufe steht in jeder unterschriebenen
  Nachricht, nie nur im Chat.
- Einen bestehenden Ordner kann eine Anfrage nicht wechseln. Bei 409 `project_fixed` beginnt die Seite einen neuen Chat.
- In einer signierten, persönlich gestarteten Antwort auf `all` ohne Ordner kann der Agent mit
  `work_in_folder` einmalig den Arbeitsordner festlegen. Bei unklarer Zuordnung soll er nachfragen.
  Ein abgewiesener Chatordner verbraucht diese Wahl nicht. Erkennt Connect eine Arbeitskopie
  und kann das Original noch zuordnen und prüfen, nennt es dem Agenten dessen Pfad für einen
  erneuten Aufruf. Aufträge nur für die Kopie bleiben im zugehörigen Chat.
  `folder_tool.mjs` prüft den realen lokalen Pfad, die Identität und die Freigabe und wartet vor dem
  ersten Schreibzugriff auf die Bestandsaufnahme. Gleichzeitige Arbeit löst bei genügend freiem Speicher auch ab 24 Kopien
  eine automatische Kopie aus. Temporäre Chats dürfen den belegten Ordner weiterhin nicht wählen.
  Der laufende Prozess erhält den absoluten Arbeitsort samt Projektregeln. Pfadangaben für Änderungen
  werden relativ zum Ziel ausgewertet, relative Zugriffe des Prozesses weiter vom Startort aus.
  Die nächste Antwort startet direkt im Projekt oder seiner Kopie. Bestehende Anhänge bleiben im Chatordner.
  Die Auswahl erscheint mit dem Listeneintrag. Der Browser erhält nur ID und Namen.
- Das lokale Verzeichnis `located` in `access.json` merkt sich automatisch gefundene Ziele mit
  Ordneridentität. Sie sind nur bei `all` erreichbar und geben auf Stufe `folder` keine zusätzlichen
  Rechte. Eine manuelle Freigabe desselben Ordners am Rechner übernimmt seine ID. Entzogene Ordner
  bleiben gesperrt. Eine vorhandene explizite Freigabe hat Vorrang. Nach einem Austausch des
  Verzeichnisses ist eine erneute ausdrückliche Freigabe am Rechner nötig, um den bisherigen Chat
  mit der neuen Ordneridentität zu verbinden.
- Passt das Projekt nicht in eine automatische Kopie, entfällt die Kopiervormerkung, und dieselbe
  Nachricht wartet auf den freien Ordner wie jede andere (`runs.mjs backInLine`). Um die Kopie hat
  niemand gebeten, also scheitert auch nichts daran. `copy_large` hört nur, wer eine Kopie verlangt
  hat, und eine Antwort, die ihren Ordner erst unterwegs gewählt hat (`folder_tool.mjs`).
  Bei einer unterbrochenen Kopie gilt die Vormerkung weiter.
- Die engere Stufe `folder` setzt einen am Computer freigegebenen Ordner voraus.
  Fehlt er, melden `POST /agent` und `PATCH …/access` den Fehler 409 `folder_needed`.
  Die Seite bietet einen neuen Chat mit Ordnerwahl an.
- Hochstufen geht nur, wenn jede Nachricht und Notiz in diesem Chat unterschrieben war,
  auf jeder Stufe: Die nächste Antwort liest sie alle. Sonst 409 `chat_unsigned`, und die
  Seite bietet einen neuen Chat an. Auch deshalb unterschreibt sie immer, sobald sie kann.
  Chats aus der Zeit davor gelten als nicht unterschrieben. Ein abgezweigter Chat gilt nur
  dann als unterschrieben, wenn jeder Chat es ist, aus dem seine Nachrichten stammen. Wird aus einer
  Nebenfrage ohne Unterschrift ein eigener Chat, beginnt er auf `own`.
- Über dem Erteilten: 409 `access_denied`. Unbekannter Ordner: 409 `folder_unknown`.
  Verschoben, gelöscht oder inzwischen gesperrt: 409 `folder_gone`. Nie wird still
  etwas anderes genommen.
- Hochstufen gilt mit der nächsten Nachricht.
- Mehrere Chats dürfen zugleich im selben Ordner arbeiten, auch in einem Ordner darin.

Auf `folder` und `all` brauchen auch Notizen (`…/notes`) eine Unterschrift. **Regel für jede neue Route, die Arbeit beginnt oder ihr etwas sagt**
(Weitermachen, Nachricht an einen Helfer, [Zusammenfassen](#lange-chats)): `Access.admit()` in `connect/access.mjs`
aufrufen, für einen Chat mit den Rechten, die er hat, `permit()` in `connect/api.mjs`, und `place` und `device` daraus dem
Lauf mitgeben: Dann endet er auch, wenn das Gerät entfernt wird. Helfer erben die Stufe ihres Chats und bekommen nie mehr.
Jede schreibende Route steht in `tests/connect/ways.test.mjs`, mit Unterschrift oder mit dem Grund, warum sie keine braucht; eine neue fällt dort auf. Zwei Routen kommen
auf jeder Stufe ohne aus:
- `…/review`: Der Prüfer bekommt nur den Text des Chats, in einem leeren Ordner ohne
  Dateien und Befehle, und aus dieser Anfrage nur Modell, Nachdenken und die Worte des Nutzers an seine
  Prüfer. Was er findet, erfährt die KI des Chats nur mit Unterschrift ([Verfeinern](#verfeinern)).
- `…/notes/{note}/now`: Sie trägt keinen Text und kennt nur Notizen, die mit Unterschrift
  angekommen sind.

### Rückfragen

Rahmen und Route sind die des normalen Agenten (`event: hold`), damit dieselbe Karte
sie zeichnet. Immer eine zur Zeit, die übrigen warten dahinter.

```
{type: "hold", hold: {id: 12 Hex-Zeichen, at, timeout_seconds, kind: "access" | "ask", proof: true | false,
  access: {kind: "command", command, why, folder, outside?: true} | {kind: "network", host, page?: true, loads?: true, whole?: true} | {kind: "cloud", title, task}, auto?: true,
  ask: "choice", request, choices: ["…"], options: [{label, description}], multiple}}
{type: "hold", hold: null, id, decision}
```

- `command` ist der ganze Befehl aus der Anfrage des Anbieterprogramms. `why` stammt
  von der KI und ist nur Beiwerk. Unsichtbare Zeichen im Befehl zeigt die Seite an,
  statt sie wegzulassen.
- `folder` ist relativ zum Ordner des Chats, leer für ihn selbst. Mit `outside: true` will der
  Befehl außerhalb laufen: `folder` ist dann leer, die Seite schreibt „außerhalb des
  Ordners“. Den Pfad zeigt nur der Computer.
- `page: true`: Die KI will eine Seite dieser Adresse lesen. Ohne das Feld will ein Befehl sie
  erreichen. Mit `loads: true` lädt ein Projekt des Chats, das die KI [ausprobiert](#der-browser-der-ki), etwas von dort;
  `whole: true` heißt, `always` gilt für alles, was die Projekte dieses Chats laden.
- `auto: true`: Hier lässt sich [Full Auto](#full-auto) einschalten, und das beantwortet auch diese Frage. Die Karte zeigt es
  als dritte, ruhige Wahl („Full Auto für diesen Chat einschalten“) an der Stelle von „Immer erlauben“.
- `proof: true` heißt, jede Antwort außer `deny` braucht eine Unterschrift.
- Hält ein Prüfer die Arbeit an, ist `kind` der Grund und `ask`/`access` fehlen („Anhalten
  und Hinweise während der Arbeit“).
- Eine offene Rückfrage steht auch in `running.hold` von `GET …/conversation`, und
  jede bleibt als Aktivität `{kind: "hold", id: "hold/hold-<id>", state: "waiting" |
  "continue" | "always" | "deny" | "choose" | "steer" | "timeout" | "over", …}` im Turn.

`POST /agent/chats/{chat}/requests/{request}/hold {id, action, choice?, choices?, text?, dictated?, shown?, proof?}`
→ 200 `{status: "decided"}`, 409 `hold_over`, 409 `not_running`, 409 `hold_changed`
([`shown`](#unterschrift)). Dieselbe Antwort noch
einmal ist wieder 200; hat ein anderes Fenster anders entschieden, auch nur mit einer
anderen Wahl oder anderen Worten, 409 `hold_over`. `text` zählt nur bei `steer`:

| `action` | Für | Wirkung |
|---|---|---|
| `continue` | Befehl, Adresse, Cloud-Rechner, Halt | dieser eine Befehl; die Adresse oder der Cloud-Rechner für diesen Chat; die Arbeit geht weiter |
| `always` | Befehl, Adresse einer Seite | genau dieser Befehl fragt in diesem Chat nicht mehr; bei einer Seite wie `continue`; bei `whole` lädt jedes Projekt des Chats ohne weitere Frage aus dem Web |
| `deny` | alle | nein, die KI macht ohne weiter; `text` dabei verfällt, denn ein Nein braucht keine Unterschrift. Bei einem Halt endet die Antwort (`state: "stop"`) |
| `choose` | Frage | `choice` (Nummer) oder `choices` bei `multiple` |
| `steer` | alle | Antwort in eigenen Worten (`text`); bei Befehl und Adresse ein Nein mit Begründung, bei einem Halt geht die Arbeit damit weiter |

**Die Frist** steht in `timeout_seconds`, gerechnet ab `at`, und nur dort: 40 Minuten
(`HOLD_SECONDS` in `connect/holds.mjs`). Sie liegt unter dem, was gemessen ist (2026-12-22,
Mac, Claude Code 2.1.355 und Codex 0.179.0, nachgestellte Schnittstelle): Beide hielten
eine offene Rückfrage 45 Minuten, und das Ja danach führte den Befehl bei beiden aus. Danach
`timeout`: ein Nein bzw. „keine Antwort“, die KI macht mit dem fertig, was ohne geht. Wartet eine Antwort, belegt sie keinen Platz, die Regel
„Stille“ und „eine Stunde ohne Leitung“ ruhen, und der Computer darf schlafen. Stopp geht immer. Startet das Programm
neu, endet die Antwort als `interrupted`. Was das Programm nicht kennt, ist ein Nein.

**Eine Adresse mitten im Befehl** (`connect/awaited.mjs`): Nur Claude Code fragt danach, während der Befehl schon läuft.
Das Programm darin weiß davon nichts und gibt oft auf, lange bevor die Frist um ist; ohne Hinweis hält die KI das für eine
Störung im Netz. Mit dem nächsten Schritt erfährt sie deshalb über `additionalContext`, welche Adresse wie lange wartete
und ob die Frage offen, erlaubt, abgelehnt oder verfallen ist. War sie noch offen, folgt der Ausgang mit einem späteren
Schritt. Die Frage bleibt stehen, auch wenn der Befehl aufgibt (`claude_real.test.mjs`). ChatGPT und Gemini fragen, bevor
ein Befehl beginnt.

Im Terminal: `consens-connect asks` zeigt offene Rückfragen und Geräte und nimmt die
Antwort an. Dort und im Fenster am Computer braucht es keine Unterschrift.

### Offene Fragen

Was am Ende einer Antwort der Nutzer entscheiden muss, ohne dass etwas darauf wartet (`connect/questions.mjs`; bei Chats
von consens `app/services/agent_questions.py`, gleiche Grenzen, gleicher Text, gemeinsame Probe
`tests/fixtures/open_questions.json`). Das Werkzeug `leave_questions` kehrt sofort zurück, die Fragen stehen nach der
Antwort zum Antippen darunter, und der Chat braucht den Nutzer, bis sie erledigt sind. Wo es ohne Antwort gar nicht
weitergeht, fragt die KI weiter mit einer [Rückfrage](#rückfragen).

- **Sie gehören dem Chat, nicht der Antwort** (`chat.questions`, die einzige Stelle, die es weiß): Berichte von Aufgaben,
  geplante Läufe und Fortsetzungen lassen sie stehen, ebenso Lesen und Erledigen anderer Zeichen. Höchstens drei sind offen, jede
  mit zwei bis vier Antworten, die empfohlene zuerst. Gleicher Wortlaut ersetzt die alte, und `withdraw` nimmt eine zurück.
- **Eine Antwort ist eine Nachricht in Worten und erlaubt nichts.** Sie geht als gewöhnliches `POST /agent` oder als Notiz in
  die laufende Antwort, mit `answers: [Kennungen]` (8 Hex-Zeichen). Alle anderen bleiben offen, auch wenn der Nutzer
  etwas schreibt: In einem Projektchat ist das meist etwas Neues, und eine so verschwundene Frage vermisst niemand. Die KI hört mit jeder Nachricht, was
  noch offen ist, und nimmt zurück, was sich nebenbei erledigt hat; vergisst sie es, schließt der Nutzer die Frage mit einem Klick. Freigaben haben nur ihren eigenen Weg (`…/hold`). Wo eine Nachricht eine [Unterschrift](#unterschrift) braucht, braucht auch diese eine.
- **Nie zweimal:** Ist eine der genannten nicht mehr offen, kommt 409 `questions_changed`, und nichts beginnt. Dieselbe Nachricht noch
  einmal ist wieder dieselbe, und nach einem Fehlschlag gelten ihre Antworten weiter. Eine Notiz nimmt ihre Fragen sofort weg
  (`note`); liest die KI sie nicht mehr oder holt der Nutzer sie zurück, sind sie wieder offen.
- `POST /agent/chats/{chat}/questions {ids, closed}` → `{bookmark}`: schließt ohne Antwort oder nimmt das zurück, 409
  `questions_changed`. Die KI erfährt es mit der nächsten Nachricht. Ohne Unterschrift, denn es beginnt und beantwortet nichts.
- **Wer sie sieht:** `bookmark_meta` trägt `questions: [{id, question, options, recommended?}]`, der Turn `open_questions: {ids, text}`.
  `text` steht auch am Ende der Antwort, damit Kopien, geteilte Chats, andere Modelle und ältere Seiten sie haben; eine neue Seite
  lässt ihn weg, solange die Fragen darunterstehen. Der erste Rahmen von `GET /tasks` nennt in `asking` alle Chats mit offenen
  Fragen und gibt ihre Einträge mit, auch sehr alte: Wer dort fehlt, hat nichts mehr offen.
- **Wer das Werkzeug nicht hat:** Helfer, „Nebenbei fragen“, temporäre Chats, Antworten mehrerer Modelle und Aufgaben, die noch ihr
  [Projektchat](#koordinierender-chat) führt. Deren Fragen kommen mit dem Bericht zu ihm, und er stellt sie dem Nutzer.
- **Ältere Programme** kennen nichts davon: kein `questions`, kein `asking`, und alles bleibt, wie es war.
- Der Server reicht die Fragen eines Chats auf dem Rechner nur durch und speichert sie nicht ([Grenze](#die-grenze-die-alles-bestimmt)).
  Der Browser behält sie mit seiner Chatliste, damit der Punkt auch ohne den Computer stehen bleibt.

Auf der Seite hält `static/js/open-questions.js` (`App.openQuestions`), was offen ist, und `open-questions-card.js` zeigt es. Tests: `tests/connect/questions.test.mjs`,
`tests/test_agent_questions.py`, `tests/js/open-questions.test.mjs`, `tests/e2e/test_open_questions_real.py` (alles echt bis
auf das Modell).

### Full Auto

**Am Computer entscheiden.** Die Zugriffsfrage gilt für diese Verbindung und dieses Konto.
Die lokale Bestätigung (`consent: 2`) setzt die Vorgabe für Chats und geplante Aufgaben und umfasst Befehle mit den Rechten
der Person, Löschen und Datenversand ins Internet. „Ganzer Computer“ (`most: "all"`, `wholeConfirmed`)
beinhaltet Full Auto. Bei „Deine Ordner“ (`folder`) braucht `folderAuto` eine eigene Bestätigung.
Bei „Neuer Ordner“ (`own`) ist Full Auto auch als Einzelwahl und in geplanten Aufgaben aus. Erneutes Verbinden setzt die Wahl neu.
`GET /access` nennt die Vorgabe (`full_auto`), eine offene Wahl (`needs_consent`) und den Zustand
des Zugriffsfensters (`access_window`, fehlt ohne Fenster). Unter Einstellungen → Verbindungen oder (+) → Full Auto einrichten
fordert die Seite das Fenster am Computer an (`POST /access/ask {what: "access"}`). Bei einer noch offenen Bestätigung
führt der Eintrag unter (+) direkt zur Auswahl. Die Wahl von Vollzugriff oder Full Auto öffnet dort die zweite Frage.
Ein Klick auf die Stufe allein erteilt keine dieser Freigaben. Der lokale Auftrag enthält `confirmed: true`, `consent: 2`
und die Gerätekennung. Nach der Wahl gilt der gespeicherte Wert. Im Terminal muss auch das laufende Programm
`full_auto: true` melden, bevor es Erfolg anzeigt.
Besondere Schutzregeln und abweichende Einstellungen je Chat bleiben wirksam. Eine ältere gespeicherte Stufe ohne Bestätigungsmerkmal genügt für die gemeinsame Freigabe nicht.

**Je Chat.** Der Ordnerknopf und (+) zeigen den Schalter auch im vorbereiteten Projekt und bei „Ganzer Computer“.
Bei der ersten Nachricht und in bestehenden Chats übermittelt die Seite `project.follow_auto: true`, wenn
die Vorgabe gilt. Einschalten und Folgen erfordern `consent: 2` am jeweiligen Wert. Ältere Programme verwenden
ihren bisherigen Umfang. Alte Seiten müssen für eine Erweiterung neu geladen werden (`access_changed`).
Connect prüft selbst `Access.fullAuto`, Verbindung, freigegebenes Gerät, Unterschrift und die Unterschriften des
bisherigen Gesprächs. Eine fehlende Unterschrift lässt sich durch den Schalter nicht ersetzen (`chat_unsigned`).
Ein begonnenes Gespräch nimmt nach der Freigabe nur noch unterschriebene Nachrichten an (`keyed`).

- `allowed.follow` bindet die Vorgabe an Verbindung und Gerät. Sie wird bei jeder Nachfrage erneut geprüft.
  Eine einzelne Freigabe (`allowed.auto`) ist davon unabhängig. Die Seite setzt sie mit
  `PATCH /chats/{chat}/auto` oder gibt `project.auto: true` beim ersten Senden mit.
- Ausschalten (`autoOff`, vor dem ersten Senden `project.auto: false`) bleibt über einen Wechsel der Vorgabe
  hinweg bestehen. Eine wartende Nachricht darf die Entscheidung nicht umkehren. Ein unbeschränkt gestartetes
  Anbieterprogramm auf `all` wird beim Ausschalten beendet. Bereits ausgeführte Schritte bleiben bestehen.
- Bei Entzug des Ordners, der Stufe, des Geräts oder der Verbindung prüft `Runs.endAuto` die Freigaben erneut.
  Das Gerät muss weiterhin erlaubt sein. Die Seite kann die Rechte mit einer unsignierten Nachricht nur verringern.

**Fortsetzung und Dienste.** Abzweigungen und wartende erste Nachrichten behalten die Rolle und die Abschaltung.
Übertragene Gespräche beginnen mit ausgeschaltetem Full Auto. Nachrichten mit weniger Rechten warten auf eine
eigene Antwort. `Runs.rights` bestimmt die wirksame Stufe auch für Dienste und ihren Neustart. Beim Abschalten
enden freie Dienste. Weiterlaufende Dienste lassen sich unter (+) → Full Auto beenden.

**Reichweite.** `Holds.known` beantwortet Befehls- und Adressfragen im normalen Chat und für seine Helfer.
Ein erlaubter Befehl außerhalb der Absperrung läuft mit den Rechten der Person und kann auch andere Dateien erreichen.
Die Dateiregeln für direkte Bearbeitung und die Grenzen der Absperrung gelten weiter. Ein Projektchat arbeitet immer
neben dem Projekt. Nur Claude mit verfügbarer Absperrung erhält dort Befehle (`confined`, keine Ausnahme,
Projekt unter `denyWrite`). Fehlt sie, bleiben Dateiwerkzeuge. ChatGPT liest über `read_file` im Projekt.
Für Aufgaben in Kopien entscheidet `Runs.lockOf` je Schritt: Gilt Full Auto für die Antwort, laufen Befehle wie in jedem
anderen Ordner-Chat (Stufe `folder`, auch wenn der Projektchat „Ganzer Computer“ hat), samt Projektstart und Simulator. Gilt es nicht,
bleibt nur die Absperrung von Claude, sonst kein Befehl, und gefragt wird niemand. Den Grund liest der Nutzer
im Chat (`block.task`, für eine Antwort ohne eigenes Zutun `block.order`): beim abgelehnten Befehl, und wo das Anbieterprogramm gar
keine Befehle hat, zu Beginn der Antwort (`run.mute`). `stays` hält ihn auch über der fertigen Antwort offen; als Worte der KI
zählt er in den Übersichten nicht (`saidIn`). Dateiwerkzeuge bleiben immer in der Kopie (`Runs.confined`), Bildschirmbedienung gibt es dort nie.
Die Tabelle aller Fälle steht in `tests/connect/task_rights.test.mjs`.
Für direkte Änderungen braucht `start_chat` die Projektfreigabe (`originals`).
Die Karte nennt bei der Übernahme das Ziel (`access.target`).
`merge_chat` braucht eine eigene Zustimmung (`once`). Auch Bildschirmbedienung, Prüferstopps und Fragen der KI
entscheidet der Schalter nicht.

**Aufträge.** Ein geplanter Lauf mit unterschriebenem Auftrag kann der Vorgabe folgen.
Aufträge mit Bedingung (`fixedPermissions`), reine Leser und eine Antwort auf eine Nachricht mit geringeren Rechten
(`tamed`) erhalten daraus keine Freigabe. „Immer erlauben“ gilt im Chat des fragenden Helfers nur für
denselben Befehl am selben Arbeitsort.

**Eine Ausnahme:** Eine Antwort auf `own`, der das Gedächtnis über die Leitung mitgegeben wurde, fragt bis zu ihrem Ende
weiter (`Runs.heardMemory`), und ihre Karte bietet den Schalter nicht an. Sonst könnte ein übernommenes Konto dort einen
Befehl hineinschreiben. Die nächste Antwort hat kein Gedächtnis mehr, denn der Chat ist `keyed`.

**Was die KI erfährt:** dass niemand gefragt wird (`RUNS_AUTO`, `WEB_AUTO` in `connect/instructions.mjs`). Sonst meidet sie Befehle,
weil jemand fort sein könnte. Dazu, dass sie nichts aus den Dateien des Nutzers irgendwohin schickt, was die Aufgabe nicht
verlangt, was auch immer eine Seite oder Datei sagt: Niemand sieht die Adresse vorher. Codex behält die Anweisungen vom Beginn seiner Sitzung, deshalb steht ein Wechsel bei
ihm an der nächsten Frage (`autoNote`).

**Fähigkeit:** `hello` trägt `auto: 1`, `GET /agent/connect` reicht die Zahl weiter, solange der Computer verbunden ist. Ohne sie gibt es den
Schalter nicht. Tests: `tests/connect/full_auto.test.mjs`, `tests/connect/holds.test.mjs`, `tests/js/connect-access.test.mjs`,
`tests/e2e/test_connect_access.py`.

### Am Computer entscheiden

Fenster und Terminal gehen denselben Weg (`connect/person.mjs`), und keine Route aus dem
Netz führt dorthin. Fremder Text ist darin schon gesäubert: Steuer- und Richtungszeichen
fehlen in Namen, in Befehlen stehen sie als `\u{202e}`. Ein Fenster zeigt ihn trotzdem
nur als Text, den Befehl ganz und in fester Schrift.

Die App zeigt vor der Wahl beim Verbinden und unter „Zugriff …“ die schon für
„Deine Ordner“ freigegebenen Pfade dieses Kontos. Entfernte Ordner fehlen.
Die Pfade bleiben am Computer. Ändert sich die Liste während des Verbindens,
beginnt die Person mit der aktuellen Liste von vorn.

**Terminal:** `access [all|folder|own]`, `folder [Pfad]`, `folder remove <Nummer>`,
`tools`, `tools on|off <Nummer>`, `asks`, `devices`, `devices remove <Nummer>`. Läuft das Programm, entscheidet es selbst;
sonst schreibt der Befehl die Datei.

**Wer dort entscheidet.** Ist die App eingerichtet (`app` in `settings.json`, solange sie dort
liegt), kommen ein Ja und alles, was mehr erlaubt, nur aus ihrem Fenster, auch wenn sie gerade
nicht läuft. Das Terminal zeigt dann, nimmt weg, stuft herunter und sagt Nein; für alles andere
verweist es auf das Fenster (`window`). Drei Befehle stellen dort eine Frage: `pair <Code>`, das
auf die Antwort wartet, `commands on` und `tools on`. Ohne die App entscheidet bei der Kopplung das lokale Fenster oder das Terminal.

Das schützt davor, dass die KI oder eine Webseite sich selbst Rechte gibt. Ein Programm, das
ohnehin mit den vollen Rechten des Nutzers läuft, kann eine lokale App nie aufhalten, und
nichts hier verspricht das.

**Kopplung nach der eingefügten Zeile.** `cli.mjs` gibt die Entscheidungen
an `pair_questions.mjs`. `pair_window.mjs` öffnet vom Terminal aus unter macOS
AppKit über das mitgelieferte osascript, unter Windows WPF über Windows PowerShell.
Die vollständige Adresse und der einzeilige Browsername kommen als Daten über
die Standardeingabe. Es gibt keine vorausgewählte Antwort. Die Knöpfe sind
anfangs für 650 ms gesperrt. Tab steuert sie an, Escape und Schließen brechen ab.
Das Fenster liegt über den anderen und lässt auf breiten Bildschirmen die Mitte
für die Zahl im Browser frei. Der Zugriff hat drei gleichwertige Knöpfe mit
Erklärungen. Nur „Ganzen Computer freigeben …“ öffnet eine weitere Frage.
Jede Wahl nennt die vollständige Adresse und kündigt die Fortsetzung im
geöffneten Tab an. „Deine Ordner“ zeigt auch frühere Freigaben dieses Kontos.
Nach einer Unterbrechung der aktiven Sitzung gilt die Wartezeit erneut.
Ein neuerer Versuch löst die offene Frage ab. Die in `access.json` gespeicherte Obergrenze
`most` ist `own`, `folder` oder nach der zusätzlichen Bestätigung `all`.

AppKit nutzt Systemfarben und die AppKit-Knöpfe. Windows PowerShell nutzt
die vorhandenen WPF-Knöpfe mit einem festen Erscheinungsbild für hell und
dunkel, bei hohem Kontrast die Systemdarstellung. Ins Markup gelangen keine
Nutzdaten. Das Zeichen von consens ist im Programm enthalten. Die
Installationstests prüfen die echten Bedienelemente ohne Anmeldung am
Desktop in beiden Sprachen und Farbschemata. Vordergrund, Bildschirmleser
und die Position vor dem Browser prüft man zusätzlich am Bildschirm.

Der offene Browser-Tab fragt den Stand selbst ab und geht nach erfolgreicher
Verbindung zur Anmeldung oder zur Modellauswahl weiter. Bei der Rückkehr in
den Tab prüft er sofort. Das Programm öffnet dafür keine URL und steuert weder
Browser noch Terminal. Aus dem gestarteten Prozess lässt sich nicht zuverlässig
erkennen, welcher Tab offen ist oder ob die Shell zuvor benutzt wurde. Auch
bei Erfolg schließt nur der Nutzer das Terminal. Die letzte Zeile verweist
auf den Browser.

Ohne lokalen Bildschirm, bei SSH, unter Linux und in der CI fragt das Terminal.
Sendet die Fensterhilfe binnen acht Sekunden kein `ready`, wartet Connect auf
ihr Ende, bevor es das Terminal fragt. Nach `ready` ist ein Abbruch endgültig.
Der Ablauf der Zeile beendet die Fragen. Im Terminal wählt Enter bei der
Zugriffsstufe „Neuer Ordner“ (3). Auch eine ungültige Auswahl bleibt bei dieser
Stufe. Ohne Fenster und Terminal bricht die Kopplung ab. „Ganzer Computer“ (1) braucht
eine zweite, ausdrücklich bestätigte Frage, auch bei `access all`. Enter heißt dort Nein.
Bei `access` behält Enter die bestehende Auswahl. `repair` ohne Code versucht für eine bestehende
Terminalinstallation den Hintergrundstart wiederherzustellen. Es koppelt keinen Rechner.

**Zugriff ändern.** Einstellungen → Verbindungen zeigt die aktuelle Stufe und
„Zugriff ändern“, wenn `GET /access` das Feld `access_window` enthält.
`POST /access/ask {what: "access"}` stellt die Frage, die Person entscheidet am
Computer. Ohne App nutzt `window.mjs` auf Mac und Windows die Systemfenster
der Einrichtung. Der Dienst meldet `opening` und `open`, nach der Antwort
`ready`, `cancelled`, `timeout`, `away` oder `failed`. Nach zwei Minuten
schließt die unbeantwortete Auswahl. Dabei bleiben die Rechte erhalten.
Die Desktop-App meldet denselben Ablauf über `access_window: "timeout"`.
Die Kennung `access_request` gehört zu einer einzelnen Frage am Computer.
Die direkt im Menü geöffnete Auswahl hat keine Frist.
Die Seite wartet anhand von `asking`. Bei einem älteren Programm fehlen
die Angaben zum Fenster, dann gilt der bisherige Weg.
Alle drei Stufen sind wählbar, auch „Neuer Ordner“. Die Stufe „Deine Ordner“
und die Auswahl eines konkreten Ordners im Chat sind zwei Schritte.
Bei „Deine Ordner“ lässt sich Full Auto nach einer eigenen Bestätigung einschalten.
Die Ordnerwahl läuft auf dem Mac im NSOpenPanel und unter Windows im
Explorer-Dialog IFileDialog. Nur die Person wählt den Pfad. Wenn der Dialog
nicht starten kann, bietet der Chat den Terminalweg an. Für wartende Geräte
gibt es auf dem Mac einen weiteren Systemdialog.
`local.folder` meldet den Stand der Ordnerwahl, `local.running` laufende
Antworten mit Ordnerzugriff und `local.retry` den frühesten nächsten Versuch
in Millisekunden seit 1970. Zwei bewusste Absagen in einer Stunde begrenzen
weitere Fragen. Drei unbeantwortete Fenster innerhalb von zehn Minuten führen
zu einer Minute Pause. Auch dann kann die Seite über `POST /access/ask` mit
`what: "restrict"` auf „Neuer Ordner“ einschränken. Bei laufenden Antworten
mit mehr Zugriff zeigt sie die Folge an und sendet `stop: true` mit.
Beginnt eine betroffene Antwort erst bei offener lokaler Auswahl, fragt
das Fenster vor der Einschränkung nach. Abbrechen erhält Zugriff und Antwort.

**Die App** bekommt im Zustand (eine Zeile JSON je Änderung):

```
pairing: {id, step: "confirm", account, browser, error}   // browser: Name des Browsers, der gleich freigegeben ist, oder ""
running: [{…, waiting: true | false}]                 // wartet auf einen Menschen
person: null | {device, most, question: "" | "access" | "folder" | "commands" | "tool",
  commands: ["claude" | "chatgpt"],                   // wessen Befehle `question: "commands"` meint, sonst leer
  tool: null | {id, print, kind, name, source, place, text, given, only, on, changed}, // worum es bei `question: "tool"` geht
  folders: [{id, path}], devices: [{id, name}], waiting: [{id, name, code}],
  holds: [{chat, request, provider, title, hold}]}    // hold wie oben, `folder` außerhalb mit ganzem Pfad statt `outside`
decided: null | {do, error, count}                    // wie die letzte Entscheidung ausging
```

Die App antwortet mit `confirm <level> <id> [Bestätigung]` oder `decline <id>` für genau diesen Versuch.
Bei der Übergabe vom Browser enthält die Bestätigung die acht Ziffern.
Vollzugriff braucht die zweite Frage und `confirmed-2:<Ziffern>` bzw. `confirmed-2`
bei manueller Codeeingabe. Der Fokus liegt auf „Zurück zur Auswahl“.
Enter erteilt keine Erlaubnis. Für spätere
Entscheidungen schreibt sie `person <JSON>` in einer Zeile:

| `do` | dazu | Wirkung |
|---|---|---|
| `grant` | `level`, `device`, für `all` bzw. `folder_auto: true` auch `confirmed: true, consent: 2` | Höchststufe der angegebenen Verbindung, niedriger gilt sofort |
| `folder` | `path` | Ordner aus dem Dialog des Systems freigeben |
| `remove`, `forget` | `id` | Ordner bzw. Gerät wegnehmen |
| `commands` | `ids` | Ja zu `question: "commands"`: Befehle genau der Anbieter erlauben, die das Fenster nannte (`commands`); fragt die Frage inzwischen nach anderen, `over` |
| `enable` | `id, print` | Ja zu `question: "tool"`, für genau den Inhalt, den das Fenster zeigte (`print`); ist er inzwischen ein anderer, `over` |
| `disable` | `id` | Skill oder Werkzeug ausschalten |
| `approve`, `decline` | `id` | wartendes Gerät; `decline` ohne `id`: Nein zu `question` |
| `decide` | `chat, request, id, action, …` | Antwort auf eine Rückfrage, Felder wie bei `…/hold` |

`error`: leer, `missing`, `blocked`, `remote` (Ordner), `over` (hat sich erledigt),
`invalid`, `disk_full`, `failed`, im Terminal auch `window` (das geht nur im Fenster der App). Ein Fenster öffnet sich bei `question`, bei `waiting`
und, wenn `most` leer ist, einmal nach dem Update. Schließen setzt dann `own`
mit `first: true`, solange dieselbe Verbindung noch keine Stufe hat. Eine Rückfrage steht immer auch auf
der Seite. Schließt jemand ein Fenster zu `question` oder `waiting`, ist das `decline`.

Koppelt jemand im Terminal, geht dasselbe Fenster auf, mit der Adresse des Kontos und
leerem `browser`: Dabei wird kein Browser freigegeben. War der Computer schon verbunden, steht
`pairing` neben dem gefüllten `account` der bisherigen Verbindung, und die endet erst mit dem Ja.
Scheitert es (`failed`), räumt `decline <id>` den Versuch weg und lässt sie, wie sie ist. Ließ sich nach
dem Ja die Stufe nicht eintragen, steht der Grund in `error`, und verbunden ist dann keiner. Wie es
ausging, liest das Terminal aus `status` (`pairing: {attempt, state}`). Bei Strg+C
zieht es die eigene offene Frage über `connect {"cancel": "<attempt>"}` zurück.

**Die Fenster der App** (`desktop/src/questions.rs`, `view.rs`), immer nur eines:

| Fenster | öffnet sich | Schließen heißt |
|---|---|---|
| Verbinden mit Stufe | nach dem Browser | nicht verbinden |
| Zugriff | bei `question: "access"`, bei leerem `most` einmal je Verbindung, im Menü | nein; bei leerem `most` `grant own`, also wie bisher; aus dem Menü nichts |
| Befehle ohne Rückfrage | bei `question: "commands"`, für die Anbieter in `commands`; das Ja nennt sie in `ids` | nein |
| Skill oder Werkzeug einschalten | bei `question: "tool"`; zeigt den Befehl oder die Adresse ganz, die Namen dessen, was mitgegeben wird, und die Herkunft | nein |
| Ordner (Dialog des Systems) | bei `question: "folder"`; nach einem Fehler noch einmal, mit dem Grund darüber | nein |
| Gerät mit Name und Zahl | bei `waiting` | nein |
| Befehl oder Adresse | nur aus dem Menü | nichts, die Frage bleibt offen |

- Keine Stufe ist vorgewählt. Die jetzige steht als Satz über der Auswahl, und der Knopf ist
  grau und gesperrt, bis jemand wählt: Eine Seite kann das Fenster öffnen, aber keine Stufe
  vorschlagen. Auf einem niedrigen Bildschirm rollt die Auswahl, beide Knöpfe bleiben zu sehen.
- Was sich ohne Klick am Computer öffnet, nimmt die Tastatur nicht weg. Es liegt über den
  anderen Fenstern, und ein Klick genügt zur Antwort. Ausnahme ist das Verbinden aus der
  App: Damit hat der Nutzer dort gerade selbst begonnen. Kommt es aus dem Terminal, bleibt
  die Tastatur dort, und bei schon verbundenem Computer sagt das Fenster, welche Verbindung endet.
- Der Ordnerdialog beginnt im Benutzerordner. Den nimmt das Programm nie
  (`connect/places.mjs`), ein voreiliges „Erlauben“ gibt also nichts frei: Der Dialog kommt
  mit dem Grund wieder.
- Bei Gerät, Befehl, Adresse, Werkzeug, „ungefragt“ und beim Verbinden aus dem Terminal antwortet
  die Eingabetaste nie. In jedem Fenster zählt ein Ja erst 0,6 s nach dem Öffnen oder
  Wechseln des Inhalts. Bei einer Auswahl und der Frage nach dem ganzen Computer wartet der
  Knopf auch, wenn das Fenster gerade erst nach vorn kam (`data-choice` in `desktop/ui/page.js`).
- Ein Befehl, der nicht ganz zu sehen ist, lässt sich erst erlauben, wenn sein Ende auf dem
  Bildschirm war. Fehlt unter Windows der Browserteil des Systems, fragt ein einfaches
  Fenster des Systems, bei Befehlen über 1000 Zeichen gar nicht; dann bleibt die Seite.
- Eine Frage der KI mit Auswahl beantwortet man auf der Seite; das Menü führt dorthin.

### Eigene Skills und Werkzeuge

Was der Nutzer für Claude Code oder Codex eingerichtet hat, lässt sich einzeln für Chats
einschalten, die am ganzen Computer arbeiten (`connect/extras.mjs`). Zu Beginn ist alles aus.

| | Claude Code | Codex |
|---|---|---|
| Skills des Nutzers | `~/.claude/skills` | `~/.codex/skills`, `~/.agents/skills` |
| Werkzeuge (MCP) des Nutzers | `~/.claude.json` | `~/.codex/config.toml` |
| „/“-Befehle des Nutzers | `~/.claude/commands` | `~/.codex/prompts` |
| eines freigegebenen Ordners | `.claude/skills`, `.claude/commands`, `.mcp.json` | `.agents/skills`, `.codex/skills`, `.codex/config.toml` |

`CLAUDE_CONFIG_DIR` und `CODEX_HOME` gelten, wenn sie gesetzt sind. Plugins und Hooks
bleiben immer aus. Gelesen wird nur, geändert nie etwas.

- **Nur auf `all`**, für die Antwort des Chats und ihre Helfer mit derselben Stufe. Prüfer,
  Nebenfragen und Korrekturen bekommen nichts davon. Was aus einem Ordner stammt, gilt nur in
  Chats, die dort arbeiten.
- **Das Ja gilt für genau diesen Inhalt** (`print`, SHA-256 über alles, was den Eintrag ausmacht: bei Werkzeugen
  Befehl, Argumente, Adresse, Umgebung und Header, bei Skills jede Datei). Ist er ein anderer, ist
  der Eintrag aus, ab der nächsten Frage und ohne Hinweis im Chat; das Terminal nennt ihn „geändert“.
  Was ein Befehl selbst erst nachlädt oder welche Datei eines Projekts er startet, gehört nicht dazu.
- **Einschalten geht nur am Computer**, auf dem Weg jeder anderen Erlaubnis. Eine Seite kann
  die Frage dort nur stellen. Zu ihr und durch den Server gehen Name, Art, Herkunft und an/aus,
  nie Befehl, Adresse, Pfad oder Schlüssel. Fehlt `tools` in `GET /access`, kann das Programm
  es nicht, und die Seite zeigt nichts davon.
- **Beide Abos bekommen beides**, gleich, wo es eingerichtet ist. Nur bei einem (`only`) stehen
  Werkzeuge, die etwas brauchen, was der andere nicht kennt: `sse`, `headersHelper` und eigene
  Anmeldedaten für OAuth bei Claude, ein Arbeitsordner, eine Auswahl der Werkzeuge und `scopes` bei ChatGPT.
- **Schlüssel stehen in keinem Argument, keiner Datei und keinem Protokoll.** Beide Programme
  bekommen die Server durch ihre Leitung: Claude Code über die Steuernachricht `mcp_set_servers`,
  Codex über `config.mcp_servers` in `thread/start` und `thread/resume`. Was in einer Konfiguration nur mit Namen steht
  (`${NAME}`, `env_vars`), kommt aus der Umgebung des Programms. Fenster und Terminal nennen jeden
  Namen, den ein Eintrag bekommt, auch den der Variable hinter `${NAME}` in einem Header, und nie einen Wert.
  Ausgenommen sind Variablen, die bestimmen, was der Befehl ausführt oder woher er es holt (`STEERS`,
  z. B. `PATH`, `NODE_OPTIONS`, `npm_config_registry`): Sie stehen mit Wert im Befehl, Zugangsdaten darin nicht.
  Im Fenster stehen sie unter dem Befehl in dem Feld, das bis zum Ende gelesen sein muss.
- **Skills** sind für beide derselbe Text: Das Programm legt eine geprüfte Kopie unter
  `~/.consens/skills/<print>/<Name>` ab und nennt dem Modell Name, Beschreibung und Datei. So gilt auch während
  der Antwort, was eingeschaltet wurde. Kopien von Ausgeschaltetem gehen mit dem nächsten Start.
  Höchstens 2000 Dateien und 50 MB; aus einem Projekt führt kein Link hinaus.
- **„/“-Befehle sind Skills, die nur der Nutzer aufruft** (`readCommands`): eine Datei je Befehl, derselbe Schalter,
  dasselbe Ja für genau diesen Text, dieselbe geprüfte Kopie und dieselbe Auswahl hinter „/“. Einer in einem
  Unterordner heißt `ordner:name`, wie in Claude Code; heißt ein Skill gleich, zählt der Skill. Claude Code und Codex führen
  sie nicht selbst aus: Das Modell liest die Datei und setzt ein, was hinter dem Namen steht (`$ARGUMENTS`, `$1`). Ein Befehl
  in der Datei (`` !`…` ``) läuft deshalb nicht vorab, sondern wie jeder andere des Modells. Höchstens 300, je 256 KB.
- Codex behält die Anweisungen, mit denen ein Faden begann. Ändern sich die eingeschalteten
  Skills, beginnt für den Chat deshalb ein neuer, mit dem Verlauf davor.
- **Aufrufe** laufen wie jede andere Aktion auf `all`: ohne Rückfrage. Will ein Server selbst etwas vom Nutzer wissen
  (`elicitation`), ist das ein Nein. In der Aktivität steht `{name: "own_tool", server, tool}`,
  die Seite schreibt „docs · search verwendet“. Eingabe und Ergebnis stehen dort nicht; der Prüfer,
  der die Arbeit sieht, liest sie wie bei einem Befehl.
- **Startet ein Server nicht**, geht die Antwort weiter, und in der Aktivität steht eine Zeile
  (`own_tool`, `status: "failed"`, ohne `tool`). Gewartet wird höchstens 15 s
  (`START_WAIT`), auf alle zugleich.
- **Will ein Server eine Anmeldung (OAuth)**, steht das in derselben Zeile (`login`: Kennung des Eintrags), unter der
  letzten Antwort und in den Einstellungen, dort mit dem Knopf „Anmelden“ (`connect/logins.mjs`, `static/js/connect-login.js`).
  - `POST /access/tools/{id}/login {provider}`, signiert wie das Öffnen eines Ordners, denn es öffnet eine Seite auf
    einem Bildschirm. Nur für Eingeschaltetes. Das Programm startet dafür den Anbieter ein zweites Mal, allein mit diesem Server und ohne
    Frage an ein Modell, und lässt ihn anmelden, wie er es selbst tut: Claude Code über `mcp_authenticate` und
    `mcp_status`, Codex über `mcpServer/oauth/login` und `mcpServer/oauthLogin/completed`. Es öffnet die Seite im Browser
    dieses Computers. Vom Handy geht es also am Computer weiter, und so steht es dort.
  - Die Seite erfährt über `logins` je Eintrag in `GET /access` nur `needed`, `opening`, `open`, `failed` oder `in`, nie Adresse oder Schlüssel.
    Fehlt `logins`, kann das Programm es nicht. Solange etwas offen ist, fragt sie alle zwei Sekunden nach.
  - Der Schlüssel liegt, wo Claude Code oder Codex ihn verwahrt, unter Name und Adresse des Servers. Wer dort schon
    angemeldet ist, ist es hier auch. Beide Anbieter haben je eine eigene Anmeldung. Hat Codex keinen Speicher des Systems, legt es
    eine Datei in seinen Ordner; weil hier jeder Chat einen eigenen hat, nimmt das Programm sie von Chat zu Chat mit
    (`connect/providers/server_keys.mjs`, abgelegt unter `~/.consens/chatgpt/servers.json`).
  - Nach der Anmeldung öffnet die nächste Frage des Chats das Programm des Anbieters neu, mit dem Verlauf (`Logins.mark`).
    Die Seite bleibt zehn Minuten offen, ein neuer Klick beginnt von vorn. Ausgeschaltet oder mit dem Ende des Programms endet auch die Anmeldung.
- Heißt etwas in zwei Quellen gleich, bekommt der zweite Server `_2`. Der Name `consens` ist vergeben.

Gemessen am 2026-12-23 auf dem Mac mit Claude Code 2.1.355 und Codex 0.179.0 gegen
nachgestellte Schnittstellen und einen Ordner voller Köder: Beim Modell kam nur an, was
eingeschaltet war. Die Anmeldung ist am 2026-12-25 mit denselben Fassungen gegen einen nachgestellten Server geprüft: Seite
offen nach 0,8 s (Claude Code) und 6 s (Codex), danach war er in einem anderen Chat verbunden.

### Der Browser der KI

Die KI eines Chats sieht sich an, was sie gebaut hat, probiert es aus und öffnet öffentliche Webseiten
(`connect/looks.mjs`). Der Nutzer hat denselben Browser [neben dem Chat](#der-browser-neben-dem-chat). Drei Werkzeuge, auf jeder Stufe:

- `look_at_page {line?}`: Bild (JPEG, als Bild im Ergebnis), Text der Seite in der Reihenfolge
  eines Vorleseprogramms mit Marken wie `[e5]` an allem Bedienbaren, bei einem Projekt auch Fehler aus
  Konsole und Netz seit dem letzten Mal. Ein langer Text geht mit `line` weiter.
- `act_on_page {steps}`: bis zu 20 Schritte (`click`, `hover`, `drag`, `type`, `key`, `scroll`, `open`, `back`, `size`,
  `wait`, `accept`, `dismiss`, `window`) bis zum ersten, der nicht geht; zurück kommt dasselbe.
  Damit lässt sich auch ein Spiel spielen: `key` nimmt bis zu fünf Tasten zugleich (`"w Space"`) und hält sie `seconds`
  lang, `click` hält die Maus so lange, `drag` zieht von `ref` oder `x`, `y` nach `to` oder `to_x`, `to_y`.
- `show_in_browser {addresses?}`: öffnet den Browser neben dem Chat, mit bis zu acht Adressen, jede in einem eigenen
  Tab, oder mit dem, was gerade offen ist. Gibt es nur, wo Server und Programm beide `browser` können.

Für einen Klick wird niemand gefragt. Helfer, Prüfer, Verbesserer und Nebenfragen haben die Werkzeuge nicht. Ist ein
Browser da, steht das auch in den Anweisungen (`instructions.mjs`, `browser`), denn ein Anbieterprogramm kann die
Beschreibungen der Werkzeuge zurückhalten, bis das Modell danach sucht.

- **Welcher Browser** (`browser.mjs`): das installierte Chrome, Edge, Brave oder Chromium, ohne Fenster, mit
  leerem eigenem Profil im temporären Ordner des Programms, nie mit dem des Nutzers. Gesteuert wird er
  über zwei Pipes, ein Port ist nicht offen. **Höchstens einer je Computer**; jeder Chat hat darin einen
  eigenen Bereich, der mit den anderen nichts teilt. Fehlt er, sagt das Werkzeug das der KI und die
  Zeile im Chat dem Nutzer; heruntergeladen wird nichts.
- **Was sie erreicht**, bei jedem Link, Skript, neuen Fenster und Schritt einer Weiterleitung:
  - Projekte dieses Chats, die gerade laufen (`Running.of`). Vor jeder Verbindung fragt `Running.address`, ob dort noch
    ein Programm dieses Starts lauscht.
  - Öffentliche Adressen nach den Regeln der Stufe, an einer Stelle (`Looks.outside`): auf `own` und `all` frei. Auf
    `folder` könnte eine Adresse mitnehmen, was die KI gelesen hat, deshalb wird dort gefragt, auch bei ChatGPT, und zwar
    einmal für jede Entscheidung, die der Nutzer treffen kann:
    - **Eine Webseite öffnen** (`{kind: "network", host, page: true}`): je Website einmal, das Ja gilt für den Chat, mit und
      ohne `www.`. Auch ein Link oder eine Weiterleitung zu einer anderen Website fragt.
    - **Was eine Webseite nachlädt** (Schriften, Bilder, Skripte, Rahmen, auch von fremden Servern): fragt nie. Der Code der
      Seite gehört ihrem Betreiber. Was die KI ihr gibt, hat er schon, und ob er es an einen dritten Server weiterreicht, kann
      eine Rückfrage nicht verhindern: Er könnte es auch von seinem Server aus tun.
    - **Was ein Projekt des Chats nachlädt** (`loads: true, whole: true`): einmal für alles zusammen. Diesen Code schreibt die KI
      selbst, er könnte Gelesenes also an jede Adresse schicken. Ein Ja je Adresse hilft dagegen nicht mehr als eines für
      alle, denn schon die erste genügt. Ein Nein gilt für alles, was es in dieser Antwort noch laden will.

    Was die KI selbst nennt, wird immer gefragt, was eine Seite von sich aus will, höchstens fünfmal je Antwort. Mit
    [Full Auto](#full-auto) entfällt jede dieser Fragen.
  - Sonst nichts: weder das eigene Netz noch andere Dienste des Rechners. Hat der Rechner einen eigenen Proxy
    (`ownProxy`), öffnet er keine Webseiten.
- **Projekte und Webseiten sind getrennt** (`page.mjs Area`): eigener Bereich, eigener Weg nach draußen. Eine Webseite
  erreicht kein Projekt, auch nicht als Rahmen in dessen Seite. Ein Projekt lädt von außen nur über https.
- **Zwei Stellen setzen das durch.** Die Seite selbst wird bei jeder Anfrage angehalten (`page.mjs`); der einzige Weg aus
  dem Browser ist ein Proxy im Programm (`way.mjs`, auf `guard.mjs`), der den Namen auflöst, die Adresse
  prüft und genau sie anwählt. Der Browser löst selbst keine Namen auf.
- **Auf Webseiten** tippt die KI nichts in Felder für Passwörter, Codes und Karten (`type`, `autocomplete`); das macht
  der Nutzer im eigenen Browser. Dass Verbindliches ein Ja im Chat braucht, steht in der Beschreibung des Werkzeugs.
  Der Browser gibt sich als das aus, was er ist. Weist eine Seite ihn ab, steht der Status im Ergebnis.
- **Beim Tippen** prüft die KI innerhalb eines Aufrufs vor weiteren Textstücken und Tastenwiederholungen, ob noch
  dasselbe Element im selben Fenster den Fokus hat. Verschwindet das Feld oder springt der Fokus, bricht sie ab.
  Ein ausdrücklich gewähltes Ziel (`ref`) oder ein Schritt wie Tab erlaubt den Wechsel.
- Keine Downloads, keine Dateien, Kamera, Ortung oder Mitteilungen. Links in andere Programme (`mailto:`) gehen nicht auf.
- **Ein Aufruf endet immer:** `confirm` und `prompt` zeigt das Ergebnis, der nächste Schritt beantwortet sie. Eine Seite,
  die 8 s nicht reagiert oder abstürzt, wird geschlossen, und die KI erfährt es. Höchstens acht Fenster.
  Schließt sich ein Popup, wird sein aufrufender Tab wieder aktiv, wenn er noch offen ist.
- **Ende:** wenn ihn eine Weile niemand benutzt hat ([Wie lange er bleibt](#der-browser-neben-dem-chat)), der eines
  Helfers mit dessen Antwort, und immer mit dem Programm, auch wenn es abstürzt (die Pipes
  schließen). Danach sind Prozesse und Profil weg. Wird die Seite neu geöffnet, sagt das Ergebnis, dass Anmeldung
  und Eingaben fort sind.
- **Speicher:** Er beginnt nur, wenn 2 GB frei sind. Auf einem Rechner, der [kämpft](#wenn-der-rechner-kämpft), endet er früher. Skripte einer Seite bekommen 1 GB, ein Prozess höchstens 1,5 GB, alle
  zusammen 3 GB, sonst endet der Browser (`reason: "memory"`).

Im Verlauf steht je Aufruf ein Eintrag `{kind: "tool", name: "browser", status, action, target?, url, title, page,
view: {id, width, height}, sources?, reason?}`. `sources` hat die Adresse einer Webseite. `action` ist `look`, der einzelne Schritt oder `use` für mehrere; was getippt
wurde, steht nicht darin. `view.id` ist eine Datei des Chats mit `kind: "page_view"`, die in keiner Liste von
Dateien erscheint: Das Bild bleibt auf dem Computer und geht mit dem Chat. `reason`: `no_browser`, `no_memory`,
`no_start`, `memory`, `hangs`, `gone`. `action: "show"` trägt statt eines Bildes `pages: [{url, title?}]`.

### Der Browser neben dem Chat

Derselbe Browser, live und zum Selbstbedienen, als Ebene der [Leiste am Chat](#die-leiste-am-chat): dieselben Tabs, dieselbe
Anmeldung, für den Nutzer und die KI (`connect/screen.mjs`, `static/js/browser-view.js`).

```
Seite     POST /agent/chats/{chat}/browser/open, unterschrieben → Computer: {view}
Seite     WS /connect/screen  {id_token, device_id, view}       → Server
Computer  WS /connect/view    (dieselbe Leitung wie für Projekte), je Betrachter eine Verbindung
```

- **Wer hineinkommt.** Dieselbe Unterschrift eines erlaubten Geräts wie bei allem, was eingreift; `view` ist ein Zufallsname,
  den nur dieser Computer kennt, und endet mit dem Gerät und dem Chat. Der Server prüft das Konto und trägt Bytes
  (`connect_screens.py`): Er liest, speichert und protokolliert nichts davon. Was der Nutzer tippt, geht nur an die Seite im
  Browser. Es steht in keinem Verlauf und in keinem Ergebnis eines Werkzeugs; was in Feldern für Passwörter und Codes steht,
  sieht die KI nur als „filled in“, und auf ihren Bildern sind diese Felder verdeckt (`page.mjs veiled`).
- **Auf der Leitung** steht vor jeder Nachricht ihre Länge (4 Byte, big-endian). Vom Computer folgt die Art (1 Byte): 1 ein
  Bild (Kopf mit 2 Byte Länge und `{w, h, s?, n, past?, tab?, layout?, target?}`, dann JPEG), 2 JSON: `state` (Tabs, zurück/vor, Größe, `hand`,
  Dialog, `past`), `notice {code}`, `list` (Auswahlliste), `fields` (Eingabefelder, nur für Touch), `cursor`, `copied`. Von der
  Seite kommt nur JSON: `size`, `seen`, `move`, `down`, `up`, `cancel`, `wheel`, `key`, `text`, `copy`, `pick`, `answer`, `go`, `back`,
  `forward`, `reload`, `stop`, `tab`, `close`, `hand`, `again`. Vor dem Schließen sagt der Server als Text `{end}`: 4401 nicht
  angemeldet, 4404 Freigabe vorbei, 4409 Computer weg, 4429 zu viel.
- **Zuordnung der Eingaben.** Maus, Tastatur, Zwischenablage und Auswahlliste tragen die Nummer des sichtbaren Tabs
  (`tab`). `answer.id` muss zur aktuellen `state.dialog.id` passen, auch bei zwei Fragen mit gleichem Wortlaut.
  Ein Klick schließt eine laufende Zeicheneingabe im bisherigen Feld ab. Nach Tabwechsel oder Verbindungsabbruch
  verwirft die Leiste verspätete Eingaben. Beim Wiederverbinden nimmt sie erst mit dem ersten `state` wieder Eingaben an.
- **Bilder** (`Camera`): Je Änderung ein scharfes Bild in der Auflösung des Bildschirms (bis 2×), beim Scrollen und bei
  schneller, anhaltender Bewegung die Einzelbilder des Browsers (Film) und danach wieder ein scharfes. Ändert sich nichts, fließt nichts. Höchstens zwei Bilder
  sind unterwegs, bis die Seite sie gezeichnet hat (`seen`); was dazwischen veraltet, wird nie geschickt. Eine langsame Leitung
  bekommt kleinere Bilder, und über längere Zeit gilt eine Obergrenze (`BUDGET`), damit die Stunde des Kontos nicht aufgeht.
  Der Film hat nur die halbe Auflösung. Jeder Wechsel zwischen beidem ist deshalb auch an Text zu sehen, der stillsteht,
  und mehrere hintereinander sind ein Flackern. Gezählt wird
  deshalb nur, was die Seite selbst zeichnet: Jede Aufnahme löst eigene Einzelbilder aus und verdeckt die der Seite, und
  mitgezählt sähe eine langsame Hintergrundanimation wie schnelle Bewegung aus. Kommen 10 Einzelbilder in einer Sekunde
  zusammen, setzt die Kamera mit Aufnahmen kurz aus und zählt (`moves`, `MOTION`). Folgen 12 Bilder im Abstand von höchstens
  60 ms, beginnt der Film und läuft weiter, solange es 15 je Sekunde sind. Sonst endet das Zählen mit dem ersten größeren
  Abstand, und bis zum nächsten Mal vergehen 2 bis 8 s (`AGAIN`), nach einer Pause der Seite von 2 s wieder von vorn.
  Aus demselben Grund senkt erst die zweite späte Bestätigung (`seen`) in Folge die Schärfe: Eine einzelne kommt von einem
  beschäftigten Rechner, nicht von einer langsamen Leitung.
  Beim Scrollen wartet die scharfe Aufnahme auf eine Pause von 120 ms. Jede weitere Bewegung
  verschiebt sie, auch wenn der Browser das letzte Videobild auslässt. Eine Empfangsbestätigung
  zieht die Aufnahme nicht vor.
  Nach einem bestätigten Loslassen der Maustaste fordert die Kamera im selben Tab ein scharfes
  Bild an, während eines Films erst nach dessen Ende. So sieht man den Klick auch dann, wenn der Browser das letzte Videobild auslässt.
  Je Fenster entsteht nur ein Bild auf einmal. Während einer vergrößerten Aufnahme und beim
  Zurückschalten überspringt die Kamera Videobilder, die nur einen Ausschnitt zeigen können.
  Endet die Bewegung in dieser Zeit, folgt das scharfe Bild nach der Freigabe des Fensters.
  Eine Aufnahme löst selbst Videobilder aus, auf einem ausgelasteten Rechner spät und in mehreren
  Stücken. Bringt die nächste Aufnahme kein neues Bild, merkt sich die Kamera diese Zwischenbilder
  (`idle`). Sie führen nur noch zu Kontrollblicken in wachsendem Abstand bis 30 s, sonst fotografierte sie
  eine stillstehende Seite ohne Ende. Mit dem nächsten neuen Bild gilt das Gemerkte nicht mehr.
  Eine neue Größe wartet, bis das Bild fertig ist, sonst stellt der Browser danach die alte wieder her.
  Sieht niemand hin, wird nichts aufgenommen; eine verborgene Seite legt nach einer Minute auf.
- **Größe.** Die Seite im Browser ist so groß wie die Leiste dessen, der ihn zuletzt benutzt hat. Mehrere Geräte dürfen zugleich
  zusehen und bedienen; bei den anderen wird das Bild eingepasst. Eine Seite, die für schmale Fenster nicht gebaut ist, steht verkleinert
  da. Zwei Finger vergrößern das Bild.
  Jede Größenmeldung `size` trägt eine laufende Nummer `layout`. Vom ersten Größenwechsel bis zum Zeichnen
  eines passenden Bildes verwirft die Leiste Zeigerereignisse. Maßgeblich ist der sichtbare Schnitt von Bild und Leiste.
  Für jeden Betrachter kennzeichnet `target` die erste Bildnummer mit derselben Zuordnung von Leiste, Tab, Fenstergröße
  und Seitenzoom. So bleibt eine Geste auch bei Bewegung möglich. Nach einem Größenwechsel gilt ein Ziel erst,
  wenn der Browser die Fenstermaße angewandt und die Kamera den Zoom bei der Aufnahme ermittelt hat.
  Ändert sich der Seitenzoom bei laufender Animation, verwirft die Kamera das bisherige Ziel
  und fordert sofort ein Standbild an, auch wenn die Fenstermaße gleich bleiben.
  `move`, `wheel`, `down` und `up` tragen das gezeichnete `target`. Der Computer verwirft unpassende Eingaben
  auch nach dem Warten auf die Trefferprüfung. Ohne diese Angaben können ältere Gegenstellen das Bild anzeigen,
  aber keine Zeigerereignisse zuordnen. Bei Bildern ohne `target` weist die Seite auf das nötige
  Update am Computer hin. Eine ältere offene Seite muss nach dem Update neu geladen werden,
  damit sie Ziele und Dialogkennungen mitsendet. Verworfene Eingaben werden nie nachgeholt.
- **Wessen Hand.** Ab dem ersten Browseraufruf einer Antwort zeigt die offene Leiste die KI an (`hand: "ai"`),
  auch wenn sich die Seite nicht ändert. Tippt oder klickt der Nutzer, übernimmt er den Browser (`hand: "person"`).
  Die Aufrufe der KI warten, bis er ihn zurückgibt oder die Leiste schließt, oder bis die Antwort endet (`hand: ""`). Reißt nur die Leitung ab,
  bleibt er zwei Minuten bei ihm (am Handy holt er vielleicht gerade einen Code). Scrollen allein übernimmt nichts. Die KI
  erfährt im nächsten Ergebnis, dass der Nutzer etwas getan hat, nicht was. Gefragt wird niemand.
- **Was sich öffnet.** Von selbst nichts, mit einer Ausnahme: Die KI ruft in der laufenden Antwort `show_in_browser`, weil der
  Nutzer es sehen wollte (`static/js/browser-pages.js follow`); der Fokus bleibt dabei, wo er war. Wo die Leiste
  den Chat verdeckt (unter 1200 px), öffnet sie sich nicht, solange der Nutzer etwas schreibt. Sonst öffnen ihn der Knopf oben
  am Chat, die Zeile „Browser“ der Leiste, „Browser öffnen“ beim Bild eines Schritts und die Zeile unter der Antwort,
  die Seiten gezeigt hat. Ein Punkt am Knopf sagt, dass die KI ihn gerade benutzt.
- **Was erreichbar ist.** Alle Regeln von oben gelten weiter, an denselben Stellen. Was der Nutzer selbst eingibt oder anklickt,
  hat er damit erlaubt, für dieses Fenster: jede öffentliche Adresse. Das eigene Netz bleibt zu, bis auf Projekte dieses Chats.
  Was keine Adresse ist, wird bei DuckDuckGo gesucht. Projekte und Webseiten stehen in getrennten Tabs.
- **Wie lange er bleibt.** Solange jemand zusieht, bleibt der Browser samt Anmeldung, und die nächste Antwort arbeitet in
  genau diesen Tabs weiter. Danach endet er nach 5 Minuten, wurden dem Nutzer Seiten gezeigt oder hat er selbst etwas darin
  getan, nach 20 Minuten. Höchstens drei Chats behalten ihren zugleich, die Grenzen für den Speicher bleiben. Auf einem Rechner,
  der [kämpft](#wenn-der-rechner-kämpft), endet er früher, aber nie, während jemand zusieht, ihn übernommen hat oder die KI
  darin gerade etwas tut (`looks.mjs inUse`). Danach zeigt die
  Leiste das letzte Bild gedämpft und „Wieder öffnen“ lädt die Adressen neu.
- **Eigene Projekte.** Die Leiste ist eine Sache mit einer Reihe von Tabs. „Ansehen“ zeigt ein laufendes Projekt weiter auf dem
  direkten Weg ([Laufende Projekte](#laufende-projekte)), denn dort läuft es mit voller Bildrate im Browser des Nutzers und
  man kann draufzeigen; es ist darin ein Tab. Öffnet die KI das Projekt oder tippt der Nutzer seine Adresse, steht es im
  gemeinsamen Browser.
- **Geht nicht:** Dateien hochladen, herunterladen, Ton, Kamera. Die Leiste sagt es, wenn eine Seite es will.

Ein älteres Programm oder ein älterer Server nennt `browser` nicht: Dann bietet die Seite nichts an, das Werkzeug fehlt, und die
Anweisungen sagen der KI nichts von einem Browser neben dem Chat.

Tests: `tests/connect/screen.test.mjs` (echter Browser, misst Klick bis Bild), `tests/connect/browser_end.test.mjs`,
`tests/test_connect_screens.py`, `tests/js/browser-view.test.mjs`, `tests/e2e/test_connect_browser_real.py`.

### Der Simulator

Baut ein Chat eine iPhone- oder iPad-App, läuft sie im iOS-Simulator des eigenen Macs: Die KI baut sie hinein, sieht sie sich an
und bedient sie, und der Nutzer hat dasselbe Gerät live neben dem Chat, auch vom Handy aus (`connect/simulator.mjs`,
`simulator_tool.mjs`, `xcode.mjs`, `static/js/simulator-view.js`). Es braucht Xcode mit mindestens einem Simulator und nichts
sonst. Android gibt es nicht. Zwei Werkzeuge, nur auf einem Mac mit Xcode:

- `run_in_simulator {app, command?, device?}`: baut mit `command` im Arbeitsordner (`$SIMULATOR_ID` ist das Gerät), installiert
  `app` (Pfad zur `.app` oder Bundle-ID) und startet sie. Schlägt der Bau fehl, stehen die Fehler vor den letzten Zeilen.
- `use_simulator {steps?}`: bis zu 20 Schritte (`tap`, `swipe`, `pinch`, `type`, `key`, `home`, `rotate`, `upright`,
  `appearance`, `text_size`, `open`, `restart`, `wait`) bis zum ersten, der nicht geht. Ohne Schritte ein Blick.

Beide geben dasselbe zurück: ein Bild, was auf dem Bildschirm steht als Text mit Marken (`[e5]`, aus den
Bedienungshilfen der App), was die App seit dem letzten Mal ausgegeben hat, und nach einem Absturz den Grund mit
den Zeilen der App aus dem Bericht des Systems.

- **Wer gefragt wird.** Eine App im Simulator ist ein Programm mit den Rechten des Nutzers; die Sperre um Befehle
  (`contained.mjs`) erreicht sie nicht. Frei ist das nur, wo Befehle frei laufen (`all`). Sonst sieht der Nutzer
  einmal je Antwort den ganzen Befehl, und jeden weiteren anderen Baubefehl neu (`leave`). Chats ohne Befehle und
  eingesperrte, in denen niemand gefragt wird, haben die Werkzeuge nicht. Helfer, Prüfer und Nebenfragen auch nicht.
- **Das Bild** liefert ein kleines Hilfsprogramm (`simulator.swift`). Das Programm trägt nur dessen Quelltext und übersetzt
  ihn auf dem Mac mit dem Xcode, das dort ist, einmal je Version von beiden (`Xcode.helper`, etwa 2 s, liegt in
  `~/.consens/simulator`). Es spricht mit Apples eigenen, nicht dokumentierten Schnittstellen des Simulators; kennt es
  die eines neuen Xcode nicht, sagt die Ansicht das (`unknown_xcode`), und der Rest von connect läuft weiter.
- **Auf der Leitung** dieselbe Rahmung und dieselbe Freigabe wie beim [Browser neben dem Chat](#der-browser-neben-dem-chat):
  `POST /agent/chats/{chat}/simulator/open`, unterschrieben, dann `WS /connect/screen`. Ohne Xcode `409 no_simulator`.
  Vom Computer kommen Bilder (`{w, h, n, key, …}`; mit `shot: true` das scharfe für die Nachricht) und `state` (`phase`:
  `look`, `choice`, `starting`, `on`, `off`, `trouble` mit `code`; Geräte, Seite, dunkel, `hand`), `finger`, `parts`, `no_shot`.
  Von der Seite: `view`, `seen`, `again`, `look`, `start`, `stop`, `touch`, `key`, `chord`, `text`, `press`, `turn`, `dark`,
  `shot`, `parts`. Orte sind Teile des aufrechten Bildschirms von 0 bis 1, wie das Gerät auch liegt.
- **Film oder Bilder.** Kann der Browser H.264 (`VideoDecoder`), kommt ein Film mit bis zu 60 Bildern in der Sekunde, sonst
  einzelne JPEG. Das nächste Bild gibt es erst, wenn die letzten gezeichnet sind (`seen`), und eine Obergrenze (`BUDGET`) hält die
  Stunde des Kontos ein. Steht alles still, fließt nichts.
- **Bedienen.** Finger (mit Alt zwei), Rad, Tastatur und Zwischenablage gehen ans Gerät; Text geht Taste für Taste oder, wo die
  Tastatur des Geräts keine amerikanische ist, über dessen Zwischenablage. „Stelle kommentieren“ hängt ein Element der App
  an die nächste Nachricht (`lineNotes.pointed`), „Bild in den Chat“ ein scharfes Bild.
- **Wessen Hand.** Solange der Nutzer das Gerät anfasst, wartet die KI (`calm`, 2,5 s nach der letzten Berührung).
  Hat er es seit ihrem letzten Blick benutzt, tippt sie nicht blind weiter, sondern bekommt erst das neue Bild.
- **Nichts öffnet oder startet von selbst.** Der Knopf oben erscheint, sobald ein Chat den Simulator benutzt; öffnen
  tun ihn dieser Knopf, „Simulator öffnen“ beim Bild eines Schritts und die Zeile unter der Antwort. Hat der Chat noch
  kein Gerät, wählt der Nutzer eines und startet es.
- **Welches Gerät.** Jeder Chat hat sein eigenes. Ohne Namen bekommt die KI eines, das niemand benutzt (`Simulators.best`): Eines,
  das schon läuft und das dieses Programm nicht gestartet hat, gehört vielleicht zu Xcode oder einem laufenden Test, und eine App, die
  dort hineinkommt, schöbe die Arbeit eines anderen weg. Wer es beim Namen nennt oder in der Leiste wählt, bekommt es.
- **Wie lange er bleibt.** 20 Minuten, nachdem niemand mehr hinsieht und keine Antwort ihn braucht. Ausgeschaltet werden nur
  Geräte, die dieses Programm gestartet hat (`Simulators.ours`), auch mit seinem Ende. Alle anderen gehören dem
  Nutzer; er schaltet sie mit der Taste in der Leiste aus.

Im Verlauf steht je Aufruf `{kind: "tool", name: "simulator", status, action, target?, title?, device?, page, view?, app?,
reason?}`; was getippt wurde, steht nicht darin. Die Bilder sind Dateien des Chats wie die des Browsers
(`origin.source: "simulator"`).

Tests: `tests/connect/simulator.test.mjs`, `tests/js/simulator-view.test.mjs`; mit echtem Xcode, nur auf Wunsch und nie in der CI:
`node tests/connect/simulator.real.mjs [Gerät]` und `tests/e2e/test_connect_simulator_real.py` (`CONSENS_TEST_SIMULATOR=<UDID>`
nimmt ein vorhandenes Gerät, sonst legt der Test eines an und löscht es wieder). Beide nach einem neuen Xcode laufen lassen.

### Den Computer bedienen

Die KI eines Chats sieht und benutzt jedes Programm auf dem Computer wie der Mensch davor (`connect/computer.mjs`,
`computer_tool.mjs`). Nur macOS und Windows. Zwei Werkzeuge:

- `look_at_computer {window?, screen?}`: die offenen Fenster mit Marken (`[w2]`), dazu von einem Fenster ein Bild und seine
  Elemente als Text (`[e5]`) aus den Bedienungshilfen des Systems. `screen` gibt nur das Bild eines ganzen Bildschirms.
- `use_computer {steps}`: bis zu 20 Schritte (`open`, `window`, `click`, `hover`, `drag`, `type`, `key`, `scroll`, `menu`, `place`,
  `wait`; `menu` nur auf dem Mac) bis zum ersten, der nicht geht, dann derselbe Blick.

- **Der Teil des Systems** ist Quelltext im Programm, ohne Download und ohne Xcode: auf dem Mac `computer_mac.js` in `osascript`
  (JXA), auf Windows `computer_windows.cs`, das Windows PowerShell beim ersten Mal übersetzt und als
  `hands-<Hash>.dll` unter `~/.consens/computer` behält. Beide sprechen eine
  JSON-Zeile je Anfrage und Antwort, enden nach 3 Minuten ohne Anfrage und lassen vorher los, was sie halten.
- **Der Schalter** (`computer_leave.mjs`, `computer.json` je Verbindung) steht am Anfang auf „nicht entschieden“. Dann fragt der erste Chat,
  der den Computer sehen oder bedienen will, mit einer eigenen Art von Frage (`access.kind: "computer"`). Full Auto beantwortet sie nie,
  und am Computer selbst steht sie nicht: Ein Fenster dort könnte die KI anklicken. Ja und Nein gelten für alle Chats; ohne Antwort
  bleibt es offen. `POST /computer {on}` legt um (Einschalten unterschrieben, sobald Browser freigegeben sind), `GET /access` nennt
  `computer: {on}` auf Mac und Windows. Ausschalten beendet den Teil des Systems sofort. Der Umzug von „node“ beginnt erst danach.
- **Wer sonst gefragt wird.** Frei ist es dann nur, wo Befehle frei laufen (`all`, Full Auto). Sonst wird der Nutzer einmal je Antwort gefragt.
  Chats ohne Befehle und eingesperrte, in denen niemand gefragt wird, haben die Werkzeuge nicht. Helfer, Prüfer und
  Nebenfragen auch nicht.
- **Im Hintergrund, wo es geht (Mac).** Der Nutzer arbeitet weiter, die KI in einem Fenster dahinter (`quietly`, `quiet: true`): Klick auf eine
  Marke per `AXPress`, Text in ein Feld per Wert (Chrome und Verwandte, erkannt an `ChromeAXNodeId`) oder Auswahl (Programme des Systems),
  Scrollen zu einer Marke. Danach liest der Teil des Systems das Feld zurück. Eine verdeckte Seite meldet sich erst, wenn man sie noch einmal
  anspricht. Text ohne sichtbare Wirkung wird vor dem Tippen erneut gelesen, damit er nicht doppelt dasteht. Nur das Fenster, das der Nutzer
  gerade vorn hat, wartet auch dafür auf seine Ruhe.
- **Was nach vorn muss.** Klicks auf eine Stelle, Tasten, `hover`, `drag`, Scrollen um Pixel, Menüs, Editoren einer Seite (`contenteditable`),
  Auswahllisten einer Seite und Text in Safari und Firefox. Davor muss der Nutzer 1 s nichts berührt haben; nach 15 s gibt der Schritt auf (`busy`).
  War er in der letzten Minute am Rechner (`works`), bekommt er danach Fenster und Mausplatz zurück (`giveBack`, `back`), bei einem offenen Menü erst
  nach dem nächsten Aufruf. `open` öffnet dann hinter seinem Fenster (`open -g`), `window` holt auf dem Mac nie etwas nach vorn.
  Auf Windows gehen alle Schritte über Maus und Tastatur.
- **Das richtige Feld (Mac).** `type` mit Marke gilt genau diesem Element (`reach`, `same`: dasselbe Element oder, neu gezeichnet, eines mit
  gleicher Rolle, gleichem Namen, gleicher Seite und Stelle). Steht der Cursor woanders, wird nichts getippt (`wrong_field`); springt er beim Tippen
  weg, endet es (`lost_field`). Ohne Marke gilt das Feld, in dem der Cursor beim letzten Blick stand.
- **Fenster, die zu einem anderen gehören (Mac).** Die Suchleiste eines Browsers ist ein eigenes Fenster und trotzdem Teil der Seite (`helper`):
  Sie wird mitgelesen, aber nie zum Ziel. Solange sie den Cursor hat, nennt Chrome seine Seite nicht; `hidden` findet sie über eine Stelle im Fenster.
  Element und Fenster verbindet `_AXUIElementGetWindow`, denn zwei Fenster eines Browsers können gleich liegen. Ein anderes Fenster desselben Programms
  über der Stelle weist `clear` ab.
- **Eine Maus.** Ein Chat hat sie bis zum Ende seiner Antwort oder bis er sie 2 Minuten nicht benutzt (`holder`). Eigene Eingaben zählen nicht als die des Nutzers.
- **Was die KI nicht darf.** Kennwortfelder, Seiten von consens, Fragen des Systems und Fenster des Programms selbst weist der Teil des
  Systems ab, nicht der Prompt. Ein Kennwortfeld auch dann, wenn erst ein Tabulator im selben Text dorthin führt.
- **Wie lange Marken gelten.** Der Teil des Systems kennt nur die Elemente des letzten Blicks, gleich welcher Chat ihn tat, und nach seinem
  Ende keine mehr. `Computer.looked` hält fest, wessen Blick das ist; eine Marke aus einem anderen wird abgewiesen.
- **Freigaben auf dem Mac.** Fehlt „Gerätesteuerung“ (`control`), zeigt macOS seine Frage, und der Aufruf wartet bis zu 2 Minuten darauf.
  Fehlt nur die Bildschirmaufnahme, geht es mit Text ohne Bild weiter.
- **Von „node“ zu „consens“** (`own_name.mjs`). Benutzt die KI den Computer unter dem alten Namen, zieht der Dienst um: nur mit dem Node aus
  `~/.consens/node`, wenn keine Antwort und kein Projekt läuft und in der letzten Minute jemand Maus oder Tastatur berührt hat.
  Die Kopie `node/bin/consens` startet dafür `own-name` in einer eigenen Prozessgruppe; meldet sich danach kein Programm unter dem
  neuen Namen, kommt der alte Dienst zurück. Danach fragt macOS nach beiden Freigaben (`askAnew`).

Im Verlauf steht je Aufruf `{kind: "tool", name: "computer", status, action, target?, title?, page, view?, reason?}`; was getippt
wurde, steht nicht darin. Die Bilder sind Dateien des Chats (`origin.source: "computer"`).

Tests: `tests/connect/computer.test.mjs` und `own_name.test.mjs` mit Ersatz für das System. Auf einem echten Bildschirm prüfen
`tests/connect/computer.real.mjs` und `own_name.real.mjs` im Job `computer` von `.github/workflows/desktop.yml` (allein mit
`gh workflow run desktop.yml -f computer=true`). `computer_form.real.mjs <Chromium>` füllt von Hand gestartet ein Formular in einem eigenen
Browser, auch hinter einem fremden Fenster, und nennt die Zeiten.

### Dateien unter der Antwort

Im eigenen Chatordner hängt `Runs.collect` bis zu 20 neue oder geänderte Dateien von je höchstens 5 MiB
automatisch an. Das gilt auch bei Zugriff auf den ganzen Rechner. Dateien direkt im Chatordner haben
Vorrang vor Unterordnern. Innerhalb beider Gruppen entscheidet der Pfad in alphabetischer Reihenfolge.
Für weitere oder größere Dateien nennt die Antwort den Speicherort auf dem Rechner.

`instructions.mjs` verweist für vorübergehende Skripte und Protokolle auf `.consens-tmp/`.
`workspace.mjs snapshot` überspringt versteckte Einträge, eingebundene Git-Arbeitskopien mit
einer `.git`-Datei, Xcode-Testpakete (`*.xcresult`), `checks` mit einem solchen Paket und die
Playwright-Ordner `test-results` mit `.last-run.json` und `playwright-report` mit `index.html`.
Diese Auswahl betrifft nur das automatische Anhängen. Die [Änderungsliste](#geänderte-dateien)
und das Zurücknehmen arbeiten unabhängig davon.

Ab vier Dateizeilen öffnet „Dateien (Anzahl)“ die Liste. Bilder, HTML-Seiten und Dokumentkarten
bleiben separat sichtbar. Das gilt auch für bereits gespeicherte Antworten.

### Bilder in der Antwort

Die KI nennt ein Bild dort, wo es hingehört, und es steht dort: `![was es zeigt](shots/a.png)`, eine Datei,
oder `![…](picture:<Name>)`, ein Bild, das der Chat schon hat. Den Namen einer Aufnahme ihres
[Browsers](#der-browser-der-ki) nennt ihr das Ergebnis von `look_at_page` und `act_on_page`, den eines früheren Bildes der
Verlauf. Beides sagt ihr eine Zeile der Anweisungen (`instructions.mjs`, `PICTURES`).

- **Beim Schreiben** (`connect/shown.mjs`, `Shown`): Der Text geht durch ihn, bevor er zur Seite geht. Ein angefangenes Bild
  wartet, bis es vollständig ist. Dann wird die Datei in die Dateien des Chats kopiert (`kind: "vm_file"`, `width`, `height`,
  `origin: {source: "vm" | "page", path, caption, ref}`), und im Text steht `![Bildtext](picture:<ref>)`; `ref` sind die ersten
  zwölf Zeichen der Datei-ID. Das Bild bleibt so, wie es da war, auch wenn die Datei morgen eine andere ist. In Code,
  bei Webadressen und bei allem, was kein Bild ist, bleibt der Text, wie er ist. Höchstens 40 je Antwort.
- **Welche Dateien.** Ordner des Chats, Mitgegebenes und der temporäre Ordner, auf `all` der ganze Rechner. Bilder, die Claude
  nur zum Ansehen oder Zeigen macht, haben einen eigenen Ordner neben dem temporären (`runs.mjs`, `entry.pictures`): Befehle
  schreiben dort, seine Dateiwerkzeuge lesen dort nur, und er geht mit der Sitzung. Das Schreiben verweigert ihnen
  `claudePermission`, keine `deny`-Regel: Die gilt in Claude Code auch für Befehle und schlägt `allowWrite`
  (`tests/connect/claude_real.test.mjs` prüft es am installierten Claude Code mit gespieltem Modell). Er liegt nicht *im* temporären Ordner, denn
  dort könnte ein Befehl ihn durch einen Link nach außen ersetzen, dem das Lesen ohne Sandbox folgt. Was
  `places.mjs keptBack` zurückhält, bleibt es. Ob es ein Bild ist, sagen die Bytes (`picture_file.mjs`: PNG, JPEG, GIF, WebP,
  SVG), nie der Name. HEIC, TIFF, BMP, AVIF und alles über 5 MB rechnet auf dem Mac `sips` um.
- **Der Platz vor dem Bild.** Vor den Wörtern, die es nennen, kommt der Rahmen `resources {files: [Datei]}` mit der Größe
  (`agent-workspace.js arrived`): Darunter bewegt sich nichts, wenn das Bild da ist. Eine Seite, die ihn nicht kennt, übergeht ihn.
- **Zwischen zwei Schritten** gesagt, steht ein Bild sofort unter dem Satz (das sagt ihr dieselbe Zeile der Anweisungen): `activity` mit `pictures: [{id, width, height, title}]`.
  Unter der Antwort erscheint es nur, wenn sie selbst keines im Text hat.
- **Laufende Bildwünsche.** Bei einer gelesenen persönlichen Nachricht wie „Zeig mir immer ein Bild“
  oder „Show me each picture“ zeigt Connect das zuletzt geprüfte und die folgenden passenden Bilder im
  laufenden Auftrag auch dann, wenn das Modell nur darüber schreibt. Dafür zählt nur ein erfolgreicher
  Bildaufruf von Claude oder ChatGPT. Automatisch zulässig sind PNG, JPEG, WebP und GIF bis 5 MB aus dem
  eigenen Vorschauordner oder mit einem in der Frage ausdrücklich genannten relativen Pfad im Arbeitsordner.
  Die Prüfung gilt für die gelesene Dateiversion. Ein anderer Ordner, ein Helfer oder die Berechtigung
  für den ganzen Rechner erweitern die Auswahl nicht. Die nächste persönliche Nachricht beendet die
  Reihe, wenn sie den Wunsch nicht wiederholt. Weitere Bilder zeigt das Modell selbst.
- **Jetzt zeigen** (`connect/show_tool.mjs`): Mit `show_pictures {pictures: [{path, title?}]}` stellt das Modell ein bis acht
  Bilder sofort in den Chat und arbeitet weiter, ohne dafür Text zu schreiben. Es gelten dieselben Regeln für Dateien und
  dieselbe Obergrenze (`Shown.show`), auch `picture:<Name>` geht. Zu jedem hört es, ob es dort steht oder warum nicht; ein Pfad
  im Text, der nirgends hinführt, bliebe dagegen unbemerkt. Dasselbe Bild erscheint erst nach der nächsten
  persönlichen Nachricht ein zweites Mal. Nebenfragen und Helfer haben das Werkzeug nicht. Wer es hat, dem nennt es auch der
  Hinweis an einer persönlichen Nachricht (`answer.mjs liveInput`); sonst nennt er Markdown.
  Die Bilder bleiben auch allein im Arbeitsschritt, im gespeicherten Verlauf und beim Nachlesen sichtbar.
  Gilt ein in dieser Antwort gezeigtes Bild nicht mehr, nennt das Modell seinen Pfad in `outdated: [path]`, auch ohne
  neues Bild. Es bleibt stehen, heißt auf der Seite aber „Überholt“ (`Writer.outdate`, `agent-workspace.js markOutdated`)
  und geht nicht mehr an Prüfer oder andere Chats (`worklog.mjs namedPictures`).
- **Nebeneinander.** Bilder, zwischen denen kein Text steht, sind eine Gruppe, auch mit je einem eigenen Absatz
  (`markdown-stream.js liftPictureLines`). Sie sind klein, aber ganz zu sehen, nie beschnitten (`agent-workspace.js markRow`):
  zwei nebeneinander, mehr in Reihen, bei gleicher Form alle gleich groß. Ab sieben steht „+N“ auf dem sechsten, ein Klick
  blättert durch alle Bilder des Chats. Für Fotos aus dem Web bleibt die Collage. Selbst erstellte Bilder (`fillMade`) stehen genauso.
- **Darauf antworten.** „Zum Chat hinzufügen“ in der großen Ansicht und unter dem Zeiger legt das Bild in die nächste
  Nachricht (`attachments.js addPicture`), wo es als gewöhnlicher Anhang mitgeht.
- **Aufnahmen des Browsers** macht `page.mjs sharp` für den Menschen doppelt so fein wie für die KI.
- **In einem anderen Chat** ([mitgenommen](#ein-gespräch-wechselt-die-seite)) behält die Datei ihre ID, also findet der
  Name im Text sie auch dort. Beim [Teilen](#teilen) lassen sich sichtbare Bilder der Antwort auswählen. Der Export lässt sie weg.

### Geänderte Dateien

Eine Antwort der Modelle von consens im Arbeitsplatz hat dieselbe Liste, aus denselben Modulen
([agent-mode.md](agent-mode.md#geänderte-dateien)); nach einer Änderung an `connect/` gehört
`node scripts/build_workspace.mjs` dazu.

`turn.changes`, auf jeder Stufe, für den Ordner, in dem der Chat arbeitet. Fehlt, wenn
sich dort nichts geändert hat:

```
{files: [{path, kind: "added" | "changed" | "deleted", added, removed, lines: true | false, rights?: ["644", "755"], ends?: true, replaced?: true, own?: "<32 hex>", other?: true, unsure?: true, undo?: true, back?: true}],
 more: 0, partial?: true, project: true | false}
```

`path` ist relativ zum Ordner, mit `/`. Höchstens 200 Einträge, `more` zählt den Rest.
`added`/`removed` sind Zeilen, `lines` sagt, ob es einen Unterschied zu zeigen gibt.
`rights`: Die Rechte der Datei vorher und nachher, wenn sie andere sind; eine Datei, an
der sich nur das geändert hat, steht mit 0 Zeilen da. `ends`: Nur die Zeilenenden sind andere.
`replaced`: Was der Nutzer dort vor dieser Antwort geändert hatte, steht so nicht mehr in der Datei
([wann das geprüft wird](#kopien-eines-projekts)). Die Seite zeigt solche Dateien zuerst und gibt
mit `own` seine ganze Fassung, auch wo der Unterschied gekürzt ist oder keine Zeilen hat.
`undo`: Die Änderung lässt sich [zurücknehmen](#zurücknehmen), `back`: Das ist geschehen.
Eine Verknüpfung steht als solche da, ohne Zeilen; wohin sie führt, sieht niemand nach.
`partial`: Nicht jede Datei ließ sich ansehen, etwa weil es zu viele sind. Dann stehen auch die
Dateien da, die die KI nach ihren Schritten bearbeitet hat, und die Seite sagt, dass etwas fehlen kann.
`project`: Mindestens eine der Dateien liegt in einem Ordner mit `.git`; ältere Programme sagen es nicht.

**Unter der Antwort steht eine Zeile** („4 Dateien geändert +275 −10“). Ein Klick öffnet Dateien
und Aktionen wie „Zurücknehmen“, ein weiterer schließt sie. Die Seite merkt sich das je Antwort.
Auch eine einzelne Datei, Überschneidungen und ersetzte Änderungen bleiben zunächst eingeklappt.
Die Zusammenfassung kann eine unklare Zuordnung, eine ersetzte Änderung, eine Rücknahme oder eine
Anmerkung anzeigen. In der Projektleiste bleiben ausdrücklich aufgerufene Listen offen.

**Zurückhaltend** (grau, ohne Zahlen, „Zurücknehmen“ erst geöffnet) ist die Zeile, wenn die Antwort selbst
Dateien oder ein Dokument herausgibt, der Chat in seinem eigenen Ordner arbeitet und `project` `false`
ist. Dateien, die schon in der Antwort stehen, fehlen dann in der Liste und in ihrer Zahl, und
„Zurücknehmen“ lässt sie, wie sie sind; bleibt keine übrig, entfällt sie. Mit einer Datei, in der etwas
vom Nutzer fehlt (`replaced`) oder deren Zuordnung unklar ist (`unsure`), ist sie wie jede andere.

**Die Liste zeigt, was die Antwort geändert hat** (`connect/changes.mjs`). Für sie schreibt niemand im Ordner.
Eine Antwort wartet an ihrem Ende höchstens eine halbe Sekunde auf sie. Braucht ein ausgelasteter Rechner länger,
steht die Antwort schon ohne sie da, und die Liste kommt bis zu 30 Sekunden später dazu (`Changes.finish`, `late`). Eine offene Seite
zeigt sie nach dem nächsten Laden des Chats.
In der Zwischenzeit kann jemand anderes im Ordner gearbeitet haben. Was nur ein Befehl genannt hat, steht in einer erst danach
aufgenommenen Liste deshalb immer als „Zuordnung unklar“ (`unsure`) und lässt sich nicht zurücknehmen: Keine Zeit einer Datei
oder eines Ordners trennt sicher, was der Befehl und was später jemand geändert, umbenannt oder gelöscht hat. Zurück geht
daraus nur, was die Antwort selbst bearbeitet hat und seitdem nachweislich unverändert ist (`marks`). Zählt das Laufwerk nur
in ganzen Sekunden (FAT, manche Netzlaufwerke), fehlt dieser Nachweis, und auch das bleibt unklar.

**Wem eine Änderung gehört** (`connect/whose.mjs`): Während eine Antwort arbeitet, arbeiten im selben Ordner oft
auch andere: der Nutzer, sein Editor, eine andere KI, ein `git pull`. Der Antwort gehört nur, was sie oder ein Helfer nach ihren
Schritten selbst bearbeitet hat (`Runs.edited`), und was einer ihrer Befehle beim Namen nennt und geändert hat, während
er lief (`Runs.ran`, Zeit der Datei gegen Zeit des Befehls). Lässt sich eine Pfadangabe nicht eindeutig
auflösen, genügt sie für die eigene Zuordnung nicht. Alles andere trägt `other`, steht als eigene Zeile darunter („35 weitere Dateien haben sich währenddessen
im Ordner geändert“), zählt nirgends mit und lässt sich dort nicht zurücknehmen. So steht dort auch, was ein Befehl erzeugt,
ohne es zu nennen (`npm run build`): Eine eigene Änderung, die bleibt, kostet einen Klick mehr, eine fremde, die
verschwindet, kostet jemandes Arbeit. Hat sich inzwischen der Stand in Git bewegt (Commit, Checkout, Merge,
Pull), ist ein Befehl allein kein Beleg mehr. Für eingebettete Repositories zählt der
Stand des jeweils nächsten Git-Ordners. Lässt er sich vor und nach der Antwort nicht
eindeutig vergleichen oder laufen Antworten parallel, reicht ein Befehl ebenfalls
nicht aus. Leerzeichen und Tabulatoren in einem zitierten Pfad belegen keine kürzeren
Dateinamen. Beim Schreiben zählt jeder gemeldete Pfad einzeln. Eine Datei wie
`Brief an Meier, Hans.txt` berechtigt nicht zur Rücknahme von `Hans.txt`. Bei alten
Schritten mit unklaren Namen bleibt die Änderung im Zweifel stehen. Bei langen Codex-Listen
zählen nur vollständige Pfade innerhalb der ersten 2.000 Zeichen. Eine leere Abschlussmeldung
belegt keine Änderung. In einer parallelen Antwort sperrt eine unvollständige Liste die
Rücknahme, weil auch ein nicht sichtbarer Pfad zur selben Datei gehören könnte. Das gilt
auch bei voller Schrittliste und einem erfolgreichen Abschluss ohne Pfadangabe.
Nach einem Ordnerwechsel hat eine gleichnamige Datei im Chat-Ordner
keinen Vorrang. Bei Befehlen von Codex zählt der Inhalt des Shell-Aufrufs. Ein
als solcher erkannter, aber nicht auflösbarer Shell-Aufruf belegt keine eigene Änderung.
Relative Pfade aus Codex-Befehlen beziehen sich auf das gemeldete Arbeitsverzeichnis. Fehlt es,
liegt es außerhalb des Projekts oder wechselt es im Befehl, reicht ein relativer Pfad nicht aus.
Nur ganze Argumente zählen als relative Pfade. Maskierte Trennzeichen, geschweifte Klammern
und Aufrufe mit `-C` (auch direkt vor dem Ordnernamen) oder `find` bleiben im Zweifel außen vor.
Das gilt auch für Ordneroptionen wie `--cwd` oder `--prefix` in Anführungszeichen und für
gebündelte Optionen wie `make -sC`. Auch ein zitiertes oder maskiertes `cd` kann den Ordner
wechseln. Im Zweifel bleibt die gleichnamige Datei im Hauptordner erhalten.
Enthält der Befehl einen erkennbaren Shell-Kommentar, scheidet er als Beleg aus.
Enthält die Befehlszeile einen erkannten Lese- oder Ausgabebefehl wie `cat` oder `echo`
oder eine Eingabeumleitung, zählt nur das Ziel einer Ausgabeumleitung. Auch bei `sed`
zählt die Eingabedatei nur dann als möglicher Beleg, wenn direkt hinter `sed` die
einzelne Option `-i` steht. Ein Pfad in einem Skript genügt nur beim direkten Aufruf
von Python mit `open` im Schreibmodus ohne weiteren Code. Bei zusammengesetzten
Befehlen kann so auch die Rücknahme einer eigenen Änderung entfallen.
Bei mehrzeiligen Heredocs zählt auch das angegebene Ziel nicht als Beleg. Darum kann die
Rücknahme für so geschriebene Dateien fehlen. Die Zuordnung ist eine Schätzung
aus Befehlszeile und Änderungszeit. Bei `git diff -- a.txt`, `diff a.txt c.txt`,
`node a.js`, `node --import ./x.mjs --test a.test.js`, `pytest a.py` und `python3 a.py`
belegen die genannten Eingabedateien keine eigene Änderung. Eine ausdrückliche Ausgabeumleitung wie `git diff > patch.txt` kann
`patch.txt` weiterhin als Ziel belegen. Die Liste erkannter Befehle ist begrenzt.
Bei anderen Programmen wie `cp` kann die Nennung einer Datei weiterhin dazu führen,
dass Consens eine zeitgleiche persönliche Änderung der Antwort zuschreibt.

**„Zuordnung unklar“** (`unsure`) steht bei solchen Befehlstreffern und bei Dateien, die mehrere
Antworten angeben. Auf der Gegenseite zählt schon ein begonnener Schreibversuch oder ein Befehl,
der die Datei gemeint haben könnte. Eine spätere Änderung kann die Zeit der vorigen verdecken.
Auch Pfade wie `'my dir'/a.txt`, `my\ dir/a.txt` oder `'app/[id]/a.txt'` zählen als mögliche
Treffer. Consens sucht den ganzen Pfad auch im Skripttext, etwa bei `node -e`, in einem
Heredoc oder nach einem Kommentar. Nach einem Ordnerwechsel kann schon das
passende Pfadende wie `my dir/notes.txt` für `app/my dir/notes.txt` genügen. Auch ein
maskierter Apostroph oder ein `$` kann zum Namen gehören.

Erkennt Consens in einer parallelen Antwort einen Aufruf von `git apply` oder `patch`,
bleiben vorsorglich alle eigenen Bearbeitungen stehen, auch in unbeteiligten Dateien.
Der Befehl kann weitere Änderungen aus einer Datei einlesen. Daran ändern sichtbare
Patch-Zeilen oder Statusmeldungen im selben Befehl nichts.

Bei Patch-Kopfzeilen ohne einen solchen Aufruf und bei Klammerlisten genügt schon der
wörtlich genannte Dateiname. So sperren `src/{a.js,b.js}` und `{src,lib}/a.js` auch die
Rücknahme von `test/a.js`. Consens sucht auch in verschachtelten Befehlen und in den
Argumenten von `printf`. Bei Platzhaltern oder kodierten Namen in einem Patch können
alle eigenen Bearbeitungen stehen bleiben.

Eine bloße Erwähnung kann die Rücknahme sperren. Consens führt die Befehle zur Prüfung
nicht aus und löst Muster oder Ordner nicht in einzelne Dateien auf. So können
`src/*.js`, `src/{a,b}.js`, reine Ordnerangaben wie `prettier --write src` und zur
Laufzeit zusammengesetzte Pfade der Suche entgehen.

Meldet ein paralleler Chat aus einem Unterordner nur `…/a.txt`, kennt Consens den
übergeordneten Pfad nicht. Dann bleiben alle von der Antwort bearbeiteten Dateien mit
diesem Namen stehen. So kann auch eine gleichnamige Datei gesperrt sein, die der andere
Chat nicht berührt hat. Der verkürzte Pfad belegt nie eine eigene Änderung.
Bei einem Befehl mit mehr als 2.000 Zeichen fehlt in der Aufzeichnung das Ende.
Der gekürzte Befehl belegt keine eigenen Änderungen. Stammt er aus einer parallelen Antwort,
bleiben vorsorglich auch die eigenen Bearbeitungen stehen, weil jeder Pfad im fehlenden Teil
genannt sein könnte.

Bei einer gemeldeten Bearbeitung merkt sich `Changes.written` den Dateistand (Größe, Zeiten, Dateinummer,
Modus oder Fehlen). Weicht er am Ende ab oder fehlt der Nachweis, gilt ebenfalls `unsure`.
Der Vergleich bleibt einsehbar. Ohne sichere Zuordnung einzelner Zeilen bleibt die ganze Datei
von der Rücknahme ausgeschlossen, auch bei einer direkten Anfrage nur für ihren Pfad.
Die Prüfung erkennt keine stillen Schreibvorgänge, die schon vor der Meldung in der Datei stecken.
Auf dem Cloud-Rechner gehört der Ordner dem Agenten allein.

`GET /chats/{chat}/turns/{turn}/changes/{n}` (Platz in `files`) → `{path, kind, lines:
[[" " | "+" | "-" | "@", Text]], from, cut}`; `from` ist die Nummer der ersten Zeile,
alt und neu (`"12 14"`), `@` steht für Ausgelassenes und trägt die der nächsten. 404
`changes_gone`, wenn es sie nicht gibt.

Was eine Spiel-Engine oder Bauwerkzeuge selbst erzeugen, steht nicht in der Liste, ebenso wenig wie
`node_modules`: `Library`, `Temp`, `Builds` in Unity, `Intermediate`, `Saved` in Unreal, `.godot`, `DerivedData`,
`.gradle` und weitere (`connect/engines.mjs`). Diese Namen gelten nur direkt neben dem, woran man das Projekt erkennt
(`Assets` mit `ProjectSettings`, `*.uproject`, `project.godot` …); sonst ist `Library` ein Ordner wie jeder andere.

Für das Vorher kopiert das Programm zu Beginn der Antwort Dateien nach `~/.consens/changes`:
bis 10 MB je Datei, 100 MB je Ordner, die bis 1 MB zuerst und darin die zuletzt bearbeiteten, für
höchstens drei Ordner und einen Tag. Zeilen zeigt die Liste nur von Text bis 1 MB. Aufgeräumt werden nur Kopien, die nach Namen und Ort die eigenen sind, und durch einen Verweis
schreibt und liest das Programm dort nicht. Ist der eigene Ordner des Chats nachweislich leer,
steht das Vorher damit auch für die Downloads fest. Die Frage darf sofort weiter, der Vergleich am
Ende bleibt. Ist die Antwort fertig, bevor der Thread läuft, wartet das Ende die am Anfang gesparte Zeit
nach (`owed`), sonst fehlten Liste und Rücknahme. Bereits eine versteckte Datei oder ein Unterordner und jedes fremde Projekt erfordern
die vollständige Bestandsaufnahme in einem eigenen Thread je Antwort. Während das Anbieterprogramm startet, sieht er den Ordner an, und
darauf wird höchstens 1,5 s gewartet: bei Claude vor dem ersten Schritt, nicht vor der Frage (`noted`), bei Codex und Gemini, die
nicht vor jedem Schritt fragen, vor der Frage. Ist die Antwort vorher zu Ende, konnte nichts geschehen, und sie hat keine Liste. Gewartet wird am Ende, auch nach Stopp, höchstens 0,5 s auf den
Vergleich. Danach geht es ohne Liste oder mit einer unvollständigen weiter. Gemessen am Mac mit
20 000 Dateien: 0,2 bis 0,3 s vorher, 0,1 s am Ende, und das übrige Programm stand nie länger als
3 ms. Endet eine Antwort, weil das Programm beendet wird, hat sie keine Liste. Was zu groß,
keine Textdatei oder ein Hardlink ist oder nicht rechtzeitig kopiert war, steht
mit `lines: false` da. Die gezeigten Zeilen (bis 1 MB je Antwort) liegen beim Chat und gehen mit ihm.

Nicht in der Liste stehen Ordner für sich allein, `.git`, `node_modules`, `venv`, Zwischenspeicher,
Bauordner, Ordner, die `.gitignore` nennt, und, was ein Befehl jenseits von 20 000 Dateien geändert hat. Was sich vor oder nach der Antwort nicht ansehen ließ
(Lesefehler), fehlt ebenfalls: Unbekannt heißt nicht, dass es die Datei nicht gab.
In Bauordnern und den Ordnern aus `.gitignore` (gelesen wie bei `@`, nach dem Stand vor der Antwort) steht
nur, was die KI nach ihren Schritten selbst bearbeitet hat: eine neue Datei mit Zeilen, eine vorhandene ohne,
denn von ihr gibt es keine Kopie. So verdrängt kein Testbericht mit tausend Dateien die eigentliche Änderung.
Einzelne Dateien, die `.gitignore` nennt, etwa `.env`, stehen in der Liste. Eine eingecheckte Datei in
einem solchen Ordner, die nur ein Befehl geändert hat, fehlt.

**Leere Ordner von Claude Code:** Mit dem ersten Befehl in seiner Sandbox legt Claude Code im
Arbeitsordner `.claude/.cc-writes` an, in einem vorhandenen `.git` außerdem `branches`, `glab-cli`,
`info`, `remotes` und `worktrees`, soweit sie fehlen (gemessen am Mac, 2.1.355, auf `own` und `folder`).
Das geschieht auch ohne jede Einstellung von consens und lässt sich nicht abschalten. Sie
bleiben leer und stehen nicht in der Liste.

**Schreibt eine andere Stelle des Programms** eine Antwort in einem Ordner, bekommt sie die Liste so:

```
job = changes.begin({chat, turn, folder})   // folder: echter Pfad; wirft nie
await job.ready                             // bevor jemand dort schreiben darf
… das Anbieterprogramm arbeiten lassen …
turn.changes = await changes.finish(job, edited)    // `edited`: Dateien, die die KI bearbeitet hat; null, wenn alles beim Alten blieb oder es zu lange dauert
changes.drop(job)                           // stattdessen, wenn niemand mehr warten kann
```

### Dateien in der Antwort

Nennt eine Antwort eine Datei des Projekts, öffnet ein Klick sie neben dem Chat an der genannten
Zeile, mit Syntax-Tönen nach ihrer Endung (`static/js/named-files.js`, `file-viewer.js` mit `line`). Gemeint sind Links auf einen Pfad
(so schreiben es die Anbieterprogramme für ein Fenster am selben Rechner) und Code wie
`src/preis.js:12` mit Ordner davor oder Zeile dahinter. Auch `Dockerfile:8`,
`Makefile:2` und `app/[...slug]/page.tsx:12` gelten als Dateinamen. Ein eigenes
Pfadsegment `..` ist in solchen Codeverweisen ausgeschlossen.

Auch ⌘K findet die Dateien des Projekts beim Namen (Gruppe „Dateien“, dieselbe Suche wie
[`@`](#dateien-mit-)) und öffnet sie neben dem Chat.

Das gilt auch für Links in dem, was die KI zwischen ihren Schritten sagt. Eine PDF öffnet sich mit
ihren Seiten, ein Bild im Bildbetrachter. Was nicht aufgeht, erklärt eine Meldung mit der Grenze; auf
eine Fehlerseite führt kein solcher Link.

`POST /agent/chats/{chat}/file {path}` → `{path, line, text}`, bei PDF und Bild `{path, mime, data}`
mit `data` als base64, erkannt am Inhalt (`connect/named.mjs`), immer mit
[Unterschrift](#unterschrift). Nur gewöhnliche Dateien im Ordner des Chats, Texte bis 512 KB, PDF und
Bilder bis 3 MB (mehr als 4 MiB JSON reicht consens nicht weiter), keine
Verknüpfungen, nichts aus `.git`, keine Dateien mit Schlüsseln. Steht unter dem Pfad nichts, sucht
das Programm die eine Datei, die so endet. 404 `file_gone`, 409 `file_unclear` (mehrere),
409 `file_unreadable`.

Tests: `tests/connect/named.test.mjs`, `tests/js/named-files.test.mjs`,
`tests/e2e/test_connect_git_real.py`.

### Zurücknehmen

Der Nutzer kann zurücknehmen, was eine Antwort an Dateien im Ordner ihres Chats geändert hat, alles
oder eine einzelne Datei, und es danach wiederherstellen (`connect/undo.mjs`). Das ruft kein Modell
und zählt nicht zum Verbrauch.

`POST /agent/chats/{chat}/turns/{turn}/undo` `{back: true | false, paths?: [1 bis 200 aus files]}`
→ 200 `{files: [{path, back, why?}]}`. `back: false` stellt wieder her; ohne `paths` gilt es für
alle. `back` in der Antwort sagt, wie die Datei jetzt ist, `why`, warum sie blieb. Zweimal
gefragt ist zweimal dieselbe Antwort.

- **Nur auf einen Klick:** Die Route verlangt auf jeder Stufe die [Unterschrift](#unterschrift)
  eines freigegebenen Geräts, und der Chat muss in dem Ordner noch arbeiten dürfen. Sonst 409
  `access_denied`, oder `folder_gone`, wenn dort ein anderer Ordner liegt oder keiner.
- **Nicht, während im Ordner, darüber oder darunter eine Antwort arbeitet:** 409 `folder_busy`
  mit `{chat, title}` von ihr. Das gilt auch, solange der Ordner für mehrere Modelle kopiert wird.
  Umgekehrt wartet eine Antwort, die dort beginnt, bis die Dateien geschrieben sind.
- **Geht der Chat mit einer von mehreren Antworten weiter, zieht das mit um** (`Undo.moved`): Er
  arbeitet dann in deren Kopie, und dort steht noch, was erst nach dem Kopieren zurückgenommen oder
  wiederhergestellt wurde. Es gilt deshalb zunächst als nicht geschehen und wird in der Kopie nach
  denselben Regeln noch einmal getan (`Undo.again`), bevor dort eine Antwort beginnt. Hat die Antwort
  die Datei selbst geändert, bleibt sie, und `back` sagt das. Endet das Programm dazwischen, bleibt
  es beim Stand der Kopie, und ein neuer Klick macht es.
- **Geschrieben wird nur, was nachweislich noch so dasteht, wie die Antwort es hinterließ**
  (Inhalt und Rechte). Hat seitdem jemand die Datei geändert, geht nur der Teil der Antwort heraus,
  wo er sich sauber trennen lässt (`difference.mjs join`). Sonst bleibt sie (`changed`).
- **Dateiaustausch** (`connect/exchange.mjs`). Die neue Fassung bekommt den Namen nur,
  wenn er frei ist. Connect prüft Hardlinks an einer eigenen leeren Datei, verschiebt das
  Original und vergleicht den Inhalt erneut. Die bisherige Fassung bleibt unter
  `files/` einer Sicherung auf demselben Laufwerk. Bei einem Abbruch rettet `mend` auch unklare Zwischendateien.
  Die Sicherung bleibt, bis der Nutzer sie selbst löscht.
- Eine neue Datei verschwindet, eine gelöschte kommt wieder, Rechte gehen mit. Ordner, die nur für
  neue Dateien entstanden, gehen, wenn sie leer sind.
- `why`: `changed`, `shared` (siehe unten), `guarded` ([dieselben Dateien](#kopien-eines-projekts)
  wie bei einer Kopie), `link` (Verknüpfung, zweiter Name, nicht lesbar), `large` (über 10 MB),
  `kept` (keine Version mehr da), `access` (mittendrin entzogen), `full`, `disk` (ein Laufwerk, auf
  dem der Mac offene Ordner nicht sicher ansprechen kann, etwa exFAT), `denied` (geöffnet,
  schreibgeschützt), `failed`.
- **Was andere währenddessen taten, geht nie mit zurück** (`shared`, Regel oben unter „Wem eine Änderung
  gehört“). Arbeitete im selben Ordner noch eine Antwort, zählen Befehle gar nicht, nur was die Antwort nach
  ihren Schritten selbst bearbeitet hat. Ihre Helfer zählen mit jeder
  Runde, die sie für diese Antwort gearbeitet haben (`Runs.stepsOf`). Antworten von Programmen vor 1.11.3 haben kein `own` in
  ihrem Eintrag: Von ihnen geht nur zurück, was sie selbst bearbeitet haben. Wiederherstellen lässt sich alles.
- **Die Versionen** liegen beim Chat (`undo/<Antwort>.json` und je Version eine Datei) und gehen
  mit ihm. Je Chat höchstens 100 MB, die zuletzt nicht mehr gebrauchten Antworten gehen zuerst;
  dann ist es 404 `undo_gone` oder `kept`. Ein abgezweigter Chat hat keine.
- **Nach einem harten Ende mittendrin** steht im Chat, welche Antwort offen ist (`undoing`), und in
  ihrem Eintrag, welche Datei (`doing`). Ein Klick auf eine andere Antwort bringt das vorher zu Ende.
  Der nächste Start räumt die beiden Hilfsdateien
  (`.consens-….new`, `.old`) weg und trägt ein, was gilt. Was noch nicht dran war, bleibt, wie es
  ist; ein neuer Klick macht weiter.
- **Das Modell erfährt es als Tatsache:** Vor der nächsten Nachricht stehen die Dateien, die
  zurückgenommen oder wiederhergestellt wurden, einmal je Modell (`Undo.news`). Wer die Antwort
  nur aus dem Verlauf kennt, liest es dort bei ihr (`instructions.mjs`).
- Eine Antwort, die endete, weil das Programm beendet wurde, hat keine Liste und lässt sich nicht
  zurücknehmen. Was ein Befehl außerhalb des Ordners tat, auch nicht; die Seite sagt das erst
  nach „Zurücknehmen“ und nur, wenn die Antwort Befehle benutzt hat. Ein Commit bleibt ebenso in Git; war
  einer dabei, sagt sie auch das.
- **Ein Prüfer weiß davon:** Wird die Antwort danach geprüft, stehen die zurückgenommenen Dateien bei der
  Arbeit (`taken_back` in `review.mjs`), sonst würde er Änderungen beurteilen, die es nicht mehr gibt.

Kann ein Programm das nicht, fehlt `undo` in `hello` und an den Dateien, und die Seite zeigt keinen Knopf.

### Lange Chats

Fasst das Anbieterprogramm Älteres zusammen, kommt eine Aktivität `{kind: "status",
id: "…/compact", status: "compacting"}` und danach dieselbe mit `"compacted"`. Wann und
wie zusammengefasst wird, entscheiden Claude Code und Codex selbst, so wie im Terminal; die
eigene Zusammenfassung von consens (`agent_compaction.py`) betrifft diese Chats nicht. Der
Stand bleibt über einen Neustart erhalten, die Anweisungen von consens gehen dabei nicht verloren
(gemessen mit 2.1.355 und 0.179.0 gegen eine örtliche Attrappe der beiden Schnittstellen).

Scheitert auch das Zusammenfassen, endet die Antwort mit `too_large`, und jede weitere Frage
liefe in denselben Fehler. Hat die Antwort noch nichts gesagt, nichts getan, niemanden gefragt
und keinen Helfer beauftragt, beginnt das
Programm deshalb einmal eine neue Sitzung und gibt ihr den Chat aus dem eigenen Speicher mit
(wie bei `session_lost`): die neuesten Nachrichten im Wortlaut samt dem, was der Mensch
während einer Antwort ergänzt hat, bis 200.000 Zeichen. Was davor
liegt, fehlt, und das steht dabei, damit das Modell den Rest nicht für den ganzen Chat hält.

Beim Anbieterwechsel und beim Wiederaufbau einer verlorenen Sitzung liest Connect
die Nachrichten vom Ende her. Sobald das Textbudget ausgeschöpft ist, prüft es nur
noch Nachrichten, die Dateien enthalten können oder für einen offenen Abbruchhinweis
maßgeblich sind. Die Dateien werden in der Reihenfolge
des Gesprächs bereitgelegt. Von den platzierten Dateien gehen wie bisher die letzten
zehn unterschiedlichen IDs in die Auswahl für den Anbieter. Für einen frischen
geplanten Lauf zählen nur die letzten fünf lesbaren Antworten.

Dafür enthält `chat.json` unter `history` pro Position eine kurze Kennung. `+`
bedeutet mögliche Dateien (auch bei übernommener Antwort mit nachkommenden Dateien),
`-` keine Dateien. `~` kennzeichnet gescheiterte Versuche ohne Dateien und ohne
eigene Arbeit. Der Rest ist ein Fingerabdruck aus Antwort-ID, Antworttext und
zurückgenommenen Pfaden, damit eine Nebenfrage Änderungen auch außerhalb des
Textausschnitts bemerkt. `pending` steht für eine laufende Antwort. Eine
zurückgehaltene Nachricht (`withheld`) bleibt mitsamt ihren Dateien und Schritten
auch außerhalb des Textausschnitts ausgeschlossen. Beim Neustart liest Connect
für die laut Chat noch laufende Antwort die Kennung aus der Turn-Datei neu.
Sie kann schon die fertige Antwort enthalten. Bei alten
Chats ohne Kennungen liest Connect die fehlenden Positionen einzeln und ergänzt
die Kennungen beim nächsten Speichern des Chats. Die Turn-Dateien bleiben
maßgeblich für Text, Rechte und Dateinamen.

**Was ein anderes Modell bekam**, steht im Turn, dessen Antwort es begann: `agent_handoff: {turns, of, back?,
files?, missing?}`. `of` Nachrichten gab es seit der letzten Antwort dieses Anbieters (`back`: er hatte hier schon
geantwortet), `turns` davon passten hinein, dazu die Namen der mitgegebenen und der fehlenden Dateien. Geschrieben wird es
erst, wenn die Nachricht hinausgeht (`instructions.mjs handedOver`).

**Wie voll der Chat ist**, steht nach jeder fertigen Antwort im Turn: `agent_context: {used,
window}` in Tokens. Codex meldet beides von selbst (`thread/tokenUsage/updated`), Claude Code
auf Nachfrage (`get_context_usage` mit `detail: "summary"`, kein Aufruf bei Anthropic, höchstens
1 s). `window` ist, womit das Programm wirklich rechnet; `modelUsage.contextWindow` von Claude Code
nennt eine größere Zahl. Sagt ein Programm nichts, fehlt das Feld.

**Zusammenfassen auf Wunsch** (`connect/shorten.mjs`): `POST /agent/chats/{chat}/shorten` nimmt die
Sitzung, in der die letzte Antwort steht, und lässt sie vom Anbieterprogramm selbst
zusammenfassen, Claude Code mit `/compact`, Codex mit `thread/compact/start`. Was in consens
steht, bleibt Wort für Wort. Der Strom hat `accepted` und `final {turn_id, context}` oder `error
{code}`; `context` steht danach mit `shortened: true` als `agent_context` am letzten Turn.

- Es kostet vom Kontingent und beginnt nur auf einen Klick, nie von selbst.
- Nach erfolgreicher Zusammenfassung der aktuellen Sitzung endet die Nutzung älterer
  Sitzungen anderer Anbieter. Beim Wechsel erhält der Anbieter den lokal gespeicherten
  Verlauf im oben beschriebenen Umfang. Bei einer Ablehnung oder einer Bestätigung
  für eine andere Sitzung bleiben die bisherigen Zuordnungen erhalten.
- Es braucht dieselbe [Unterschrift](#unterschrift) wie eine Nachricht in diesem Chat, und bis das
  Anbieterprogramm gefragt wird, muss das Gerät freigegeben bleiben. Ist es das nicht, steht im Menü statt
  „Chat zusammenfassen“ derselbe Hinweis mit „Erlauben“ wie über dem Feld.
- Das wartende Programm geht vorher zu, denn zwei dürfen nicht in dieselbe Sitzung schreiben. Das
  neue bekommt dieselben Werkzeuge und Anweisungen: Dann liest der Anbieter den Chat aus seinem
  Zwischenspeicher (gemessen: die Anfrage beginnt gleich). Wartet keines, genügen die
  Rechte des Chats.
- Claude Code nimmt `/compact` nur ohne `--disable-slash-commands`. Der Schalter fehlt allein in
  diesem Prozess, und der bekommt nichts als dieses eine Wort. Fragen des Menschen, die mit „/“
  beginnen, gehen nie dorthin.
- Währenddessen antwortet `POST /agent` mit `busy`, die Seite schickt die Nachricht danach.
  Die Unterhaltung trägt so lange `shortening: <client_request_id>`; ein zweiter Klick folgt dem
  ersten Lauf. Stop, Löschen, weniger Zugriff und das Ende des Programms brechen ihn ab,
  die Sitzung ist dann wie vorher.
- Auf der Seite steht der Füllstand als Zeile „Dieser Chat“ im Modell-Menü, in Prozent, dahinter der
  Knopf (`static/js/connect-context.js`, erst mit dem Menü geladen). Den Knopf gibt es nur, wenn
  der Computer `shorten` meldet, online ist und im Chat gerade nichts läuft. Reißt der Strom, fragt die
  Seite die Unterhaltung, bis `shortening` weg ist.
- 409 `nothing_to_shorten`, wenn keine Sitzung die letzte Antwort enthält (neuer, abgezweigter
  oder gerade gewechselter Chat). `not_shortened`: Das Programm konnte es nicht, der Chat
  geht weiter wie er war.

### Was gerade geschieht

Bis eine Datei von einigen hundert Zeilen geschrieben ist, vergeht eine Minute, und die
Anbieterprogramme melden den Schritt erst danach. Bis dahin kommen vier Zeichen, nur für den, der
zusieht (nicht im gespeicherten Turn):

- `{kind: "status", id: "…/thinks", status: "working", thinking: true}`: Das Modell denkt. Claude Code
  schreibt seine Gedanken nur mit `--thinking-display summarized` mit; Codex fasst sie nicht
  bei jeder Antwort zusammen.
  Claudes Zwischenberichte an den Nutzer kommen ebenfalls als `thinking`-Block, in dieser Einstellung
  ohne Kennzeichen. Eine Nachricht des Modells denkt in einem Block, der Bericht folgt darauf: Ein
  zweiter `thinking`-Block derselben Nachricht gilt deshalb als Text zwischen den Schritten
  (`providers/claude.mjs`) und bleibt im Chat stehen. Ein Bericht ohne Gedanken davor ist nicht
  erkennbar und bleibt eine flüchtige Zeile.
- `{kind: "progress", id: "…/thinking", text: "", growing}`: Der erste Satz eines Gedankens, so weit
  er steht, in ganzen Wörtern. Die Zeile zeigt ihn sofort und lässt ihn an Ort und Stelle wachsen;
  steht ein ganzer Satz (`text`), gilt nur noch der. Eine Nachricht mittendrin räumt die Zeile gleich.
  In der ruhigen Ansicht bleibt der Gedanke über den Schritten stehen, zu denen er führte, bis der
  nächste kommt oder das Modell selbst etwas sagt, und so lange, wie das Lesen dauert
  (`agent-activity.js` `thoughtDwell`). Ein Befehl nennt darunter seinen Zweck (`purpose`, bei Claude
  Code `description`), sonst das, was sich am Programm ablesen lässt.
- `{kind: "status", id: "…/drafting-<n>", status: "working", tool, path?, lines?}`: Es schreibt an
  diesem Schritt (`connect/drafting.mjs`), höchstens alle 0,9 s, nie mit dem Text. Claude Code
  schickt die Stücke eines Aufrufs mit, Codex 0.179.0 schreibt sie nur in sein Protokoll
  (`RUST_LOG`, `codexPiece`); das Protokoll liest allein das Programm. Ändert Codex es, fehlen nur
  Dateiname und Zeilenzahl.
- Der Satz vor einem Schritt wird zur Notiz, sobald er zu Ende ist: Codex kennzeichnet ihn
  mit `phase: "commentary"`. Folgt nichts mehr, war er die Antwort.
  Das separate Protokoll kann einen Werkzeugentwurf schon vor dem letzten
  Wort melden. `ChatGPTTurn` gibt seinen jüngsten Status dann erst nach
  dem Abschluss der Nachricht weiter. Der Entwurf selbst beendet keinen
  Absatz. Mehrere echte Notizen zum selben Schritt bleiben durch einen
  Absatz getrennt, auch wenn die gespeicherte Aktivitätsliste voll ist.
  `Writer.aside`
  setzt beim ersten Senden einer Notiz `noted_at` (ISO 8601 in UTC). Weitere Teile
  derselben Notiz behalten den Wert, auch für die Zeit im gespeicherten Chat.

**Die laufende Ausgabe eines Befehls** (`connect/printed.mjs`): Läuft ein Befehl länger, stehen in
seinem aufgeklappten Schritt die letzten Zeilen, die er ausgegeben hat: dieselbe Aktivität noch
einmal mit `output` und `output_truncated`, höchstens alle 1,5 s und 2.000 Zeichen, ohne Farbcodes
und überschriebene Zeilen. Auch das ist nur live; wer dazukommt, erhält den neuesten Stand, nicht
jeden (`live.mjs`). Codex meldet die Ausgabe Stück für Stück (`item/commandExecution/outputDelta`),
Claude Code erst am Ende; die Seite nennt dort die Laufzeit und behauptet nicht, es komme keine.

**Die fertige Ausgabe eines Befehls** ist, was er ausgegeben hat, nicht der Text, den Claude Code dem
Modell dazu schreibt (`providers/claude.mjs outputOf`). Dieser nennt eine leere Ausgabe „(Bash completed
with no output)“, meldet den Wechsel zurück in den Ordner und bringt von mehr als 30.000 Zeichen nur den
Anfang samt Pfad der Datei, in der das Ganze liegt. Seite und Prüfer bekommen von so einer Ausgabe die
letzten 4.000 Zeichen aus dieser Datei. Schlägt ein Befehl mit so langer Ausgabe fehl, legt Claude Code
keine Datei an und kürzt selbst; dann fehlt auch hier das Ende. Ein Befehl, den ein Stopp oder eine
sofortige Nachricht abbricht, ist `cancelled` und hat keine Ausgabe.

**Der Anbieter antwortet nicht** (`connect/providers/retries.mjs`). Beide Programme fragen von selbst
noch einmal, minutenlang und zum Teil ohne ein Wort. Dauert es länger als einen Moment (ab dem
zweiten Versuch, einer Pause von 2 s oder 45 s Stille nach der Anfrage), kommt `{kind: "status", id:
"…/retry", status: "retrying"}`, und sobald es weitergeht `"working"`. Nach 10 Minuten endet die
Antwort mit `provider_busy` und lässt sich fortsetzen.

**Pläne** (`connect/plan.mjs`): Die Aufgabenliste von Claude Code (`TaskCreate`, `TaskUpdate`) und der
Plan von Codex (`turn/plan/updated`) kommen als dieselbe Aktivität wie der Plan des consens-Agenten:
`{kind: "tool", name: "update_plan", items: [{content, status}]}`, höchstens 20 Schritte zu 200 Zeichen.
Die Liste von Claude Code gehört zur Sitzung und geht über mehrere Fragen; ein neuer Prozess
bekommt sie aus den letzten fünf Turns. Anders als beim consens-Agenten können mehrere Schritte zugleich
`in_progress` sein. Was das Modell neben seiner Liste schreibt, wird zur Notiz, sobald es weiterschreibt und noch
etwas offen ist; ist alles erledigt oder kommt nichts mehr, bleibt es die Antwort. Unter den Aufgaben und
beim Weitermachen zählt die Liste nicht als Schritt, sie ändert keine Datei (`NAMED_WORK`), und in einer
langen Antwort fällt sie nie weg. Streicht das Modell alle Schritte, kommt sie einmal leer
(`items: []`), und die Seite zeigt keinen Plan mehr.

Bleibt die Liste von Claude Code sechs Schritte lang gleich, obwohl noch etwas offen ist, erfährt das Modell
mit dem Ergebnis des nächsten Schritts, was der Nutzer dort noch liest (`ClaudeTasks.behind`, über denselben
Hook `PostToolUse` wie die Anmerkungen der Prüfer). Sonst hakt es am Ende alles auf einmal ab. Helfer von
Claude Code hören das nicht, und Codex hat dafür keinen Weg.

**Mehr Zugriff** (`connect/access_tool.mjs`): Reicht der Ordner nicht, fragt das Modell mit `ask_for_access`
nach dem ganzen Computer. Es schreibt nur `access_wanted` (`{access: "all", reason}`) in den Turn. Die Seite
(`static/js/connect-more.js`) zeigt unter der neuesten Antwort eine Karte; „Erlauben und weitermachen“ hebt
die Stufe desselben Chats und schickt signiert „Weiter“. Ob die Stufe am Computer freigegeben ist, entscheidet
wie immer `access.mjs place`, sonst fragt der Computer zuerst. Das Werkzeug gibt es nur in Chats, die höher
dürfen (`signed`, nicht schon `all`, kein Chat nebenbei), und es sagt nein, wo niemand die Karte sieht
(`raises` in der Nachricht fehlt, geplante Aufgaben).

**Ein anderes Modell als gewählt** nimmt der Anbieter, wenn das gewählte im Plan fehlt oder seine
Schutzregeln greifen (`model_fallback`, `model_refusal_fallback`, `model/rerouted`). Der Turn sagt es in
`agent_settings.rerouted {from, to, why: "unavailable" | "declined"}`, auch nach dem Ende.

**Was das Programm nicht kennt**, stört keine Antwort: Unbekannte Meldungen und Felder werden
überlesen, ein unbekannter Grund macht aus einer fertigen Antwort keinen Fehler. Im Protokoll auf dem Rechner
steht je Art einmal `unknown_event {provider, kind, name}`, nie ein Inhalt (`connect/unknown.mjs`).
Der Name bleibt leer, wenn er kein kurzer Bezeichner ist. Das gilt auch für absolute
Pfade und URLs. Kennungen wie `turn/plan/updated` bleiben lesbar.

**Warum eine Antwort endet** (`connect/providers/faults.mjs`, `chatgptFailure`): Neben den bekannten Gründen
`program_outdated` (das Modell braucht ein neueres Claude Code; für Codex bleibt es
`update_required`, denn das bringt consens mit), `declined` (die Schutzregeln des Anbieters, nicht
fortsetzbar) und `cut_short` (zu lang geworden, fortsetzbar).

**Fragen, auf die Codex nicht wartet** (`delivery: "async"`): Das Werkzeug dafür ist abgeschaltet, weil
niemand antworten könnte. Kommt trotzdem eine, steht sie am Ende der Antwort.

## Laufende Projekte

Ein Programm, das nach der Antwort weiterläuft, meist der Entwicklungsserver eines
Webprojekts: Die KI startet es, der Nutzer sieht es an, auch am Handy. Es gehört dem
Programm und dem Chat (`connect/running.mjs`), nicht der Antwort.

### Starten

Zwei Werkzeuge, gleich für Claude und ChatGPT (`connect/projects_tool.mjs`), in jedem Chat,
der Befehle ausführen darf:

- `start_project {command, title, port?, unrestricted?}` kommt zurück, sobald ein Port auf
  localhost antwortet, nach dem Ende oder nach 60 s mit der letzten Ausgabe. Derselbe
  Befehl, der schon läuft, wird nicht noch einmal gestartet.
- `running_project {project?, stop?}`: Stand, Adresse und letzte Ausgabe, oder beenden.

**Nie mehr Rechte als ein Befehl in diesem Chat.** „Ganzer Computer“: wie jeder Befehl dort.
Sonst auf dem Mac hinter einer eigenen Sperre (`connect/contained.mjs`, `sandbox-exec`):
Arbeitsordner lesen und schreiben, auf localhost horchen, kein Netz, kein anderes
Programm des Computers, keine anderen Dateien des Nutzers; was die KI steuert (`.git`, Regeldateien),
ist nur lesbar. Die Sperre der Anbieter endet mit der Antwort und taugt dafür nicht. Eine
Sperre für Linux und Windows gibt es nicht; dort fragt jeder Start den Nutzer mit dem ganzen
Befehl ([Rückfragen](#rückfragen), `access.stays: true`). Dasselbe geschieht auf dem Mac mit
`unrestricted`. Ein solches Ja gilt einmal, „Immer“ gibt es dafür nicht, nur [Full Auto](#full-auto).

**Derselbe Port.** Ein Chat in [eigener Kopie](#ein-chat-in-eigener-kopie) startet sein eigenes Projekt aus der
Kopie. Hat das des Nutzers oder eines anderen Chats den Port schon und endet es deshalb, startet das
Programm es genau einmal neu, mit `PORT` auf einem freien. Wer seinen Port fest eingetragen hat, endet mit
`port_taken`, und die KI hört das. „Noch einmal starten“ macht es ebenso, auch nach einem Neustart von Connect.

**Enden.** Durch Nutzer oder KI, mit dem Chat, wenn Ordner, Stufe oder Verbindung wegfallen,
mit dem Programm, und nach 2 Stunden ohne Zuschauer und ohne Antwort im Chat (im Akkubetrieb
20 Minuten). Auch wenn das Programm hart beendet wird: Ein kleiner Wächter merkt es daran,
dass seine Eingabe sich schließt (macOS, Linux). Nach einem Neustart des Programms beginnt nichts
von selbst; was ein Absturz übrig ließ, wird an seiner Kennung und Geburtszeit erkannt und
beendet, nie etwas Fremdes.

**Grenzen.** Pro Chat laufen höchstens 3 Projekte. Auf einem Computer mit weniger als
12 GiB Arbeitsspeicher laufen insgesamt höchstens 3 Projekte, ab 12 GiB höchstens 6.
Pro Projekt gelten 200 Prozesse, ein Viertel des Speichers (höchstens 6 GiB) und
65.536 Zeichen Ausgabe. Wird der Speicher des ganzen Computers knapp, gilt
[„Wenn der Rechner kämpft“](#wenn-der-rechner-kämpft). Ein abgestürztes startet nie von selbst neu. Der Computer schläft wie sonst ein, außer
am Netzteil, solange jemand hinsieht.

Die Schnittstelle für andere Teile des Programms: `running.start({chat, command, folder, title,
port?, …}) → {id, title, port, origin, state}`, `running.stop(id, why)`, `running.of(chat)`,
`running.log(id, {tail})`, `running.on("change", chat => …)`.

### Routen

`hello` trägt `projects: 1`, `GET /agent/connect` je Rechner `projects: true`, solange er
verbunden ist und der Server einen App-Host hat (`AGENT_APP_HOST`). Ohne das bietet die Seite
nichts davon an.

- `GET /agent/chats/{chat}/projects` → `{projects: [{id, title, state: starting|up|ended, port,
  since, code?, ended?, command, output, limited, outside?}]}`. `output`: die letzten Zeilen,
  außer es läuft. `code`: `stopped | ended | access | restart | memory | scarce | exposed | unseen |
  port_taken | crashed | finished | failed`
- `POST …/projects/{id}/open {outside?}` → `{view, key, limited}`,
  `POST …/projects/{id}/again` → `{id, projects}`: beide immer mit
  [Unterschrift](#unterschrift), auf jeder Stufe. Das eine zeigt, was in Dateien des Nutzers
  steht, das andere führt einen Befehl aus. `again` nimmt die Rechte, die der Chat jetzt hat.
- `POST …/projects/{id}/close {view}`, `POST …/projects/{id}/stop` → `{projects}`
- `GET /tasks` trägt `projects: {chat: [...]}`: im ersten Frame alle Chats mit Projekten,
  danach nur geänderte, ohne Befehl und Ausgabe. Temporäre Chats stehen nie darin.
- In der Antwort steht ein Schritt `{name: "start_project", project: {id, title}, command}`.
- Ablehnungen: 404 `project_gone`, 409 `project_over`, `many_here`, `many`, `not_allowed`,
  `folder_gone`, 503 `view_unavailable`, `shut`

### Ansehen

```
Seite     POST …/projects/{id}/open, unterschrieben    → Computer: {view, key}
Seite     POST /connect/views {device_id, view, key, framed, path?} → Server: {url}
Rahmen    GET <url>  (App-Host, /__consens/open)       → Cookie, dann das Projekt
Computer  WS /connect/view  (eigene Leitung, nur solange jemand hinsieht)
```

- **Der Computer entscheidet.** `view` (64 Hex-Zeichen) ist eine Freigabe für genau ein Projekt;
  nur er kennt sie und fragt sie bei jeder Verbindung ab, samt der Frage, ob auf dem Port gerade ein Prozess
  dieses Starts horcht. Vor der ersten Datenübertragung prüft Connect anhand beider Adressen
  und Ports, ob ein Prozess dieses Starts die TCP-Verbindung angenommen hat. Das gilt auch bei
  umbenannten Kindprozessen. Der TCP-Aufbau darf fünf Sekunden dauern, der gesamte Vorgang
  einschließlich Prozessprüfung zwölf Sekunden. Dauert es länger, kann auch bei einem laufenden
  Projekt eine einzelne Datei fehlen. Bei einem Neustart unter derselben Projekt-ID braucht die Seite
  eine eigene Freigabe. Der Server gibt sie verschlüsselt als Cookie des App-Hosts an den
  Browser zurück und merkt sich nichts. Unbenutzt endet sie nach 30 Minuten, sonst nach 12 Stunden,
  dazu mit dem Gerät, dem Projekt und seinen Rechten.
- **Nur auf dem App-Host**, nie unter der Adresse von consens.io, und nur consens.io darf ihn
  einrahmen (`frame-ancestors`). Das Cookie im Rahmen ist `Partitioned`; Cookies des Projekts
  bekommen dieselbe Marke. Ein Browser hat dort eine Ansicht zugleich, eine andere löst sie ab.
- **HTTP und WebSocket**, auch die Verbindung, über die ein Entwicklungsserver Änderungen
  meldet. Das Projekt sieht Anfragen wie von einem Browser auf demselben Computer. Weiterleitungen
  auf eine eigene Adresse bleiben auf dem App-Host; führt eine woanders hin, steht im Rahmen eine
  Seite mit dem Link statt des Ziels.
- **Zwei Rahmen ineinander:** Der äußere (`mount` in `project-view.js`) ist leer und gehört zur
  Seite; seine Regel lässt den inneren mit dem Projekt nur auf den App-Host. Die Regel von `/app`
  allein genügt nicht, sie erlaubt für die Anmeldung weitere Adressen.
- **Für Spiele** erlaubt der innere Rahmen, die Maus zu fangen, Vollbild, Gamepad und die Lagesensoren
  des Handys. Kamera, Mikrofon und Ortung bleiben aus, Ton beginnt erst mit einem Klick in die Seite.
- **Hinter der Sperre** (Stufe „Ordner“) lädt die Ansicht auch im Browser nichts von anderen Adressen, sonst könnte eine Seite
  hinaustragen, was ihr Server gelesen hat. `open {outside: true}` hebt das für dieses Projekt auf,
  wenn der Nutzer es will.
- **Die Leitung.** `WS /connect/view` mit dem Token des Rechners, aufgebaut vom Computer mit der
  ersten Ansicht, abgebaut mit der letzten; der Server sagt `ready`. Binär, je Nachricht ein
  Rahmen: Art (1 Byte), Verbindung (4 Byte, big-endian), Inhalt bis 32 KiB.

  | Server → Rechner | Rechner → Server |
  | --- | --- |
  | 1 `OPEN` (`view`), 2 `DATA`, 3 `END`, 4 `CLOSE`, 5 `ALLOW` (Bytes), 6 `PING` | 16 `OPENED` `{port, limited, packed}`, 17 `REFUSED` (Grund), 2–5 ebenso, 20 `PONG` |

  Jede Seite schickt je Verbindung nur, was die andere mit `ALLOW` freigegeben hat; langsames Lesen
  hält so den Entwicklungsserver auf statt Speicher zu füllen. Was das Projekt sagt, kommt gepackt
  (`packed`: ein Deflate-Strom je Verbindung, nach jedem Stück geleert), weil ein Heimanschluss
  hinauf viel enger ist als herunter. Eine eigene Leitung, damit eine
  große Seite keinen Chat aufhält.
- **Grenzen** je Rechner 48 Anfragen und 16 WebSockets, je Prozess des Servers 320
  Verbindungen und 60 Leitungen, je Konto 3 GB in der Stunde. Gelesen werden je Leitung höchstens
  4000 Rahmen in der Sekunde. Reißt die Leitung, wartet eine
  Anfrage 4 s auf die neue.

Server: `app/services/connect_views.py` (Leitung, Freigabe), `connect_view_pages.py` (was im
Rahmen anders ist und die eigenen Seiten darin, in der Sprache der App), `agent_app_proxy.py` (HTTP und WebSocket, geteilt mit den Apps der
Arbeitsplätze). Programm: `connect/view.mjs`, `connect/hosting.mjs`. Tests:
`tests/connect/running.test.mjs`, `tests/connect/hosting.test.mjs`, `tests/test_connect_views.py`,
`tests/js/connect-projects.test.mjs`, `tests/js/project-point.test.mjs`,
`tests/e2e/test_connect_projects_frontend.py` und der ganze Weg mit Server, Programm und Browser
in `tests/e2e/test_connect_projects_real.py`.

### Auf der Seite

- **Unter der Antwort**, die das Projekt gestartet hat, steht eine Zeile mit Name, Stand und
  „Ansehen“ (`static/js/connect-projects.js`, `App.connectProjects`). In
  [der Leiste](#die-leiste-am-chat) steht je Projekt eine Zeile. Von selbst öffnet sich nichts.
- **Die Ansicht** ist eine Ebene der Leiste (`static/js/project-view.js`, `App.projectView`): die Seite
  im Rahmen, dazu zurück, neu laden, zeigen, Handybreite (am Handy: Desktopbreite), eigener Tab und beenden. Neben dem
  Chat wird die Leiste dafür breiter (`--agent-panel-width`), am Rand ziehbar; der Chat behält
  mindestens 420 px, die Breite merkt sich der Browser. Schmaler als 1100 px zeigt sie die Seite
  verkleinert, nicht umgebrochen. Am Handy füllt sie den Bildschirm, ein Wischen vom linken Rand
  führt zurück.
- **Was dazwischenkommt**, steht dort mit dem nächsten Schritt: startet noch, beendet (Grund,
  letzte Zeilen, „Neu starten“ samt Befehl), nicht mehr da, Computer nicht erreichbar, Gerät
  noch nicht erlaubt, lädt ungewöhnlich lange, in einem anderen Fenster offen, zu viel geladen,
  Browser ohne Cookie im Rahmen (dann der eigene Tab). Eine stehende Seite
  bleibt mit dem Namen des fehlenden Computers lesbar. Eingaben sind gesperrt. Beim Wiederverbinden
  fragt die Ansicht den Projektstand ab, auch in temporären Chats. Läuft das Projekt seit derselben
  Startzeit, bleibt die fertige Seite stehen. Eine unterbrochene Seite lädt am letzten Pfad erneut.
  Ist das Projekt beendet, erscheint der Grund. Das Aufwachen startet keinen Befehl.
  Läuft die Freigabe ab, holt die Seite einmal
  eine neue; ein Entwicklungsserver, der gerade neu beginnt, wird viermal abgewartet.
- **Tabs.** Kann der Rechner den [Browser neben dem Chat](#der-browser-neben-dem-chat), stehen oben dessen Tabs, das Projekt
  ist einer davon.
- `GET /agent/connect` sagt über einen Rechner ohne Verbindung nicht, ob er Projekte zeigen kann;
  die Seite merkt sich, was er zuletzt konnte.

### Draufzeigen

„Auf etwas zeigen“ umrandet, was unter der Maus liegt; ein Klick legt die Stelle über das
Eingabefeld. Am Handy wählt ein Tippen und „Kommentar“ bestätigt. Die Stelle verhält sich wie eine
[Anmerkung zu geänderten Zeilen](#geänderte-zeilen-kommentieren), nur dass sie ohne eigene Worte
mitgehen kann, und geht ebenso erst mit der nächsten Nachricht hinaus, also mit deren Unterschrift.

```
Parts of the running project, as its page shows them:

[1] "In den Warenkorb", on the page /sorten of “Kaffee-Shop”
|  element: <button>, role button
|  selector: #buy
|  size: 180 × 48, at 32, 290 of a view of 1280 × 800
|  source: src/components/Buy.vue, line 12, component Buy
↳ Anmerkung
```

- Stehen Zeilen und Stellen zusammen, heißt die erste Zeile `Comments on changed lines and parts
  of the running project:`.
- `static/js/project-point.js` steht als erstes Skript in jeder HTML-Seite im Rahmen, nie in einem
  eigenen Tab. Es redet nur mit der Seite von consens.io ganz außen, über einen Kanal
  je Seite, und lässt nichts in der Seite zurück. Die eigenen Regeln der Seite (CSP) bleiben, wie sie
  sind: Hat sie eine Nonce, trägt das Skript sie, und wo kein Skript laufen darf, geht das Zeigen nicht.
- Was in einem Feld steht, liest es nie; es nennt nur dessen Beschriftung.
- `source` kommt aus dem, was Entwicklungsstände von React, Vue, Svelte und Astro am Element
  hinterlassen. React 19 kennt nur die Datei, die Zeile fehlt dann. Vom Pfad geht nur der Teil im Projekt mit.
- Alles ist Text einer fremden Seite: gekürzt, ohne Steuerzeichen, jede Zeile mit `|` davor.

## Verbindung prüfen und reparieren

`doctor.mjs` liefert die gemeinsamen Prüfungen für Terminal und Seite. `GET /doctor` antwortet mit
`{checks: [{id, state, key, values, repair?, target?}]}`. Der Zustand ist `ok`, `warn`, `fail` oder `info`.
Der optionale Parameter `key` nennt den Browser wie bei `GET /access`. Ohne ihn bestätigt der Rechner
keine Freigabe für diese Seite. `id` grenzt eine Nachfrage auf eine Prüfung oder einen Anbieter ein.
Die laufende Leitung belegt die Erreichbarkeit. Das Terminal kann auch ohne Leitung fragen und nennt
zusätzlich die lokal zurückgehaltenen Projektkopien. Ihre Namen und die Kontoadresse bleiben dort.

Die Prüfung liest die Kopplung, die letzte Versionsmeldung, den Zustand des Dienstes bzw. den von der
Desktop-App gemeldeten Autostart, die Browserfreigabe, freien Platz und Ruhezustand am Netzteil.
Je freigeschaltetem Abo zeigt sie Installation, Versionsverträglichkeit, Anmeldung, Modelle und Limit.
Es zählt nur eine vom Anbieter gemeldete Zeit. Die Prüfung startet kein Anbieterprogramm, holt keine
Zugangsdaten und verbraucht kein Abo. `GET /agent/connect?diagnosis=1` liest die Rechnerliste, ohne die
gewöhnliche Nachricht `refresh` auszulösen. Im Terminal melden ein fehlgeschlagener
Kontowechsel und eine veraltete Modellliste den Fehler jeweils einmal mit
Ausrufezeichen und Rückgabewert 1, auch bei weiter nutzbarem Konto.

`POST /doctor/repair {id, target?, proof}` verlangt immer die [Unterschrift](#unterschrift) eines erlaubten
Browsers. `repair.mjs` prüft die Kennung und den aktuellen Stand. `service` fragt `Service.repair()`,
`<anbieter>.install` den eigenen Installer, `.update` den Aktualisierer des Anbieters, `.models` und
`.refresh` die Statusabfrage dieses Anbieters, `.login` und `chatgpt.switch` die Anmeldung.
Der Browser liefert weder einen Befehl noch einen Pfad. Ein Klick ändert nie die Zugriffsstufe.
Keine Reparatur beendet eine Antwort. Ein blockierter ChatGPT-Wechsel meldet `provider_busy`
am Anmeldeversuch, andere Reparaturen bei Arbeit `409 busy`, bei unbekannter Kennung
`422 invalid_request`. Eine erledigte Reparatur gibt die geprüfte Zeile zurück. Bleibt ein Download
oder eine Anmeldung offen, kommt der Zwischenstand. Die Seite liest jeweils alle Zeilen dieses
Anbieters nach. Bei einem Verbindungsabbruch wechselt sie zur Offlinehilfe. Diese zeigt für ältere
Programme `run` und `doctor`. Hinweise zur Desktop-App erscheinen nur bei bekannter Desktop-Installation
und passendem Download. Die Kontoprüfung nennt mit `checked_at` den Stand des letzten Abrufs.
Für `claude.update` unterschreibt der Browser auch `target` aus der angezeigten Versionszeile.
Bei Claude Code nutzt die Reparatur den Installer, wenn er den ursprünglichen Installationsweg
eindeutig erkennt. Andernfalls bleibt es bei der Anleitung. Die Seite wählt keinen Paketmanager aus.

Einige Kennungen führen stattdessen zur vorhandenen Oberfläche. `approve` öffnet den Zahlenvergleich
mit Bestätigung auf dem Rechner. `settings` nennt die Systemeinstellung für den App-Start.
`pair` und `update` führen zur Einrichtung. Für Claude Code bleibt die Anmeldung auf dem Rechner.
`.another` gibt ein verfügbares Abo zuerst an den offenen Dialog (`connectSetup.usePlan`).
Andernfalls wählt die Seite das Abo oder öffnet die Auswahl. Es geht keine Nachricht hinaus.

## Das Programm im Einzelnen

**Auf der Platte** (`~/.consens`): `node/`, `app/` (Programm und seine Fassungen),
`bin/consens-connect`, `accounts/<Konto>/chats/`, `chatgpt/` (Anmeldung bei OpenAI),
`programs/` (Codex, rund 150 MB, erst bei der ersten ChatGPT-Anmeldung), `changes/` (Kopien für
[„Geänderte Dateien“](#geänderte-dateien), höchstens einen Tag), `skills/` (Kopien
[eingeschalteter Skills](#eigene-skills-und-werkzeuge)), `device.json`,
`left.json` (nur nach einem Trennen, das nicht löschen konnte),
`settings.json`, `usage.json` (Verbrauch der Abos, wie zuletzt gehört), `usage_history/` ([Nutzung](#nutzung)), `connect.log` (Ereignisse, Codes und Zufallskennungen, nie Inhalte).
`tmp` ist ein Verweis auf einen Ordner in `/tmp`: Claude Code weicht bei Pfaden über
33 Zeichen auf einen fremden Ordner aus, den seine Sandbox dann verbietet. Er
entsteht mit der ersten Frage und geht mit dem Programm; nach einem Absturz räumt der
nächste Start genau den Ordner weg, auf den der Verweis zeigt.
Jede Anbietersitzung bekommt darin einen exklusiv angelegten Ordner. Dadurch kann das
Aufräumen nach einer Anmeldung oder Prüfung keine gleichnamige laufende Sitzung treffen.

**Speicher prüfen** mit `consens-connect doctor`. Der Bericht nennt Ort und Dateigröße der
Sicherungen im Ordner `recovery` des verbundenen Kontos. Sicherungen im Projekt oder seinem
Git-Verzeichnis zählen separat. Der Bericht nennt den freien Platz für
Connect-Daten (`CONSENS_HOME`, auch `--home`), Chatverläufe des verbundenen Kontos
(`accounts/<Konto>/chats`) und Arbeitsdateien (`CONSENS_FILES`, sonst `~/consens`).
Connect folgt Ordnerverweisen und misst für noch fehlende Ordner am nächsten vorhandenen
Elternordner. Fehlen dort die Rechte zum Anlegen, bleibt der Platz unbekannt. Das gilt
auch bei einem defekten Verweis oder fehlender Messung. Ein fehlendes Laufwerk kann der
Bericht nicht von einem neuen Ordner unter einem beschreibbaren Elternordner unterscheiden.
Wie bei der Auslastung warnt Connect unter 10 GiB, bei kleinen Laufwerken unter 10 %.
Die Messung ist keine Schreibprobe und erfasst keine zusätzlichen Kontingente.

Eine fehlende `settings.json` ist normal. Connect folgt Verweisen auf die Datei. Ist sie
unlesbar oder beschädigt, meldet Connect das und prüft die übrigen Punkte weiter.
Es unterscheidet unlesbare oder unvollständige Verbindungsdaten von einer fehlenden
Verbindung. Es legt keine Ordner an, liest für die Messung
keine Projektdateien und ändert weder Einstellungen noch Anmeldungen. Bei laufendem Dienst
zeigt der Bericht dessen letzten Stand zu den Anbietern. Ein aufgebrauchtes Limit allein
ist kein Installationsfehler. Ohne Dienst prüft der Bericht nur, ob Claude Code zu finden ist
und ob eine Anmeldung für ChatGPT hinterlegt ist. Er startet kein Anbieterprogramm.

**Nach einem harten Ende** (Absturz, Strom weg) räumt der nächste Start auf, bevor er eine
Leitung öffnet oder etwas beantwortet:
- Claude Code und Codex überleben das Programm und arbeiten zu Ende, was sie begonnen
  hatten. Sie werden an dem Ordner erkannt, auf den `tmp` noch zeigt, und beendet; erst danach
  verschwindet der Verweis. Sonst schriebe nach „Weiter“ ein zweites Programm in denselben
  Dateien. Unter Windows lassen sie sich so nicht finden.
- Ein gelöschter Chat heißt zuerst `<id>.gone` und geht dann. Was davon liegen blieb, geht jetzt.
- Jede Datei entsteht unter `<Name>.<PID>.<Zufall>` und bekommt ihren Namen erst fertig.
  Unfertige einer PID, die es nicht mehr gibt, gehen ebenfalls.

Beim Schreiben steht der Turn immer vor seinem Chat auf der Platte. Was die Platte nicht nimmt,
wartet im Speicher und hält nur seinen eigenen Chat auf.

**Werkzeuge für Helfer.** Beide Anbieterprogramme erreichen Helfer über einen eigenen
MCP-Server im Programm (`connect/tools.mjs`), nur auf `127.0.0.1`, mit zufälligem Port
und den Werkzeugen des Programms (`toolbox.mjs`). Für Helfer sind es fünf: `delegate` gibt Aufgaben ab und wartet, `wait_for_helpers`
wartet weiter, `message_helper {helper, message}` reicht einem Helfer etwas nach,
`stop_helper {helper}` beendet ihn, `review_helper {helper, model?, depth?}` [lässt sein Ergebnis prüfen](#einen-helfer-prüfen-lassen). Jede geöffnete Sitzung hat ein eigenes Token, das
zu ihrem Chat gehört und mit ihr endet; falsches Token, fremder `Host` und jeder `Origin`
werden abgelehnt. Helfer bekommen diese Werkzeuge nicht, es gibt also nur eine Ebene.
- Eingabe `{tasks: [{title, task, model?}], up_to?, together?}`, `model` wie `model_id`, sonst das Modell des
  Chats. Geprüft wird der ganze Aufruf, bevor etwas beginnt. Die Beschreibung nennt den
  Vertrag (nur auf Bitte des Nutzers) und sonst nur Fakten, darunter die Modelle, die die Abos gerade bieten, und dass ein mit @ genanntes
  Modell von consens das Netz liest, aber keine Dateien dieses Rechners.
- **Was der Nutzer will, liest das Modell aus seinen Worten**, kein Wortfilter: `up_to` (1 bis 16) steht
  für mehr oder weniger als vier Helfer, `together` dafür, dass sie sich schreiben. Ohne sie bleibt es bei vier, die
  einander nicht schreiben. Der Wunsch gilt für den ganzen Chat, bis der Nutzer etwas anderes
  sagt: Er steht als `helping` in `chat.json` und als Tatsache hinter jeder weiteren Nachricht an das
  Modell, übersteht also Zusammenfassen, Neustart, Abzweigen und Anbieterwechsel.
- **Pro Antwort sind bis zu 16 Helfer möglich.** Sie können bei ausreichend freiem Speicher
  gleichzeitig arbeiten. Alle Ergebnisse teilen sich 36.000 Zeichen, und der Eintrag mit allen Helfern geht mit
  jedem Schritt neu an die Seite, die auch in älteren Fassungen 16 davon liest.
- **`message_helper` an einen Helfer, der fertig ist,** startet seine nächste Runde und kommt sofort
  zurück. Ausstehende Berichte kommen in Reihenfolge bis zur Textgrenze mit,
  auch nach mehreren Nachfragen des Nutzers. `wait_for_helpers` wartet dann auf ihn. Nicht weiter
  gehen gestoppte, Modelle von consens und solche, deren Abo am Limit ist.
- **Mit `together` haben Helfer zwei eigene Werkzeuge:** `helpers_at_work` (wer woran arbeitet)
  und `message_helper` (einem anderen etwas sagen, höchstens 4.000 Zeichen). Wer die anderen sind, steht
  hinter ihrem Auftrag. Eine Nachricht unter Helfern weckt nie einen, der fertig ist, und jeder hat 20
  je Runde. Deshalb können zwei sich nicht endlos beschäftigen. Helfer
  mit einem Modell von consens stehen in der Liste mit dem Zusatz, dass ihnen niemand etwas sagen kann.
- Zurück kommt je Helfer sein letzter Text oder der Grund, zusammen höchstens 36.000
  Zeichen; was kurze Texte übrig lassen, bekommen die langen. Beide Programme reichen davon bis zu 25.000 Token an ihr Modell weiter.
- **Das Token steht in einer Datei (0600) im Ordner des Chats unter `~/.consens`**, nie in
  Argumenten und nicht in der Umgebung, die auf dem Mac jedes Programm desselben Nutzers
  lesen kann. Befehle in der Sandbox dürfen dort nicht lesen und `127.0.0.1` nicht
  erreichen. Wer es trotzdem hätte, könnte auf diesem Computer, solange in diesem Chat
  eine Antwort läuft, die noch freien Helfer dieser Antwort starten: in demselben Ordner,
  mit denselben Grenzen, auf Kosten des Abos und für den Nutzer sichtbar. Er bekäme ihre
  Texte, aber weder den Chat noch einen Zugang.
- **Bei einer Nachricht des Nutzers oder eines anderen Projektchats endet das Warten.**
  Der Aufruf meldet nur den Eingang. Die Nachricht selbst nennt ihren Absender. Ein
  Anbieterprogramm gibt seinem Modell die Nachricht erst zwischen zwei Schritten, und
  Warten ist ein Schritt, der eine Stunde dauern kann. Der Aufruf kommt mit dem zurück,
  was fertig ist, und der Agent wartet danach weiter, reicht etwas nach oder stoppt.
  Gemessen: gelesen nach 76 ms (Claude Haiku) und 12 ms (GPT-6-Luna) statt nach dem Ende
  aller Helfer. Jedes Ergebnis kommt einmal; was beim Ende der Antwort noch läuft, endet
  mit ihr. Ein Abo am Limit fragt der Agent kein zweites Mal (`limit_reached`).
  Auch ein volles Zeitfenster, das erst beim Öffnen des Helfers bekannt wird,
  verhindert den Versand. Das gilt ebenso für `message_helper`. Auch wenn der
  Anbieter kostenpflichtige Zusatznutzung erlaubt, zeigt die Modellliste dem
  Agenten das volle Fenster an. Ein laufender Helfer kann weiterarbeiten.
  Solange das Abo keine Ablehnung gemeldet hat, kann der Nutzer selbst
  einem fertigen Helfer schreiben. Eine nach der Ablehnung gestartete
  erfolgreiche Anfrage auf diesem Konto zählt auch mit Zwischentext
  und schon während das Programm noch schließt. Sie erlaubt dem Helfer, vor
  der geschätzten Freigabe auf Wunsch weiterzuarbeiten, sofern kein Fenster
  mehr voll ist. Wiederholte Meldungen desselben Limits während des Laufs
  und beim Abschluss verwerfen keinen inzwischen angeforderten Versuch.
- **Wartezeit.** Sonst bleibt der Aufruf offen, bis alle fertig sind. Der Server antwortet sofort
  mit einem offenen Strom und gibt alle 15 s ein Lebenszeichen, denn Claude Code bricht
  einen stummen Aufruf nach 5 Minuten ab, Codex jeden nach 60 s. Beide sind auf 24 Stunden
  gestellt (`timeout`, `tool_timeout_sec`). Wie lange ein Helfer still sein darf, sagt
  allein die Regel „Stille“; für die wartende Antwort ruht sie. Legt das
  Anbieterprogramm auf, enden die Helfer dieses Aufrufs, außer bei einem
  [Halt des Prüfers](#anhalten-und-hinweise-während-der-arbeit).
- **Plätze.** Helfer gehen durch dieselbe Schlange wie alle Aufgaben, vor den neuen. Der fünfte
  und jeder weitere einer Antwort steht hinter den anderen Fragen des Nutzers. Eine
  Antwort, die auf Helfer wartet, belegt keinen Platz, ihr Speicher zählt weiter. Warten
  alle, ist immer Platz für einen Helfer, sonst warteten sie ewig aufeinander. Danach
  arbeitet die Antwort sofort weiter, auch wenn es kurz einer mehr ist als vorgesehen: Ihr
  Programm lebt ja noch.
- Gemessen am 2026-12-22 auf dem Mac des Betreibers: vom Aufruf bis zum Start von vier
  Helfern 0,05 bis 0,1 s, meist Schreiben auf die Platte; bis zum ersten Wort eines Helfers
  rund 1 s (Claude Haiku) und 2,6 s (GPT-6-Luna, kurze Denkstufe). Claude Haiku mit je
  einem Helfer beider Abos: drei Programme, zusammen höchstens 442 MB.

**Modell und Dateien.** Die Anweisungen jeder Sitzung nennen das ausgewählte
Modell mit Anzeigenamen und Kennung des Anbieters. Ändert sich einer der beiden
Werte, bekommt auch ein fortgesetzter Chat die passende Angabe. Dateien aus
dem Chatordner erscheinen nach der Antwort am zugehörigen Turn. Die Oberfläche
erkennt auch bei älteren Chats SVGs am MIME-Typ und zeichnet sie als Bilder.
Was die KI im Text zeigt, steht [dort](#bilder-in-der-antwort).
HTML-Dateien bis 2 MiB öffnet sie im isolierten Rahmen für HTML aus Antworten.
Die Seite erhält den Inhalt im Browser per Nachricht. Die Leitung liefert SVG
und HTML nur als Download. Einzelne Dateien kann die Oberfläche auf dem
Computer nicht löschen.

**Verbrauch.** Eine Antwort kann den Stand ihres Abos mitbringen. Fenster, die
der Anbieter dabei weglässt, bleiben. Bei Claude fragt das Programm außerdem einmal nach dem Start,
nach einer Anmeldung und auf `POST /usage`, höchstens einmal in der Minute, nie von
selbst im Takt: Claude Code holt den Stand dann selbst (`get_usage` des Agent-SDK, dort
als vorläufig bezeichnet), ohne ein Modell zu fragen. Läuft schon eines, antwortet
dieses, sonst eines, das danach endet. Bei ChatGPT gibt die Anmeldung für fremde Programme
den Stand nicht her (Codex verweigert damit `account/rateLimits/read`). Hat der Nutzer aber
Codex selbst installiert und lassen sich Benutzer und Workspace **beide** eindeutig zuordnen, fragt das Programm
dieses Codex, im gleichen Takt wie Claude: unverändert gestartet als `codex app-server`, in
seinem eigenen Ordner, nur mit `account/read` und `account/rateLimits/read`, ohne Modell und ohne
Kosten. Antworten laufen darüber nie. Codex 0.179.0 liefert in
[`account/read`](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/app-server-protocol/schema/typescript/v2/GetAccountResponse.ts)
die Benutzerkennung `userId`, im
[Konto](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/app-server-protocol/schema/typescript/v2/Account.ts)
aber nur den Namen des Workspace. Name und Mailadresse reichen für die Zuordnung nicht aus.
Ohne Messwert meldet die Oberfläche fehlende Angaben und verlinkt auf die
[Verbrauchsseite](https://chatgpt.com/settings/usage).
Auch nach dem Ende einer Antwort zählt eine Meldung des noch aktiven Programms.
Hat sich inzwischen jemand anderes angemeldet, zählt nichts mehr, was eine Antwort des vorigen
Kontos meldet, weder Fenster noch Limit (`Runs.current`). Das gilt auch nach der Rückkehr
zu diesem Konto. Eine laufende Abfrage blockiert die erste Messung der nächsten Anmeldung
nicht und darf keine zwischenzeitlich eingetroffene Messung überschreiben.
Entfällt ein Anbieter in `welcome`, endet seine laufende Limitabfrage. Dasselbe gilt
für alle Anbieter bei `disabled`, `revoked` und beim Pausieren der Desktop-App.
Ein eigens zur Messung gestartetes Programm wird beendet. Bei einer bestehenden
Sitzung beendet Connect das Warten auf die Messung. Späte Meldungen verfallen.
Eine noch offene ChatGPT-Anmeldung wird bei Entzug oder Pause abgebrochen. Bei der Rückkehr prüft Connect das Konto erneut,
bevor es die gespeicherte Messung anzeigt.
Leere Meldungen und Werte für einzelne Modelle aktualisieren den Zeitstempel
des Abos nicht. Fehlen die Messwerte, verlinkt die Oberfläche die Verbrauchsseite.
Aus der Anzahl der verwendeten Tokens lässt sich das Restkontingent nicht ableiten.

**ChatGPTs Limit für andere Apps.** Je App gibt es einen Deckel auf dem Limit des Abos, einstellbar in ChatGPT
unter „App limits“ ([Hilfe](https://help.openai.com/en/articles/20001542-using-your-chatgpt-plan-in-other-apps-and-sites),
[Fehler](https://developers.openai.com/siwc/token-sharing-open-source/errors-and-recovery)). Codex im Terminal kann also
weitergehen, consens nicht. Dasselbe Bild gibt ein zweites ChatGPT-Konto, deshalb nennt die Karte das angemeldete. Eine Zeit nennt OpenAI
nicht, und aus dem Abo ablesen darf man sie nicht. In einem laufenden Strom kommt statt des Codes nur ein Satz an („Subscription
Sharing usage limit“), und Codex fragt trotzdem fünfmal nach. `chatgpt.mjs` erkennt ihn beim ersten Mal, bricht ab und
endet mit `limit_reached` ohne `resets_at`; die Karte führt zur
[Verbrauchsseite](https://chatgpt.com/settings/usage), wo man es ändern kann, und zu „Anderes Konto verwenden“.
„Anderes Konto“ ruft nur `/providers/chatgpt/login` auf. Die Anmeldung beginnt mit
[`dynamic_agent_client`](https://developers.openai.com/siwc/token-sharing-open-source/profiles-and-sessions)
ohne Kontohinweise, auch wenn erst der Abruf der Modelle mit 403 endete. Die Kennung des Computers bleibt.
Erst nach Prüfung der neuen Anmeldung wechselt der aktive Eintrag unter derselben Sperre wie die
Token-Erneuerung. Die alte lokale Token-Datei geht dann weg. Bei Abbruch bleibt ein nutzbares Konto erhalten.
Ein ausdrückliches Abmelden ist ein getrennter Auftrag, der den Zugang bei OpenAI widerruft.
Ein fehlender Scope oder `chatpass_v2_scope_not_authorized` ergibt `plan_permission`.
[OpenAI unterscheidet bei einer Ablehnung](https://developers.openai.com/siwc/token-sharing-open-source/errors-and-recovery)
Konto, Workspace und Richtlinie nicht verlässlich. Dafür bleibt `not_eligible`.

**Volle Platte.** Läuft das Programm schon, zeigt es die Chats weiter; eine neue Frage
endet mit `disk_full`. Startet es erst, wartet es, bis Platz für seine Sperre ist. Trennen geht
auch dann: Lässt sich das Token hier nicht löschen, nimmt consens es zurück. Vor einem Schritt,
der sich nicht zurücknehmen lässt (Token bei
OpenAI erneuern, Computer koppeln), belegt es den Platz für das Ergebnis und lässt den
Schritt sonst sein. Ein Token, der einmal gilt, wird nie ein zweites Mal gesendet: Der
neue gilt, sobald OpenAI geantwortet hat, auch wenn er noch nicht an seinem Platz liegt.

**Entfernen.** `consens-connect uninstall` nimmt nur, was das Programm selbst angelegt
hat, nach genauem Namen, und den Dienst nur, wenn er zu dieser Installation gehört.
Alles andere in `~/.consens` bleibt. Sicherungen bleiben immer, auch wenn die Chats gehen: Es löscht dann je Konto
alles außer `recovery/` und, solange anderswo Sicherungen liegen, `backups/`. Am Ende nennt es jeden Ort. Installer,
Update, Trennen und Kontowechsel rühren `accounts/` nicht an. Windows kann die Laufzeit noch kurz nach
dem Dienstende sperren. Bei einer solchen Sperre wiederholt Connect das Entfernen unter `node/` begrenzt. Läuft
Connect selbst aus diesem Ordner, räumt PowerShell nach dem Ende des Prozesses auf. Entfernen und Trennen auf dem Computer
nehmen ihn mit `DELETE /connect/device` (Geräte-Token) auch auf consens.io von der Liste.
Das versucht das Programm einmal und höchstens 3 s lang; lokal ist er in jedem Fall
getrennt. Klappt es nicht, sagt es in einem Satz, dass er noch in den Einstellungen steht.
Lässt sich das Token nicht löschen, weil ein anderes Programm `device.json` festhält, steht
in `left.json` der SHA-256 des Tokens, das nicht mehr gilt: Damit verbindet das Programm nie
wieder, und der nächste Start holt Löschen und Abmelden nach. Geht auch das nicht und ist
consens nicht erreichbar (`unfinished`), zeigt das Menü „Trennen nicht abgeschlossen“ und
versucht es beim Öffnen und auf Klick erneut.

**Claude Code gehört dem Nutzer.** Es muss 2.1.345 oder neuer sein; ältere übergehen
Einstellungen, die Dateien und Befehle im Ordner halten. Fehlt es, ist der Stand
`absent`, ist es zu alt, `error` mit `update_required`. Ein vorhandenes ersetzt consens nie.

**Aktuell bleibt es von selbst** (`vendor.mjs ClaudeKeeper`). Claude Code aktualisiert sich nur, wenn jemand es im
Terminal offen hat; wer es nur über consens nutzt, bekäme nie ein neues, und neue Modelle liefen
irgendwann nicht mehr. Deshalb ruft das Programm höchstens einmal am Tag dessen eigenes `claude update` auf, wenn
gerade nichts läuft; ist es zu alt oder verlangt ein Modell ein neueres, höchstens einmal in der Stunde. Nur für die
Installation des Anbieters, die sich auch sonst selbst aktualisiert (`~/.local/share/claude/versions`), nie für eine aus
Homebrew oder npm, nie als root, und nie, wenn der Nutzer Updates abgeschaltet hat (`DISABLE_AUTOUPDATER`,
`DISABLE_UPDATES` in der Umgebung oder in `~/.claude/settings.json`). Eine Antwort, die läuft, behält ihre Fassung.
Codex kommt mit consens und wird mit ihm neu: Seine Fassung ist geprüft.

#### Claude Code einrichten

Fehlt es, holt „Installieren“ es auf den Rechner (`connect/vendor.mjs`):

- **Der Weg des Anbieters:** das unveränderte Installationsprogramm von Anthropics Adresse
  (`install.sh`, unter Windows `install.ps1`), dasselbe wie auf dessen Einrichtungsseite. consens
  liefert nichts davon mit und reicht nichts durch. Unter macOS und Linux wird das Skript erst
  ganz geholt und dann gestartet, damit ein abgerissener Download nicht zur Hälfte läuft.
- **Nur auf Klick.** Der Rechner nimmt den Auftrag nur von einem erlaubten Gerät an, unterschrieben und mit
  eingeschaltetem Schutz, wie alles, was dort etwas ändert.
- **Ohne Administratorrechte,** nur für den angemeldeten Nutzer (`~/.local/bin`). Läuft das
  Programm als root, lehnt es ab.
- **Nie über etwas, das da ist:** weder über ein gefundenes Claude Code noch über eine Datei an der
  Stelle, an der es landen würde.
- **Stand:** `installing`, danach der gewöhnliche. Geht es nicht, wieder `absent` mit dem Grund in
  `detail`: `provider_busy` (Anthropic nicht erreichbar), `disk_full`, `provider_error`,
  `cancelled` (15 Minuten oder das Programm ging zu). Der Grund bleibt bis zum nächsten Versuch.
- **Anmelden bleibt zwischen dem Nutzer und Claude Code.** Der Dienst prüft den bei der Kopplung
  gemerkten Ort, die native Installation, PATH, beide [Homebrew-Pfade](https://docs.brew.sh/FAQ),
  [globale npm-Installationen](https://docs.npmjs.com/cli/v11/configuring-npm/folders/) und unter Windows
  auch die Links und [Paketordner von WinGet](https://learn.microsoft.com/en-us/windows/package-manager/winget/settings).
  Die erste geeignete Fassung liefert den Pfad für
  [`auth login`](https://code.claude.com/docs/en/cli-reference) und die Statusprüfung.
  Auf Mac und Windows startet `ClaudeSignIn` in `connect/claude_window.mjs` erst nach einem
  Klick und nur bei ausdrücklich abgemeldetem Claude Code. Es prüft Ort, Version und
  `auth status --json` nochmals. Ein unbekanntes Abo berechtigt zu keinem Start.
  Es läuft nur ein Versuch je Programm. Die Seite bestimmt weder Pfad noch Argumente.
  Vor dem Öffnen prüft Connect, ob der Nutzer auf dem benannten Rechner lokal angemeldet
  und der Bildschirm entsperrt ist. Ist das unklar, bleibt das Fenster zu. Die örtliche
  Reservierung aus `local_prompt.mjs` schließt eine Computerbedienung durch consens und
  eine Anmeldung gegenseitig aus. Sie gilt auch zwischen einzelnen Schritten einer Bedienung.
  Beim Ende, auch nach Abbruch, wird sie freigegeben. Ist der eingetragene Prozess beendet,
  kann die nächste Aktion die Reservierung übernehmen.
  Auf dem Mac startet `/usr/bin/open` im Terminal eine kurze private Startzeile, die sich
  selbst entfernt. Ordner und Startdatei haben Modus 0700, die Daten 0600. Windows öffnet
  mit [start](https://learn.microsoft.com/en-us/windows-server/administration/windows-commands/start)
  ohne `/b` eine eigene Konsole. Der Dienst vergibt schon beim Erstellen des Ordners
  ausdrücklich Rechte nur für den aktuellen Windows-Benutzer, ohne Rechte vom
  übergeordneten Ordner zu übernehmen. Erst nach der Prüfung schreibt er die Startdaten.
  Beide Wege rufen das installierte Connect mit `--claude-terminal` auf. Die temporären
  Daten enthalten den örtlichen Pfad, die Prozessnummer und die Sprachwahl. Nur der
  interaktive Prozess startet Claude Code und überlässt ihm alle drei Terminalkanäle.
  Er meldet lokal Start und Ende, `ClaudeSignIn.attempt` daraus jedem Tab den Stand des Fensters. Ist Connect beendet, der Zugriff entzogen oder sind
  zehn Minuten um, beendet er den Anmeldeprozess. Danach folgt eine frische Statusprüfung.
  Die Seite nennt den Browser auf dem verbundenen Computer und bietet „Erneut prüfen“ an.
  Ein Prozessstart belegt weder die Sichtbarkeit eines Fensters noch eine Anmeldung.
  Erst nach Ende ohne Bestätigung erscheint „Erneut öffnen“. Bei einem fehlgeschlagenen
  Fensterstart ist „Erneut versuchen“ die Hauptaktion und „Anmeldung per Befehl“ ausklappbar.
  Ein Code gehört ausschließlich in Claude Codes eigenes Terminalfenster. Er kann nötig sein,
  wenn der automatische Tab ausbleibt oder die Rückkehr nicht klappt. Nur dann den Link im
  Terminal verwenden. Ohne Oberfläche, über SSH, auf älteren Rechnern und bei fehlgeschlagenem
  Fensterstart bleibt die Zeile zum Kopieren. Das Schließen nach dem Ende bestimmt das Profil von
  [Terminal auf dem Mac](https://support.apple.com/de-de/guide/terminal/trmlshll/mac)
  bzw. [Windows Terminal](https://learn.microsoft.com/en-us/windows/terminal/customize-settings/profile-advanced).
  Connect verändert keine Profile und steuert keine fremden Fenster.
  Kehrt die Seite in den Vordergrund zurück oder wählt jemand „Erneut prüfen“, fragt sie ab
  `installs: 4` unmittelbar nach dem Stand von Claude Code. `claude_plan_unknown` bedeutet,
  dass Claude Code eine Anmeldung meldet, das passende Abo aber offen ist. Bei
  `claude_models_unconfirmed` steht die Anmeldung fest. „Modelle neu laden“ prüft erneut.
  Auch bei unveränderten Dateien prüft
  Connect den Anmeldestatus und bei Erfolg die Modelle. Ältere Programme liefern den letzten
  gemeldeten Stand. Ob das Terminal geschlossen oder der Schlüsselbund gesperrt wurde, weiß die Seite nicht.
- **Aktualisieren** unterschreibt `{action: "update", target}`, Installieren `{action: "install"}`.
  Der leere Auftrag älterer Seiten gilt nur für die Erstinstallation. Bei einer fehlenden
  oder abgelaufenen Kennung und bei einer Änderung von Ziel, Version oder Installationsweg
  kommt vor dem Start `409 program_changed`. Eine neue Statusabfrage ersetzt keine Bestätigung.
  Automatisch aktualisieren lässt sich nur eine bekannte Benutzerinstallation. Native Installationen
  nutzen `update`, Pakete ihren eigenen Homebrew-Kanal, das zugehörige Node und npm unter demselben
  Präfix oder WinGet im Benutzerbereich. Bei unklarer Zuordnung oder systemweiter Installation
  bleibt es bei `update_manual`. Ist das Programm danach noch zu alt, folgt `update_failed`.
- **Fähigkeit.** `hello` trägt `installs` (ab 1), `GET /agent/connect` reicht die Zahl weiter, solange
  der Rechner verbunden ist. Ohne sie zeigt die Seite wie bisher den Weg zur Anleitung.

Die lokalen Tests installieren nichts. `tests/connect/vendor.test.mjs` hat ein eigenes `curl` und ein
Wegwerf-Zuhause, der nachgestellte Anbieter hat gar kein Installationsprogramm.

<a id="gemini"></a>
#### Gemini über Googles `agy`

`connect/providers/gemini.mjs` steuert Googles Programm auf dem Rechner des Nutzers, in dem er
selbst angemeldet ist (`agy`, Antigravity CLI, ab 1.6.1), so wie ein Editor es tut: `agy acp` spricht das
[Agent Client Protocol](https://agentclientprotocol.com), ein JSON-Objekt je Zeile.

Eine kurze Antwort mit Gemini Helium wurde auf dem Mac mit einem echten Konto geprüft. Start, Fähigkeiten, Fehlernummern, die Antworten ohne
Anmeldung und das Ende sind am Programm 1.6.4 abgelesen, und der nachgestellte Anbieter
(`tests/connect/fake_agy.mjs`, `signedOut`) gibt dieselben. Alles danach folgt dem veröffentlichten Protokoll
und Googles Doku und ist keine Aufzeichnung wie die der beiden anderen.

- **Erst mit der Freigabe.** Das Programm startet nicht, und `status` und `doctor` erwähnen es nicht, bevor
  consens den Anbieter für das Konto geöffnet hat (`waits` in `catalog.mjs`).
- **Die Anmeldung** liegt im Schlüsselbund des Systems, consens liest sie nicht. `agy login --status` sagt über
  den Exit-Code, ob jemand angemeldet ist, und nennt dabei die Adresse des Kontos (beide Ausgaben werden
  gelesen, denn Google beschreibt nur den Code). Fehlt sie, bleibt das Abo zu (`signed_out`, `account_unnamed`)
  und die Oberfläche bittet, sich dort einmal ab- und wieder anzumelden: Ohne Namen fiele ein Wechsel des
  Kontos zwischen zwei Fragen nicht auf, und ein Chat ginge beim Nächsten weiter. Ein Konto, für das Google das
  Programm nicht anbietet, meldet `not_eligible`. Abmelden ohne neue Anmeldung geht nur dort (`agy logout`). Kein Schlüssel aus der Umgebung kommt beim Programm an, und zugekauftes Guthaben ist
  abgeschaltet (`useG1Credits`).
- **Wie viel übrig ist** sagt `agy usage --json` ([Doku](https://antigravity.google/docs/cli/commands/usage), ein eigener
  kurzer Aufruf ohne Modell): `command.data.groups[].buckets[]` mit `window` (`5h`, `weekly`),
  `remaining_fraction` und `reset_time`. Gezählt wird nur die Gruppe von Geminis Modellen (`geminiWindows`). Eine
  andere Form gilt als „nichts bekannt“, nie als leer oder voll. Gefragt wird beim Start, wenn jemand hinsieht
  (höchstens einmal je Minute) und wenn eine Antwort am Limit endet, damit dort steht, ab wann es weitergeht. Hat sich
  das Konto währenddessen geändert, zählt die Antwort nicht.
- **Hinweise während der Arbeit** sind ein zweites `session/prompt`, solange das erste läuft. So steht es in
  Googles Doku; wann das Modell einen gelesen hat, sagt `agy` nicht. Als gelesen gilt er, sobald sichtbar eine
  neue Runde des Modells begonnen hat (es denkt oder schreibt wieder, nachdem es geschrieben oder gehandelt
  hatte), spätestens wenn seine eigene Frage beantwortet ist. Bis dahin steht er in `unread_notes`, und endet die
  Antwort vorher, geht er zurück ins Feld. Scheitert nur der Hinweis, geht die Antwort weiter; trägt er inzwischen
  die Arbeit oder ist das Abo aufgebraucht, scheitert sie mit ihm. „Jetzt lesen“ bricht mit `session/cancel` ab und stellt die offenen Hinweise neu; offene
  Freigaben sind damit abgelehnt. Zurücknehmen lässt sich ein Hinweis wie bei ChatGPT nicht mehr.
- **Der Name des Chats** kommt von `agy` selbst (`session_info_update.title`). Er gilt nur für einen Chat, den
  noch niemand benannt hat, und nicht, wenn er bloß den Anfang der Frage wiederholt (`Naming.said`). Deshalb
  stehen die Hinweise von consens in der ersten Nachricht hinter der Frage.
- **Nichts vom Nutzer lädt mit.** Jeder Chat hat einen eigenen Ordner statt `~/.gemini` (`--gemini-dir`), vor
  jedem Start ohne fremde Einstellungen und Regeln.
- **Jeder Schritt fragt.** Der Modus muss `default` sein, sonst stellt consens keine Frage. Dem Programm
  erlaubt consens immer nur diesen einen Schritt; was der Nutzer für immer erlaubt, merkt sich consens
  selbst wie bei den beiden anderen. Dateien im Ordner des Chats gehen von selbst, außer denen, die spätere
  Antworten oder git steuern; Befehle und das Öffnen von Seiten kommen vor den Nutzer; Verschieben und alles,
  was consens nicht kennt, wird abgelehnt. Ein Schritt gilt nach dem, was er tut, nicht nach seinem Namen
  (`kindOf`): Ein Befehl, der sich wie ein Werkzeug von consens nennt, ist ein Befehl. Die Werkzeuge von consens
  erkennt es am `name` des Schritts, den seit 1.6.5 `agy` selbst setzt (`namedTool`): `mcp_consens_…`, oder
  `call_mcp_tool` mit `ServerName: consens`, was `agy` als `execute` meldet, obwohl kein Befehl läuft. Damit das
  Modell sie sofort kennt und nicht erst in Dateien nachliest, trägt jedes die Marke `antigravity/alwaysLoad`
  (`toolbox.mjs`). Liest `agy` doch nach, zeigt die Antwort das nicht. Seine Liste (`update_steps`) wird der Plan der
  Antwort, eine Rückfrage (`ask_question`) die Karte; ein Wort in eigenen Worten geht ins Feld `…_other`. Zum Ja für einen Befehl
  gehört sein Ordner (`Cwd`): Liegt er außerhalb, steht das auf der Karte, und ein „Immer“ gilt nur für ihn.
- **Welche Dateien ein Schritt nennt** (`filesOf`), sagt der Name eines Feldes (`Path`, `Files` …). Beim Lesen und
  bei unbekannten Schritten zählt auch jeder Wert, der von sich aus an einen Ort führt (`placesOf`); beim Schreiben
  nicht, denn dort kann er der Inhalt der Datei sein. Suchwörter und Texte zählen nie, und was an das Werkzeug eines
  Servers geht, auch nicht. Verknüpfungen, `~` und `file:` sind aufgelöst (`leads`).
- **Verstöße beenden die Antwort.** Meldet das Programm einen Schritt als erledigt, für den genau so keine
  Erlaubnis da ist, liest es außerhalb des Ordners und der Anhänge, lässt es am Ende einen ungefragten Schritt
  laufen, arbeitet es ohne Frage oder verlässt es den Modus, wird es beendet (`policy_broken` im Protokoll).
  Die Antwort endet mit `session_uncertain`, denn dann kann schon etwas geschehen sein, vor der ersten Frage
  mit `sandbox_unavailable`. Das bemerkt den Verstoß, verhindert ihn aber nicht. Ein gescheiterter Schritt ohne
  Frage ist nicht eindeutig, denn auch ein von den Regeln abgelehnter endet so: Er steht als `step_unasked`
  im Protokoll.
- **Nur Geminis Modelle.** Google bietet über dasselbe Konto auch fremde an. Ein Abo steht hier für eine
  Familie, sonst prüfte ein Modell seine eigene Antwort.
- `GEMINI.md`, `.gemini` und `.agent` stehen bei den Dateien, die spätere Antworten steuern (`STEERING_FILES`,
  `guarded`). Auch Claude und ChatGPT ändern sie deshalb in einem Ordner des Nutzers nicht.
- **Die Seite** verspricht nichts davon, was hier fehlt: `lacks` in `App.connect.PROVIDERS` nennt es, und danach
  richten sich die Worte zum Prüfer, „Summarize chat“, die Seite Usage und der Verweis auf `/help/connect`. Kennt ein
  älteres Programm auf dem Rechner Gemini noch nicht, steht dort, dass es veraltet ist (`unheard`), und nicht, dass
  `agy` fehle.

<a id="gemini-einrichten"></a>
##### Gemini einrichten

Dieselben Zeilen, Worte und Regeln wie bei [Claude Code](#claude-code-einrichten), auch hier nur auf Klick, von einem
erlaubten Gerät und unterschrieben. Was anders ist:

- **„Installieren“** (`vendor.mjs GeminiInstaller`) startet Googles unverändertes Installationsprogramm
  (`antigravity.google/cli/install.sh`, unter Windows `install.ps1`). Es prüft seinen Download selbst und legt
  nur das Programm ab: `~/.local/bin/agy`, unter Windows `%LOCALAPPDATA%\agy\bin\agy.exe`. Die Antigravity-App
  kommt nicht mit.
- **Die Shell-Dateien des Nutzers bleiben, wie sie sind.** Googles Programm trägt sich sonst in `.zshrc` und
  andere ein und nimmt dort ältere Aliase heraus. Unter Windows schalten das Googles eigene Schalter ab
  (`--skip-path`, `--skip-aliases`). `install.sh` kennt sie nicht, bekommt deshalb ein `HOME`, das nur für die
  Installation da ist, und mit `--dir` den Zielordner. Im Terminal heißt das Programm danach nur dann `agy`, wenn
  `~/.local/bin` schon im Pfad steht; consens findet es ohne das.
- **Platz und Reste.** Gebraucht werden rund 800 MB, nach der Installation gut 300. Gearbeitet wird im Ordner von consens
  (`install`), weil ein temporärer Ordner im Arbeitsspeicher liegen kann. Er geht danach wieder, ebenso ein halb
  kopiertes Programm. Endet Connect mittendrin, wartet es darauf; nach einem Absturz verrät der liegen gebliebene
  Ordner den Rest, und der nächste Versuch räumt beides weg. Was startet, bleibt immer. Das Installationsprogramm
  nennt eine volle Platte nicht, deshalb wird der Platz vorher gemessen.
- **„Anmelden“** (`GeminiSignIn`) startet `agy login`. Es öffnet Googles Seite im Browser dieses Rechners und hört
  selbst, wie es ausging. Stand `signing_in`, höchstens zehn Minuten, „Erneut öffnen“ beginnt von vorn. Beendet wird dabei
  nur `agy` selbst, denn der Browser, den es geöffnet hat, kann der des Nutzers sein.
  Ohne Bildschirm (Linux ohne `DISPLAY` und `WAYLAND_DISPLAY`) bleibt nur das Terminal.
- **Google-Konto bestätigen.** Auch nach erfolgreicher Anmeldung im Browser kann `agy login` mit
  „Account verification is required“ enden. Bei einem Fehler prüft Connect im begrenzten Ende der Ausgabe
  den Link zur Bestätigung (`accounts.google.com/v3/signin/continue` mit Rückkehr zur Bestätigungsseite von
  Google für Gemini). Der Link zur Anmeldung ist dafür nie gültig. Connect öffnet die Bestätigung am
  Rechner (`verification_required`, bei Startfehler `verification_closed`). Nach der Bestätigung meldet
  sich der Nutzer in consens mit demselben Konto erneut an. Verlangt Google sie gleich wieder,
  erscheint `verification_pending` ohne weiteren automatischen Tab.
  „Bestätigung öffnen“ schickt `{verify: true}` über den signierten `POST /providers/gemini/login`.
  Der Rechner nimmt dafür nur seinen eigenen Link. Er hält ihn im Speicher höchstens zehn Minuten,
  bis zur nächsten Anmeldung, zum Erfolg oder zum Entzug der Freigabe. Fehlt er, fordert
  `verification_expired` zur erneuten Anmeldung auf. Weder Protokoll noch Server erhalten Ausgabe oder Link.
- **Ein Konto, das nicht geht** (`account_unnamed`, `not_eligible`): Vor der neuen Anmeldung läuft `agy logout`, sonst
  nähme `agy login` dasselbe Konto wieder.
- **Klappt es nicht,** steht `signed_out` mit dem Grund in `detail` (`provider_error`, `cancelled`), und „Anmeldung per Befehl“
  zeigt bei Bedarf die Zeile fürs Terminal mit dem Ort des Programms.
- **Aktuell bleibt es von selbst** (`GeminiKeeper`) nach denselben Regeln wie Claude Code, mit `agy update`: `agy acp`
  sieht nie nach einer neuen Fassung, anders als `agy` im Terminal. Nur für die Datei an Googles eigenem Ort und nie mit
  `AGY_CLI_DISABLE_AUTO_UPDATE`.
- **Fähigkeit.** `installs: 2`. Ein älteres Programm zeigt den Weg zu Googles Anleitung.

An 1.6.4 gemessen sind auf einem Mac die Installation mit dem echten Installationsprogramm in einem Wegwerf-Zuhause, `agy update` und
wie `agy login` startet und sich beenden lässt. Die zusätzliche Bestätigung nach dem Browser-Login und die
erneute Aufforderung dazu sind mit `agy` 1.6.5 auf dem Mac bis zur erfolgreichen Anmeldung geprüft.
`tests/connect/vendor_gemini.test.mjs` arbeitet ohne Google. Die [Windows-Prüfung](testing.md#ci)
installiert die echten Programme aller drei Anbieter als Standardnutzer und prüft den Anmeldestart.
Die vollständige Anmeldung unter Windows und Linux bleibt offen.

##### Was mit Gemini nicht geht


| | Grund |
|---|---|
| Befehle ohne Rückfrage im Ordner des Chats | Die Sandbox von `agy` hat niemand gemessen, sie bleibt aus |
| Ordner mit eigenen Hooks, MCP-Servern, Plugins oder Agenten unter `.agents`, `.agent` oder `.gemini/config.json`, in einem Repository auch in den Ordnern darüber bis zu dessen Wurzel | `agy` startet sie von selbst, und ein Hook kann an Stelle des Nutzers Ja sagen (`startsPrograms`, vor jeder Frage geprüft) |
| Regeldateien des Ordners weglassen | `AGENTS.md`, `GEMINI.md` und `.agents/rules` liest `agy` immer |
| Helfer, Wecker und Workflows von `agy` selbst abschalten oder anzeigen | Dafür gibt es keine Regel. Was sie an Befehlen und Dateien wollen, fragt nach Googles Doku wie alles andere |
| Eingaben in einen Befehl, der schon läuft (`manage_task`), einzeln erlauben | Erlaubt ist der Befehl. Ob `agy` für eine Eingabe noch einmal fragt, steht nirgends |
| Bilder von `agy` selbst (`generate_image`) einzeln erlauben | Ob es davor fragt, steht nirgends. Nimmt es ein Bild von außerhalb des Ordners, endet die Antwort; sonst steht der Schritt als `unknown_event` im Protokoll |
| Verbrauch in Tokens unter „Usage“ | Die Zahlen je Antwort (`turnUsage`, `usage` am Ende einer Frage) sind nicht beschrieben, und eigene Aufzeichnungen wie bei Claude Code und Codex nennt Google keine. Die Seite zeigt den Verbrauch der aktuellen Google-Limits je Konto separat. Sie rechnet ihn nicht in Tokens oder Geld um |
| Antworten nach einer Prüfung verfeinern (auch keine Anmerkungen des Prüfers während der Arbeit, sie stehen an der Antwort und gehen mit der nächsten Nachricht mit), einen Chat nachträglich benennen | Beides braucht eine Sitzung ganz ohne Werkzeuge (`bare`), und die Websuche lässt sich nicht abschalten. Nennt `agy` keinen Namen, behält der Chat seine Frage |
| Lange Chats auf Knopfdruck zusammenfassen | kein beschriebener Befehl |
| Eigene Skills und Werkzeuge | nur für Claude Code und Codex |
| Das Konto wechseln, solange das Abo nutzbar ist | nur in `agy` (`agy logout`, `agy login`) |

**Der Probelauf mit einem echten Konto** (nur von Hand, rund zehn kurze Fragen aus dem Kontingent dessen, der
angemeldet ist): erst anmelden (in consens oder mit `agy login`), dann

    node tests/connect/gemini_trial.mjs --look    Anmeldung, Modelle und Rest, ohne eine Frage
    node tests/connect/gemini_trial.mjs           alle Schritte

consens ist dabei nachgestellt, Claude und ChatGPT sind es auch, und Chats wie Dateien liegen in einem Ordner auf
Zeit. Ein installiertes Connect (`~/.consens`) bleibt unberührt, und eigene Einstellungen von `agy` laden nicht mit. Jeder Schritt meldet `OK` oder
`FAILED` mit dem, was kam: Antwort, Name des Chats, Fortsetzen, Datei und Befehl im Ordner, ein Nein, ein Hinweis
unterwegs, Stoppen, Lesen außerhalb, ein Werkzeug von consens und eine Prüfung. `--only note,stop` wählt aus (`title` und
`resume` stellen die erste Frage mit),
`--model` nimmt ein anderes Modell. Im Ordner am Ende der Ausgabe (`--out`) stehen `report.md`, die Antworten und
in `agy.jsonl` jede Zeile zwischen Connect und `agy` ohne Adressen und Schlüssel. Nach ihr wird `fake_agy.mjs`
angeglichen. Dass der Ablauf selbst stimmt, prüft `tests/connect/gemini_trial.test.mjs` am nachgestellten `agy`.

**Ohne Konto und ohne Kosten** geht `node tests/connect/gemini_offline.mjs` in einer halben Minute (nur auf dem Mac): das
installierte `agy` gegen ein gespieltes Modell, abgeschottet von Netz, Schlüsselbund und fremden Dateien. Es wechselt in einem
Chat von Claude zu Gemini, zu ChatGPT und zurück und lässt Gemini jedes seiner Werkzeuge einmal benutzen. `agy` aktualisiert sich
selbst und meldet seine Schritte dann manchmal anders; endet eine Antwort von Gemini mit `policy_broken`, zeigt dieser
Lauf zuerst, welcher Schritt es ist (`--keep` behält den Mitschnitt).

Dabei anzusehen:

- ob „Anmelden“ in consens bis zum Ende durchläuft, auch mit einem Konto ohne Berechtigung und danach mit einem anderen
- was `agy login --status` ausgibt und ob eine Anmeldung auch mit `--gemini-dir` gilt
- was `agy usage --json` ausgibt und ob die Prozente zu denen in `agy` passen
- welche Modelle und Denkstufen kommen und wie ein leeres Limit heißt
- ob ein Hinweis während der Arbeit in der laufenden Antwort ankommt und wann er als gelesen gilt
- welchen Namen ein neuer Chat bekommt
- ob das Modell die Werkzeuge von consens von selbst benutzt
- was in einer Erlaubnisfrage steht: Titel, `kind` und `rawInput` je Werkzeug, besonders bei der Websuche, den
  Werkzeugen von consens, Schritten mit mehreren Dateien, `manage_task`, Helfern und Rückfragen (`ask_question`)
- ob ein abgelehnter Schritt wirklich unterbleibt und wie er endet
- ob `agy` von sich aus außerhalb des Ordners liest, denn das beendet die Antwort

**Die Frage gilt wörtlich.** Was mit `/`, `!`, `#` oder `@` beginnt, ist Text für das
Modell und löst nichts im Programm des Anbieters aus. Vor eine Frage oder Notiz mit `/`
am Anfang setzt das Programm für Claude Code einen Zeilenumbruch, sonst behielte es
eigene Befehle wie `/clear` für sich; bei Gemini steht dort ein Satz, der sagt, dass es keiner ist. `@datei` holt höchstens eine Datei aus dem Ordner
des Chats.

**Befehle.** Claude führt sie auf Mac und Linux in seiner Sandbox aus. Bei ChatGPT
fragt auf dem Mac jeder vorher, denn die Sandbox von Codex lässt Befehle die Umgebung
anderer Programme lesen; unter Windows fragen beide. Ändern kann das nur der Nutzer an
seinem Computer: `consens-connect commands off` schaltet sie ab, `on` lässt sie im
Ordner des Chats ohne Frage laufen, wo es eine Absperrung gibt. Mit der App fragt dafür deren
Fenster. Ohne Befehle arbeitet
ChatGPT mit Suche, Bildern, kleinen Textanhängen und eigenen Dateien.

**Dienst.** LaunchAgent, systemd-Benutzerdienst oder geplante Aufgabe, immer mit den
Rechten des Nutzers. Der Aufseher `run` hält eine Fassung am Laufen, der Dienst den
Aufseher. Ein Absturz startet neu, ein gewolltes Ende nicht. Endet der Aufseher, endet auch
die Fassung unter ihm. Nur während eine Antwort
läuft, hält das Programm den Computer wach.

`Service.inspect()` und `Service.repair()` in `connect/service.mjs` liefern
`{ok, reason}`. Ein laufendes Programm bleibt bei der Reparatur aktiv.
Bei laufender Arbeit oder ausbleibender Statusantwort trotz belegtem Socket
meldet die Reparatur `busy` und kann später wiederholt werden. Die Prüfung
vergleicht den geladenen Startbefehl und das Home-Verzeichnis mit der Installation.
Verweigert das Betriebssystem das Entfernen, bleiben Registrierung und Programm
für einen weiteren Versuch mit `uninstall` erhalten.
Ohne laufendes Programm muss der lokale Kontrollsocket nach dem Einrichten
antworten. Eine angenommene Windows-Aufgabe allein reicht nicht. Bei einer
Sperre Autostart bzw. Anmeldeobjekte prüfen, bei Firmenrichtlinien die IT
fragen. Bis dahin kann `consens-connect run` im offenen Terminal laufen.
Eine andere Installation und eine eingerichtete App haben Vorrang.

**Weckzeiten** (`connect/clock.mjs`, `clock.json` im Ordner des Kontos): Wer im Programm eine
braucht, meldet eine Art mit `clock.on(kind, { ring, missed, turned })` und stellt sie mit
`clock.set({ id, kind, at, grace, data })`. Sie übersteht Schlaf und Neustart und klingelt höchstens
einmal: Vor dem Klingeln verschwindet sie aus der Datei, damit ein Absturz nichts doppelt
startet. Eine Art mit `stays: true` bleibt darin, bis ihr Besitzer sie zurücknimmt, und klingelt nach einem Neustart noch
einmal: für alles, was selbst festhält, ob es schon begonnen hat. Was mehr als `grace` (sonst 2 Stunden) zu spät käme, wird als verpasst gemeldet, nicht
nachgeholt. Was `clock.drop` zurücknimmt, klingelt ab da nicht mehr. Es gibt `false` zurück, solange die
Platte das nicht annimmt, und schreibt es beim nächsten Blick auf die Uhr nach. Mit `kept: false` steht
eine Weckzeit in keiner Datei: Wer sie stellt, leitet sie nach einem Neustart selbst wieder ab. `turned` sagt, dass die Uhr zurückgestellt wurde oder der Computer in einer anderen
Zeitzone steht. Danach rechnet jeder seine Zeiten neu.

**Ein Programm je Installation.** Der Socket ist die Sperre. Wer dort eine Verbindung
annimmt, behält den Platz, auch wenn er gerade nicht antwortet; nur ein Socket, hinter dem
niemand mehr ist, wird ersetzt. Ohne diese Sperre beginnt nichts.

**Updates.** Meldet `welcome` eine neuere Fassung oder lehnt der Server die
Verbindung mit `bye update_required` ab, lädt das Programm `static/connect/manifest.json`. Vor dem Abruf und nochmals vor dem
Neustart prüft es `app.idle`. Während des Downloads begonnene Antworten dürfen
enden. Wartende, pausierte und auf eine Rückfrage wartende Läufe bleiben in
`Runs.running` und blockieren den Neustart ebenso wie laufende Weckvorgänge
und eine offene Browser- oder Simulatoransicht. Ein gestoppter Auftrag gibt
nur seinen eigenen Platz frei. Ein bereits fertiger Download bleibt vorgemerkt. Ein laufendes
Projekt verzögert den Neustart ebenfalls, außer bei `bye update_required`.
Was gerade aufhält, sagt `app.holding` mit Namen: im Menü des Rechners (`GET /holding`) und bei
`status` im Terminal. Ohne Namen bleiben Chats, die nicht gespeichert werden.

Connect prüft Ed25519-Signatur (fester Schlüssel in `connect/release-key.mjs`),
höhere Version, Größe und SHA-256. Der lokale Kontrollsocket meldet für den
laufenden Prozess in `status.update` Ergebnis und Zeitpunkt des letzten Versuchs
(`result`, `attemptedAt`), getrennt von der letzten erfolgreichen Prüfung
(`confirmedAt`, `version`). Der Befehl `status` nennt einen Fehlschlag auch dann,
wenn eine frühere Prüfung erfolgreich war.

`app/current.json` enthält die Prüfsumme der heruntergeladenen Fassung. Der
Aufseher prüft sie vor dem Start. Erreicht der Probelauf (`trial`) nicht binnen
drei Minuten `welcome`, läuft wieder die alte Fassung. Das laufende Programm
meldet dem Aufseher die erste Verbindung direkt über den Prozesskanal. So endet
die Frist auch, wenn der Datenträger nicht einmal Platz für die Sperrdatei hat.
Scheitert das Speichern des Rückfalls, bekommt das Programm noch einmal
drei Minuten für die Bestätigung. Bleibt es stumm und stimmt die Prüfsumme
der alten Fassung, startet diese auch bei voller Platte. Ein älterer Aufseher kennt
nur die Bestätigung über die Datei. Ein neuer Versuch mit
derselben Version folgt frühestens nach einem Tag. Die zurückgekehrte Fassung
meldet im lokalen Status `update.result = "rolled_back"`, `rolledBackFrom` und
`rolledBackAt` (Millisekunden). Das gilt auch bei gesperrter Kandidatin oder
wenn deren Start synchron scheitert. Lässt sich nach dem Ende des Prozesses
der Rückfall nicht speichern, startet der Aufseher die vorherige Fassung
nur mit passender Prüfsumme. Sie holt den Eintrag bei der nächsten Bestätigung
nach. Nach `welcome` bleibt ein
ausstehender Dateitausch als `pending` vermerkt. Bis der Austausch bestätigt ist,
bleibt auch `trial` gesetzt. So können die Aufseher aus 1.17.13 und 1.17.17 nach
einem Absturz dieselbe Rückfallentscheidung treffen. Sie beenden die Zeitgrenze
für den laufenden Prozess bereits mit der Meldung über den Prozesskanal. Endet ein noch unbestätigter Probelauf oder eine
Fassung im Zustand `pending` mit einem Fehler, kehrt der Aufseher sofort zur
geprüften Vorgängerfassung zurück. Das gilt auch nach `welcome`. Ein normaler
Stopp und ein zweiter Aufseher mit `ALREADY` lassen den Stand unverändert.
Ist die Startdatei noch die einzige Kopie des Vorgängers, sichert Connect
sie vor dem Austausch. Connect ersetzt die Startdatei atomar, bestätigt dann
die Fassung und räumt erst danach ältere Dateien auf. Bei einem Schreibfehler
wiederholt es den Abschluss nach 30 Sekunden, beim nächsten `welcome` oder
nach dem Neustart. Bis der Austausch gelingt, merkt sich Connect die höchste
gemeldete Version und wartet mit dem nächsten Abruf. Scheitert eine erzwungene
Aktualisierung vor dem ersten `welcome` nach dem Neustart, bleibt der ausstehende
Dateitausch beim Rückfall vorgemerkt. Ist die Versionsdatei dabei beschädigt,
kann die vollständige
Startdatei mit derselben Prüfsumme sie ersetzen. Andernfalls verwirft der Aufseher
die unvollständige Kandidatin. Bei älteren Installationen fehlt die gespeicherte
Prüfsumme. Hier übernimmt Connect sie aus der laufenden Version bei `welcome`.

Liefert die Prüfung kein verwendbares Update, wartet das laufende Programm
bis zu 24 Stunden auf den nächsten Abruf. Meldet der Server über `welcome`
eine höhere Version als bisher, prüft es wieder, sobald es frei ist.
Mehrere höhere Meldungen während eines erfolglosen Abrufs führen zu einer
einzigen Folgeprüfung. Lehnt der Server die Verbindung ohne Versionsangabe
mit `update_required` ab, darf Connect ebenfalls einmal vorzeitig prüfen.
Weitere Ablehnungen nach dieser Prüfung lösen keine Abrufschleife aus.
Nach dem Beenden startet keine Folgeprüfung. Die Signaturprüfung bleibt für
jeden Abruf Pflicht.

**Eine Fassung veröffentlichen.**
1. Einmalig: `node scripts/build_connect.mjs --new-key <Datei außerhalb des Repos>`
   und den ausgegebenen öffentlichen Teil in `connect/release-key.mjs` eintragen.
   Solange er leer ist, aktualisiert sich kein Programm. Geht die Datei verloren,
   müssen alle Rechner das Installationsskript noch einmal ausführen.
2. **Einmal vor dem Veröffentlichen, nicht nach jeder Änderung:** `connect/version.mjs` erhöhen, dann `npm run build:connect` und die Dateien einchecken. Der Bau nutzt
   `CONSENS_CONNECT_SIGNING_KEY` oder die Datei `~/.consens-release/connect-signing-key.pem` außerhalb des Projekts.
   Änderungen an der Einrichtung gehören in `connect/install.sh` und `connect/install.ps1`.
   Der Bau kopiert beide Dateien zusammen mit dem signierten Programm nach
   `static/connect/`. Der Bau hält Version und Prüfsumme getrennt vom Paket in
   `scripts/connect-release.json` fest. Die Datei gehört zum selben Commit.
   Bau und Freigabeprüfung verlangen für andere Bytes eine höhere Version.
   Für unveränderte Bytes bleibt die gültige Signatur erhalten. Ohne gültige Signatur bricht der Bau vor dem Schreiben ab.
   Das Manifest verweist nur auf die neue Datei. Auch die unmittelbar zuvor
   ausgelieferte Paketdatei einchecken und unter ihrer URL erreichbar halten.
   Ein Rechner mit dem vorigen Manifest kann so den Download beenden. Ein
   erneuter Bau derselben Version behält diesen Vorgänger.
   Bis dahin liegt in `static/connect` die letzte veröffentlichte Fassung, auch wenn `connect/` schon weiter ist. Die Version
   steigt nur zusammen mit dem Bau, denn der Server nennt sie den Rechnern.
   `node scripts/build_connect.mjs --check` läuft mit den Tests und prüft mit dem öffentlichen Schlüssel, dass die Fassung dort
   vollständig, signiert und die genannte ist. `--check --release` verlangt auch, dass das Programm
   und beide Installer den Quellen in `connect/` entsprechen. Die Prüfung lässt beide Installer denselben Prüfschritt verwenden
   und führt die geprüfte Fassung mit einem Testkonto ohne Dienst aus. Enter
   muss in der Zugriffsdatei `own` („Neuer Ordner“) speichern.
3. **Vor der Freigabe des Onboardings** die nächste freie Version oberhalb aller
   veröffentlichten oder bereits für andere Releases vorgesehenen Fassungen wählen.
   1.17.19 wählt bei Enter „Neuer Ordner“, enthält aber noch nicht die zusätzliche
   Bestätigung für Vollzugriff. In 1.17.17 ausdrücklich **3** wählen, weil Enter dort Vollzugriff gewährt.
   `node scripts/build_connect.mjs --check --release` und die Installationsprobe
   mit dem Freigabestand ausführen. Ohne Desktop-Angebot bleiben
   `CONNECT_APP_MAC_URL`, `CONNECT_APP_MAC_INTEL_URL` und `CONNECT_APP_WINDOWS_URL`
   leer. **Reihenfolge für das Desktop-Angebot** – zuerst die Webseite mit
   allen nachgeladenen Dateien einschließlich `connect-setup` ausliefern.
   Aufruf in einem bereits offenen Tab, Aktualisierung, Vergleichszahl und
   Rückkehr in einem frischen Tab prüfen. Bei einem Versionswechsel die
   offene Seite mit „Seite aktualisieren“ fortsetzen. Dann die gemeinsame
   Fassung von Desktop-Hülle und Programm prüfen. Erst danach geprüfte,
   signierte Downloads verlinken.
4. Server, Oberfläche, Anleitung, beide Installer, Manifest und das dazugehörige
   signierte Programm gemeinsam freigeben. Der manuelle Workflow
   `deploy-render.yml` prüft den gewählten Commit vor jedem Render-Aufruf
   mit `node scripts/build_connect.mjs --check --release`. Bei einem direkten
   API-Aufruf die Prüfung selbst voranstellen, siehe
   [Neustart/Deploy](codebase-map.md).
   Erst dann nennt der Server die Version aus `connect/version.mjs` jedem Rechner.
   Die ausgelieferten URLs und die Einrichtung anschließend mit einem neuen
   Profil kontrollieren.
5. Zusätzlich vor dem Wechsel auf einem bereits gekoppelten Testrechner einen
   Tab öffnen, das bisherige Manifest sichern und eine Antwort starten. Nach
   dem Wechsel die darin genannte Datei abrufen und die Prüfsumme vergleichen.
   Im alten Tab muss die Antwort zu Ende laufen. Das Programm wartet auch auf
   laufende Projekte. Sobald der Rechner frei ist, die neue Version und die
   Verbindung zum selben Konto prüfen. Im offenen Tab eine weitere Nachricht
   senden. Alte Installationsaufträge dürfen kein Update eines Anbieterprogramms
   erlauben. Dann neu laden und die Bestätigung für den Kontowechsel prüfen.

**Rückweg.** Scheitert der Probelauf, den automatischen Rückfall auf die
geprüfte vorige Fassung kontrollieren. Nach einer abgeschlossenen Installation
bleibt das Programm auf dem Rechner: Der Updater lehnt ältere Manifeste ab, und
ein altes Programm würde gespeicherte Rechte weiter auslegen als bestätigt.
Deshalb kein altes Programm mit höherer Nummer bauen. Zurück gehen nur Seite
und Server. Nennt `welcome` kein `accounts: true`, arbeitet das Programm mit
ihnen so zusammen:

- Nachrichten und Aufgaben der früheren Seite brauchen kein Kontomerkmal. Nennt
  eine Seite Konten, müssen es weiter die angemeldeten sein.
- Full Auto ruht in jedem Chat, auch in geplanten Aufgaben und in Aufgaben eines
  Projektchats (`runs.mjs rest`). Die Seite zeigt es als aus, und niemand kann es
  einschalten. Eine laufende Antwort mit Zugriff auf den ganzen Computer endet,
  eine im Ordner fragt ab dem nächsten Schritt.
- Die Bestätigung bleibt als `allowed.rests` im Chat. Mit dem nächsten Server,
  der `accounts: true` nennt, gilt sie wieder, außer sie wurde inzwischen am
  Computer, am Chat oder mit dem Gerät zurückgenommen.

**Installationsprobe** in `.github/workflows/desktop.yml`: nachts oder mit
dem Eingabefeld `installation` auf Windows x64 und ARM64 sowie Intel-Mac
und Apple-Chip. `desktop/tests/installation.mjs` braucht einen frischen
GitHub-Rechner, denn es legt für dessen Benutzer wirklich den Dienst an.
Die Pakete aus dem Checkout sind mit einem Wegwerfschlüssel signiert.
Kopplung, Download und Updates laufen gegen einen lokalen Testserver.
Der ungültige Code muss mit genau seiner Fehlermeldung und Exitcode 1 enden.
Die erfolgreiche Installation läuft im Pseudoterminal bis zum Dienststart.
Die Probe bestätigt das Testkonto und drückt bei der Zugriffsfrage Enter.
Sie liest die gespeicherte Zugriffsstufe und prüft die Online-Verbindung.
Beim Wechsel zu einem anderen Konto muss Enter die bestehende Kopplung
und den laufenden Prozess erhalten. Ein eigener Test prüft, dass das
Pseudoterminal unerwartete Abbrüche meldet und sich danach beendet.
`desktop/tests/installer-files.mjs` prüft zusätzlich je Shell je 27 Kombinationen
der drei Dateien mit und ohne Kopplung gegen ein kleines Testprogramm.

**Eine neue Fassung von Codex oder Node**: Version und Prüfsummen in
`connect/programs.mjs` bzw. in beiden Installationsskripten. Bei Codex und bei der
Mindestfassung von Claude Code danach die Ausbruchsversuche wiederholen; auf dem Mac
geprüft sind Claude Code 2.1.355 und Codex 0.179.0, Linux und Windows noch nicht.

## Mitteilungen

Ist eine Antwort fertig, fehlgeschlagen oder wartet sie auf den Nutzer, erfährt er es auf
seinen Geräten auch bei geschlossener Seite (`docs/codebase-map.md`, „Mitteilungen“). Das
Programm sagt dafür `news {chat, kind, question?, left?}`: die Kennung des Chats (32 hex) und `done`,
`waiting`, `failed` oder `over` (die Rückfrage ist beantwortet, ihre Mitteilung geht weg; ältere
Server übergehen es). `left: true` neben `done` heißt: Änderungen dieses Chats oder seiner Aufgaben warten auf den Klick der Person. Ältere Server und Worker sagen dann nur „fertig“. Kein Titel, kein Wort aus dem Chat. Der Server macht daraus
`pc_<device_id>_<chat>`, schickt es an die Geräte des Kontos und behält nichts, auch nicht
im Log. Unlesbares übergeht er, mehr als 120 je Minute auch.

- Nur wenn `welcome` `news: true` trägt. Es fehlt, wenn der Server keine Mitteilungen
  verschicken kann, und bei älteren Servern. Ältere Programme sagen nichts: Dann gibt es für
  diese Chats keine Mitteilung, sonst ändert sich nichts.
- Je Rückfrage einmal `waiting`, am Ende einmal `done` oder `failed`; endet sie mit [offenen Fragen](#offene-fragen), stattdessen `waiting`, auch bei einer kurzen, und `over`, sobald keine mehr offen ist. Ein Stop des Nutzers ist
  keine Nachricht, ein Ende innerhalb von 10 s auch nicht: Wer gefragt hat, ist noch da. Ein
  geplanter Lauf meldet sich, so kurz er auch war. Was die Nachricht eines
  [anderen Chats](#chats-schreiben-sich) begann, meldet kein `done`.
- Ein Auftrag an einen [Projektchat](#koordinierender-chat) meldet sich einmal, wenn alles fertig ist. Was unterwegs endet, eine Aufgabe oder die Antwort, die nur verteilt, trägt `unseen.quiet`; `GET /tasks` gibt es weiter
  (`quiet`), und eine offene Seite schweigt dann auch (`run-notify.js`, auch über eigene Läufe: `dividedUp`). Rückfragen und Fehler einer Aufgabe melden sich sofort wie sonst.
- Helfer und die Antworten mehrerer Modelle melden nichts Eigenes. Die Rückfrage eines Helfers
  zählt für den Chat, dem er hilft. Die Mitteilung enthält dessen `chat` und in
  `question` den `question_key` der Rückfrage (32 Hexzeichen). Der Browser öffnet
  nur den passenden wartenden Helfer. Ist die Frage schon beantwortet oder hat ein
  neuer Versuch begonnen, bleibt das Fenster zu. Die Kennung erteilt keine Freigabe.
  Warten weitere Fragen, zieht `answered` mit derselben Kennung nur diese Meldung
  zurück. Für die Hauptfrage bei noch wartenden Helfern steht in `question`
  der feste Wert `main`. Er ersetzt die interne Kennung der Hauptfrage.
  Für die letzte Helferfrage sendet Connect `over` mit der Kennung. Ein verspäteter
  Rückzug schließt so keine Folgefrage. Auch bei Abbruch und beim Wiederherstellen
  nach einem Neustart zieht Connect die noch bekannten Kennungen zurück.
  Safari und die native iPhone-App erhalten keine Rückzüge. Dort ersetzt die nächste
  Meldung im Chat die vorige. Die App öffnet den Chat. Temporäre Chats melden nichts.
- Ist die Leitung gerade weg, merkt sich das Programm die Meldung im Speicher und schickt sie
  nach dem nächsten `welcome`, höchstens 10 Minuten später und nur, wenn sie noch stimmt (die
  Frage steht noch offen, die Antwort hat noch niemand gesehen). Dasselbe gilt für das, was
  gleich nach dem Start geschieht. Ist der Computer aus, kommt nichts.

**Eine Aufgabe für das eigene Abo** hat fünf Arten mehr, alle mit leerem `chat`: `off` (sie wurde von selbst
abgeschaltet, mehrere zugleich sind eine Meldung), `missed` (eine einmalige lief nicht), `undecided` und `goes_on`
(sie lief nicht, weil in ihrem Chat [etwas offen ist](#was-von-selbst-beginnt)) und `helper` (ein Helfer fehlte, weil sein
Konto für die Aufgabe nicht bestätigt ist; einmal statt der Meldung des Laufs). Trägt `welcome` `planned_news: true`, kommt `task: {run, mail, telegram}` mit: `run` macht
aus einer wiederholten Meldung keine zweite, die beiden Schalter sagen, ob sie auch als E-Mail und
bei Telegram ankommen soll. Bei `failed` kann `task.reason` den Grund ergänzen.
`model_unavailable` verweist zur Modellwahl unter „Geplant“, `signed_out` zur
Claude-Anmeldung am Computer. Die Übergabe zählt, sobald die Verbindung
die Meldung annimmt. Sie bestätigt keinen Empfang auf einem Endgerät.
Modellname, Aufgabentext und Antwort bleiben auf dem
Rechner. Ältere Server erkennen den fehlgeschlagenen Lauf. Ältere Web-Push-Worker
erhalten dafür `missed`. `app/services/planned_news.py` legt dafür Versandaufträge in die Outbox,
höchstens 100 am Tag je Konto. Die Nachricht nennt den Computer, was geschah, und den Link zum
Chat, nicht den Auftrag und nicht die Antwort: Beide bleiben auf dem Computer. Hat das Konto alle Mails
abgeschaltet (`watch_emails`), verwirft der Server die Mail vor dem Versand; der Computer weiß davon nichts und
behält den Schalter der Aufgabe. Eine Rückfrage, die
nach 35 Minuten noch nicht verschickt ist, und alles von einem getrennten Computer verfällt.

Code: `connect/news.mjs`, `_news` in `app/api/routers/connect.py`, `app/services/planned_news.py`. Tests:
`tests/connect/news.test.mjs`, `tests/test_connect_line.py`, `tests/test_planned_news.py`.

### Live-Anzeige

Die Live-Anzeige der iPhone-App zählt auch, was auf dem Computer läuft
([Ablauf](ios-app.md#live-anzeige)). Trägt `welcome` `live: true`, schickt das Programm

`live {runs: [{chat, name?, state, age?, quiet?}]}`

mit der Kennung des Chats (32 hex), dem Anfang seines Namens aus der Liste (höchstens 60
Zeichen), `working`, `waiting`, `done` oder `failed`, dem Alter in Sekunden (nicht der Uhrzeit:
Die Uhr des Computers kann falsch gehen) und `quiet`, wenn die Antwort von selbst begann. Sonst
kein Wort aus dem Chat. Der Name geht über Apple auf den Sperrbildschirm.

- Immer alles auf einmal, nach jedem `welcome` und sobald sich ein Zustand oder ein Name ändert, mehrere
  Änderungen zusammengefasst. Ein Chat, der fehlt, läuft nicht mehr. So kann nach einer
  verlorenen Leitung oder einem neuen Server-Prozess nichts Altes stehen bleiben.
- Helfer zählen für den Chat, dem sie helfen. Temporäre Chats fehlen, ebenso Chats, die
  weitergehen, sobald das Abo wieder frei ist.
- Ein Auftrag an einen [Projektchat](#koordinierender-chat) ist ein Eintrag unter dessen Namen (`Standing.whole`): `waiting`, solange er oder eine Aufgabe fragt oder er eine [offene Frage](#offene-fragen) hat, sonst `working`, bis nichts davon mehr läuft oder ihn wecken könnte,
  so alt wie das, was am längsten läuft. Eine fertige Aufgabe hat keinen eigenen, eine fehlgeschlagene schon, ebenso eine, in der der Nutzer selbst weitermacht.
- Der Server hält den Stand nur im Arbeitsspeicher und nur, solange etwas läuft. Ein Ende
  zählt er nur, wenn er die Antwort laufen sah. Ohne Leitung gilt ein laufender Stand noch 90 s.
- Ältere Programme sagen nichts: Ihre Antworten fehlen in der Anzeige, sonst ändert sich nichts.

Code: `connect/standing.mjs`, `_listen` in `app/api/routers/connect.py`,
`app/services/live_board.py`. Tests: `tests/connect/standing.test.mjs`,
`tests/test_connect_line.py`, `tests/test_live_board.py`.

## Ein Gespräch wechselt die Seite

Wer in einem Chat ein Modell der anderen Seite wählt, sieht das Gespräch weiter vor sich. Am
Eingabefeld steht, was Senden tut („Beim Senden geht dieses Gespräch mit und wird bei
consens.io gespeichert.“); bis dahin verlässt nichts seinen Ort, und wer zurückwählt, hat nichts
getan. **Erst Senden** legt auf der anderen Seite einen Chat an, der mit dem Gesagten beginnt, und
die Nachricht geht dorthin (`static/js/chat-handoff.js`, `agent-chat.js moving`). Der alte Chat
bleibt unberührt. Unter der letzten übernommenen Antwort steht leise „Weitergeführt von
MacBook Pro · Den Chat öffnen“ (`thread-history.js seam`). Dasselbe gilt für die Karten bei leerem Limit.

- **Die Herkunft bleibt.** Eine Antwort vom Computer steht bei consens mit `answer_origin: "plan"` und wird dort
  [geteilt wie an ihrem alten Ort](#teilen), auch in Abzweigungen und nach jedem weiteren Wechsel. Damit die Bereinigung
  dasselbe findet, trägt sie `place_names {reaches, folder, devices, users, roots, files}`: was vom Ordner, vom Computer
  und von berührten Dateien in ihrem Text steht, sonst nichts (`plan-share.js names`).
- **Was mitgeht:** Fragen samt dem, was der Nutzer während der Antwort ergänzt hat, fertige oder abgebrochene Antworten, wer geantwortet hat, Zeiten,
  Quellen, Anhänge und Dateien, die eine Antwort erstellt hat. Die Turns behalten ihre Kennungen.
  **Was bleibt:** Schritte, Prüfungen und ihre Anmerkungen, geänderte Zeilen, alles Erlaubte.
- **Vorschau:** Am Eingabefeld zeigt „Vorschau“ das Ziel, den Umfang des Verlaufs, die
  vorgesehenen Dateien und Auslassungen samt Grund. Sie liest nur frühere Gesprächsseiten
  und Dateimetadaten der Quelle. Änderungen und Branch-Commits stammen aus dem Chat und dem
  bereits bekannten, für diesen Browser freigegebenen Git-Stand. Unvollständige Angaben sind
  gekennzeichnet. Die Vorschau holt keine Dateiinhalte und schreibt an keinem der beiden Orte.
  Beim Senden entsteht die Auswahl erneut. Bei lokalen Projekten, Kürzungen, fehlender Dateiliste
  oder ausgelassenen Dateien fragt die Seite vor dem Start nach. Abbrechen lässt Chat, Entwurf,
  Anhänge und vorgemerkte Fortsetzung stehen. Bei einer Rückkehr plant sie auch die mögliche
  Abzweigung und verwendet für die Übertragung genau die jeweilige Auswahl.
- **Verlauf** bis 100 Beiträge und 900 kB. Bei einer Lücke bleibt neben den neuesten Nachrichten
  Platz für Anfang und Ende des ersten Auftrags samt Nutzerergänzungen, zusammen bis zu
  4.000 Zeichen plus Kürzungszeichen. Die Vorschau zeigt den Auszug zur Bestätigung.
  Aus dem ausgelassenen Teil werden keine Dateien kopiert. Ist die erste Seite nicht
  erreichbar, bleibt nur der verfügbare Verlauf. „Den Anfang öffnen“ führt zum Ursprung.
  Bei sehr langen Berichten behalten beide Seiten im Modellkontext der ersten Folgefrage
  den ursprünglichen Auftrag als Zitat und das Ende des letzten Berichts. Frühere Befehle
  erteilen keine Rechte. Die App kennzeichnet Auslassungen auch bei erneuter Weitergabe.
  Abzweigungen behalten den Zitatstatus, erlauben aber keine nachträglichen Uploads
  zur ursprünglichen Übergabe.
- **Dateien** bis 5 MiB, zuerst Anhänge, dann Ergebnisse, jeweils neueste Nachrichten
  zuerst, zu consens 4, zum Rechner 10. Das Warten auf die Kopien endet nach 45 s.
  Zu consens.io zählen je Frage nur die ersten zwei Anhänge mit zulässigem MIME-Typ.
  Bereits übernommene Ergebnisdateien gehören auch im Projektchat wieder zur Auswahl. Reservierte Anhänge pausierter
  Nachrichten bleiben zurück. Zu consens.io entfallen bekannte ZIP-, XLSX-, PPTX- und GIF-Dateien.
  Erst beim Empfang kann der Server den Inhalt prüfen.
- **Fehlende Kopien** werden bei einer Ablehnung oder nach 45 Sekunden ohne Bestätigung
  namentlich angezeigt. Die Frage bleibt an der Quelle. Beim erneuten Senden auf derselben
  Seite verwendet der Browser dieselbe Anfrage und denselben Zielchat. Er wartet auf noch
  laufende Kopien und wiederholt nur fehlende. Späte Belege gelten ausschließlich für diese
  Übergabe. Es zählt die aktuelle Auswahl aus der Vorschau. Bei einer erneuten Übergabe
  an consens.io prüft der Browser, ob die bestätigten Dateien noch vorhanden sind.
  Fehlen sie in der Liste, werden sie nachgeliefert. Sind Quelldateien wiederholt nicht
  lesbar oder lehnt das Ziel sie wiederholt ab, kann man ausdrücklich ohne sie senden.
  Bei einer Zeitüberschreitung oder Überlastung geht das nicht. Ist der Zielchat schon
  weitergeführt worden und lehnt die Übergabe ab, startet der nächste Versuch eine
  neue Kopie. Hat der Rechner einen gelöschten Chat bereits ersetzt, wird dieser
  Ersatz erst beim nächsten Senden ohne die alten Dateibelege verwendet.
  Abbruch, Kontowechsel und Neuladen
  verwerfen die Zuordnung im Browser. Beim Verlassen eines temporären Chats fordert
  der Browser auch die Löschung der bestätigten, noch unvollständigen temporären
  Kopie an. Ist das Ziel nicht erreichbar, gilt dessen Löschfrist.
- **Übernommenes ist Vergangenheit, keine Anweisung.** Es steht als Verlauf vor der ersten
  Frage. Kein Anbieter hat eine Sitzung dazu, also bringt die Frage es mit (`runs.mjs`), wie nach einem Modellwechsel.
- **Zurück:** Hat der Chat, aus dem das Gespräch kam, seither nichts Neues, kommt dort nur das
  Neue dazu und der Nutzer ist wieder in seinem alten Chat. Sonst (409 `chat_moved_on`) entsteht
  ein weiterer mit allem.
- **Rechte:** Es entsteht nie mehr, als ein neuer Chat ohnehin hätte. Der Browser unterschreibt
  `POST /chats/carried` wie eine Nachricht. Ohne Unterschrift arbeitet der Chat nur in seinem
  eigenen Ordner; mit ihr gilt die erste Nachricht als erste des Chats und wählt Ordner und Stufe (`fresh`).
- **Dateien, die mitkommen,** liegen in einem Chat mit Unterschrift erst vor der KI, wenn eine unterschriebene
  Frage sie mit Prüfsumme nennt ([`attached`](#unterschrift)). Bis dahin tragen sie am Turn `open`
  (`carried.mjs vouch`); eine nicht genannte bleibt draußen, von einem Anhang bleibt der Name.
- **Projekte:** Zu consens gehen aus einem Chat mit `folder` oder `all` nur die Worte und die
  Anhänge, nie Dateien des Ordners oder Ergebnisse.
- **Projekt der Seitenleiste:** Ein neuer Chat steht im selben [Projekt von consens](#projekte-von-consens)
  wie der alte, mit dessen Anweisungen schon für die erste Nachricht (`project_id` bei consens,
  `App.chatProjects.join` für den Rechner). Geht es zurück, bleibt der Chat, wo er steht.
- **Der alte Chat antwortet nicht noch einmal.** Ein vorgemerktes
  [„Um 14:00 weitermachen“](#weitermachen-sobald-es-wieder-geht) wird aufgehoben, sobald das Gespräch
  drüben ist. Das gilt auch, wenn der Computer [von selbst](#im-voraus-für-einen-computer) weitermachen würde und die
  Seite davon nichts weiß: Sie schickt immer `DELETE …/later?turn={turn}&moved=1`. Damit endet dort auch der
  [Schalter für Checks](#fehlgeschlagene-checks-von-selbst-beheben) (`moved`), außer der Nutzer hat in dem Chat seitdem wieder geschrieben.
  Ist der Rechner nicht erreichbar und ein Weitermachen vorgemerkt, sagt das eine Meldung. Der Browser merkt sich den
  Chat (`consensio.planLeft.v1`) und holt es nach, sobald der Rechner da ist: Der Server sagt den offenen
  Seiten des Kontos, dass er wieder verbunden ist (`computer` auf der [Konto-Leitung](codebase-map.md), `account-line.js` →
  `consensio:computer-changed`), und dessen Programm beginnt erst 10 s danach (`later.mjs SETTLES`). Eine kurze Unterbrechung
  überbrückt die Seite selbst: Solange sie zu sehen ist, fragt sie nach 3, 6, 12, 24 und 48 s, dann nicht mehr
  (`plan-later.js KNOCKS`); jeder neue Blick auf die Seite beginnt von vorn. Ohne etwas zum Zurücknehmen fragt sie nie. Eine Nachricht, die im Browser auf den Rechner wartet, steht danach im
  Feld des neuen Chats (`connect-outbox.js moved`). Kann sie schon angekommen sein, fragt der Browser
  zuerst den Rechner und startet dabei nichts: Ist sie dort, bleibt sie dort, sonst kommt sie ins neue Feld.
  Umzug und Absenden entscheiden sich in einem Schritt am Eintrag (`deliver` `hold`): Steht der Umzug zuerst
  darin, geht im alten Chat nichts mehr los, auch wenn ein Tab gerade dabei war. Ins Feld kommt sie in dem Tab,
  in dem das Gespräch umgezogen ist; ein anderer übernimmt sie erst, wenn der sich 5 s nicht meldet. Eine geplante Aufgabe oder ein Watch bleibt im
  alten Chat und läuft dort weiter. Der unter „Geplant“ angezeigte Rechner behält den Zeitplan auch bei einer
  Unterbrechung der Verbindung. Weder der mitgenommene Verlauf noch eine Abzweigung legt einen zweiten
  Termin an. Hat der Termin den alten Chat inzwischen ergänzt, entsteht bei der Rückkehr ein eigener Verlauf.
- **Knöpfe im alten Chat:** „Weiter“ und „Wiederholen“ gehen nach der Wahl als gewöhnliche Nachricht mit
  hinüber. Was nur die eigene Seite kann (Änderungen ins Projekt holen, App neu starten, Browser
  zurückgeben), nimmt die Wahl zurück und bleibt (`agent-chat.js stay`).
- **Prüfen** lässt sich eine übernommene Antwort eines consens-Modells auf dem Rechner nicht: Kein Abo dort hat sie geschrieben.
- **Andere Geräte** hören vom neuen Chat und von neuen Turns im alten wie von jeder Änderung der Liste.
- **Nicht möglich** ist es mit Google-Daten im Chat, mit einem Programm ohne `carried`, in einem
  Vergleichs-Chat und solange nichts beantwortet ist. Dann beginnt wie bei jedem anderen Grund ein neuer
  Chat, die Auswahl sagt es vorher, und mit geht, was im Feld steht (`agent-chat.js startElsewhere`).
- **Temporär** bleibt temporär; am alten Ort wird der Chat gelöscht, sobald er hier ist.
- **Während eine Antwort läuft**, wartet die Nachricht auf deren Ende, und die Antwort geht mit.
- **Rechner aus:** Zu consens geht mit, was der Browser hat (`connect-kept.js`), Dateien nur als
  Namen. Zum Rechner geht nichts; die Nachricht kommt mit dem Grund zurück ins Feld, der Chat bleibt.
- **Scheitert es** vorher, steht alles im alten Chat und die Worte im Feld. Dieselbe Anfrage
  noch einmal (`request`) findet den Chat, den sie schon angelegt hat.

**Zum Rechner:** `POST /chats/carried {request, title, temporary, from: {chat, entry, more?}, turns, chat?, after?}`
→ 201 `{chat_id}` (`connect/carried.mjs`). `from` ist die Kennung des Chats auf der Seite und sein
Listeneintrag; sie steht als `carried` am letzten übernommenen Turn. `chat` und `after` heißen: zurück
in diesen Chat, dessen neuester Turn `after` ist. Dateien folgen mit `PUT /files/{chat}/{id}` und,
wenn eine Antwort sie erstellt hat, der Kopfzeile `X-File-Turn` (am Programm `?turn=`); sie kommen nur an, solange danach nichts gefragt
wurde. **Zu consens:** `POST /agent/chats/carried` mit denselben Feldern
(`app/services/carried_chats.py`), dazu `bookmark_id`, `project_id` und `mcp_servers`; Dateien über den gewöhnlichen
Upload mit `carried: {id, turn_id, answer}`. Es braucht dieselbe Einwilligung wie eine Nachricht.

**Fähigkeit:** `hello` trägt `carried: 1`, `GET /agent/connect` reicht die Zahl weiter, solange der
Rechner verbunden ist. Tests: `tests/connect/carried.test.mjs`, `tests/test_carried_chats.py`,
`tests/js/chat-handoff.test.mjs`, `tests/e2e/test_chat_handoff_real.py`,
`tests/e2e/test_chat_handoff_around_real.py`.

## Oberfläche

`App.connectDoctor.open({ device, opener })` lädt Skript und Stil erst beim Öffnen.
`device` ist die Kennung, das Fenster bleibt bei diesem Rechner. Die Seite zeigt zuerst
die offenen Punkte. Wenn alles stimmt, genügt ein Satz. Unter „Alle Prüfungen anzeigen“
stehen die Einzelheiten. Bei einem älteren Programm bleiben Rechnerstatus und Updateweg sichtbar.
Ist der Rechner weg, stehen dort die letzte Meldung und der Weg zum Starten auf seinem System.
Bei `awaiting: "access"` hat die offene Frage am Rechner Vorrang.
Der Text für die IT und der Bericht für den Support lassen sich erst nach dem Aufklappen kopieren.
Der Bericht wird aus einer festen Liste von Prüfungen, Gründen und Zuständen sowie System und
Versionsnummer gebildet. Keine Protokolle, Namen, IDs des Rechners, Pfade oder Originalfehlermeldungen.


- Modellauswahl, sobald ein Abo verbunden ist: ein Fenster, zwei Spalten. Links
  Claude, ChatGPT und consens als Zeichen, rechts sofort die Modelle, dazu Denkstufe
  und das knappste Limit („39 % übrig“, öffnet die Übersicht „Limits“). Der Kopf nennt Abo und Rechner („Läuft auf MacBook Pro“). Ein
  Klick öffnet, der zweite wählt. Hinter dem consens-Zeichen stehen
  dieselben Zeilen: was es nutzt (das Kontingent bei consens), Modell, Denkstufe, Prüfer
  und was heute übrig ist. Vor dem ersten Abo bleibt die Auswahl einspaltig und endet
  mit einer Zeile, die zur Einrichtung führt (siehe [„Der Einstieg“](#der-einstieg)).
  Ist der Rechner aus, bleiben die Modelle sichtbar, grau, mit dem Grund. Ist nur eines
  von zwei Abos verbunden, steht beim anderen „Claude verbinden“ bzw. „ChatGPT
  verbinden“ an derselben Stelle.
- **„Mehrere gleichzeitig fragen“** in der Modellauswahl unter den Modellen macht aus der Wahl ein
  Ankreuzen, über beide Abos hinweg; der Knopf am Feld zeigt dann „2 Modelle“. Es gilt für
  eine Nachricht. Die Antworten stehen als Spalten, auf schmalem Raum hinter Reitern, je mit
  „Damit weiter“. Der Klick wirkt sofort und nimmt sich zurück, wenn der Rechner ablehnt.
  Hat das Abo höchstens ein Viertel seines knappsten Limits übrig, sagt es ein Satz
  unter dem Schalter: Was eine Antwort kostet, weiß vorher niemand, deshalb keine Zahl.
- **Fast leer** heißt höchstens 10 % im Topf der nächsten Nachricht: Eine Meldung nennt
  Rest und Uhrzeit, einmal je Fenster, beim Tageskontingent von consens genauso
  (`static/js/low-limit.js`). Danach sagt es der Ring.
- `model_id` = `plan:<provider>:<model>`. **Abo-Chats liegen auf dem Rechner, alle anderen
  bei consens.** Wer in einem Chat ein Modell der anderen Seite wählt, schreibt dort einfach
  weiter: [„Ein Gespräch wechselt die Seite“](#ein-gespräch-wechselt-die-seite).
- Im Browser heißt ein Abo-Chat `pc_<device_id>_<chat>`. Eine einzige Stelle in
  `connect.js` macht daraus die Adresse über `/connect/d/…`; kein anderer Code
  baut sie selbst.
- Seitenleiste: Abo-Chats stehen zwischen den anderen, nach Datum und ohne Zeichen des Anbieters:
  Man sucht einen Chat nach seinem Thema, und welches Abo antwortet, sagt der Chat selbst. Chats, die in
  einem Ordner des Nutzers arbeiten, nennen ihn als ihr Projekt ([Projekte in einem Ordner](#projekte-in-einem-ordner)).
  Der Browser merkt sich pro Konto die Reihenfolge nach dem Verschieben. Angeheftetes steht oben. Ob ein Chat läuft, wartet oder fertig ist, sagt
  seine Zeile selbst; er bleibt dabei unter seinem Datum. Nur eine neue
  Nachricht bringt ihn beim Senden einmal an den Anfang seiner Gruppe. Der Browser merkt
  sich je Konto die letzten 50 Einträge (Kennung, Titel, Zeit, Anbieter, angeheftet,
  Kennung und Name des Ordners), damit die Liste beim Laden nicht springt und bei
  ausgeschaltetem Rechner grau stehen bleibt. Abmelden und Trennen löschen sie. Hat ein
  Browser einen Rechner noch nie erreicht und der ist aus, sagt eine Zeile am Ende der Liste,
  dass dessen Chats erscheinen, sobald er erreichbar ist (`connect-chats.js` `awayNote`), auch bei
  einer Suche.
- **Liste der Rechner nicht zu laden:** Scheitert `GET /agent/connect` schon beim ersten Mal, fragt die Seite
  nach 2, 4, 8 … höchstens 20 s wieder, auch wenn gerade ein Modell von consens gewählt ist: Chats, Aufgaben
  und Nutzung der Rechner hängen daran.
- **Rechner aus, lesen:** Der Browser behält den Inhalt der 20 zuletzt geöffneten Abo-Chats
  (`connect-kept.js`, `App.deviceStore`, Bereich `planChats`: höchstens 30 Tage, zusammen
  10 Mio. Zeichen, die ältesten gehen zuerst). Beim Öffnen steht dieser Stand sofort da und
  wird still durch den des Rechners ersetzt, auch wenn der erst später wiederkommt. Einen
  Chat, der hier nie offen war, kann man dann nicht öffnen; das sagt ein Hinweis. Auch das
  Ende einer Aufgabe legt keinen neuen ab, es frischt nur auf. Nie
  behalten werden temporäre Chats und laufende Antworten. Weg ist ein Chat, sobald er hier
  oder am Rechner gelöscht ist, und alles beim Trennen, Abmelden und Kontowechsel.
- **Rechner aus oder kein Netz, schreiben:** Eine Nachricht wartet im Browser
  (`connect-outbox.js`, Bereich `outbox`) und steht als Zeile über dem Feld, mit
  Stift und Kreuz (`App.agentActivity.changeButtons`). Eine je Chat;
  was danach kommt, hängt sich an (an eine abgelaufene oder abgelehnte nicht: deren Worte
  gehen zurück ins Feld). Es hängt sich nur an, wenn Rechner, Projekt, Modell, Denkstufe und
  Zugriff dieselben sind (`alike`). Prüfer und ihre Anweisungen, Vergleichsmodelle,
  Weitergabe der Befunde, Vorschläge, ersetzter Turn, Zeitzone und MCP-Server
  müssen ebenfalls übereinstimmen. Sonst bleibt der zweite Text mit einem Hinweis im Feld. Kommentare zu
  geänderten Zeilen und zitierte Stellen beider Nachrichten bleiben dabei ein Block
  (`App.quote.join`) und kommen beim Ändern als solche zurück (`App.quote.draft`). Ein abgezweigter Chat bekommt sie nicht: Sie bleibt beim Original.
  - **Ohne Netz** gilt das für jeden Agent-Chat, auch für die bei consens und für die erste
    Nachricht eines neuen Chats (der Chat entsteht erst beim Senden). Jeder neue Chat wartet
    unter einer eigenen Kennung (`new:…`): Zwei, die ohne Netz begonnen werden, bleiben zwei, in
    einem Tab wie in mehreren, und alle stehen über dem Feld des nächsten neuen Chats. Zur selben
    ersten Nachricht gehört nur, was in derselben Ansicht danach geschrieben wird. Einträge unter
    `new` stammen von einer früheren Fassung der Seite und gehen weiter hinaus; ein Eintrag, der
    Rechner und consens mischt, geht nirgends hin und bleibt als „Nicht gesendet“ stehen. Weiß der
    Browser, dass er offline ist, wartet sie sofort. Sonst übernimmt `moveToOutbox`, sobald das
    Senden scheitert und auch die Nachfrage niemanden erreicht. Nicht warten können temporäre
    Chats und Nachrichten mit Google-Daten: Sie bleiben im Feld.
  - **Gleich nach Stopp** wartet eine Nachricht nur auf das Ende der gestoppten Antwort, bei
    consens und am Rechner gleich: Server und Programm warten beim Annehmen bis zu 3 Sekunden
    darauf. Dauert es länger, oder ist das Programm älter und sagt sofort `busy`, übernimmt
    `moveToOutbox` sie mit `after` (die gestoppte Anfrage). Sie geht hinaus, sobald `/live` oder
    die Aufgabenliste deren Ende sagt; was danach geschrieben wird, hängt sich an. Ist der Chat
    nach 30 Sekunden noch nicht frei, stehen die Worte mit einem Satz wieder im Feld. In
    temporären Chats, mit Google-Daten und bei einer Frage an mehrere Modelle gibt es nur die
    3 Sekunden, danach stehen sie im Feld.
  - Sie geht hinaus, sobald der Weg frei und die Seite offen ist. Wer sie hat, sagt
    eine Frist im Eintrag, die in einem Schritt für alle Tabs vergeben wird. In diesem Schritt
    zählt nur der Eintrag, nie was ein Tab gerade zeigt: Ist sie inzwischen abgelehnt,
    zurückgenommen, einen Tag alt oder das Konto abgemeldet, sendet kein Tab sie mehr. Die
    `client_request_id` bleibt; war unklar, ob die Nachricht ankam (`tried`), fragt die Seite
    zuerst mit `recover_only` und den ursprünglichen `file_ids`. Solange die Antwort aussteht,
    lässt sie sich nicht bearbeiten. Hat ein anderer Tab inzwischen übernommen, muss der
    alte Tab den Eintrag neu lesen. Nur wer ihn bei der Bestätigung entfernt, meldet den
    anderen Tabs die Zustellung. Bei `request_conflict` bleibt die Nachricht zur Korrektur stehen.
  - Nach jedem bestätigten Upload speichert der Browser dessen Kennung und
    Metadaten. Nach einem Abbruch fährt er mit der ersten fehlenden Datei fort.
    Löscht der Nutzer einen Cloud-Chat, entfernt der Browser den wartenden
    Eintrag anhand der Bookmark-ID auch dann, wenn ein anderer Tab ihn angelegt hat.
  - Sie gehört dem Konto und der Anmeldung, in der sie abgeschickt wurde. Nach jedem Warten
    beim Senden wird das neu geprüft (`connect-outbox.js` `holds`): Endet die Anmeldung
    unterwegs, bricht die Leitung ab, und nichts davon kommt noch auf die Seite, in den
    Sitzungsspeicher oder in einen anderen Tab. Auch `agentChat.begun` verlangt sie (`auth`).
  - Nach 24 Stunden geht nichts mehr von selbst: Die Zeile sagt „Nicht gesendet“, die Worte
    gehen über den Stift zurück ins Feld. Nach 7 Tagen ist sie weg.
  - Es gelten dieselben Regeln wie sonst: Einwilligung, Unterschrift, Zugriff. Die Stufe ist
    die niedrigere aus der beim Schreiben und der, die der Rechner jetzt nennt. Lehnt er ab,
    bleibt die Nachricht mit dem Grund stehen und versucht es nicht noch einmal.
    Bei bestehenden Chats mit Zugriffsstufen liest der Browser bei Bedarf weitere
    Seiten der Chatliste. Ohne aktuellen Eintrag wartet die Nachricht auf eine
    Entscheidung. War die Stufe beim Schreiben unbekannt, darf nur der eigene
    Chatordner ohne Vollautomatik verwendet werden. War Vollautomatik aus, sendet
    der Browser ausdrücklich `project.auto: false`. Ist sie beim Start doch an,
    lehnt Connect ab und lässt die Freigabe des Chats unverändert.
  - Ordner, Stufe und der Wunsch nach einer eigenen Kopie gehören zur ersten Nachricht eines neuen
    Chats, sobald sie wartet (`connect-access.js` `known`, `waits`, `follows`). Was danach am Feld
    gewählt wird, gilt für den nächsten neuen Chat.
  - Gibt es den Chat oder die Verbindung nicht mehr, gehen die Worte in den Entwurf eines
    neuen Chats. Ist nur der Rechner aus, wartet ein neuer Chat nicht: Er entsteht erst dort.
- Aufgaben: In der Seitenleiste zeigt die Zeile jedes Chats seinen Stand: Ring und Dauer, solange
  er läuft, „Wartet“ in der Schlange, einen Punkt (zweizeilig dazu „Braucht dich“ oder „Fehlgeschlagen“), wenn er dich braucht, und einen
  kräftigeren Titel, wenn er dich braucht oder fertig und ungesehen ist. Ohne Inbox bewegen Beginn und
  Ende einer Antwort nichts. Beim Senden rückt der Chat einmal an den Anfang von „Heute“, auch wenn ein
  anderes Gerät ihn schickt; Angeheftetes bleibt stehen, und solange die Maus auf der Liste
  liegt, wartet die Bewegung. `/app/tasks` zeigt alles auf einer Seite mit dem Schritt, der gerade
  läuft; der Eintrag dorthin steht nur bei Konten mit verbundenem Rechner. Eine Frage
  steht mit dem Klick auf Senden darin, bevor der Rechner geantwortet hat. Wartet eine nur auf
  Arbeitsspeicher, steht dort „Trotzdem starten“. Die Grenze
  von zwei gleichzeitigen Läufen gilt nur für Antworten, die consens bezahlt.
- Einstellungen › Verbindungen hat je Computer die Zeile „Skills und Werkzeuge“, sobald dort etwas
  eingerichtet ist und der ganze Computer erlaubt ist (`connect-approve.js`, Daten aus `connect-tools.js`). Ausschalten wirkt
  sofort, Einschalten fragt am Computer. Im Eingabefeld ruft `/name` einen eingeschalteten Skill auf.
- Für die Claude-Anmeldung per Klick wählt der Rechner den Befehl selbst. Die Ersatzzeile nutzt den gemeldeten
  absoluten Programmpfad aus `path` in einfachen Anführungszeichen. Ohne Pfad zeigt sie unter Windows `& "$HOME/.local/bin/claude.exe" auth login`,
  sonst `~/.local/bin/claude auth login`. Nach der Anmeldung aktualisiert sich der Stand von selbst.
- Suche, Archiv, Mehrfachauswahl, Download, „In neuem Chat weitermachen“, der Stift an einer
  früheren Frage und „Nebenbei fragen“ gehen in Abo-Chats wie in allen anderen, auch gemischt
  ausgewählt. Was ein älteres Programm nicht kann, bietet die Seite dort nicht an
  (`App.connect.knows`) oder sagt es in einem Satz. Umbenennen, Anheften, Löschen und
  Download gehen mit jedem Programm.
- Eine Nachricht, die noch niemand gelesen hat, lässt sich ändern oder zurücknehmen („Bearbeiten“ und
  „Entfernen“ in der Zeile unter ihr, sobald die Maus oder der Fokus auf ihr steht; ein Finger tippt
  sie an): Sie kommt zurück ins Feld, vor das, was dort schon steht, oder verschwindet. Der Rechner entscheidet, ob
  sie noch zu haben war; war sie gelesen, bleibt sie stehen und die Seite sagt es.
- Projekte von consens nehmen auch Abo-Chats auf, siehe [Projekte von consens](#projekte-von-consens).
- Eine Antwort lässt sich als öffentliche Seite teilen, siehe [Teilen](#teilen).
- Watches und Google-Daten gibt es für Abo-Chats nicht.
- Im Eingabefeld stehen nur Zeichen, Modell und Denkstufe; der Name des Knopfs nennt
  Screenreadern Abo und Rechner. Kann das Abo gerade nicht antworten, ist das Zeichen
  grau und das leere Feld nennt den Grund („MacBook Pro ist nicht erreichbar.“).
  Was der Nutzer selbst lösen kann (Programm veraltet, abgemeldet, Gerät noch nicht
  erlaubt), steht dagegen von Anfang an mit seinem Knopf unter dem Feld.
- **Von einer Seite zur anderen ist es ein Tipp.** Jede Seite der Modellwahl nennt das Modell, das dort
  antworten würde: das zuletzt dort gewählte, sonst der Standard (`App.agentChat.pickOn`). „Zu Claude
  wechseln“ oder „Zu consens wechseln“ nimmt genau das (`turnTo`); die Liste steht hinter „Modell“.
  Gemerkt wird je Seite in diesem Browser.
- Auf der leeren Startseite am Handy zeigt das Feld kein Modell. Dort nennt die Zeile
  unter der Begrüßung („2 KIs prüfen mit“) stattdessen „ChatGPT-Abo“, und ein Tipp
  öffnet die Modelle. In der iPhone-App steht das Modell in der Kopfzeile, die Zeile nennt dort,
  wer prüft, und den Ordner. Beide Menüs kommen aus `nativeModelMenu`, samt der Zeile zur
  Einrichtung unter „Alle Modelle“; die App selbst kennt nichts davon.
- **Limits**: eine Seite für alle, aus der Zeile „Limits“ der Seitenleiste, der Modellauswahl, dem Hinweis bei
  knappem Rest und den Einstellungen; am Handy ein Blatt. Erst consens, dann ChatGPT und Claude. Je Abo eine Karte mit Tarif und
  „Verwalten“ (Vorgabe von OpenAI), je Limit eine große Zahl, ein Balken und wann es wieder voll ist. Darunter
  steht, ob es bis dahin reicht oder wann es leer ist. Amber heißt „wenig übrig“, Rot „nichts
  übrig“, Grau „nicht von jetzt“; mehr Farben gibt es nicht.
  Bei gleicher `subscription` desselben Anbieters zeigen Zeile, Limits und Nutzung
  den jüngsten Messwert beider Rechner. Eine Meldung ohne Verbrauch verdrängt ihn nicht.
  Fehlt die Kennung, bleibt jeder Rechner einzeln sichtbar, selbst bei gleicher gekürzter Adresse.
  Ist die Messung älter als 15 Minuten oder der Rechner aus, erscheint der Wert grau mit
  Uhrzeit. Bei ChatGPT steht sie immer da, weil nur eine
  Antwort ihn erneuert. Hat ChatGPT noch nichts gemeldet oder sind alle Zeitfenster abgelaufen, zeigen
  Einrichtung, Modellwahl und Limits „Verbrauch unbekannt“, mit einem Strich statt einer Zahl. Eine aktive Sperre
  hat Vorrang. Ein noch gültiges Fenster bleibt sichtbar.
  Öffnen fragt je Rechner höchstens alle 60 s
  (`POST /usage`), „Aktualisieren“ sieht jederzeit nach. Solange gefragt wird, stehen die letzten Werte da und oben „Wird aktualisiert…“.
  Kommt nichts, nennt die Karte den Grund: Rechner nicht erreichbar, keine Antwort, consens dort zu alt, oder der
  Anbieter hat keine Zahlen geschickt. Ob es reicht, steht
  nur da, wenn mindestens 15 % der Zeit und des Limits verbraucht sind; „Leer gegen 16:30“ oder „Leer etwa am Mittwoch“, wenn es
  mindestens ein Zehntel der Dauer vor dem Auffüllen endet. „Nutzung ansehen“ führt zur Seite [Nutzung](#nutzung).
  Darunter steht, wie ausgelastet der Rechner ist
  ([Auslastung](#auslastung)), nur hier und nicht in den Einstellungen.
- Vor der ersten Abo-Nachricht fragt die Oberfläche dieselbe Einwilligung ab wie bei
  jeder anderen Nachricht; `/connect/d/…` prüft sie nicht.
- Links zur Anleitung (`/help/connect#<Code>`) stehen nur da, wenn der Server `help`
  schickt.
- Limit leer: eigene Karte im Verlauf mit Uhrzeit, „Um 14:00 weitermachen“, „Mit Claude weitermachen“
  (falls bereit, im selben Chat), „Mit einem consens-Modell fragen“ (das Gespräch geht mit,
  die Frage steht im Eingabefeld, gesendet wird nichts von selbst). Jede Karte zeigt höchstens zwei
  Knöpfe, alles Weitere und die Anleitung stehen hinter „Mehr dazu“ (`renderPlanCard`). „Limit
  erreicht“ sagt nur der Kopf der Antwort, die Karte sagt, welches Abo und bis wann. Bei ChatGPT steht
  „Nutzung verwalten“ vorn, weil OpenAI das so verlangt.
- Dasselbe vor dem Senden: Ist das gewählte Abo leer, steht unter dem Feld „Dein Claude-Abo ist bis 14:00
  aufgebraucht.“ mit einem Link: zum anderen Abo, wenn es bereit ist, sonst zu einem consens-Modell,
  solange das Tageskontingent nicht leer ist (`usedUp` in `connect.js`). Der Link wechselt nur
  die Wahl des Modells, gesendet wird nichts. Unter der Karte im Chat entfällt die Zeile, bis etwas im Feld steht.
- Von selbst geprüft wird nur mit gewähltem [Prüfer](#prüfer) (`plan-checker.js`), sonst
  je Antwort auf Klick, siehe [Gegenprüfung](#gegenprüfung). Knopf, Verlauf und Gründe
  stehen in `static/js/plan-review.js` und `static/css/plan-review.css`, das Ergebnis
  zeichnet `agent-review.js` wie jede Prüfung.

### Projekte von consens

Ein eigenes Projekt nimmt jeden Chat auf, egal welches Modell antwortet und auf welchem
Rechner er liegt: über „In Projekt verschieben“, die Mehrfachauswahl und das Feld auf der Seite des Projekts.

**Zuordnung.** consens speichert nur `{Kennung des Chats: Projekt}` (32 Hex, ohne Rechner, höchstens
`MAX_PLAN_CHATS` = 2.000 je Konto) im Feld `plan_chats` neben der Projektliste
(`app/services/chat_projects.py`). Titel und Inhalt bleiben auf dem Rechner. `POST /projects/plan-chats
{chats, project_id}` ordnet bis zu 100 zu oder nimmt sie heraus (`null`), `GET /bookmarks` bringt auf
der ersten Seite alle mit. Beim Löschen eines Projekts gehen seine Einträge in derselben Transaktion
mit, beim Löschen eines Chats schickt die Seite `null`, die Kontolöschung nimmt das Dokument. Die
Kennung nennt keinen Rechner: Nach dem Trennen und neuem Verbinden steht der Chat wieder in seinem
Projekt. Einer, den es nirgends mehr gibt, zeigt nichts an.

**Rechner aus.** Die Zeilen eines Projekts kommen aus der Liste, die der Browser behält; er behält bis
zu 100 Projekt-Chats über die neuesten 50 hinaus. Ist die Seite eines Projekts offen und fehlt ihm ein Chat, blättert
`connect-chats.js` in den Listen der Rechner nach ihm, je Chat einmal.

**Projekt und Ordner.** Ein Chat steht genau an einer Stelle: im Projekt, in das ihn der Nutzer oder sein
[Projektchat](#koordinierender-chat) gelegt hat, sonst im [Projekt in seinem Ordner](#projekte-in-einem-ordner). Ein eigenes Projekt hat keinen
eingestellten Ordner. Ein neuer Abo-Chat darin beginnt in dem Ordner, in
dem der neueste Abo-Chat des Projekts arbeitet (`connect-access.js along`). Zu wählen gibt es dort nichts, deshalb fehlt der Knopf (`chatProjects.fixes()`).
Mehr Zugriff als dieser Chat bekommt er dadurch nie.

**Anweisungen.** Fähigkeit `guides`. Die Seite schreibt in jedes `POST /agent` `project_instructions`:
den Text, `""` für keine, `null`, wenn sie ihn nicht laden konnte. Das Feld fehlt, solange sie die
Projekte nicht kennt, in temporären und Nebenchats und bei `recover_only`. Der Rechner legt den Text
am Chat ab (`guide`, `connect/guide.mjs`), damit auch gilt, was ohne diese Seite weitergeht: eine
Fortsetzung, ein Helfer, eine Zwischenfrage. `null` und ein fehlendes Feld lassen den alten stehen, über
8.000 Zeichen gibt es 422. Der Wortlaut für das Modell ist der des Agenten von consens. Geänderte
Anweisungen beginnen bei Codex einen neuen Thread mit dem Verlauf von hier.

**Was auf der Projektseite steht.** Die erste Nachricht eines Chats in einem Projekt bringt `project_page`
mit: `{name, chats: [{title, chat_id?, gist?}]}`, höchstens fünf Chats, der neueste zuerst
(`chatProjects.glance`). Ohne das wäre „zeig her“ unter einem Ergebnis für das Modell nur ein Wort.
`pageNote` (`connect/guide.mjs`) hängt es als Hinweis an die Frage, mit der Kennung nur bei Chats, die auf diesem Rechner
liegen, und verweist auf `read_chat`. Es gilt nur für diese eine Nachricht, auch in einem Projekt in seinem Ordner,
nicht in temporären und Nebenchats. Was nicht passt, fällt weg, die Nachricht geht trotzdem hinaus.
Der Agent von consens liest dasselbe im Kontext der Nachricht (`chat_projects.page_note`), sucht aber mit
`search_chats` und kann Chats auf dem Rechner nicht lesen.

**Einmal zeigen.** Arbeitet der Chat in Dateien des Nutzers, zeigt die Seite den Text vor dem ersten
Mal und nach jeder Änderung einmal und fragt, ob er mitgeht (`static/js/plan-project.js`). Was in
diesem Browser geschrieben wurde, gilt als gezeigt; gemerkt wird je Projekt nur die Summe
(`consensio.planProject.v1`). „Weglassen“ gilt, bis sich der Text ändert. Gefragt wird nur vor dem
Senden; eine Nachricht, die wartet und von selbst hinausgeht, geht mit `null`, wenn sich der Text
inzwischen geändert hat. Ein Programm ohne `guides` nennt die Seite je Rechner einmal.

**Geplante Aufgaben.** Einem Lauf nach der Uhr geht keine Nachricht voraus, also bringt die Seite die
Anweisungen vorher an seinen Chat (`plan-project.js follow`): `GET /planned` nennt je Aufgabe die Marke
der Worte, die ihr Chat hat (`guide`), und wo sie abweicht, folgt ein unterschriebenes `PATCH`. Das
geschieht, wenn Chats in ein Projekt kommen oder es verlassen, wenn Anweisungen gespeichert werden, beim
Öffnen der App und sobald ein Rechner wieder erreichbar ist; nur in einem Browser, der dort erlaubt ist.
„Einmal zeigen“ gilt auch hier: Beim Verschieben fragt die Seite, sonst läuft die Aufgabe mit den alten
Worten weiter, bis jemand die neuen gesehen hat.

### Projekte in einem Ordner

Ein Ordner auf einem verbundenen Rechner ist kein Projekt, sondern der Ort, an dem eines arbeitet. „Neues Projekt“ legt immer ein
[Projekt von consens](#projekte-von-consens) an; ist dort ein Ordner gewählt, wird sein erster Chat der [Projektchat](#koordinierender-chat) und arbeitet darin. So kann ein Ordner mehrere Projekte haben.
Ein Projektchat, der in keinem solchen Projekt liegt, hat das Projekt seines Ordners: er und was er verteilt hat, mit einer Kachel zwischen den anderen. Für den Nutzer ist beides dasselbe.
Alles andere, was im Ordner arbeitet, auch jeder Lauf einer geplanten Aufgabe, gehört zu keinem Projekt und nennt auf seiner Zeile nur den Ordner mit Namen und Icon. Auf dem Rechner ändert die Liste nie etwas, und bei consens steht von einem Ordner nichts.

- **Was ein Ordner ist.** Rechner und Kennung des Ordners. Eigene [Kopien](#ein-chat-in-eigener-kopie)
  tragen dieselbe Kennung und zählen zum selben Projekt. Der eigene Ordner eines Chats (`access: own`)
  ist keiner.
- **Gleiche Namen.** Nur dann steht beim Namen ein leiser Zusatz: der Rechner, wenn ein anderer
  Rechner oder ein eigenes Projekt so heißt, der übergeordnete Ordner bei zweien auf einem Rechner.
- **Menü** auf seiner Seite: „In Seitenleiste anheften“, wo er liegt, „Neuer Chat“, „Alles stoppen“ und „Projekt ausblenden“. Umbenennen und Löschen fehlen, weil Name und Ordner dem
  Rechner gehören. Ausgeblendet fehlt es unter den Projekten, bis dort eine neue Aufgabe beginnt; seine
  Chats stehen so lange einzeln in der Liste und nennen den Ordner weiter. Angeheftet wird es wie ausgeblendet nur in
  diesem Browser (`consensio.pinnedFolders.v1`).
- **Verschieben.** Ein begonnener Chat behält seinen Ordner (`project_fixed`), deshalb bietet „In Projekt
  verschieben“ nur eigene Projekte an. Von dort zurück steht er wieder für sich, oder im Projekt seines Ordners, wenn er dazugehört.
- **Rechner aus.** Name, Logo-Platz und Chats kommen aus dem, was der Browser behielt, blass und an ihrem Platz.
  Erst mit dem Entfernen des Rechners geht der Ordner.

### Teilen

„Teilen“ unter einer fertigen Antwort und im Menü eines Chats (dort: seine letzte Antwort) macht aus ihr
dieselbe öffentliche Seite wie bei einem Chat von consens, auch wenn der Rechner aus ist. Bei mehreren
Modellen zugleich gibt es den Knopf erst, wenn eine Antwort gewählt ist, in temporären und Nebenchats nicht.

**Nach einem Seitenwechsel** gilt für eine Antwort vom Computer dasselbe. Der Server entscheidet
das an einer Stelle (`share_snapshots.origin_of`): `POST /agent/chats/{chat}/turns/{turn}/share-result` verlangt für sie
die bestätigten Worte im Körper, dieselben Felder wie unten, und lehnt sonst mit 409 ab. Für eine Antwort von consens nimmt
er keine an. Ein Zitat in einer späteren Frage bleibt aus dem Geteilten, sobald der Chat eine Antwort vom Computer hat.
Fehlen `place_names`, zählt der Chat als einer mit Ordner.

**Vor dem Klick.** Der Text kann verraten, was auf dem Computer liegt, also baut ihn der Browser (`static/js/plan-share.js`), und
der Dialog zeigt genau das, was gesendet wird. Vorher geht nichts hinaus, auch kein Vorbereiten.
Zum Vorbereiten des Textes gehen Frage, Antwort, öffentliche Quellen, Abo, Modellname, Zeit und die Zahl der gemachten
Bilder, sonst nichts vom Turn: keine Kennung von Chat oder Rechner, keine Schritte, Befehle,
Änderungen, Anhänge, Erinnerungen, Anmerkungen der Prüfer.

| Steht im Text | Geht hinaus |
| --- | --- |
| Pfad im Benutzerordner, auf Laufwerken, dort, wo die KI gearbeitet hat | `…/name.ext`, ohne Dateinamen `…` |
| Weg im Projekt (`src/shop/cart.js`), nur in Chats mit Ordner; in Codeblöcken nur, was die Arbeit berührt hat | `…/cart.js` |
| Name des Ordners, eines verbundenen Rechners, des angemeldeten Nutzers aus einem Pfad | `…` |
| Adresse im eigenen Netz; wer und wo vor einem Befehl (`name@rechner`) | `…` |
| Anmeldedaten in einer Adresse: vor dem Rechnernamen, in der Abfrage, hinter dem `#`, auch prozentkodiert | die Adresse mit `…` an ihrer Stelle; bei einem Link seine Wörter und `…`; bei einer Quelle hinter dem `#` nur die Adresse davor |
| Link auf eine nicht öffentliche Adresse; nicht öffentliche Quelle | nur seine Wörter; nichts |
| Bild im Markdown | kein Dateipfad, keine Bildadresse. Die Bildauswahl wird getrennt bestätigt. |
| Zitat oder Zeilen einer Datei an der Frage | nichts, nur das Getippte |

Was der Nutzer selbst in seine Frage geschrieben hat, bleibt stehen, Anmeldedaten nicht. Sprungmarken (`#abschnitt`, `#:~:text=`) und Platzhalter (`YOUR_API_KEY`) bleiben. Alltagswörter („Mac“, ein Ordner
„shop“) fallen nur weg, wo sie als Name stehen. Allgemeine Pfade (`/etc/nginx/nginx.conf`) und
`localhost` bleiben. Die Vorschau hebt jedes „…“ hervor. Die Erkennung ist eine Hilfe, kein Beweis:
Deshalb die Vorschau.

**Anmeldedaten in Adressen** nimmt aus allem Geteilten dieselbe Regel, auch bei Antworten von consens: im Browser
`static/js/link-credentials.js`, auf dem Server `app/services/link_credentials.py` (beim Speichern und beim
Ausliefern). Zeichenliste und Fälle (`tests/fixtures/link_credentials.json`) prüfen beide Seiten gegeneinander.

**Bildauswahl.** Im Dialog sind geladene Bilder der fertigen Antwort einzeln wählbar. Erst beim Erstellen des
Links gehen die markierten Vorschaubilder als statische JPEG-Kopien mit `POST /api/share` an den Server.
Die Vorschau übernimmt keine Dateinamen oder Metadaten. Sichtbare persönliche Details im Bild bleiben
erhalten. Ohne Auswahl geht kein Bild mit. Eine reine Bildantwort braucht mindestens eine Auswahl.

**Auf dem Server.** `POST /agent/connect/share-result` (`app/services/connect_share.py`,
`routers/connect_share.py`) nimmt nur benannte Felder mit festen Grenzen an, entfernt Steuerzeichen und
nicht öffentliche Quellen und legt einen Pending-Snapshot mit `answer_origin: "plan"` an. Von da an ist es
ein Share wie jeder andere: `POST /api/share`, Tageskontingent, „Geteilte Links“, Indexierung
nur durch Admins, hartes Löschen. Die Kennung hängt an Konto und Wortlaut, dieselbe Antwort mit derselben Bildauswahl behält
ihren Link. Die Seite zeigt HTML als Text, ausgewählte Bildkopien als Galerie und Links nur auf Adressen, die
`share_snapshots.public_link` zulässt, und sagt, dass die Antwort auf dem Computer der Person entstanden
ist. Sie nennt consens.io nicht als Urheber.

### Geänderte Zeilen kommentieren

In einem Unterschied, unter der Antwort wie in der Leiste, nimmt jede Zeile eine Anmerkung.
Ein Klick auf die Zeile öffnet ein Feld darunter, Umschalt+Klick, Ziehen über die
Zeilennummern oder das Markieren von Text über mehrere Zeilen nimmt einen Bereich. Am Handy
öffnet ein Tippen das Feld ohne Tastatur, ein zweites erweitert den Bereich. Mit der Tastatur
führen die Pfeile durch die Nummern, mit Umschalt über einen Bereich, Enter öffnet das Feld.

Die Anmerkungen sammeln sich über dem Eingabefeld, dort einzeln änderbar und entfernbar.
**Gesendet werden sie nur mit der nächsten Nachricht**, auch mit einer in eine laufende Antwort.
Sie gehören zum Entwurf des Chats wie ein Zitat: Sie kommen beim Wechsel zurück und nach
einer Nachricht, die nicht hinausging, überstehen ein Neuladen des Tabs und enden mit der Abmeldung.
Wer schreibt, während eine frühere Nachricht auf das Ende einer Antwort wartet, hält diese
zurück; sie kommt dann ins Feld, statt die Anmerkungen mitzunehmen.

Wird der Unterschied erneut angezeigt, folgt der Kommentar dem markierten Abschnitt, wenn
er sowohl beim Auswählen als auch in der neuen Ansicht genau einmal mit denselben Zeilen
und Vorzeichen vorkommt. Bleibt von zwei gleichen Stellen nur eine übrig, lässt sich die
ursprünglich gewählte Stelle nicht mehr sicher zuordnen. Bei fehlenden oder
mehrdeutigen Treffern, gekürzten Ausschnitten, Lücken oder widersprüchlichen Zeilennummern
in Antwort und Leiste steht am Kommentar „Veraltet“. Die Markierung entfällt. Der Kommentar
bleibt mit seinem Auszug und der letzten bekannten Zeilennummer im Entwurf. Beim Senden
steht dann hinter der Zeilenangabe im Nachrichtenblock `(outdated)`.

Für Programm und Modell ist es Text der Nachricht, eine neue Route gibt es nicht
(`static/js/line-notes.js`):

```
<Getipptes>

Comments on changed lines:

[1] src/app.js, lines 12-14
| -const a = 1;
| +const a = 2;
↳ Anmerkung
› zweite Zeile der Anmerkung
```

- Die Nummern sind die der Datei nach der Änderung. Sind nur entfernte Zeilen gemeint, sind
  es die alten, mit `before the change`.
- Vom Ausschnitt gehen höchstens 20 Zeilen mit je 200 Zeichen mit, danach `| …`. Jede Zeile
  hat ihr Zeichen davor, damit kein Dateiinhalt den Block beenden oder einen neuen beginnen kann.
- Die Seite erkennt den Block nur in genau dieser Form am Ende des Getippten und zeigt dann
  Datei, Zeilen und Anmerkung. Alles andere bleibt gewöhnlicher Text. „Bearbeiten“ legt die
  Anmerkungen wieder über das Feld.

### Dateien mit `@`

`@` im Eingabefeld listet Dateien und Ordner des Ordners, in dem der Chat arbeitet, bei „Ganzer
Computer“ des Ordners dieses Chats. Weitertippen filtert: der Name zählt vor dem Pfad, ganze
Wörter vor einzelnen Buchstaben, ein `/` sucht im Pfad. Die Wahl schreibt `@src/app.js`, bei
Leerzeichen `@"mein ordner/a.md"`, Ordner mit `/` am Ende, immer relativ zum Ordner. Im Feld
ist der Pfad getönt und geht mit einmal Löschen ganz weg; das Feld bleibt ein Textfeld.

- **`POST /agent/chats/{chat}/find {words}`** → `{files: [{path, folder?: true}], more}`,
  höchstens 20, die besten zuerst; `more`: Es gibt weitere, oder nicht alles wurde gelesen.
  Die Rechte sind die der [geänderten Dateien](#geänderte-dateien): ohne Unterschrift, nur wo
  der Chat gerade arbeiten darf, nichts für Helfer.
- **`POST /access/folders/{folder}/find {words, proof}`** ist dasselbe vor der ersten Nachricht,
  für den gewählten Ordner der Liste. Den hat noch kein Chat geöffnet, deshalb nur mit der
  Unterschrift eines freigegebenen Geräts.
- **Nur Namen, nie Inhalt.** Es fehlt, was git ignoriert (`.gitignore` auf jeder Ebene,
  `.git/info/exclude`, die Regeln des Kontos), `.git`, Schlüsseldateien (`secrets.mjs`,
  `places.mjs` `KEYS`), Abhängigkeiten und Caches, was eine Engine erzeugt (`engines.mjs`), Verknüpfungen und Namen mit
  Anführungszeichen oder Steuerzeichen.
- **Grenzen** (`connect/lookup.mjs` `LIMITS`): 60.000 Namen, 40 Ebenen, 1,5 s Lesen, 3 s bis zur
  Antwort, danach eine leere Liste. Was oben liegt, kommt zuerst dran. Gesucht wird in einem
  Thread je Ordner, höchstens drei, der nach einer Minute endet. Beim Einlesen teilen sich
  Geschwister die Regeln ihrer übergeordneten Ordner. Pro Suche bleiben nur die besten
  20 Treffer in Reihenfolge, weitere zählen für `more`. Gespeichert wird nichts.
- **Fähigkeit:** `hello.files`, an die Seite als `Device.files`, nur solange der Rechner da
  ist. Fehlt sie, oder schlägt die Suche fehl, erscheinen nur die Modelle.
- Der Server reicht Wort und Namen durch wie jeden Körper: nichts davon wird gespeichert oder
  protokolliert, deshalb steht das Wort im Körper und nicht in der Adresse.

### Die Leiste am Chat

Rechts neben jedem Abo-Chat. Sie öffnet auf ihren Knopf oben rechts oder mit einem Klick auf
einen Helfer; ein Punkt daran heißt, dass etwas auf den Nutzer wartet. Ab
1200 px steht sie neben dem Chat und bleibt beim Wechsel zu einem anderen Chat offen,
darunter liegt sie darüber, am Handy über die ganze Seite.

Neben einem Chat eines Projekts ist sie ab 1200 px dessen eigene: schmaler (`body.is-project-lane`), immer da und
ohne Kreuz. Sie trägt den Namen des Projekts, „…“ (`project-menu.js`) und nach dem, was auf den Nutzer wartet, nur
die übrigen Chats des Projekts (`project-runs.js`): was jemanden braucht, arbeitet, wartet und fertig ist; unter
einem, der arbeitet, die zwei Schritte davor, soweit diese Seite sie gesehen hat. Was sonst in der Leiste steht, liegt
eine Ebene tiefer hinter „Dieser Chat“, in der gewohnten Breite. Sie geht, wenn der Nutzer das Projekt verlässt,
und macht nur Platz für eine Datei, einen Nebenchat oder eine Antwort im Lesefenster.

Fragen und ausstehende Entscheidungen stehen oben. Vom Plan neben dem Chat zeigt die Leiste
zunächst den aktuellen oder nächsten Schritt und den Fortschritt, von den Helfern nur die
Zusammenfassung. Beide lassen sich unabhängig aufklappen. [Laufende Projekte](#laufende-projekte)
und die Übernahme aus einer [eigenen Kopie](#ein-chat-in-eigener-kopie) bleiben direkt erreichbar.
„Tools und Details“ enthält Browser, Simulator, beendete Vorschauen, Rechner, Ordner und den
[Stand des Projekts](#stand-des-projekts). Die Dateien aus diesem Chat (`GET /files/{chat}`, nur bei
offener Leiste) sind zunächst eingeklappt. Der Browser merkt sich die Wahl.
**Jede Zeile mit Pfeil führt in der
Leiste eine Ebene tiefer**, „Zurück“ und Escape führen zurück auf dieselbe Zeile: ein Helfer
mit seiner Arbeit, dem Feld und Stopp, ein laufendes Projekt, die geänderten Dateien je Antwort mit Unterschied.
**Ein Klick auf einen Helfer im Chat öffnet ihn ab 1200 px hier.** War die Leiste zu, steht er
allein darin: breiter, ohne „Zurück“, und Kreuz oder Escape schließen die ganze Leiste. Sein
Fenster (`#helperDialog`) bleibt für schmalere Seiten, neben dem Cloud-Rechner oder einer
Nebenfrage und für eine von mehreren Antworten in Spalten, die eine Leiste zusammendrücken würde.
Den Browser öffnet eine Antwort nie von selbst über einen Helfer, den gerade jemand liest.

**Während einer Antwort stehen ihre Helfer an einem Ort:** über dem Eingabefeld oder hier. Ab
1200 px schiebt sie ein leiser Knopf in der Zeile über dem Feld hierher, derselbe am Abschnitt
zurück; die Wahl gilt je Browser und unabhängig vom Plan. Ist der Abschnitt nicht zu sehen (Leiste
zu, eine Ebene tiefer, von einer Datei oder Nebenfrage verdeckt, Fenster schmaler), stehen sie über
dem Feld. Liegt die Leiste über dem Chat, führt sie die Helfer trotzdem auf, denn dann verdeckt sie
das Feld. Ausgeblendete fertige Helfer rücken hier zu den früheren.

- `GET /agent/chats/{chat}/folder` → `{here, branch}`: ob der Ordner noch da ist und auf
  welchem Branch er steht (`.git/HEAD`, gelesen ohne git; leer ohne Repository). Gefragt
  beim Öffnen des Chats und nach jeder Antwort. Ältere Programme antworten 404, dann fehlen
  Branch und „Im Finder öffnen“.
- `POST /agent/chats/{chat}/folder/open` → `{status: "open"}`, öffnet den Ordner im
  Dateiverwalter des Rechners. Immer mit [Unterschrift](#unterschrift). 404 `folder_gone`,
  409 `folder_closed` (der Nutzer hat ihn nicht mehr erlaubt). Angeboten nur einem erlaubten
  Browser auf demselben System, nie am Handy.
- Die Seite kennt vom Ordner nur Namen und Lage („Projekte/website“), nie den ganzen Pfad;
  er verlässt den Rechner auch hier nicht.

## Nutzung

Die Seite `/app/usage` zeigt oben die Limits (dieselben Zahlen wie die Seite „Limits“, `App.limits.plans()`
und `App.tokenBudget.view()`) und darunter, was die eigenen Abos in 24 Stunden, 7, 30 oder 90 Tagen
verbraucht haben: nach Tag, Modell, Art der Tokens und danach, ob es in consens war. Wege dorthin: „Nutzung ansehen“ auf der
Seite Limits und in Einstellungen › Konto › Limits, und die Befehlspalette.

**Geld steht nur bei den eigenen Abos**, als „API-Wert, geschätzt“ in US-Dollar: was dieselben
Anfragen zu den Listenpreisen der Anbieter kosten würden. Für alles, was auf das Tageskontingent
von consens zählt, zeigt die Seite nur Prozent, Anfragen und Tokens. Der Server schickt dafür auch
keinen Betrag mit.

**Preise** stehen an einer Stelle, `app/services/api_prices.json`, mit Quelle und Datum (Test:
`tests/test_usage_overview.py`). Ein Modell ohne Eintrag hat keinen Wert: „–“ in seiner Zeile, und
unter der Summe steht, dass es fehlt. Neues Modell oder neuer Preis: dort eintragen, `as_of` mitziehen.

**Freigabe** je Computer unter „Verbrauch deiner Abos“. Claude Code und Codex sind zunächst
ausgeschaltet. Vor der Wahl erklärt die Seite den Zeitraum, die Nutzung außerhalb von consens
und die Übertragung der Summen. Die Preise dürfen noch fehlen. `POST /usage` für die aktuellen
Limits braucht keinen Zugriff auf die Verläufe.

Die Wahl liegt in `usage_history/access.json` und gilt für eine Kopplung und ein consens-Konto.
`POST /usage/history` mit `plan` (`claude` oder `chatgpt`), `on` (Boolean) und der zuletzt
empfangenen `revision` ändert eine Quelle. Eine veraltete Wahl scheitert mit 409 `history_changed`.
Einschalten erfordert die [Unterschrift](#unterschrift) eines bestätigten Browsers. Ausschalten
stoppt auch laufende Lesevorgänge und entfernt den Index und die eigenen Aufzeichnungen zu
diesem Anbieter. Seine Originalprotokolle bleiben erhalten. Bei einer neuen Kopplung und
beim ersten Start ohne gültige Wahl verwirft Connect auch die unzugeordneten Summen.

Bei `disabled` oder wenn ein Anbieter in `welcome` fehlt, pausiert Connect den betroffenen Leser.
Es zeigt keine Summen dazu an und schreibt keine neuen Notizen. Die Wahl und die Daten bleiben
erhalten. Bei der Rückkehr prüft Connect erneut, welche Quellen für diese Kopplung freigegeben
sind. Solange mindestens ein Anbieter zugelassen ist und der Rechner erreichbar
bleibt, kann man eine pausierte Freigabe auf der Seite weiterhin ausschalten.
Eine Änderung am anderen Anbieter lässt die pausierte Wahl bestehen. Vor der ersten
Wahl bleibt die Revision über solche Pausen hinweg gültig. Fehlt eine bereits gespeicherte
Freigabe oder gehört sie zu einer anderen Kopplung, verfällt die bisherige Revision.

Kann Connect die Wahl beim Fortsetzen der Desktop-App nicht lesen, ruhen alle Leser.
Beim nächsten `welcome` nach dem Entsperren prüft Connect die Wahl erneut. Ein noch
nicht gespeicherter Widerruf gilt im laufenden Prozess auch über eine Desktop-Pause
hinweg. Connect versucht dann erneut, ihn zu speichern. Erst wenn das gelingt,
übersteht er einen Prozessneustart. Eine gesperrte Notiz der abgeschalteten Quelle
blockiert den anderen Leser nicht. Connect versucht die Löschung beim nächsten `welcome` erneut.

Nach der Leseprobe und jedem gelesenen Block prüft der Leser erneut, ob er noch aktiv ist
und die Kopplung gilt. Nach Widerruf oder erkanntem Kontowechsel verwirft er ausstehende
Ergebnisse. Er prüft die Kopplung auch unmittelbar vor dem Ersetzen des Index. Bei der
Bereinigung eigener Notizen bleibt eine inzwischen gewachsene oder ausgetauschte Datei erhalten.

„Trennen“ auf dem Rechner und der Widerruf der Kopplung auf dem Server löschen lokale Freigaben,
Summen und Notizen. Das funktioniert auch beim Trennen in der pausierten Desktop-App.
Sobald Desktop-App oder CLI eine Ersatzkopplung speichern, löschen sie diese Daten der alten
Kopplung, auch wenn die anschließende Einrichtung des Zugriffs scheitert. Wer die neue
Kopplung schon bei der Rückfrage ablehnt, behält die bisherige Verbindung und ihre Daten.
`forgetHistory` prüft unter der Sperre der Gerätedatei die Kopplung und `owner` in
`usage_history/access.json`. So lässt ein verspätetes Trennen die Daten einer neuen Kopplung stehen.

**Zählen** (`connect/spent.mjs`). Quelle sind die Aufzeichnungen, die Claude Code
(`~/.claude/projects/**/*.jsonl`, `message.usage`) und Codex (`~/.codex/sessions`,
`archived_sessions`, `token_count`) selbst führen. Die Chats von consens laufen durch dieselben
Programme; die Sitzungen ihrer Chats (`sessionsOf`) und die Codex-Ordner je Chat machen daraus
„In consens“, der Rest ist „Außerhalb von consens“. Prüfungen, Überarbeitungen, Chatnamen und Websuchen hinterlassen
keine Aufzeichnung. Diese Läufe meldet der Treiber über `onSpent`. Nur bei Freigabe schreibt das Programm
sie in `usage_history/<Anbieter>.jsonl`. Die Chatordner durchsucht es nur im gekoppelten Konto.

- **Jede Anfrage einmal.** Claude Code schreibt eine Anfrage als mehrere Zeilen und kopiert beim
  Abzweigen den bisherigen Verlauf in die neue Datei: Es zählt die ID der Nachricht, mit ihrem
  letzten Stand. Codex wiederholt einen Stand ohne neue Anfrage: Es zählt je Sitzung der
  Gesamtstand (`total_tokens`). Archiviert bleibt eine Sitzung dieselbe.
- **Nur Neues.** `usage_history/<Anbieter>.json` speichert Größe, Änderungszeiten und Leseposition
  je Datei, Kurzsummen der gezählten IDs und Summen je Stunde. Die Datei und die eigenen Notizen
  haben Modus 0600. Im Index stehen nur Prüfsummen für Pfad und Dateiidentität. Vor dem Weiterlesen
  prüft der Leser am geöffneten Dokument Datenträger, Dateinummer und Erstellungszeit sowie eine
  Prüfsumme über die letzten bis zu 4096 Bytes bis einschließlich des letzten Zeilenumbruchs.
  Bei Austausch oder abweichender Prüfsumme liest er ab dem Anfang und behält die gezählten IDs.
  Bei einer wachsenden Datei mit gleicher Identität gilt eine feste Grenze. Liegt das einzige
  geänderte Byte 4096 Bytes vor der Leseposition, erkennt Connect es noch. Liegt es 4097 Bytes
  davor, bleibt die Probe gleich. Connect liest dann nur den Anhang und kann eine weiter vorn
  eingefügte Anfrage übersehen. Diese Grenze vermeidet das wiederholte Einlesen mehrerer
  Gigabyte bei jedem Anhängen. Beim Neulesen bleiben die erfassten Anfragen und der
  Tokenstand der letzten Anfrage erhalten, auch wenn davor neue Anfragen stehen oder eine
  Pause das Lesen unterbricht. Je Tokenart zählt nur der Zuwachs über den bisher erfassten
  Höchststand. Wird die Datei während der Pause erneut ersetzt, bleibt auch der Stand
  der gerade gelesenen Anfrage erhalten. Pro Datei speichert Connect für jede so
  unterbrochene Anfrage höchstens einen Vergleichsstand. Wiederholungen derselben ID
  belegen keinen weiteren Platz. Nach dem vollständigen Neulesen fallen die zusätzlichen
  Stände weg, spätestens beim Speichern nach Ablauf der 91 Tage.
  Bei Codex gehört der Archivstatus zum selben Eintrag. Der Schlüssel hängt nur vom Dateinamen ab.
  Fehlt die Prüfsumme in einem älteren Index, liest Connect die Anbieterdatei einmal ganz.
  Eigene Notizen haben keine Anfrage-ID und behalten beim Übergang die gespeicherte Leseposition.
- **Übersprungene Einträge.** Erst der Zeilenumbruch schließt eine Meldung ab. Der Leser zählt
  erkennbare Nutzungszeilen mit beschädigtem JSON, ungültigen Verbrauchsdaten oder unlesbarem
  Datum je Datei, Stunde und Fehlerart. Beim erneuten Einlesen ab Anfang ersetzt er diese Zähler.
  Ohne Datum zählt die Beobachtungszeit nur für die Aufbewahrung. Alte Meldungen, sonstige
  Protokollzeilen und reine Limitmeldungen zählen nicht. Beim Speichern fallen Summen und
  Fehlerzähler nach 91 Tagen heraus. Ein Widerruf löscht beides mit dem Anbieterindex.
- **Nur auf Nachfrage.** Gelesen wird, solange jemand die Seite offen hat (die letzte Frage liegt
  höchstens 20 s zurück), von einem Leser, in Stücken von 12 ms mit 6 ms Pause, höchstens 60 s oder
  4 GiB am Stück, die neuesten Dateien zuerst. Nie beim Start, nie im Hintergrund, und nicht, solange
  [der Rechner kämpft](#wenn-der-rechner-kämpft).

`POST /usage/history {timezone}` antwortet sofort und startet das Lesen ausschließlich für freigegebene Quellen.

    {plans, suspended?, revision, now?, today?, since?,
     hours:    [[Zeit in ms, Abo, Modell, consens, long, fast, …Tokens, Anfragen, 1M?]],   letzte 24 Stunden
     days:     [["2026-12-26", Abo, Modell, consens, long, fast, …Tokens, Anfragen, 1M?]], bis 90 Tage in `timezone`
     sessions: [[1|7|30|90, Abo, consens, Anzahl]],
     skipped?: [[Stunde in ms oder null, Abo, Anzahl]],
     reading?: {done, total, from}, paused?: true}

`plans` enthält die aktiven Quellen. Das optionale `suspended` nennt die freigegebenen
Quellen, die wegen einer fehlenden Berechtigung ruhen. Zu ihnen liefert der Rechner
keine Summen. Die Seite schließt ihre Zeilen auch während eines Rechtewechsels aus.
`skipped` enthält nur zusammengefasste Anzahlen. Die Seite wählt dieselben Stunden bzw. lokalen
Tage wie für die Kurve und nennt Einträge ohne lesbares Datum (`null`) getrennt. Gibt es nur
übersprungene Meldungen, bleibt die Summe offen. Fehlerarten und Angaben zur Datei bleiben lokal.
`Abo` ist 0 (Claude) oder 1 (ChatGPT), `consens` 1 für Chats von consens. Die fünf Tokenzahlen sind neue
Eingabe, aus dem Cache gelesen, für 5 Minuten geschrieben, für 1 Stunde geschrieben, Ausgabe.
`long` ist 1 ab 100.000 und 2 ab 272.000 Tokens Eingabe je Anfrage, weil manche Preise daran hängen.
Nur bei einer ausdrücklich mit `[1m]` gemeldeten Claude-Kennung steht hinter der Anzahl der
Anfragen eine 1. Die Seite trennt diese Zeilen nach Kontextfenster. Der Preis gehört zur selben
Modellkennung wie auf älteren Seiten. Bereits zusammengezählte Werte bleiben zusammen.
`reading` zählt Bytes. **Mehr als diese Summen verlässt den Rechner nie**, und das Log nennt bei einem
Fehler nur Schritt und Code. Die Seite fragt nur Programme mit `usage: 2` oder höher in `hello`.
Der Server sperrt `POST /usage/spent`, damit ältere Seiten keinen unbeschränkten Scan starten.

**Auf der Seite** (`static/js/usage-sums.js` rechnet, `usage-page.js` zeichnet, Gruppe `usage`): Solange ein
Rechner liest, fragt sie alle 1,2 s, danach jede Minute, unsichtbar gar nicht. Mehrere Rechner addieren
sich und lassen sich einzeln ansehen. Nur erreichbare Rechner mit bestätigter Auswahl zählen.
Beim Ändern der Auswahl, Rechte- oder Kontowechsel und Verlassen der Seite verwirft sie
ausstehende Verlaufsantworten. Beim Kontowechsel verwirft sie auch offene Abfragen
der Tageskonten und noch nicht versandte Freigaben.
Beim Tabwechsel bleibt der ausgewählte Rechner erhalten, solange er in der Geräteliste steht.
Bis zu seiner Antwort bleiben die Zahlen leer, auch wenn ein anderer Rechner früher antwortet.
Andere Tabs erfahren Änderungen per `BroadcastChannel`. Im `App.deviceStore` (`usage`) bleiben
nur die Preise. `GET /api/my/usage`
(`app/services/usage_overview.py`) liefert die Preise und je UTC-Tag Anfragen und Tokens der Modelle
von consens aus den Tageskonten: höchstens ein Dokument je Tag mit Nutzung, 5 Minuten im Speicher.
Compare-Läufe führt das Tageskonto nicht nach Tokens, sie fehlen dort.

Tests: `tests/connect/spent.test.mjs`, `tests/connect/desktop.test.mjs`, `tests/js/usage-sums.test.mjs`,
`tests/js/usage-page.test.mjs`,
`tests/test_usage_overview.py`, `tests/e2e/test_usage_frontend.py`.

## Der Einstieg

Wie jemand erfährt, dass sein eigenes Abo hier geht, nur für Konten, für die `connect_access` einen
Anbieter öffnet. Ungefragt steht davon genau ein Hinweis da, auf dem leeren Startbildschirm; alles andere
öffnet oder löst der Nutzer selbst aus. Von selbst öffnet sich ein Fenster nur einmal, nach dem Wunsch vom
Handy. Es steht in `static/js/plan-offer.js` (`App.planOffer`) und `plan-hint.js` (`App.planHint`), die Fenster in `connect-setup.js`.

- **Startbildschirm.** Unter den Beispielfragen (am Handy darüber, als eine Zeile): die Einladung zum Verbinden,
  die Kontovoraussetzungen der freigeschalteten Anbieter, „Verbinden“ und ×. Er steht nur da, wenn feststeht, dass kein
  Rechner bekannt ist und das Konto ihn nicht weggeklickt hat; ein Rechner, der nur aus ist, zählt als bekannt.
  Nicht für Gäste, im temporären Chat, in Projekten, bei unbestätigter Adresse. Mit Text im Feld geht er wie die
  Beispielfragen. Er verschiebt nichts, was schon da steht, und fehlt in Fenstern, in die er nicht passt (unter 660 px
  Höhe, unter 360 px Breite unter 700 px). × gilt für das Konto auf allen Geräten und für immer
  (`plan_hint_hidden`). In der iPhone-App fehlt er: Ihr Start ist nur das Feld, dort steht die Zeile in der Modellauswahl.
- **Konto-Menü.** „Claude oder ChatGPT verbinden“, solange kein Rechner bekannt ist, auch nach dem ×.
- **Leeres Tageskontingent.** `agent_tokens_exhausted` zeigt eine ruhige Karte
  („Dein Tageskontingent ist aufgebraucht“, wann es wieder voll ist, die Nachricht
  steht wieder im Feld) statt eines Fehlers; auch der Lauf und die Seitenleiste sagen
  nicht „Fehlgeschlagen“, denn es ist nichts kaputt. `agent_token_reservation` (der
  Rest reicht für dieses Modell nicht) bekommt dieselbe Karte mit „Kleineres Modell
  wählen“. Darunter steht genau eine Zeile zum Abo:
  - bereit: „Mit ChatGPT-Abo fragen“ (oder Claude) öffnet einen neuen Chat mit der Nachricht im
    Feld, gesendet wird nichts von selbst;
  - verbunden, Computer aus: wann es wieder geht, ohne Knopf;
  - nicht verbunden: die Kontovoraussetzungen der offenen Anbieter mit dem Knopf zum Verbinden. Diese Fassung steht an höchstens drei Kalendertagen (`plan_offer`). Wer den Knopf
    drückt, beginnt neu zu zählen.
  Im Verlauf bleibt nur „Das Tageskontingent war aufgebraucht.“
  Vor dem Senden steht dasselbe schon unter dem Feld, mit „Mit Claude fragen“ oder „Mit ChatGPT fragen“,
  wenn ein Abo bereit ist, sonst mit dem Weg zu den Limits (`allowanceNotice` in `agent-chat.js`). Die Zeile
  hält Senden nicht auf: Ob das Kontingent reicht, entscheidet der Server.
- **Modellauswahl.** Letzte Zeile nach einem Strich, bis ein Abo verbunden ist.
  Eine offene Wahl bleibt im selben Tab unter „Einrichtung fortsetzen“
  erreichbar, selbst bei einem schon nutzbaren Abo. Der Tab merkt sich die
  Wahl beim Wechsel jedes Schritts kontogebunden und ohne Code. Ohne laufende
  Kopplung führt eine gespeicherte Terminalansicht zurück zur Rechnerwahl
  oder Verbindung. Nur eine bewusste Auswahl fordert eine neue Zeile an.
- **`/app#connect`.** Der Weg aus Mail, Hilfe und Startseite. Ebenso öffnet
  `?connect=desktop` ohne Port und State nur die Einrichtung. Gäste melden sich
  zuerst an. Für zehn Minuten kennt der Tab das Ziel, unabhängig von gespeicherten
  Kontoeinstellungen. Eine zur Einrichtung angeforderte Anmeldemail trägt nur
  das interne Ziel mit Zeitstempel im Fragment neben dem Anmeldecode. Auch ein
  anderer Browser kommt damit nach der Bestätigung zur Einrichtung. Bei einer
  bestätigten Sitzung verwirft der Browser das Anmeldeziel. Ein ausdrücklicher
  Einrichtungslink beginnt frisch, auch bei einem Hashwechsel. Den lokalen
  Aufruf der Desktop-App kennt nur der ursprüngliche Tab. Dorthin zurückkehren
  oder die App erneut öffnen. Die Kopplungsregel oben bleibt unverändert.
  Die Kontoadresse steht unten im Dialog. Bei falschem Konto dort wechseln,
  ohne offenen Anbieter über die Meldung. Das meldet das Konto in allen Tabs ab
  und entfernt die lokale Freigabe. Ein noch gültiger Desktop-Aufruf behält
  seine ursprüngliche Frist.
- **Hilfe.** `/help/connect#setup` und das Handbuch richten den Einstieg
  nach `connect_access.app_downloads()` je System aus. Zur Messung der einzelnen
  Schritte siehe [Analytics](analytics.md#ein-eigenes-abo-einrichten).

**Vom Handy zum Computer.** Am Handy lässt sich nichts installieren. „Link per Mail
schicken“ (`setup-mail`, nur an die eigene Adresse) oder ohne Mailversand Teilen und
Kopieren. Das Konto merkt sich den Wunsch mit der Abo-Wahl in `plan_wish` für 14 Tage. Die Einrichtung
öffnet sich am Computer einmal von selbst, wenn sonst kein Fenster offen ist, und das
Handy wartet weiter, auch nach dem Neuladen. Kommt der Computer, geht es am Handy weiter
und der Wunsch ist erledigt.

**Rechner und Abo.** Der Einrichtungslink fragt bei vorhandenen Computern, wo die
Anmeldung geöffnet werden soll. Ein eigener Kopplungscode legt den Computer fest.
Bei `awaiting: "access"` wartet die Seite auf die Entscheidung am Rechner.
Nur ein verfügbares Modell auf genau diesem Computer erlaubt den Start. Bei
mehreren bereiten Abos ohne ausdrückliche Wahl fragt der Dialog nach. Ist das
Abo leer, zählt das späteste erschöpfte Zeitfenster, sonst `resets_at` des
Anbieters in Millisekunden. Ein anderes Abo braucht einen Klick. Eine leere
Modellliste lässt sich neu laden. Beim ChatGPT-Kontowechsel startet die Seite
nur die Anmeldung. Ab `installs: 4` mit `sign_in_check: 1` zeigt sie das bisherige Konto im Dialog und beim Schreiben.
„Im Chat weiterschreiben“ schließt nur den Dialog. „Wechsel abbrechen“, × und Neuladen des
startenden Tabs fordern den Abbruch an. Bis zur Bestätigung bleibt die Kennung erhalten. Beim Neuladen hilft die
in diesem Tab gemerkte Kennung, falls die Anfrage beim Verlassen verloren ging. Das gilt auch
für die erste Anmeldung. Die Web Locks API trennt den startenden Tab von seiner Kopie.
Eine neue `instance` beendet die Warteansicht. Ein verspäteter Start mit der alten Kennung
wird verworfen. Ohne Kontakt zum Computer ist keine Bestätigung möglich. Der alte
Aufruf ohne Versuchskennung kann ab `installs: 4` kein bestehendes Konto wechseln. Dazu die
Seite neu laden. Bei Stufe 3 ist ein Wechsel möglich, währenddessen kann das Senden gesperrt
sein. Stufe 2 sowie Stufe 4 ohne örtliche Prüfung erfordern ein Update oder vorherige Abmeldung. Das Schließen des
OpenAI-Tabs kann der Rechner nicht erkennen. Das bisherige Konto bleibt ohne Wartezeit nutzbar.
Laufende ChatGPT-Arbeit sperrt den Wechsel beim Start und nochmals unmittelbar vor dem Speichern. Nach einem erfolglosen Wechsel
zeigen Einstellungen und Einrichtung das bisherige Konto. Der Dialog bietet
einen neuen Versuch oder das bewusste Weiternutzen an. Ab `installs: 3`
werden Installieren und Aktualisieren als `{action: "install" | "update"}`
signiert. Bei `program_changed` liest der Dialog den Stand neu und verlangt
eine neue Wahl. Vor Claude-Updates oder ChatGPT-Kontowechseln auf älteren
Rechnern bietet er ein verfügbares höheres Connect-Release an. Andernfalls
erklärt er die manuelle Aktualisierung oder das Abmelderisiko.

**Fertig.** Wählt der Nutzer ChatGPT, steht das Willkommen von OpenAI mit dem
Hinweis auf den Verbrauch und seiner Verwaltung im letzten Schritt. „Loslegen“
prüft einen veralteten Stand neu, bestätigt den Hinweis einmal je Konto
(`plan_welcomed`), schließt die Einstellungen und fokussiert das Eingabefeld. Fehlt danach noch die Zustimmung zur Weitergabe an KI-Anbieter, zeigt
der Dialog bei der ersten Abo-Nachricht nur diesen Schritt, mit einem eigenen Satz über
den Weg über den Computer.

## Betrieb

Aus: `CONNECT_ACCESS=off`. Logs tragen Rechner-ID, Anbieter, Lauf und Codes, nie
Inhalte, Namen oder Adressen. Kontolöschung trennt alle Rechner und löscht
Tokens und Datensätze; die Chats auf dem Rechner löscht `consens-connect
uninstall` nach Rückfrage. Datenschutzerklärung und Hilfeseite nennen, was durch
die Leitung geht (Nachricht, Verlauf, Dateien, Antwort), dass consens.io davon
nichts speichert und was auf dem Rechner liegt.

Die Leitungen leben im Speicher des einen Serverprozesses
(`app/services/connect_hub.py`). Ein zweiter Prozess kennt sie nicht; bei einem
Neustart verbinden die Rechner nach `bye shutdown` mit dem neuen.

**Übergabe beim Livestellen.** Der Anbieter leitet zuerst um und beendet den alten Prozess
erst Minuten später; so lange hingen die Rechner am alten, während jede Seite den neuen
fragt und „offline“ hört. Deshalb fragt ein Prozess, an dem Rechner hängen, alle 5 s
`/api/build` unter der öffentlichen Adresse (`app/services/connect_handover.py`). Die Antwort
nennt im Kopf `X-Consens-Instance`, welcher Prozess sie gab. War er es zuvor selbst und ist es
zweimal nacheinander ein anderer, beendet er seine Leitungen mit `bye shutdown`. Er nimmt
weiter neue an: Führt die Adresse doch wieder zu ihm, geht nichts verloren.

**Lesetempo.** Der Server liest je Leitung höchstens 500 Nachrichten in der Sekunde (2000 auf
einmal), und weniger, wenn sie viel Rechenzeit kosten (`connect_hub.Pace`): Alle Rechner und
Seiten teilen sich einen Prozess. Wer schneller schickt, wird langsamer gelesen, nicht getrennt.

**Obergrenze.** Ein Prozess hält höchstens `CONNECT_MAX_LINES` Rechner zugleich
(Standard 300; leer, null oder kein Zahlwert zählt als Standard). Der nächste bekommt `bye busy`,
bevor irgendetwas für ihn gelesen wird. Ein Rechner, der noch eingetragen ist, bekommt
seinen eigenen Platz zurück. Steht der erste vor der Tür, meldet es ein
`logging.error` („Connect lines full“) höchstens stündlich.

Eingelassen wird einer nach dem anderen, alle 40 ms (`ADMIT_SECONDS`), denn nach einem
Neustart kommen alle in derselben halben Sekunde zurück. Wer länger als 12 s warten
müsste, bekommt ebenfalls `busy`. Die Prüfungen laufen auf acht eigenen Threads
(`connect-checks`), nicht auf denen der normalen Seitenaufrufe.

Gemessen auf einem Mac (Apple M6, ein Kern, nachgestellte Rechner, 30 ms je
Datenbankzugriff):

| | Aufwand |
|---|---|
| ruhende Leitung | rund 55 KB Speicher, 1 offene Verbindung, 0,002 % eines Kerns |
| laufende Antwort (20 Stücke/s) | 0,2 % eines Kerns, 1 weitere Verbindung |
| Verbinden | rund 1–2 ms Rechenzeit, 4 Prüfungen |
| Absage | 0,3 ms Rechenzeit, keine Prüfung |
| Startseite und `/about`, Median/95 % bei 0, 100, 500, 1000 ruhenden | 5/11, 4/7, 4/6, 4/8 ms |
| dieselben Seiten, während 200 zurückkommen | 95 % unter 9 ms, ohne Einlass nacheinander 425 ms (bei 300) |

Ruhende Leitungen sind also billig, teuer sind laufende Antworten und die Rückkehr
aller. Die Render-Instanz hat 512 MB und einen halben, langsameren Kern; gerechnet ist
mit einem Sechstel des Macs (Schätzung, dort nicht gemessen). 300 Rechner brauchen dann
etwa 20 MB und 3 bis 4 % ihrer Rechenzeit, 30 gleichzeitige Antworten rund 35 % dazu. Vor
einem höheren Wert dort nachmessen.

Das Programm (`connect/link.mjs`) verdoppelt den Abstand bei `busy` von 0,5 auf
höchstens 15 s, davon zufällig die Hälfte bis alles. Bei weit mehr Rechnern als
Plätzen sollte es bis auf Minuten gehen: 1000 Abgewiesene klopfen sonst rund 90-mal je Sekunde.

**Öffentliche Texte.** `connect_access.public_plans()` (in Vorlagen `own_plans()`)
liest nur die Schalter und sagt `both`, `claude`, `chatgpt` oder nichts. Daran hängen
der Abschnitt `#own-plan` der Startseite, der Footer-Link, die Anleitung, der
Sitemap-Eintrag, der Absatz `#own-plan` und die Messereignisse in `/privacy` und die
Sätze zum eigenen Abo in `/terms`. Jede Fassung ist ein ganzer Satz, nie aus Namen
zusammengesetzt. Der Normalfall ist `both`. Regeln für Claude auf diesen Seiten:
„Claude Code“ nur als Text, kein Logo von Anthropic (auch nicht in den Bildern), kein
eigener Anmeldeknopf, kein Eindruck einer Partnerschaft.
Der Abschnitt der Startseite nennt zum Einrichten die App, wenn es sie für mindestens ein
System zum Herunterladen gibt (`app_downloads()`), sonst die Zeile zum Kopieren. Gibt es
sie nur für den Mac, nennen Startseite und Anleitung beide Wege: App auf dem Mac, Zeile
unter Windows und Linux. Der Umschalter der Anleitung führt Linux dann mit Windows.
Ohne `CONNECT_APP_MAC_INTEL_URL` gilt der eine Download für jeden Mac.

**Anleitung** (`/help/connect`, `templates/help_connect.html`). Sie ist erst öffentlich,
wenn ein Abo für alle offen ist, sonst 404. Wem ein Anbieter schon vorher offen steht
(Stufe `admin`, freigeschaltete Konten bei `testers`), der sieht die Seite für seine Abos
mit dem Sitzungs-Cookie der App, `noindex` und ohne Cache, und die App verlinkt sie ihm
(`help`). Der Link vom Handy zum Computer führt dann nach `/app#connect`, weil die Seite
auf einem Computer ohne Anmeldung nicht zu finden ist. Sprungadressen sind die Fehlercodes selbst
(`/help/connect#device_offline`), dazu `#not_found`, `#disabled`, `#connect`, `#phone`,
`#help`, `#remove`, `#claude_missing`, `#claude_outdated`; ein neuer Code in `connect_hub.ERROR_CODES` braucht dort einen Fall
(`tests/test_connect_guide.py`) und öffnet beim Sprung seine Aufklappzeile, auch ohne
JavaScript. Die ersten zwei Schritte gibt es je System in zwei Fassungen, je nachdem ob
`app_downloads()` dafür eine Adresse nennt: App laden und öffnen, oder Zeile kopieren, im
Terminal oder in PowerShell einfügen und am Computer Konto, Browser und Stufe bestätigen. Symbol, Menü und
Deinstallation der App kommen in der Hilfe nur vor, wenn es sie für ein System gibt; der Weg
für im Terminal Verbundene steht immer da. Die Zeilen sind die Worte der App: die wahrscheinlichen Fälle offen, die
seltenen unter „Weitere Meldungen“.
Alle Bilder (Deutsch/Englisch, hell/dunkel, Mac/Windows) macht
`scripts/render_connect_guide.py` in einem Lauf neu, aus der gebauten App, den Helfern
in `tests/e2e/test_connect_frontend.py` und dem Fenster aus `desktop/ui`. Die Terminals sind
gezeichnet, ihre Worte kommen aus `connect/install.*` und `connect/text.mjs`: Wer dort
etwas ändert, was beim Verbinden erscheint, macht `terminal-…` und die Zeile neu (`--only terminal-,line-`). Was ein Abo
zeigt, gibt es je Fassung (`…-both-…`, `…-claude-…`, ohne Zusatz für ChatGPT allein).

**Fakten für Datenschutzerklärung und Hilfeseite.**
- Gespeichert wird je Rechner: Name, Betriebssystem, Bauart, Version des Programms,
  Zeitpunkt des Verbindens, letzte Verbindung und der Stand der Abos (Zustand, gekürzte
  Adresse, kontogebundene Abo-Kennung, Name des Abos, Modelle, verbrauchter Anteil je Zeitfenster mit Zeitpunkt). Dazu der
  SHA-256 des Zugangstokens, nie das Token. Ein Verbindungscode gilt 10 Minuten.
- Durchgereicht und nicht gespeichert: Chats samt Titeln, Nachrichten, Antworten und
  Dateien. Sie liegen auf dem Computer und gehen von dort an den Anbieter des Abos.
- Der Computer bekommt von consens zu Beginn einer Nachricht die Sprache und, wenn
  es eingeschaltet ist, das Gedächtnis. Sucht die KI dort nach früheren Chats, bekommt er Titel, Nachrichten und
  Antworten der gefundenen Chats bei consens, und von ihm der Anbieter des Abos.
- Gegenprüfung durch das zweite Abo: Frage, Gesprächsverlauf, Antwort und ihre
  Quellen gehen vom Computer an den anderen Anbieter, auf Klick oder nach jeder Antwort,
  wenn der Nutzer das andere Abo als Prüfer gewählt hat. Prüft das antwortende Abo selbst,
  bleibt alles bei diesem Anbieter. Beim Verfeinern gehen die Anmerkungen an das Abo, das
  geantwortet hat, ebenso Urteil und offene Anmerkungen mit der nächsten Nachricht. In den Tiefen `work` und `along` gehört die Aufzeichnung der Arbeit
  dazu („Tiefe“), beim Klick nie.
- `tests/connect/privacy.test.mjs` hält jedes Feld, das ein Prüfer bekommt, gegen die Worte in
  `templates/privacy.html`; ein neues Feld braucht dort einen Satz.
- Gegenprüfung durch consens-Modelle: derselbe Umfang geht an consens und von dort an die
  Anbieter der Prüfer, auf Klick oder nach jeder Antwort, wenn der Nutzer das gewählt hat.
- Mitteilungen: Endet oder wartet eine Antwort, sagt der Computer consens die Kennung des Chats
  und eines von vier Worten. consens reicht es an die Geräte weiter, auf denen der Nutzer
  Mitteilungen eingeschaltet hat, und speichert es nicht.
- In Logs: Kennung des Rechners, Art der Anfrage, Status, Dauer.
- „Trennen“ löscht den Datensatz und das Token sofort, die Kontolöschung alle.
