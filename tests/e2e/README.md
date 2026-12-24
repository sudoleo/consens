# Browserreisen, Smoke und native Transaktionen (`tests/e2e/`)

Aktueller Bestand: **44 Dateien / 368 gesammelte Fälle** (02.10.2026).
Ergebnisse und rote Fälle: [Laufbericht](../../docs/test-coverage/findings.md).
Google-/Gmail-/Workspace-/Modusselektor-Dateien verwenden den writerfreien
Phase-4-Server mit API-Doubles. `test_smoke.py`, `test_agreement_verdict.py`
und `test_run_cancel_and_progress.py` brauchen dagegen über `app_page` den
Emulator; ebenso die nativen Transaktions-/Repositorydateien und die
persistierten Browserreisen. Dateiname/E2E-Verzeichnis allein unterscheiden
diese Grenzen nicht; der [Katalog](../../docs/test-coverage/e2e.md) benennt sie pro Datei.

Die Suite automatisiert die risikoreichsten Punkte aus
`docs/smoke-checklist.md` gegen einen lokalen Server. LLM-Aufrufe und Login
sind gemockt; sämtliche serverseitigen Datenzugriffe gehen ausschließlich an
den lokalen Firestore-Emulator mit der fest allowgelisteten Demo-Projekt-ID
`demo-consensio-e2e` (mit `-w<N>` je weiterem Prozess).

## Einmaliges Setup

Voraussetzungen sind Python, Node.js 24 und Java 21. Danach:

```powershell
venv\Scripts\python.exe -m pip install -r requirements-e2e.txt
venv\Scripts\python.exe -m playwright install chromium
npm install --global firebase-tools@13.35.1
```

Die CLI-Version ist gepinnt, ihre transitiven Abhängigkeiten benötigen heute
jedoch ein neueres Node als 18. Node 24 wird auch in der Regression-CI verwendet.
Die separaten Zugriffsregeltests starten mit `.\dev.ps1 check rules`; sie führen
anonyme, Owner-, Fremd- und Admin-Claim-Clientoperationen gegen dieselben Regeln
aus und enthalten eine temporär permissive Negativkontrolle.

## Sicherer lokaler Lauf

Unter Windows kapselt der gemeinsame Einstieg Voraussetzungen, Build-Abgleich,
Emulator-Lebenszyklus und Wiederherstellung der Shell-Umgebung:

```powershell
.\dev.ps1 check browser
```

Ab zwei Dateien laufen mehrere Prozesse nebeneinander, jeder mit eigenem
Demo-Projekt und eigenen Ports (`tests/e2e_worker.py`: Projekt
`demo-consensio-e2e-w<N>`, Port + 100 je Prozess). Eine neue Fixture mit Server
oder Firestore-Client nimmt `PROJECT_ID`, `PROJECT_ENV` und `port()` von dort.

Optional grenzt `-TestPath tests/e2e/<datei>.py` die Suite ein, mehrere Dateien
durch Komma getrennt. Welche Dateien zu einer Änderung gehören, nennt
`.\dev.ps1 check changed` zusammen mit dem fertigen Aufruf. Läuft schon ein
Browser- oder Rules-Lauf einer anderen Session, reiht sich der Aufruf ein und
startet von selbst, sobald die festen Ports frei sind. Setup und genaue
Semantik: [`docs/testing.md`](../../docs/testing.md). Die folgenden direkten
Befehle bleiben für individuelle Runner-Optionen und andere Umgebungen verfügbar;
sie nehmen an dieser Warteschlange nicht teil und gehören deshalb nicht in
parallel arbeitende Sessions.

Terminal 1 startet nur den Emulator. Es ist absichtlich kein Firebase-
Standardprojekt in `.firebaserc` hinterlegt:

```powershell
firebase emulators:start --only firestore --project demo-consensio-e2e
```

Terminal 2 startet die Browser-Suite:

```powershell
$env:RUN_E2E = "1"
$env:FIRESTORE_EMULATOR_HOST = "127.0.0.1:8085"
venv\Scripts\python.exe -m pytest tests\e2e -v
Remove-Item Env:RUN_E2E
Remove-Item Env:FIRESTORE_EMULATOR_HOST
```

Alternativ kapselt `emulators:exec` Start und Stopp in einem Befehl:

```powershell
$env:RUN_E2E = "1"
firebase emulators:exec --only firestore --project demo-consensio-e2e `
  "venv\Scripts\python.exe -m pytest tests\e2e -v"
Remove-Item Env:RUN_E2E
```

Ohne `RUN_E2E=1` wird `tests/e2e/` von der regulären Suite ignoriert. Ohne
erreichbaren Emulator bricht die E2E-Suite ab. Es gibt keinen Fallback auf ein
Service-Account-JSON oder ein entferntes Firebase-Projekt.

### Phase-4-Browserregressionen ohne Java

`test_phase4_frontend.py` ist absichtlich ein enger, vollständig gemockter
Browserlauf: Er startet nur die App-Shell im writerfreien `E2E_TEST_MODE`,
setzt weiterhin die fest erlaubte Demo-Projekt-ID und einen Loopback-
Emulatorhost, lässt aber keinen Request Firestore erreichen. Auth-, Usage-,
Bookmark-, Share-, Watch-, `/prepare`- und Providerantworten werden im Browser
ersetzt. Dadurch sind die Konto-/Request-/Modal-Races auch ohne Java separat
ausführbar:

Der lokale Server nutzt Port 8033. Fuer parallele isolierte Worktrees kann
`$env:E2E_PHASE4_PORT = "8043"` einen eigenen Port setzen.

```powershell
$env:RUN_E2E = "1"
venv\Scripts\python.exe -m pytest tests\e2e\test_phase4_frontend.py -q
Remove-Item Env:RUN_E2E
```

`test_agent_chat_frontend.py` und `test_agent_status_frontend.py` verwenden denselben
writerfreien Server und vollständig gemockte APIs für Agent-Senden, Statusverlauf und Bookmark-Restore
bei 320/390/1280 px. Der Aufruf ist analog mit diesem Dateipfad; optional
speichert `AGENT_SCREENSHOTS=<Verzeichnis>` die geprüften Ansichten.

Diese Ausnahme gilt für die genannten Frontend-Dateien. Der vollständige E2E-Lauf und
alle echten Transaktions-/Request-Writer verlangen weiterhin den erreichbaren
Firestore-Emulator wie oben beschrieben.

## Erzwungene Isolation

`tests/e2e/conftest.py` setzt vor dem uvicorn-Start:

- `E2E_TEST_MODE=1`,
- `FIRESTORE_EMULATOR_HOST=127.0.0.1:8085`,
- alle relevanten Projektvariablen auf `demo-consensio-e2e`,
- `MOCK_LLM=1`, `MOCK_AUTH=1` und `DISABLE_RATE_LIMIT=1`.

`app/core/e2e_profile.py` validiert Projekt und Loopback-Host vor der Firebase-
Initialisierung. Unbekannte, entfernte oder produktionsnahe Ziele stoppen den
Prozess. Das E2E-Lifespan-Profil in `main.py` deaktiviert außerdem sämtliche
Startup-/Maintenance-Writer: Modellkonfigurations-Backfill, Pending-/Share-
Cleanup, Account-Cleanup-Retry, Run-Recovery, Publisher-Lineage-Backfill,
Telegram-Startup-Maintenance sowie Watch-, Topic-, SEO-, API-Run- und Account-
Cleanup-Loops.

Request-Writer bleiben absichtlich aktiv, damit echte Datenflüsse geprüft
werden, landen aber nur im kurzlebigen Emulator. Inventar:

- im `app_page`-Profil ausgeführt: Usage-Reservierungen/Run-Metadaten aus
  `/prepare` sowie Chats, Turns, Context-Versionen, Modell-Completions und
  Turn-Abschluss; der serverseitige Bookmark-Writer bleibt ebenfalls aktiv,
- im Mock-Profil ausdrücklich unterdrückt: `pending_results` und Differences-
  Telemetrie; `firebase_stub.js` ersetzt die direkten Bookmark-Funktionen
  des Browsers, aber nicht die serverseitigen Writes,
- persistierte Reisen verwenden originales AppFirebase und echte HTTP-Routen
  für Bookmarks, Shares, Follow/Watch und Kontolöschung. Native Tests erreichen
  die jeweiligen Repository-/Serviceschichten. Details stehen in den
  [Reisebelegen](../../docs/test-coverage/product/journeys.md).

`test_phase2_transactions.py` spricht den isolierten Emulator zusätzlich direkt
über die Service-Seams an. Die Tests starten je mindestens zwei konkurrierende
Worker für Watch- und Chat-Limits sowie Share-Publikation und prüfen parallele
Share-Reports. Damit werden echte Firestore-Transaktionskonflikte und Retries
getestet; In-Memory-Fakes allein reichen für diese Race-Verträge nicht aus.

## Testprofil

- `MOCK_LLM=1` liefert deterministische Fixtures am untersten Provider-Seam;
  SSE, Differences-Parsing, Anchor-/Quote-Verifikation und Agreement-Score
  laufen echt. `MOCK_LLM_DELAY_MS=40` hält Streaming-Zwischenzustände sichtbar.
- `MOCK_AUTH=1` akzeptiert nur `e2e-mock-token` als Free-User
  `e2e-mock-user`. Im Browser ersetzt eine Playwright-Route sowohl das gehashte
  Firebase-Bundle als auch die Source-URL durch `firebase_stub.js`. Der Stub
  setzt wie `/user_status` auch `App.agentAccess` (Agent offen); fehlt das,
  bleibt eine gespeicherte Agent-Wahl „pending“ und `#sendButton` gesperrt.
  Das `app_page`-Profil startet einmal pro Tab im Modus Compare (seit
  2026-10-25; Consensus läuft nur noch auf dem Server), sein Start ist also das
  leere Antwortraster; Agent-Flows haben eigene `test_agent_*`-Dateien.
- Wer auf ruhende Bewegung wartet (`getAnimations()` mit `finished` oder
  `playState`), nimmt nur Animationen mit `a.timeline === document.timeline`.
  Scroll-gesteuerte Animationen (der Auslauf der Beispielfragen auf dem Handy,
  `composer.css`) laufen, solange ihr Element da ist, und werden nie fertig;
  ein `page.evaluate` darauf hat kein Timeout und hielt die Nacht-Suite bis zum
  Job-Limit an (2026-10-25).
- Dummy-Eigenkeys passieren lokale Key-Prüfungen, lösen mit `MOCK_LLM=1` aber
  keine Provideraufrufe aus.
- marked, DOMPurify und KaTeX kommen aus den lokalen versionierten
  Vendorassets; ihre Produktimplementierungen werden echt geladen. Analytics
  wird im `app_page`-Profil abgefangen.

Noch nicht automatisiert sind unter anderem echte Firebase-Auth-Flows,
Provideraufrufe, Mail-/Telegram-Zustellung und Admin-Produktionsabläufe. Die
Phase-4-Suite mockt Firebase-Module, wechselt damit aber real durch die
produktive `firebase.js`-Callback-/Generation-Logik. Echte externe Auth bleibt
ausdrücklich außerhalb des E2E-Profils.

## Persistierte Browserreisen (WP-29)

`test_persisted_journeys.py` startet `journey_server.py` mit dem normalen
`main.app`-Lifespan im E2E-Profil auf Port 8044 (`E2E_JOURNEY_PORT` ist optional).
AppFirebase, HTTP-Routen, Transaktionen und Daten bleiben echt. Nur Firebase-
Identity, Modellantworten und Mailtransport werden ersetzt. Browser-Firestore-
Writes werfen absichtlich Fehler; es gibt keine API-Doubles. Jeder Fall besitzt
eine zufaellige Owner-ID, nur diese Owner werden am Ende bereinigt. Ein
prozesslokales Secret schuetzt die ausschliesslich im Testmodul registrierten
Kontrollrouten. Traces und native Endzustaende liegen unter `test-results/`.

```powershell
$env:UNIT_TEST_MODE='1'
$env:RUN_E2E='1'
venv\Scripts\python.exe -m pytest tests/e2e/test_persisted_journeys.py -q
```

Der Emulator muss dazu auf `127.0.0.1:8085` laufen. Die sechs Reisen pruefen
Speichern/Reload/Folgefrage, Agent-Stop/Recovery mit tatsaechlich gebuchten Steps,
historische Sourcejobs mit Resume und Revisionspagination, Share/Follow/Watch-
Versionen, Kontoloeschung/Ownerwechsel bei laufender Arbeit und einen nativen
Bookmark-Speicherlimitfehler bei erfolgreicher Antwort. Neue V4-Produktruns
erzeugen dabei keine kuenstlichen historischen V3-Sourcejobs.
J03 fuehrt den echten Quellenworker inklusive Queue, Cache, Judge-Request/-Parsing,
Zitatvalidierung und Packagecommit aus. Nur Dokumentfetch und externe Judge-
HTTP-Antwort werden ersetzt. Die lokale Quellenqueue muss waehrend dieses Falls
ansonsten inaktiv sein; vor jedem Tick prueft der Harness, dass kein fremder
Job faellig ist, und bricht andernfalls ohne Verarbeitung ab.
J05 beobachtet die echte StreamingResponse und Capacity-Lease passiv. Die
Pruefung auf ausbleibende spaete Writes beginnt erst nach Responseende und
Leasefreigabe, wenn Producer, Settlement und Cleanup abgeschlossen sind.
