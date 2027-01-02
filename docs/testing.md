# Tests und sichere Ausführung

Die vollständige [Bestandsaufnahme der Testabdeckung](test-coverage-map.md)
beschreibt alle Testdateien, Assertionschwerpunkte, Mockgrenzen und den
verifizierten Laufstatus. Sie enthält außerdem ein maschinenlesbares Inventar
und das Vorgehen für den anschließenden Abgleich mit dem Produktionscode.
Der **[Produktabgleich mit Codex-Arbeitspaketen](test-coverage/product/README.md)**
ergänzt konkrete Lückenbelege, Verhaltensverträge, Python-Branchmessung und
reproduzierbare Auditproben. Stand 02.10.2026: 291 Testdateien und 4.425 Runnerfälle;
Ergebnisse, ursprüngliche Fehlermessungen und Grenzen stehen im [Laufbericht](test-coverage/findings.md).
Die 38 Arbeitspakete besitzen konkrete Implementierungs- und Abnahmebelege.
Historische Coveragewerte bleiben ihrem damaligen Code zugeordnet und sind
keine aktuelle Freigabe geänderter Quellen.

Neue Funktionsgruppen: Agent-Dateien/DOCX/PDF (`test_agent_files.py`,
`test_agent_documents.py`), Google/OAuth/Kalender/Gmail (`test_google_connections.py`,
`test_agent_calendar.py`, `test_agent_gmail.py`), gemeinsames Tageskonto in Euro und
Nachmessung (`test_usage_meter.py`, `test_run_usage_repository.py`,
`test_agent_usage_reconciliation.py`, `test_agent_euro_account.py`; alle Tests laufen
mit Einheitspreis, ein Token = ein Mikro-Euro: autouse-Fixture `flat_agent_prices`,
echte Katalogpreise per Marker `real_prices`), Antwortreceipts (`test_result_integrity.py`)
sowie Watch-Evidenz/Outbox (`test_watch_evidence_model.py`,
`test_watch_review_regressions.py`). DOM-/Browsergegenstücke und Mockgrenzen
stehen im [Bereichsindex](test-coverage/areas.md).

## Lokaler Server und Produktions-Firestore

Ein lokaler `uvicorn` (mit oder ohne `MOCK_LLM`) spricht mit der
Produktions-Firestore. Seit 2026-10-03 startet er deshalb keine geteilten
Hintergrund-Writer mehr (Watch-/Topic-/SEO-Scheduler, API-Maintenance,
Retention, Account-Cleanups, Startup-Backfills); sie laufen nur in Produktion
und stehen lokal in `GET /health/maintenance` als `disabled`. Wer einen davon
lokal braucht, startet mit `LOCAL_BACKGROUND_JOBS=1` (wirkt nicht zusammen mit
`MOCK_LLM=1`). Der Modell-Config-Sync läuft immer.

## Gemeinsamer Einstieg unter Windows

Helfer (`delegate`): `tests/test_agent_delegation.py` prüft Aufträge, Berichte,
Abbruch, Budgets und Wiederherstellung ohne bezahlte Aufrufe;
`tests/e2e/test_agent_transactions.py` atomare Schritte im Firestore-Emulator;
`tests/e2e/test_agent_delegation_frontend.py` die gebaute Desktop-/Mobilansicht.
Die bezahlte Messung vor dem Einschalten steht in
[agent-delegation.md](agent-delegation.md); sie ist kein Teil normaler Tests.

PowerShell 5.1 oder neuer, aus dem Projektverzeichnis:

```powershell
.\dev.ps1 check changed
.\dev.ps1 check frontend
.\dev.ps1 check backend
.\dev.ps1 check browser
.\dev.ps1 check rules
.\dev.ps1 check ios
```

Unter macOS dieselben Ziele mit PowerShell 7: `pwsh ./dev.ps1 check changed`
usw. Das Skript nimmt dort `venv/bin/python`, `npm` und `firebase` statt
`venv\Scripts\python.exe` und der `.cmd`-Starter; Einrichtung unter
[Python-Version und venv](#python-version-und-venv).

| Ziel | Ablauf |
|---|---|
| `changed` | Die Prüfung vor dem Push: nur die Tests, die zu den geänderten Dateien gehören, mit denselben Befehlen wie `frontend` und `backend`. Die Auswahl und ihre Grenzen stehen unter [Vor dem Push](#vor-dem-push-nur-die-betroffenen-tests). |
| `frontend` | `npm test`, danach `npm run build:check`. Ein veralteter Build führt zum Fehler; mit `npm run build` bewusst neu erzeugen. |
| `backend` | `venv/Scripts/python.exe -m pytest tests -q` (macOS: `venv/bin/python`) mit `UNIT_TEST_MODE=1`; geerbte E2E-Schalter werden für den Lauf entfernt. |
| `browser` | Voraussetzungen und Build prüfen, in die [Warteschlange](#warteschlange-für-browser--und-rules-läufe) einreihen, dann Firebase `emulators:exec` mit der Playwright-Suite. Die CLI startet und beendet ihren Emulator auch bei fehlgeschlagenen Tests; die Pytest-Fixtures verwalten den App-Server und Browser. |
| `rules` | Derselbe sichere Emulator-Lebenszyklus, dann der separate Node-Clientrunner für `tests/rules/firestore.rules.test.mjs`; kein Admin-SDK als Zugriffsbeleg. |
| `ios` | Nur auf einem Mac mit Xcode: die iPhone-App mit `scripts/check_ios.py`, also `swift format lint --strict`, `swift test` (ConsensKit) und `xcodebuild test` im Simulator; jede Warnung unter `ios/` zählt als Fehler. Einrichtung und Xcode-Version in [ios-app.md](ios-app.md#prüfen). |

Die Frontend-Suite prüft auch die atomare Build-Veröffentlichung, unveränderte
Vendor-Dateien und die begrenzte Aufbewahrung voriger Bundles in temporären
Verzeichnissen (`tests/js/frontend-output.test.mjs`), ohne den Projekt-Build zu ändern.

Vitest läuft mit `pool: "forks"` (`vitest.config.mjs`): Jede Testdatei bekommt
einen eigenen Kindprozess statt eines Worker-Threads. Mit dem früheren
`threads`-Pool ließ sich unter Node 18 auf Windows der Worker nach
`tests/js/dompurify-vendor.test.mjs` zeitweise nicht beenden. Alle Tests waren
grün, aber der Lauf blieb nach der Zusammenfassung mit „Failed to terminate
worker“ und „something prevents Vite server from exiting“ stehen, und
`.\dev.ps1 check frontend` kam nicht zurück. Deshalb nicht auf `threads`
zurückstellen.

Eine einzelne Datei oder ein Verzeichnis innerhalb der gewählten Suite, mehrere
durch Komma getrennt:

```powershell
.\dev.ps1 check frontend -TestPath tests/js/app-state.test.mjs
.\dev.ps1 check backend -TestPath tests/test_streaming.py
.\dev.ps1 check browser -TestPath tests/e2e/test_phase2_transactions.py,tests/e2e/test_smoke.py
```

Testpfade beziehen sich auf das Projektverzeichnis, auch wenn das Skript aus
einem anderen Arbeitsverzeichnis aufgerufen wird. `-TestPath` akzeptiert die
üblichen Repository-Pfade aus Buchstaben, Ziffern, `_`, `-`, `.` und Trennern;
für weitere Runner-Optionen oder Pytest-Selektoren die direkten Befehle unten
verwenden. `backend` lehnt explizite `tests/e2e`-Pfade ab.

`.\dev.ps1 help` zeigt die Kurzreferenz. Die `check`-Befehle installieren keine Pakete
und verändern keine Builds.

`.\dev.ps1 update` bringt den lokalen `main`-Checkout auf den Stand von `origin/main`:
nur Fast-Forward, bricht bei lokalen Änderungen, anderem Branch oder lokalen Commits
mit Hinweis ab. Geänderte `requirements.txt` wird **vor** dem Einspielen des neuen
Codes in die venv installiert, weil ein laufender `uvicorn --reload` sofort neu lädt;
geänderte `package-lock.json` führt `npm ci` aus, sofern `node_modules` existiert.
Geänderte Test-Anforderungen werden nur gemeldet. Ein laufender Server mit `--reload`
übernimmt den neuen Stand selbst; danach den Browser hart neu laden. Fehlende Voraussetzungen werden mit einem Setup-Hinweis
gemeldet. Für Browserprüfungen braucht es zusätzlich die unten beschriebenen
E2E-Abhängigkeiten, Chromium, Firebase CLI und Java 21+ auf `PATH` oder unter
`JAVA_HOME`. Der erste Emulatorstart kann den von der CLI benötigten Emulator
herunterladen. Paketinstallation, Chromium und der erste Emulatorstart benötigen
Netzzugang; marked, DOMPurify und KaTeX werden im Browserlauf aus lokalen
Vendorassets geladen. Die Browserfixtures ersetzen das Firebase-SDK.

### Vor dem Push: nur die betroffenen Tests

```powershell
.\dev.ps1 check changed
```

Der Befehl führt die Tests aus, die zu den geänderten Dateien gehören, und ist
die Prüfung vor jedem Push. Die vollständigen Suiten gehören der CI, die sie
bei jedem Push ausführt. Lokal brauchen sie auf dem Mac rund 2 min (Backend
50 s in acht Prozessen und 45 s für die Zeitmessungen danach, Frontend 25 s)
und belegen dabei die meisten Kerne.

Verglichen wird mit `origin/main`, so wie der Checkout es zuletzt geholt hat:
die Commits, die dort fehlen, dazu Index, Arbeitsverzeichnis und neue Dateien.
`-Base <Commit>` vergleicht mit einem anderen Stand; `-Base HEAD~1` prüft den
letzten Commit. Ist nichts geändert, läuft nichts. Liegt im Checkout eine Kopie
des Projekts, die Git nicht kennt, zählen ihre Dateien nicht als neu; die Ausgabe
nennt den Ordner. Die Tests für `connect/` laufen zuletzt: Ohne Unterschrift
schlagen sie immer fehl, und davor soll alles andere geprüft sein.

Die Auswahl trifft `scripts/check_changed.py`. Es liest dafür nur die Dateien
des Checkouts und braucht keinen gespeicherten Zustand, stimmt also auch in
einem Worktree, der gerade erst angelegt wurde. Die Auswahl selbst dauert etwa
zwei Sekunden. Eine Testdatei läuft, wenn

1. sie selbst geändert ist,
2. sie eine geänderte Datei importiert. Als Import zählen auch die Punktnamen,
   die `monkeypatch.setattr` und `mock.patch` bekommen, die relativen Importe
   der JavaScript-Tests und bei einem geänderten Template das Modul, das es
   rendert: Dessen Tests rufen die Seite über die Route ab, ohne das Template
   zu nennen,
3. sie eine geänderte Datei beim Namen nennt, mit Pfad oder Dateiname. So
   laden die JavaScript-Tests ihre Quellen (`loadScripts([...])`), und so
   lesen viele Python-Tests CSS, JS und Templates als Text. Was die
   Hilfsmodule eines Tests unter `tests/` nennen, gilt als von ihm genannt.
   Genauso zählt eine Datei, die die geänderte einbindet:
   `static/js/bundles.json` listet die Skripte von `/app`, ein Stylesheet
   importiert ein anderes, ein Template bindet ein Partial ein,
4. sie einen Ordner durchläuft (`glob`, `os.walk`, `readdirSync` und
   Ähnliches) und einen Ordner auf dem Pfad der geänderten Datei zusammen mit
   deren Endung nennt,
5. sie auf der festen Liste `ALWAYS` im Skript steht. Das sind sieben Tests,
   die über Module hinweg aufzählen: jeder englische Text hat sein Deutsch,
   die Werkzeuge des Agenten und ihr Budget, kein Modul loggt eine rohe
   Exception, Wortwahl und Typografie der App, Kontrastmodus, öffentliche
   Seiten. Sie laufen bei jeder Änderung, für die auch die CI startet, und
   brauchen zusammen eine halbe Minute.

Die ganze Suite läuft stattdessen, wenn eine Datei geändert ist, durch die
keine Auswahl hindurchsieht (`tests/conftest.py`, `requirements*.txt`,
`package.json`, `package-lock.json`, `.python-version`, `dev.ps1`,
`pytest.ini`, `vitest.config.mjs`), oder wenn die Auswahl 40 % der Dateien
einer Suite erreicht. `npm run build:check` läuft, sobald ein Build-Eingang
geändert ist (`static/`, die Build-Skripte).

Die iPhone-App (`ios/`) hat ihre eigene Prüfung: `check changed` startet
`check ios` auf einem Mac ganz, wenn sich etwas unter `ios/` geändert hat
oder eine Datei, die ihre Tests lesen (`IOS_READS`: `native-bridge.js`,
`dev.ps1`, `scripts/check_ios.py`); anderswo nennt es sie nur. Die Namen
ihrer Dateien (`Info.plist`, `Contents.json`) wählen keine Web-Tests, und
`ALWAYS` läuft für eine Änderung nur an der App nicht.

Das Programm für eigene Abos (`connect/`) prüft `npm run test:connect` (`node
--test`, rund 45 s): `check changed` startet es ganz bei Änderungen an `connect/`,
`static/connect/`, `tests/connect/`, `scripts/build_connect.mjs` oder dem, was daraus für den Arbeitsplatz entsteht, die CI im Job
`connect` immer. Die Dateien laufen nebeneinander, die längste bestimmt die Dauer: eine, die
weit über die anderen hinauswächst, wird geteilt (`browser*.test.mjs`).
`tests/connect/no_fsync.mjs` schaltet `fsync` ab, das nur gegen einen Stromausfall schützt und
auf dem Mac ein Drittel der Zeit kostete, und nimmt Proxys aus der Umgebung. Es läuft nur mit nachgestellten Anbietern, Servern und Schlüsseln
und richtet keinen Dienst ein. Nach einer Änderung an `connect/` muss niemand neu bauen, das geschieht einmal vor dem
Veröffentlichen (siehe „Eine Fassung veröffentlichen“ in [connect.md](connect.md)). Schlägt der erste Test fehl, wurde die Version ohne Bau erhöht oder eine gebaute Datei verändert. Die Prüfung des eingecheckten Programms erfordert nur den öffentlichen Schlüssel.
Die Installationsprobe in `tests/connect/update.test.mjs` prüft das signierte Paket mit den
ausgelieferten Installern in `static/connect/`. Die Tests der Einrichtung verwenden die
Quellen `connect/install.sh` und `connect/install.ps1` mit einem Testschlüssel. Unter Windows entfallen die Tests, die eine Shell brauchen.

**Störläufe von Hand.** Zwei Generatoren würfeln aus einem Startwert eine wiederholbare Folge
aus Nachrichten, langen Antworten mit Plan und Helfern, zweiten Tabs, Nachträgen, Stopps, gekappten Leitungen, vollen Platten,
Uhrsprüngen, Datenbankausfällen und harten Enden und prüfen danach feste Aussagen: nichts
verloren oder doppelt, jeder Lauf endet, Seite und Speicher zeigen dasselbe, nichts bleibt
übrig. Wenige Startwerte laufen in den Suiten mit. Nach Änderungen an Leitung, Speicher oder
Läufen lohnt mehr:
- Programm: `node tests/connect/storm.mjs --from 1000 --seeds 200 --steps 50` (rund 2 min)
- Programm hinter dem echten Router des Servers, die Leitung an beliebiger Stelle gekappt:
  dasselbe mit `--real` (braucht `venv`, 40 Startwerte rund 2 min)
- Server: `AGENT_STORM=100-160 AGENT_STORM_STEPS=40 venv/bin/python -m pytest -q
  tests/test_agent_storm.py` (rund 4 min)

**Gemini mit einem echten Konto, von Hand:** `node tests/connect/gemini_trial.mjs` geht nach `agy login` einmal durch alles, was
bei Gemini zählt ([connect.md](connect.md#gemini-über-googles-agy)). Es verbraucht Kontingent und läuft in keiner Suite.
Ohne Konto und kostenlos prüft `node tests/connect/gemini_offline.mjs` am Mac das installierte `agy` gegen ein gespieltes Modell,
am besten nach jeder neuen Fassung von `agy` ([connect.md](connect.md#gemini-über-googles-agy)).

Die App darum (`desktop/`, Rust) hat eigene Unit-Tests: `check changed` startet
`cargo test`, wenn ein Rust-Compiler da ist. Alles Weitere prüft
[`desktop.yml`](../.github/workflows/desktop.yml) auf macOS und Windows, die echten Programme der Anbieter auch auf Linux, nachts und auf Abruf ([CI](#ci)): Format und Clippy,
die Tests von `connect/`, die echten Programme von Claude und Codex ohne Anmeldung
(`desktop/tests/programs.mjs`), ob Claude Code die
Regeln für den Ordner des Chats und für „Deine Ordner“ auf diesem System einhält (`desktop/tests/rules.mjs`), was beide Programme nach einem Wechsel der Stufe
wirklich anfragen (`desktop/tests/levels.mjs`), ob ein Bild aus einem Werkzeug bei beiden als Bild ankommt (`desktop/tests/pictures.mjs`), Größe der Pakete, Verbrauch in Ruhe und das Koppeln
gegen einen nachgestellten Server, auch noch einmal aus dem Terminal samt `commands on`,
unter Windows auch mit dem installierten Paket
(`desktop/tests/rehearse.mjs`). Auf Linux misst `programs.mjs` beim Antworten
von Codex die Summe der residenten Speichergrößen im Prozessbaum mit einem
`ps`-Aufruf pro Stichprobe. Die nativen Messungen für die Desktop-App laufen
auf macOS und Windows. Schlägt ein Connect-Test fehl, nennt
`scripts/ci_annotate_failures.py` ihn aus dem JUnit-Bericht am Ende des Jobs
als GitHub-Annotation. So bleibt der Fehler trotz der weiteren Prüfungen
auch im Log-Ende sichtbar. Bilder und Pakete hängen am Lauf. `rehearse.mjs pair`
und `package` übernehmen Bildschirm und Maus und gehören deshalb nicht auf einen
Rechner, an dem jemand sitzt. Auf einem GitHub-Mac stellt `pair` den Bildschirm
auf höchstens 1280 × 800 und liest auf `comparison.png` nach, ob beide Vergleichszahlen
zugleich zu sehen sind. Die Hinweise beim Installieren bekommen genau einen Klick
(`mac-alert.mjs`): Ein zweiter würde ein Fenster verdecken, das hängt. Auch nicht neben jemandem läuft `rehearse.mjs ask`: Es öffnet jedes Fenster einzeln,
prüft, dass die Tastatur bleibt, wo sie war, und antwortet mit einem Klick (der
Benutzerordner aus dem Ordnerdialog ist dabei der, den das Programm ablehnt). Mit `look` am
Ende klickt es nicht und zeigt nur drei Fenster für ein paar Sekunden. `rehearse.mjs move` spielt am Mac ersten Start, Update und
ein kaputtes Update in `/Applications` durch und läuft nur in der CI. Hat GitHub keinen Mac mit Apple-Chip frei („not acquired by
Runner“), prüft `gh workflow run desktop.yml -f mac=macos-15-intel` nur den Mac-Teil mit
dem gemeinsamen DMG auf Intel. Als Beleg taugt dort der Umzug; der Rechner ist so langsam, dass
Rechenzeit und Ordnerdialog dort nichts aussagen. Ein Fenster zeichnet `consens --picture pair light
<Datei>` unsichtbar (gebaut mit `--features picture`). Die Seite darin prüft
`tests/js/connect-desktop-window.test.mjs`.

Browser-Tests und der Rules-Test brauchen die
[Warteschlange](#warteschlange-für-browser--und-rules-läufe) und werden deshalb
nur genannt, zusammen mit dem fertigen Aufruf. Ein Browser-Test wird nach
denselben Regeln genannt und außerdem, wenn er nach einer ID, einer Klasse
oder einem sichtbaren Text fragt, die der Diff entfernt oder umbenennt. Von
den genannten Dateien die zum geänderten Verhalten starten; die ganze
Browser-Suite läuft nachts in der CI.

Die Ausgabe nennt je Suite, wie viele Dateien aus welchem Grund laufen:

```text
[changed] 2 changed file(s) against origin/main: agent_delegation.py, test_agent_delegation.py
[changed] backend: 49 of 291 test files
  1 changed: test_agent_delegation.py
  39 import a changed file: test_agent_accounting_audit.py, test_agent_admission.py, +37
  1 name a changed file: test_i18n.py
  5 walk a changed folder: test_agent_workspace.py, test_logging_redaction_contract.py, +3
  3 always run: test_forced_colors.py, test_public_design_system.py, test_ui_copy.py
[changed] frontend: 1 of 162 test files
  1 name a changed file: agent-review.test.mjs
[changed] browser, not started here: 1 of 80 test files
  1 import a changed file: test_agent_transactions.py
[changed] start those with: .\dev.ps1 check browser -TestPath tests/e2e/test_agent_transactions.py
```

`venv\Scripts\python.exe scripts\check_changed.py --why` zeigt dieselbe
Auswahl mit dem Grund je Datei, ohne etwas zu starten.

**Grenze:** Regel 2 folgt einem Import nicht über weitere Module. Ändert sich
ein Modul so, dass erst die Tests seiner Nutzer es merken (eine Signatur, ein
Rückgabeformat), wählt der Befehl diese Tests nicht. Das fängt die CI. Wer so
etwas ändert, nimmt die Tests der Nutzer mit `check backend -TestPath` dazu.

Die Tests der Auswahl stehen in `tests/test_check_changed.py`, die des
Aufrufs in `tests/test_dev_cli.py`.

#### Messung vom 23.11.2026

**Treffer.** Grundlage sind die 23 roten Push-Läufe auf `main` vom 31.10. bis
23.11.2026: 20 mit zusammen 22 fehlgeschlagenen Backend-Tests, einer mit einem
JavaScript-Test, zwei im `dependency-audit` (kein Test). Zu jedem Backend-Test
wurde der Commit gesucht, ab dem er scheitert, indem der Test an den Commits
davor ausgeführt wurde. 18 der 22 scheitern auch auf dem Entwicklungsrechner.
Die Auswahl für den verursachenden Commit enthält alle 18, auch ohne die feste
Liste, und ebenso den JavaScript-Test. Vor der Nachbesserung waren es 17:
`tests/test_og_cards.py` ruft `/app` über die Route ab und nennt
`templates/index.html` nicht; seitdem gehört ein Template zu dem Modul, das es
rendert. Die übrigen vier bestehen lokal am roten Commit, ein lokaler Lauf
hätte sie also nicht gefunden: Drei waren wackelige Tests, einer
(`tests/test_agent_progress.py` nach `c681bbea`) hing an der Laufzeit und wäre
nur mit einem Zwischenmodul gewählt worden. 14 der 18 Fehlschläge trafen fünf
Tests, die über Module hinweg aufzählen; sie stehen deshalb zusätzlich auf der
festen Liste.

**Import-Tiefe.** Die Importe der App bilden einen Knoten: Folgt man ihnen bis
zum Ende, erreicht die Hälfte der 211 Module 223 der 295 Backend-Testdateien.
Deshalb folgt Regel 2 einem Import über höchstens `IMPORT_HOPS` Module. Die
Auswahl der Backend-Dateien für jeden der 249 Commits mit Codeänderung vor dem
23.11.2026:

| Zwischenmodule | Dateien im Median | Testzeit im Median | ganze Suite | Treffer |
|---|---|---|---|---|
| 0 (gewählt) | 36 von 296 | 115 s | bei 4 % der Commits | 18 von 18 |
| 1 | 68 | 219 s | bei 24 % | 18 von 18 |
| 2 | 110 | 423 s | bei 48 % | 18 von 18 |
| beliebig viele | 223 | 612 s | bei 57 % | 18 von 18 |

Die Testzeit ist die Summe der Testdauern aus einem vollen Lauf (737 s
Testzeit, 13 min Laufzeit). Dazu kommen bei 3 % der Commits Dateien, die immer
die ganze Suite auslösen. Im Frontend wählt der Befehl im Median 14 von 165
Dateien, und er nennt im Median 5 Browser-Dateien.

**Laufzeit.** Fünf Commits vom 22. und 23.11.2026, jeweils die Auswahl für den
Commit allein ausgeführt, seriell auf dem damaligen Windows-Rechner (4 Kerne).
Der volle Lauf brauchte dort 17 min (Backend 13:12 min, Frontend 3:52 min, `build:check` 6 s).

| Commit | Backend | Frontend | Lauf |
|---|---|---|---|
| `52922bff`, ein kleines Modul und sein Test | 10 von 291 Dateien | keine | 0:42 min |
| `28968932`, eine CSS-Datei | 23 | 14 von 162, `build:check` | 1:36 min |
| `9cd1f8aa`, ein Router, ein Skript und ihre Tests | 34 | 19, `build:check` | 1:42 min |
| `a08afd55`, das zentrale Modul `agent_delegation.py` und sein Test | 49 | 1 | 3:37 min |
| `e161aadd`, vier Services, `main.py`, ein Skript und sechs Tests | ganze Suite (117 von 292 betroffen) | 37, `build:check` | 12:53 min |

### Prüfungen vor dem Commit

`.\dev.ps1 update` setzt `git config core.hooksPath .githooks`; die Einstellung
gilt für den Checkout und alle seine Worktrees. Danach führt git vor jedem
Commit `scripts/pre_commit.py` aus (über `.githooks/pre-commit` mit der venv).
Das Skript startet CI-Prüfungen, die `main` sonst rot machen,
und zwar nur, wenn gestagte Dateien sie betreffen, alle gleichzeitig (höchstens
20 s):

- `node scripts/build_frontend.mjs --check` bei `static/`, den Build-Skripten,
  `package.json` oder `package-lock.json`. Behebung: einmal `npm run build`,
  `static/dist` mit stagen.
- `scripts/i18n.py check` bei `templates/`, `static/`, `app/` oder `main.py`.
  Behebung: `scripts/i18n.py missing` zeigt die Lücken.
- `node scripts/build_workspace.mjs --check` bei `connect/` und
  `app/services/workspace_vm/changes/`. Behebung: denselben Befehl ohne `--check`,
  `bundle.mjs` mit stagen.

Sie lesen das Arbeitsverzeichnis, nicht den Commit. Haben Dateien, die eine
Prüfung liest, ungestagte Änderungen (etwa eine andere Session im selben
Checkout), warnt ein Fehlschlag nur und blockiert nicht. Ohne `node_modules`
oder venv entfällt die jeweilige Prüfung mit Hinweis; die CI prüft weiterhin.
Die Tests dazu stehen in `tests/test_pre_commit.py`.

Videoproduktion und ihre Prüfungen liegen separat in
[sudoleo/consens-video](https://github.com/sudoleo/consens-video).

Firestore-Host und Port stammen aus `firebase.json`, die Demo-Projekt-ID und
Loopback-Prüfung aus `app/core/e2e_profile.py`. Geerbte Projekt- und Credential-
Einstellungen werden für den Browserlauf ersetzt beziehungsweise entfernt.
Danach stellt das Skript Arbeitsverzeichnis und alle von ihm geänderten
Umgebungsvariablen wieder her, auch bei Fehlern. Fehlercodes der aufgerufenen
Werkzeuge werden weitergegeben; fehlende Voraussetzungen liefern Exit-Code 1.

### Mehrere Prozesse

`check backend` startet bis zu acht Prozesse (zwei Drittel der Kerne), `check
browser` ab zwei Dateien bis zu sechs (die Hälfte der Kerne), beide über
`pytest-xdist` mit `--dist loadfile`: Eine Datei bleibt ganz in einem Prozess.
Tests mit dem Marker `tempo` messen Zeit und laufen danach allein.

Die Browser-Prozesse teilen sich einen Firestore-Emulator, aber keine Daten:
`tests/e2e_worker.py` gibt jedem ein eigenes Demo-Projekt
(`demo-consensio-e2e-w<N>`) und verschiebt jeden festen Port in den Bereich ab 9100, um 100 je Prozess;
81xx bis 89xx bleiben für weitere Läufe daneben frei.
Neue Fixtures nehmen Projekt und Port von dort. Die ganze Browser-Suite dauert
so auf dem Mac rund 11 min.

Neben anderen Prozessen ist ein Browser langsamer als allein. Ein Test wartet
deshalb auf den Zustand, den er braucht, nicht auf eine Zeit: auf den offenen
Dialog, auf das Ende einer Bewegung. Dieselbe Nachricht zweimal innerhalb von
450 ms gilt als Doppelklick und geht einmal hinaus; andere Worte gehen immer.

### Warteschlange für Browser- und Rules-Läufe

Die App-Testports (8031/8033 und folgende) und mehrere Ports der Firebase-CLI
sind fest. `browser` und `rules` teilen sich deshalb eine Warteschlange.
Wer sich zuerst anmeldet, startet zuerst: Jeder wartende Lauf hält eine Datei in
`check-firebase-queue` neben der Dateisperre, benannt nach dem Zeitpunkt seiner
Anmeldung. Die Datei eines abgebrochenen Laufs räumt der nächste weg, sobald
ihre Sperre frei ist und der Prozess aus dem Dateinamen nicht mehr lebt. Fehlt
einem wartenden Lauf die eigene Datei, legt er sie unter demselben Namen wieder
an und behält so seinen Platz. Ordner, Dateinamen und Sperren sind ein Vertrag
zwischen den Fassungen von `dev.ps1`: Jeder Worktree bringt seine eigene mit,
und alle stehen in derselben Schlange.
Jeder Lauf hält seine Sperren vom Start bis zum Ende von `emulators:exec`.
Der benannte Mutex je Firestore-Port (`Global\` unter macOS) koordiniert
auch andere Checkouts im selben Temp-Verzeichnis. Zusätzlich halten die
Prozesse pro Benutzer eine exklusive Dateisperre in
`~/Library/Caches/consens` (Mac) oder
`%LOCALAPPDATA%\consens` (Windows). Sie greift auch zwischen Worktrees mit
unterschiedlichen Temp-Verzeichnissen oder Firestore-Ports.

Vor dem Start prüft der Lauf per lokaler TCP-Bindung Firestore (8085), Logging
(4500) und Hub (4400). Angaben in `firebase.json` gehen den CLI-Standardwerten
vor. Sind Ports bereits belegt, wartet der Lauf auch auf Prozesse außerhalb der
Warteschlange und nennt, wenn ermittelbar, Name und PID (`Get-NetTCPConnection`
oder `lsof`). Fremde Prozesse bleiben unangetastet. Meldet Firebase beim
Start trotzdem einen inzwischen belegten Firestore-, Hub- oder Logging-Port, wartet der Lauf
an derselben Stelle weiter und versucht es bis zu zwanzigmal erneut. Firebase startet das
Testskript, sobald irgendein Prozess auf dem Firestore-Port antwortet.
`scripts/emulator_ready.py` liest deshalb vor dem ersten Test im Protokoll des
eigenen Emulators, ob dieser den Port bekommen hat; sonst gilt dasselbe wie bei
einem belegten Port. Sobald Tests begonnen haben, gibt es keine automatische
Wiederholung.

Neben jedem Lauf steht `scripts/emulator_guard.py`, damit kein vergessener Lauf
den Platz behält. Der Wächter greift in zwei Fällen ein:

- `dev.ps1` wurde hart beendet: Er beendet, was von diesem Lauf übrig ist,
  auch den Emulator, der eine eigene Prozessgruppe hat und sonst den Port hält.
- 20 Minuten lang hat kein Test begonnen oder geendet: Er beendet den Lauf und
  nennt den Test, der noch lief. Maßgeblich ist das Protokoll aus
  `tests/e2e/conftest.py` (`E2E_PROGRESS_LOG`), bei `rules` das des Emulators.

Wie lange ein Lauf insgesamt braucht, spielt keine Rolle, und Zeit im Ruhezustand
zählt nicht. Eine Messung (`tests/e2e/measure_*.py`) hat damit 20 Minuten je
Test; eine längere auf mehrere Tests aufteilen. Das Ende des aufrufenden
Prozesses ist bewusst kein Grund: Ein mit `&` gestarteter Lauf verliert ihn
sofort, obwohl sein Chat weitergeht.

Wer wartet, erfährt, welcher Lauf gerade dran ist, seit wann, und wie viele
davor warten. Die Zeile erscheint nur, wenn sich daran etwas ändert, sonst alle
10 Minuten als Lebenszeichen. Nach 120 Minuten ohne jede Bewegung in der
Schlange gibt ein Lauf mit Fehler auf.

`check ios`, der iOS-Teil von `check changed` und direkte Aufrufe von
`scripts/check_ios.py` haben eine eigene Warteschlange pro Mac-Benutzer.
Sie reserviert den Simulator vor dem ersten Prüfschritt, damit auch die
Build-Dateien und das Ergebnisbündel im selben Checkout geschützt sind.
Die Prüfprozesse einschließlich `xcodebuild` erben die Sperre.

Die iOS-Schlange meldet beim Warten etwa einmal pro Minute den Grund und gibt
nach 120 Minuten mit Fehler auf. Beide starten automatisch, sobald die Ressource
frei ist. Die Sperrdateien bleiben liegen. Das Betriebssystem
gibt die Sperre beim Schließen des letzten Dateideskriptors auch nach einem
Absturz frei. Laufende Prüfungen im Hintergrund abwarten. `backend` und
`frontend` brauchen diese Warteschlangen nicht.

### Einzelne Browser-Dateien auf GitHub

Statt in der Schlange zu warten, laufen ausgewählte Dateien eines gepushten
Commits auf einem Linux-Rechner von GitHub:

```powershell
.\dev.ps1 check browser -TestPath tests/e2e/test_a.py,tests/e2e/test_b.py -OnGitHub
.\dev.ps1 check browser -TestPath tests/e2e/test_a.py -OnGitHub -NoWait
.\dev.ps1 check browser -OnGitHub -Run <Nummer>
```

Der erste Aufruf wartet auf das Ergebnis, der zweite startet nur und nennt die
Nummer, der dritte holt das Ergebnis später (mit `-NoWait` nur ein Blick).
Code 0 heißt: grün für genau den Commit, der hier ausgecheckt ist. Code 1 sind
rote Tests, Code 2 heißt kein Ergebnis, auch nach dem bloßen Start.

**Wann welcher Weg:**

- **GitHub**, wenn auf diesem Rechner schon Läufe davor warten und der Commit
  gepusht ist.
- **Hier**, wenn der Platz frei ist, beim Suchen eines Fehlers, für
  uncommittete Änderungen, Messungen und alles, was einen Mac braucht.

Ein grüner Lauf auf genau dem Commit zählt als Browserprüfung vor dem Merge.
Ein neuer Commit, auch ein Merge von `main`, braucht einen neuen Lauf.

**Dort läuft nichts** in `test_connect_simulator_real.py` (braucht Xcode),
`test_connect_claude_real*.py`, `test_connect_real.py`,
`test_connect_cloud_real.py` (echte Abos und Kosten, auch hier nur auf
Verlangen) und `test_visual_tour.py` (nur mit `VISUAL_TOUR_DIR`). Das Ergebnis
nennt jede Datei, in der nichts lief; lief gar kein Test, ist der Lauf rot. WebKit ist
dort nicht installiert, und Schriften sehen anders aus als auf dem Mac.

Grenzen: bis zu 20 Dateien je Lauf, 20 Minuten, höchstens 4 solche Läufe
zugleich, denn jeder belegt einen der gemeinsamen Plätze, von denen ein Push 9
braucht. Nötig ist eine einmalige Anmeldung mit `gh auth login`. Der Branch muss
`origin/main` mit diesem Weg schon enthalten. `scripts/browser_on_github.py`
startet, findet und liest den Lauf; die Suite `browser-files` in `tests.yml`
nutzt dieselbe Einrichtung wie der Nachtlauf.

### Pflege

`dev.ps1` koordiniert bestehende Werkzeuge: npm-Skripte bleiben in `package.json`,
Pytest-Fixtures und Testisolation in `tests/`, Emulator-Konfiguration und
Sicherheitsvertrag in ihren bestehenden Dateien. Neue Tests innerhalb einer
Suite werden automatisch vom jeweiligen Runner gefunden. Änderungen an diesen
Einstiegspunkten oder Voraussetzungen im selben Auftrag in `dev.ps1`, dieser
Dokumentation und gegebenenfalls `tests/e2e/README.md` nachziehen. Keine zweite
Liste einzelner Tests im Skript pflegen.

Die Regressionstests für Aufruf, Fehlercodes, Pfadauswahl, Warteschlange und
Wiederherstellung der Shell laufen mit temporären CLI-Doubles auf den verfügbaren
PowerShell-Versionen unter Windows und mit `pwsh` unter macOS (unter Linux
übersprungen); sie ersetzen keinen echten Emulatorlauf:

```powershell
.\dev.ps1 check backend -TestPath tests/test_dev_cli.py,tests/test_dev_queue.py
```

## Abhängigkeiten

Agent-Admission benötigt `tiktoken` und `regex` aus `requirements.txt` (auch in
`requirements-test.txt` eingebunden). Das cl100k-Vokabular ist inklusive Lizenz
unter `app/services/llm/tokenizer_data/` eingecheckt. `dev.ps1` prüft beim
Python-Setup auch das lokale Laden samt Hash; es gibt keinen Download beim
ersten Chat oder Test. Fehlende Pakete wie üblich über die Requirements installieren.

`tests/test_agent_admission.py` prüft realistische Promptgrößen bei 20.933 Resttokens,
paralleles Warten/Stop, Anpassung des Provider-Outputs samt Receipt, echte Erschöpfung,
Reasoning-Mindestplatz, Unicode/Sondertokens ohne Netzwerk, Suchreserven und
Produktkontext. `tests/e2e/test_agent_transactions.py` prüft dasselbe Warten über
zwei getrennte Runs gegen den isolierten Firestore-Emulator.

`tests/test_agent_reliability.py` verbindet Admission, Provider-Transport,
Settlement und Recovery: verwaiste Starts, Stop vor Dispatch, lebende aber
fortschrittslose SSE-Verbindungen und gespeicherte Teilantworten. Die
Firestore-Prüfung umfasst auch gleichzeitigen Stop/Claim ohne lokalen
Prozess-Lock sowie ältere Belegformate vor einem verwaisten Run. Kurze
Netzwerkfristen und die sichtbare Warteanzeige werden in den Agent-JS- und
Browsertests geprüft. Ergebnisse und Grenzen:
Agent-Zuverlässigkeitsaudit (`agent-reliability-audit-2026-09-20.md`, seit
`efcb6658` nicht mehr im öffentlichen Repo).

Die Abhängigkeiten sind nach Zweck getrennt:

- `requirements.in`: die direkten Laufzeitabhängigkeiten, von Hand gepflegt,
- `requirements.txt`: daraus mit pip-compile erzeugt, vollständig gepinnt, jede
  Zeile mit `# via` (wer das Paket braucht); Render installiert genau diese
  Datei. Nie von Hand bearbeiten,
- `requirements-test.txt`: reguläre Unit-/Integrationstests einschließlich
  `pandas` für den DataFrame-Konvertierungstest des Benchmarks,
- `requirements-e2e.txt`: zusätzlich Python Playwright und das gepinnte
  `greenlet`,
- `benchmark/requirements-benchmark.txt`: Offline-Benchmark-Dataset-/Parquet-
  Abhängigkeiten (`huggingface-hub`, `pandas`, `pyarrow`); diese Pakete gehören
  nicht in die produktive Laufzeit.

Installation der regulären Testumgebung:

```powershell
venv\Scripts\python.exe -m pip install -r requirements-test.txt
```

Für E2E zusätzlich:

```powershell
venv\Scripts\python.exe -m pip install -r requirements-e2e.txt
venv\Scripts\python.exe -m playwright install chromium
```

`tests/e2e/test_a11y_axe.py` (Barrierefreiheit, seit 2026-10-25) holt axe-core
aus `node_modules` (devDependency, kommt mit `npm ci`) und lädt es als
Init-Skript, damit die CSP der Seiten es nicht blockt. Es scheitert nur an
`serious`/`critical` und wartet vor jedem Scan auf laufende Übergänge.

### Python-Version und venv

Die Python-Version steht an genau einer Stelle: `.python-version` (derzeit
`3.12`). Render nimmt daraus die neueste 3.12-Patchversion, die CI liest sie über
`python-version-file`, Dependabot ebenfalls. `dev.ps1 check` bricht mit Hinweis
ab, wenn die venv mit einer anderen Version gebaut wurde; `dev.ps1 update` prüft
die ankommende Version, bevor es Pakete installiert oder den Code einspielt.

Bei einem Versionswechsel wird die venv neu gebaut, nicht per pip umgestellt.
Im Haupt-Checkout (Python 3.12 einmalig per winget, falls noch nicht da):

```powershell
winget install --id Python.Python.3.12 --exact --scope user
Rename-Item venv venv-alt
& "$env:LOCALAPPDATA\Programs\Python\Python312\python.exe" -m venv venv
venv\Scripts\python.exe -m pip install -r requirements-e2e.txt pip-tools pip-audit
venv\Scripts\python.exe -m playwright install chromium
.\dev.ps1 check backend
```

Erst wenn der Check grün ist, `venv-alt` löschen. Die venv direkt unter ihrem
endgültigen Namen bauen: Die `.exe`-Starter in `venv\Scripts` (`uvicorn.exe`,
`pip.exe`) enthalten den absoluten Pfad und gehen beim Umbenennen kaputt. In
`…-worktrees/` ist `venv` meist eine Junction auf die Haupt-venv; sie
dort nur mit `cmd /c rmdir venv` entfernen, nie mit `Remove-Item -Recurse`.
Auch `git worktree remove` läuft durch eine noch vorhandene Junction und leert
die Haupt-venv. Für Läufe geplanter Aufgaben legt `scripts/task_worktree.py
new <aufgabe>` einen Worktree samt `npm ci` und Junction an (etwa 45 s), und
`scripts/task_worktree.py remove <pfad>` löst die Junction vor dem Entfernen.
`new` räumt außerdem leere Task-Ordner ab, die Windows zurücklässt, wenn eine
Session den Worktree entfernt, in dem sie noch steht.

Unter macOS geht alles ohne Admin-Rechte: Python per [uv](https://docs.astral.sh/uv/),
dazu Node.js LTS, PowerShell 7 (`pwsh`) und Java 21 (Temurin) im `PATH`.
Die venv in Worktrees ist dort ein Symlink statt einer Junction. Im Haupt-Checkout:

```bash
uv python install 3.12
uv venv venv --python 3.12 --seed
uv pip install --python venv/bin/python -r requirements-e2e.txt pip-tools pip-audit
venv/bin/python -m playwright install chromium
npm ci
npm install --global firebase-tools@13.35.1
pwsh ./dev.ps1 check backend
```

Tests für Skripte, die nur in der Linux-VM des Agenten laufen (GNU `mv -T` und
`timeout`, Unix-Socket für Chrome und Helfer), überspringt macOS; sie laufen in
der Linux-CI. Die Datei-Sandbox setzt dort keine Adressraum-Grenze, weil macOS
sie für einen laufenden Python-Prozess ablehnt; CPU-Grenze und Walltime gelten.

### Pakete ändern

Neue oder entfallene Laufzeitpakete kommen in `requirements.in`, danach wird
`requirements.txt` neu erzeugt (pip-tools und pip-audit liegen in der venv,
siehe oben):

```powershell
venv\Scripts\python.exe -m piptools compile requirements.in
venv\Scripts\python.exe -m piptools compile -P fastapi -P starlette requirements.in
venv\Scripts\python.exe -m pip install -r requirements-test.txt
venv\Scripts\python.exe -m pip_audit --strict --no-deps -r requirements.txt
```

pip-compile behält vorhandene Pins und bewegt nur, was nötig ist; `-P <paket>`
zieht gezielt ein Paket (samt Abhängigkeiten) hoch, `--upgrade` alles auf
einmal, nur bewusst. FastAPI und Starlette immer gemeinsam hochziehen. Unter
Windows erzeugt, steht `colorama` mit in der Datei (braucht `click` nur dort);
fehlt es nach einem Dependabot-Lauf unter Linux, ist das harmlos.

Dependabot (`.github/dependabot.yml`) öffnet einmal im Monat je Ökosystem (pip,
npm, GitHub Actions) höchstens einen gesammelten PR für Minor-/Patch-Updates.
Major-Updates von pip und npm schlägt er gar nicht mehr vor (seit 2026-10-17;
vorher kam jeder einzeln und flutete das Postfach), etwa `openai` 2.x und
`firebase-admin` 7.x: die zieht man bewusst von Hand hoch. Actions-Majors
bleiben im gesammelten Actions-PR, weil Runner-Abkündigungen (Node 20) als Major
kommen. Neue Schwachstellen in Python-Paketen meldet trotzdem der nächtliche
`dependency-audit`. Ein npm-PR für esbuild oder eine Vendor-Bibliothek
(marked, DOMPurify, KaTeX) bleibt bei `build:check` rot, bis jemand auf dem
PR-Branch `npm run build` ausführt und committet.

`pip-audit` läuft in der CI als eigener Job (siehe unten). Eine Ausnahme steht
als `--ignore-vuln <ID>` im Workflow, mit Begründung im Kommentar daneben, und
geht mit der ersten reparierten Version wieder. Derzeit ist es eine: `pillow`
13.0.0, CVE-2026-137940 (nur `ImageMath`, das hier niemand aufruft).

## Reguläre Suite

Seit 2026-10-31 hat der Agent einen Modus: Er antwortet selbst, die gewählten
Modelle prüfen Arbeit und Antwort (`agent_audit.py`), `compare_models` fragt
sie. Die Tests des früheren Vergleichsmodus (Judges auf der Agent-Antwort,
Textprüfung, Coverage-Vorlauf, Antworttiefe/-start, Agent-Freiheit,
Prüf-Schalter, Schreibnotiz, Memory-Feld an `compare_models`) sind mit ihm
gegangen, ebenso `scripts/evaluate_agent_answers.py`, das den Vergleichsmodus
live maß. `tests/agent_reviewers.py` hält Prüfer, die nie starten
(`InertAnswerAudit`, `without_reviewers(loop)`, Fixture `inert_reviewers`):
der Zustand „kein Prüfer konnte antworten“ für Läufe, deren Skript nur den
Agenten spielt; Tests der Prüfung selbst skripten die Prüfer
(`test_agent_audit.Audit`).
`tests/test_agent_comparison.py` prüft `compare_models` und die Abrechnung
bezahlter Schritte mit deterministischen Providern: exakte geprüfte Versionen,
Ausfälle und Teilantworten, Abbruch, UTC-Wechsel, atomare Tokenreservierungen,
ein Prüfer reicht, mehr als `MAX_RUN_FAMILIES` werden abgelehnt.
`tests/test_agent_answer_lifecycle.py` reproduziert eine frühe Prüfung mit
bloßer Einleitung: Erst wenn der Schritt, in dem der Agent die Antwort selbst
schreibt, mit vollständigem Text endet, startet die Schlussrunde der Prüfer,
und sie prüft genau den gezeigten Text. Geprüft werden Streaming,
Event-Reihenfolge, gespeicherter Wortlaut, Hash-Bindung, leere Antworten,
Tokenlimit und Nutzer-Stopp.
`tests/test_agent_synthesis_context.py` prüft, woraus der Agent schreibt: volle
Antworten mit Quellenauszügen im eigenen Verlauf (Auszüge nur im Speicher, ein
fehlschlagender Auszug kostet nie die bezahlte Antwort), gewählte Denkstufe und
Antwortbudget samt Headroom, Denk-Auszüge nur im Fortschritt, die Wiederholung
eines ausgedachten Schritts mit leichterer Stufe und keine gespeicherten
Reasoning-Fortsetzungen. Sichtbarer Stream, gespeicherter und geprüfter Text
bleiben identisch.
`tests/test_agent_chat_integrity.py` prüft mit der echten Chat-Policy die Reihenfolge
mehrerer Tools in einem Batch, Protokollstillstand und gepufferte
Direktantworten. Weitere Regressionen
decken fehlgeschlagene Turns im Folgekontext, gültige lange/mit „Error“ beginnende
Vergleichstexte sowie tatsächliche Worker-Abläufe mit Annahme, Überarbeitung und
geprüftem Ersatztext im Antwortkontext ab.
`tests/test_agent_answer_mode.py` prüft, wie der Agent die Antwort als letzte
Nachricht seiner Tool-Schleife selbst schreibt (seit 2026-10-14, kein Schalter):
Prompt und Werkzeuge in jedem Chat, Werkzeugsatz ohne `answer`, Direktantwort
in einem Aufruf, Streaming-Sperre bis 300 Zeichen,
Rücknahme einer Einleitung vor einem Toolcall samt Notiz, Antwort nach eigener
Recherche, Antwort plus reines Memory-Speichern, 429-Wiederholung,
abgeschnittene Antwort, Wrap-up an der Turn-Grenze, Lesen, Watch und den
HTTP-Weg, außerdem die Zulassung wie ein Steuer-Schritt: Ein Free-Konto
behält nach einer ersten Nachricht seine Recherche, kurz vor dem Limit
bekommt eine Direktantwort ihr ganzes Budget.
Prüfer: `tests/test_agent_audit.py` (Prüfer, Runden, Fristen, Stop,
Halts), `tests/test_agent_audit_compare.py` (`compare_models` und was die
Prüfer davon lesen) und `tests/test_agent_gate.py` (Vorab-Prüfung); `tests/test_agent_audit_tempo.py`
(seit 2026-10-29, Spezifikation A-L1 bis A-L3, rund 40 s) spielt Werkbank-Läufe
mit drei und sechs Prüfern, gemessenen Latenzen aus Prod im Maßstab 1:40 und
einer Datenbank mit Rundreisen ohne Modell-Calls: Server-Anteil je Runde,
Marken nach dem letzten Wort, Hedge, harte Frist, Gate-Wartezeit, keine
lebenden Threads nach dem Turn, einen 200-Schritte-Lauf (neue Gespräche,
Fehlerpause, `following=False`, Speicher des Protokolls) und drei Turns
gleichzeitig. Gemessene Werte druckt `-s`; die Grenzen halten weiten Abstand
für langsamere CI-Runner.
`tests/test_agent_progress.py` prüft begrenzte
Fortschrittsmeldungen aus validierten Toolargumenten, Reihenfolge vor Toolstart,
Persistenz, unveränderte Übernahme mehrsprachiger Texte und Aufruf-/Tokenabrechnung. Provider-
Reasoning des Steuerungsmodells bleibt aus dem Chatstatus ausgeschlossen;
Worker-/Legacy-Auszüge behalten ihre Grenzen und den Vorrang von Provider-
Zusammenfassungen. `tests/js/agent-review.test.mjs` prüft Bindungen und
Quellen aus Chat-Recherche, Antwortlinks und Vergleichsmodellen, auch ohne
Vergleich. `tests/js/agent-citations.test.mjs` prüft hochgestellte Quellenzahlen,
Paper-Titel, URL-Deduplizierung, explizite/mehrdeutige Quellen-IDs, Code- und
Zahlennotation, nachgelieferte Metadaten, Streaming sowie unveränderte Originaltexte
und die Reihenfolge von Prüfmarkierungen und Zitierdarstellung.
`tests/js/sidebar-quota.test.mjs` prüft das Tageskontingent in der Zeile und auf der Seite
„Limits“, `tests/e2e/test_limits_page_frontend.py` den Weg zurück an dieselbe Stelle und das ehrliche Laden
(verzögert, ohne Antwort, abgelehnt, ohne Netz), `tests/js/limits.test.mjs` die Limits der eigenen Abos: Tempo, Alter des
Stands, doppelte Konten, und welches Limit zuerst endet.
Die Agent-Chat-Tests prüfen außerdem Lade-/Fehler-
und vollständig unverfügbare Kataloge sowie die Rückgabe ungesendeter Entwürfe
einschließlich Zitaten, ohne neuere Texte oder andere Konten/Chats zu überschreiben.
Die gebaute Browser-Suite prüft Kopieren mit der echten Chromium-Zwischenablage,
Folgefragen, Ladehinweise, Entwurfsrettung und die direkte Auswahlkorrektur bei
1280/390/320 px; alle Modellaufrufe bleiben simuliert.

`tests/js/agent-chat.test.mjs` prüft abwechselnde Fortschrittsabsätze und bestätigte Schritte, stabile DOM-Knoten,
HTML-Escaping, vollständigen Verlauf über das Hilfsereignisfenster hinaus,
einen beim Abschluss geöffnet bleibenden Verlauf sowie erneutes manuelles Öffnen. Laufzeit-
Tests decken Minutengrenzen, Token-Warten, Stop, Timer-Cleanup und gespeicherte
Endzeitstempel inklusive ungültiger/fehlender Zeitangaben ab. Ungültige
Prüferauswahl (0/7 Modelle) erhält den Entwurf und startet keine Requests;
gültige Auswahl (1–6) wird vollständig übertragen.
Geöffnete Live-Details werden bereits vor dem ersten Fortschrittsereignis geprüft;
unvollständige finale Snapshots erhalten vorhandene Meldungen. Die Review-Tests
prüfen Vergleichszweck, Teilstatus, veraltete Prüfungen und Links zu Originalantworten.
Legacy-Reasoning und die Reasoning-Ebene im Chatmodell-Picker bleiben abgedeckt.
`tests/e2e/test_agent_status_frontend.py` prüft die gebaute App mit offenem SSE-
Stream bei 1280/390/320 px: Schritt-Reihenfolge, laufende/eingefrorene Uhr,
Absatzabstände, dezente Absatzfarben und kontrastreiche Schritte im hellen/dunklen
Modus, Abschluss mit geöffnetem (bleibt offen) und geschlossenem Verlauf, Zu- und
Aufklappen per Tastatur und vollständigen Verlauf ohne inneren Scrollkasten.
Sie öffnet den Verlauf auch während des ersten „Thinking…“ und lädt einen
abgeschlossenen Turn erneut. `test_agent_comparison_frontend.py` prüft die
zusätzlichen Details und Leser-Links live, gespeichert und in archivierten Turns,
auch bei leerer `agent_activity` und vorhandenem Review. Auf Desktop und Mobil
prüft sie außerdem den echten Modellpicker: kein Prüfer sperrt Senden, Entwurf
und Netzwerk bleiben bei Enter/direktem Aufruf unverändert; ein Prüfer gibt
Senden wieder frei. Den Vergleichs-Review mit Score und Marken zeigt sie nur
noch für gespeicherte Turns des früheren Vergleichsmodus.
Der Lauf prüft zudem kurze Ein-/Ausblend- und Höhenübergänge, einmalige Animation
pro neuem Absatz/Antwortbeginn, schnelle Richtungswechsel, Abschluss bei offenem
und geschlossenem Verlauf sowie Reduced Motion und Forced Colors ohne Bewegung.
Wie die Agent-Chat-Suite nutzt sie den writerfreien Phase-4-Server, gemockte APIs
und keine bezahlten Modellaufrufe; Screenshots über `AGENT_SCREENSHOTS`.
Zusätzlich: aktualisierte Kontingente bei SSE-Fehlern/Disconnect, veraltete und
fremde Snapshots sowie Tool-Nennungen gegenüber bestätigten Aufrufen.
Agentenleiste: `agent-delegation.test.mjs` prüft gemessene Tokenzahlen (ohne
Doppelzählung), sofortige Prüfer- und gespeicherte Judge-Details ohne weitere Requests und Skeleton/
Cache für Worker. `test_agent_delegation_frontend.py` prüft diese Abläufe mit
gedrosseltem Detailabruf, sanfter Öffnung und Reduced Motion auf Desktop/Mobil.
`test_agent_progress.py` prüft außerdem den gedrosselten Unicode-Zeichenzähler,
gemeldete Token-Snapshots, unveränderte Abrechnung und fehlende zusätzliche
Journaleinträge. `agent-delegation.test.mjs` prüft monotone, turngebundene
Live-Zähler und den Wechsel zu gemessenen Tokens; `agent-chat.test.mjs` verwirft
späte Fortschrittsereignisse nach Stop. Der Browserlauf sendet die Ereignisse
durch einen offenen SSE-Stream und prüft Schimmer, Zeichenzähler, Tokenwechsel,
Abschluss sowie Reduced Motion/Forced Colors bei 1440/390/320 px.
Budget/Recovery: `test_agent_budget_config.py` prüft Adminrechte, strikte Limits,
Revisionen, Cache und Reset ohne Nutzer-Scan. `test_agent_comparison.py` prüft
Reset während laufender Calls und Migration ungenutzter Prüfreserven;
`agent-chat.test.mjs` prüft deduplizierte Recovery ohne neue Run-Einträge sowie
veraltete Budgetgenerationen. Sidebar-Tests trennen Reserven vom Prozentverbrauch
und prüfen SSE statt Vollpolling. `test_admin_agent_budget.py` prüft Speichern/
Reset im echten Admin-Frontend auf Desktop und 390/320px.
`test_agent_comparison.py` injiziert temporäre Speicherfehler vor und nach dem
Abrechnungs-Commit: kein doppelter Modellaufruf, keine offenen Belege und erhaltene
Modellantworten nach kurzem Ausfall. Bei erschöpften sofortigen Wiederholungen
bleibt die Prüfung als fehlgeschlagen erkennbar, die Abrechnung endet sauber.
`test_analysis_quality_budget.py`
prüft den noch laufenden Coverage-Future bei unbegrenztem Agent-Budget.
`test_agent_continuation.py` prüft gespeicherte Teilantworten im Fehler-SSE und
Recovery einer abgelaufenen Lease bei unveränderter Abrechnung. Der Browserlauf
`test_agent_chat_frontend.py` prüft die direkte Übernahme des Bookmarks aus dem
Fehlerereignis sowie dessen Öffnen nach echtem Reload bei 1280/390 px, auch ohne
Hauptantwort, mit reinen Vergleichsantworten und als später archivierten Fehler.
`test_bookmark_lifecycle_frontend.py` prüft verzögerte Löschungen, sofortiges
Ausblenden, deduplizierte Klicks, Metadaten-Refresh während DELETE, Wiederherstellung
bei 4xx/5xx sowie einmaliges Scrollen beim Öffnen von Agent-/Consensus-Bookmarks.
Die HTTP-Antworten sind vollständig gemockt; der Server bleibt writerfrei.
`chat-scroll.test.mjs` prüft außerdem Leseabbruch, View-/Kontowechsel und den
einmaligen Sprung nach einer gespeicherten Ansicht.
`test_agent_comparison.py` prüft die Zulassung ohne optionale Suche bei zu großer
Suchreserve und verhindert dabei doppelte Calls/Belege. `test_agent_runs.py`
prüft Quote und konkrete Reservierungsfehler in terminalen SSE-Ereignissen.
`model-answer-reader.test.mjs` prüft isolierte Vergleichskontexte,
Grundlagenwechsel, Aktualisierung und Fokus. `tests/e2e/test_agent_comparison_frontend.py`
prüft die gebaute Desktop-/Mobilansicht: zentrale Modell-Icons, rote Textlinks,
Widerspruchskarten, Markdown-Antworten, Quellen, Tastatur, kollisionsfreies
Desktop-Docking, gespeicherte/archivierte Turns und Account-Reset. Wie Phase 4
ohne Emulator ausführbar. Mit `AGENT_SCREENSHOTS=artifacts/agent-evidence-ui`
werden Screenshots geschrieben. Es werden keine echten Modelle aufgerufen.
Der Browserlauf prüft außerdem Quellenverweise in Live-/Vergleichsantworten
sowie gespeicherte Paper-URLs aus einem fehlgeschlagenen Turn auf Desktop und
Mobil: hochgestellte Zahlen, Quellenvorschau per Tastatur, Quellenliste,
unveränderter Markdown und dieselben Verweise im archivierten Verlauf.

Agent Beta: Backend-Verträge in `tests/test_agent_runs.py` und
`tests/test_agent_loop.py` (gemeinsame Websuche aller angebotenen Modelle, Schrittbudgets, Tool-Schemas, Abbruch
und Teilabrechnung) sowie `tests/test_agent_search.py` (Provider-Gesamtkosten,
Cache-Writes, geteilte Usage-Chunks, HTTP-/SSE-429 und Wartefristen). Browser-State in
`tests/js/agent-chat.test.mjs`. Der isolierte Layout-/Bookmark-Browserlauf
`tests/e2e/test_agent_chat_frontend.py` nutzt dieselben vollständig gemockten
APIs und den writerfreien Server wie die Phase-4-Suite (siehe E2E-README).
Er prüft auch die Haiku-Wahl vor der ersten Nachricht, rechtsbündige Fragen,
fehlende Statusstriche und Kostenanzeigen. Er benötigt keinen laufenden
Emulator und ruft kein reales Modell auf.

`tests/test_agent_model_catalog.py` prüft neue und entfernte Admin-DB-Einträge,
deren Reihenfolge, dynamische Preise/Reasoning, die Annahme neuer Modell-IDs und
Replay ohne erneuten Konfigurationsabruf. Auch Cache-Bündelung, Rückfall bei
Providerfehlern und ungültige Metadaten sind abgedeckt. Der Picker-Browsertest
`test_all_pro_chat_models_are_grouped_by_provider` kann über
`AGENT_CATALOG_FIXTURE=<JSON-Pfad>` einen zuvor rein lesend erzeugten
`agent_model_options()`-Snapshot der echten Admin-DB verwenden. Er prüft sämtliche
Einträge in ihrer Reihenfolge und deaktivierte, nicht auflösbare IDs auf Desktop
und Mobil. `AGENT_SCREENSHOTS=<Verzeichnis>` speichert die Ansichten.

Die Agent-Frontend-Tests prüfen
zusätzlich eingefrorene Einstellungen, die Startleiste und die Reasoning-Verknüpfung.
`tests/e2e/test_agent_comparison_frontend.py` prüft den einzeiligen Composer nach
dem Senden und bei gespeicherten Chats sowie das (+)-Menü per Touch mit Reasoning
und Compare auf Desktop und Mobil.
Die Transaktionsprüfung `tests/e2e/test_agent_transactions.py` prüft mit
`dev.ps1 check browser -TestPath tests/e2e/test_agent_transactions.py` auch
mehrere bezahlte Schritte innerhalb desselben Owner-Slots im lokalen Emulator.

Bei geplanten Läufen prüft `tests/test_agent_watch_retries.py` mit einer
simulierten Datenbank und einem Testanbieter, was beim Neustart vor und nach
der Reservierung, nach der Turn-Anlage und bei Annahme durch den Anbieter
passiert. `tests/connect/planned_races.test.mjs` startet Connect aus Kopien
seines lokalen Datenverzeichnisses. Die gezielte Firestore-Prüfung
`dev.ps1 check browser -TestPath tests/e2e/test_agent_watch_transactions.py`
hält zwei echte Emulator-Transaktionen vor dem Commit gleichzeitig offen.
In beiden Lesereihenfolgen darf genau ein Turn oder ein neuer Termin
übrig bleiben. `tests/test_agent_watch_reschedule.py` und
`tests/test_agent_watch_retries.py` kombinieren Terminänderungen mit
Startabsagen, abgelaufenen Reservierungen und verspäteten Rückmeldungen.
`tests/test_agent_watch_calendar.py` prüft auch den Wechsel zur Winterzeit.
Nach einem verpassten Termin wird der Start um 02:55 Uhr Sommerzeit abgelehnt.
Beim nächsten Versuch um 02:05 Uhr Winterzeit ändert sich der Plan. Auch bei
verspäteter Absage darf nur der neue Termin starten und das Tagesbudget belasten.
`tests/e2e/test_watch_reschedule_recovery.py` im lokalen Emulator und
`tests/connect/planned_reschedule.test.mjs` beenden dafür gezielt einen
eigenen Kindprozess.

Für Webhook-Aufträge prüft `tests/test_watch_events.py` die exakte ID über
2⁵³, getrennte Konten, eine Pause vor dem ersten Modellaufruf, Widerruf,
Filter und Versionsbindung. Die Zeitfälle decken eine volle Warteschlange
nach langer Pause, einen belegten Chat kurz vor Fristende und den Ablauf
vor der ersten Modellfreigabe ab. Weitere Tests prüfen Kontingentpause und
Anbieterablehnung nach Freigabe. Der Modell-Dummy zeichnet Werkzeuge und
Texte auf. `tests/js/watch-page.test.mjs` prüft Wartezahl und Verlauf.
`tests/e2e/test_agent_watch_transactions.py`
prüft konkurrierende Zustellungen und Reservierungen im Firestore-Emulator,
`tests/e2e/test_watch_review_fixes_frontend.py` die Einrichtung auf dem Handy.
Die Tests verwenden ausschließlich lokale Testdaten.

`tests/connect/planned_delivery.test.mjs` schickt die benachbarten Kennungen
`9007199254740995` und `9007199254740996` als Text über den signierten
Sofortstart. Der Test startet Connect aus einer Kopie während des ersten
Anbieteraufrufs nach dem Pausieren und prüft das Fortsetzen sowie dasselbe
Kennungspaar aus Aufgabe und Klick in einem zweiten Konto. Er prüft auch
überlappende Zustellungen, volle Platte und den elften Lauf.
`tests/test_telegram_webhook.py` liefert die Zahlen über den Telegram-Webhook
als JSON-Ganzzahlen. `tests/e2e/test_watch_delivery_transactions.py` prüft zwei
gleichzeitige Zustellungen im Firestore-Emulator. Alle diese Prüfungen
verwenden lokale Testdaten und benötigen keinen externen Modellanbieter.

```powershell
venv\Scripts\python.exe -m pytest tests -q
```

`tests/conftest.py` schließt `tests/e2e/` aus, solange `RUN_E2E` nicht exakt
`1` ist, und aktiviert für die reguläre Suite `UNIT_TEST_MODE=1`. Dadurch wird
Firebase Admin mit anonymen Credentials und dem nicht produktiven Demo-Projekt
`demo-consensio-unit` an einem geschlossenen Loopback-Port initialisiert; ein
vergessener Fake kann dadurch keinen externen Dienst erreichen. Alle fachlichen
Datenzugriffe verwenden weiterhin die jeweiligen In-Memory-Fakes. Unit-/
Integrationstests dürfen daher keine Browserinstallation, Firebase-Credentials
oder externen Dienste voraussetzen.

Die Laufzeitstabilitäts-Verträge sind zusätzlich gezielt prüfbar:

```powershell
venv\Scripts\python.exe -m pytest tests\test_router_event_loop_contract.py tests\test_provider_timeouts.py tests\test_streaming.py tests\test_background_task_supervision.py -q
```

Sie prüfen Threadpool-Parallelität für blockierende Router, zentrale effektive
Provider-Budgets ohne SDK-Retries, das Schließen von Streams bei Disconnect und
Supervisor-Restart/Health/Alerting. Der Retention-Paginationstest liegt in
`tests/test_share_feature.py`.

Die Phase-5-Betriebs- und Abuse-Verträge sind gebündelt prüfbar:

```powershell
venv\Scripts\python.exe -m pytest tests\test_phase5_operations.py tests\test_bookmarks.py tests\test_watch_feature.py tests\test_account_deletion_retry.py -q
```

Sie decken persistente Bookmark-/Feedback-Quoten, run-gebundene genau-einmalige
Votes, Double-Opt-in-Budgets, Favicon-Singleflight/LRU, Correlation/Metriken,
indexierte Fälligkeitsabfragen, Admin-Pagination, Account-Cleanup und die
Frontend-`result_id`-Bindung ab.

Reine Quelltextverträge tragen den Marker `source_contract`. Sie laufen in der
regulären Suite mit, gelten aber nicht als Ersatz für Browserverhalten. Eine
gezielte Bestandsaufnahme ist möglich mit:

```powershell
venv\Scripts\python.exe -m pytest -m source_contract -q
```

Kritische Verträge aus `test_agent_mode_ui.py` und
`test_frontend_resilience.py` haben korrespondierende Playwright-Flows für
Disclosure/Agent Mode, Streaming-Degradation und die App-Shell. Der Cache-
Vertrag verbietet dagegen handgeschriebene `?v=`-Marken und unversionierte
CSS/JS-Links in Templates (Identität kommt aus `asset_url()`), und jeder
verschachtelte Import muss auf eine vorhandene Datei zeigen.

### Budget für die Werkzeuge des Agenten

`tests/test_agent_tool_budget.py` hält fest, welche Werkzeuge der Agent in
einer Nachricht bekommt und wie lang jedes ist
(`tests/fixtures/agent_tool_budget.json`). Der Test wird rot, wenn ein
Werkzeug dazukommt, wegfällt, länger wird als sein Budget oder deutlich
kürzer. Zuerst kürzen oder auf das Werkzeug verzichten; ist die Änderung
gewollt, die neuen Zahlen im selben Commit übernehmen:

```powershell
venv\Scripts\python.exe scripts\agent_tool_budget.py          # Tabelle und Abweichungen
venv\Scripts\python.exe scripts\agent_tool_budget.py --write  # neue Zahlen als Budget
```

## Browser-E2E

### Lange Chats auf dem iPhone

`tests/e2e/test_iphone_history_window.py` liest einen synthetischen Chat
in beide Richtungen. Der Test prüft die Zeilenfolge, die Lesestelle beim
Chatwechsel, schnelle Sprünge, verspätete Nachrichten und die Zahl der noch
im Dokument vorhandenen Antworten. Er läuft regulär in Chromium. Für
WebKit auf dem Mac und eine zusätzliche Messung mit 120 Nachrichten gelten
folgende Aufrufe im eingerichteten Checkout.

```sh
venv/bin/python -m playwright install webkit
HISTORY_ENGINE=webkit pwsh ./dev.ps1 check browser -TestPath tests/e2e/test_iphone_history_window.py
HISTORY_LABEL=vergleich pwsh ./dev.ps1 check browser -TestPath tests/e2e/measure_iphone_history.py
```

Die Messung speichert drei Läufe in `test-results/iphone-history/vergleich.json`.
Für einen Vergleich die gleichen Messdateien, die gleiche WebKit-Version und
dieselbe Anzahl Nachrichten in beiden Arbeitskopien verwenden. Der Aufruf
`venv/bin/python tests/e2e/measure_iphone_history.py vorher.json nachher.json`
zeigt Mediane und Spannweiten. Die Probe erfasst Zeitabstände in WebKit,
Positionsänderungen und Elemente im Dokument. Der Bildtakt und das Verhalten
bei echten Fingergesten auf dem Gerät brauchen eine gesonderte Prüfung.

### Weitere Browserprüfungen

Die neuen Google-/Gmail-/Workspace-/Modusselektor-Browserdateien verwenden den
writerfreien Phase-4-Server mit API-Doubles. Ohne Emulator zum Beispiel:

```powershell
$env:RUN_E2E = "1"
$env:UNIT_TEST_MODE = "1"
venv\Scripts\python.exe -m pytest tests\e2e\test_agent_google_frontend.py tests\e2e\test_agent_workspace_frontend.py tests\e2e\test_run_mode_selector.py -q
Remove-Item Env:RUN_E2E
Remove-Item Env:UNIT_TEST_MODE
```

`test_smoke.py`, `test_agreement_verdict.py` und `test_run_cancel_and_progress.py`
benötigen dagegen über `app_page` den Emulator. Auch die nativen
Transaktions-/Repositorydateien und persistierten Browserreisen brauchen ihn.
Nicht jede E2E-Datei ist ein isolierter Frontendtest. Aktuelle Grenzen: [Laufbericht](test-coverage/findings.md).

`tests/e2e/test_browser_failure_recovery.py` nutzt den writerfreien Phase-4-Server
mit gemocktem Firebase und APIs. Es prüft lokal ausgelieferte Markdown-/Math-
Abhängigkeiten bei blockiertem jsDelivr sowie abgelehnte Login-/Vote-/Refresh-
Tokens. Der Lauf erfolgt wie Phase 4 direkt mit `RUN_E2E=1` ohne Emulator.

Die E2E-Suite ist ein separater Lauf und benötigt den Firestore-Emulator. Sie
darf nie durch beliebige Credentials oder ein Firebase-Standardprojekt ersetzt
werden. Vollständiges Setup, Writer-Inventar und Befehle:
[`tests/e2e/README.md`](../tests/e2e/README.md).

Die vollständig gemockten Phase-4-Frontend-Races sind separat ohne Java/
Firestore-Emulator ausführbar (weiterhin `RUN_E2E=1`, writerfreies E2E-Profil):

```powershell
$env:RUN_E2E = "1"
venv\Scripts\python.exe -m pytest tests\e2e\test_phase4_frontend.py -q
Remove-Item Env:RUN_E2E
```

### Eigene Abos: echte Projekte ohne Konto

`tests/e2e/test_connect_access_real.py` geht den Weg von der Wahl eines Ordners bis zu
den geänderten Dateien durch die gebaute Seite, den Server mit Emulator und das Programm.
Nachgestellt sind nur die Programme der Anbieter (`tests/connect/fake_driver.mjs`) und
der Mensch am Computer (`tests/connect/person.mjs`). Er braucht kein Konto und läuft in
der CI mit.

### consens-Chat und Abo-Chat nebeneinander

`tests/e2e/test_chat_seam_real.py` bedient beide Arten von Chats auf derselben Seite und
wechselt zwischen ihnen. Der Agent von consens läuft ganz, nur sein Anbieter ist ersetzt
(`tests/e2e/chat_seam_server.py`); auf dem Computer antwortet `tests/connect/fake_driver.mjs`.

### Ein Konto auf zwei Geräten

`tests/e2e/test_two_devices_real.py` öffnet dasselbe Konto in zwei Browsern und prüft,
dass der eine ohne Neuladen zeigt, was am anderen geschieht, und dass eine Mitteilung
genau einmal kommt. `tests/e2e/two_devices_server.py` zählt dabei die Lesezugriffe auf
Firestore; `READS …` in der Ausgabe nennt sie je Schritt (`PYTEST_ADDOPTS=-rP` zeigt sie auch bei
grünen Tests). `tests/e2e/test_two_hands_real.py` bedient denselben Chat auf beiden im
selben Moment: Es hält eine Anfrage fest, bis das andere Gerät dran war.

### Schlechtes Netz

`tests/e2e/test_weak_network.py` kappt den Weg zwischen Seite und Server und öffnet ihn
wieder: kein Netz oder 503 wie bei einem Neustart. Geprüft werden Öffnen, Senden,
Hochladen, Chatwechsel und Einstellungen; nichts geht verloren, nichts geht doppelt raus.

### Eigene Abos: Prüfer

`tests/e2e/test_connect_checks_real.py` geht den Weg eines gewählten Prüfers bis zur
verbesserten Antwort, auch das Lesen der Arbeit und den Halt. Die Worte der beiden Abos
stehen im Test (`tests/connect/scripted.mjs`), alles andere ist das echte Programm.

`tests/e2e/test_connect_memory_real.py` geht genauso den Weg einer Erinnerung: gemerkt auf dem
Rechner, Undo auf einem zweiten Gerät, danach abgeschaltet.

`tests/connect/measure_checks.mjs` misst an echten Aufgaben, was Arbeit, Prüfen in allen drei
Tiefen und Verfeinern von den eigenen Abos brauchen. **Es kostet Limit und startet nur von
Hand**, nie in einem Test, und nur mit dem Einverständnis dessen, dem die Abos gehören:

```
node tests/connect/measure_checks.mjs tests/connect/measure_checks.json <Ordner für die Zahlen>
```

Es braucht ein bei Claude Code und in consens-connect angemeldetes Konto, arbeitet in einem
eigenen vorübergehenden Ordner und schreibt nur Zahlen (`numbers.json`). Es endet von selbst,
wenn eine Aufgabe mehr als das Doppelte ihrer Schätzung braucht oder ein bekanntes Limit
unter 30 % Rest fällt. Mit nachgestellten Abos prüft es `measure_checks.test.mjs`.

### Eigene Abos: von der Änderung zum Pull Request

`tests/e2e/test_connect_git_real.py` lässt einen Chat an einem echten Repository mit eigenem
Remote arbeiten: ändern, Einwand beheben, committen, Pull Request, rote Checks. Nachgestellt sind
nur die beiden Abos (`scripted.mjs`, mit `files` und `runs` für das, was die Antwort tut) und `gh`.

### Eigene Abos: Chats schreiben sich

`tests/e2e/test_connect_letters_real.py` lässt zwei Chats desselben Ordners einander schreiben: in eine laufende
Antwort und in einen fertigen Chat, der damit weitergeht. Nachgestellt sind nur die beiden Abos (`scripted.mjs`,
`uses`; mit `prints` wartet ein Schritt auf die Datei `step` und liest danach, was hineingeschrieben wurde).

### Eigene Abos: der Cloud-Rechner an einer echten VM

`tests/e2e/test_connect_cloud_real.py` geht den Weg des [Cloud-Rechners](connect.md#der-cloud-rechner-als-helfer)
mit einer echten Sprite und dem echten Agenten von consens: Auftrag mit `@Cloud`, Karte, Übernahme bei
gerissener Leitung, Stopp, Aufräumen. Nachgestellt ist nur die KI des Abos (`scripted.mjs`, `uses`). **Er kostet
ein paar Cent und startet nur von Hand**, nur mit Max' Einverständnis:

```sh
CONNECT_CLOUD_REAL=dry pwsh ./dev.ps1 check browser -TestPath tests/e2e/test_connect_cloud_real.py
CONNECT_CLOUD_REAL=real CONNECT_CLOUD_KEYS=<.env> CONNECT_CLOUD_OUT=<Ordner> pwsh ./dev.ps1 check browser -TestPath tests/e2e/test_connect_cloud_real.py
```

`dry` prüft zuerst den Ablauf ohne VM und Modell. Datenbank ist der Emulator, Dateien liegen in einem Ordner des
Tests, und `connect_cloud_server.py` lässt nur die eine Sprite `consens-test-…` an den Anbieter. Sie wird am Ende
gelöscht und mit 404 bestätigt, auch wenn der Test scheitert oder nach 14 Minuten abbricht. Die Kosten der Modelle
begrenzt das Tageskontingent eines kostenlosen Kontos. `CONNECT_CLOUD_TOKEN=<Datei>` nimmt den Schlüssel des
Anbieters aus einer eigenen Datei. Messwerte stehen in `result.json`.

### Eigene Abos: der ganze Weg mit echtem Claude Code

`tests/e2e/test_connect_real.py` geht den Weg eines eigenen Abos einmal ganz: die
gebaute Seite auf Desktop und Handy, der Server mit Emulator, das ausgelieferte
Programm mit eigenem Datenordner und das Claude Code dieses Rechners mit seiner
Anmeldung. Er verbraucht etwas vom Kontingent, läuft deshalb nur mit
Kennzeichen und in der CI nie:

```sh
CONNECT_REAL=dry pwsh ./dev.ps1 check browser -TestPath tests/e2e/test_connect_real.py
CONNECT_REAL=claude CONNECT_REAL_OUT=<Ordner> pwsh ./dev.ps1 check browser -TestPath tests/e2e/test_connect_real.py
```

`dry` nimmt einen Ersatz ohne Verbrauch, zuerst damit prüfen. `CONNECT_REAL_PROGRAM=<Datei>`
nimmt ein fertiges Programm, etwa das signierte in `static/connect`; ohne die Angabe wird es aus `connect/` frisch gebaut. `claude` stellt mit
Haiku höchstens `CONNECT_REAL_MOST` Fragen (Vorgabe 12, ein Lauf braucht 7) und
bricht vor der ersten ab, wenn schon mehr als 80 % eines Limits verbraucht sind.
In `CONNECT_REAL_OUT` liegen danach `result.json` mit den Messwerten, Protokolle
und Bilder. Die Bilder zeigen den Namen des Rechners: nicht committen. Alles läuft
auf einem Rechner, der Weg durchs Internet zum Server fehlt in den Zeiten.

**Echtes Claude Code in einem echten Ordner.** `tests/e2e/test_connect_claude_real.py` nimmt für alles
andere die Nachstellungen der übrigen Tests (Rechner aus `tests/connect/computer.mjs`, ChatGPT, consens-Modelle,
`gh`) und nur für Claude das Abo dieses Rechners. Es gelten dieselben Grenzen (`CONNECT_REAL_MOST` je Test,
Abbruch über 80 % eines Limits). In `CONNECT_REAL_OUT` liegen je Test Bilder, Protokolle und die gespeicherten Antworten:

```sh
CONNECT_REAL=claude CONNECT_REAL_OUT=<Ordner> pwsh ./dev.ps1 check browser -TestPath tests/e2e/test_connect_claude_real.py
```

`tests/e2e/test_connect_claude_real_tasks.py` prüft auf dieselbe Weise geplante Aufgaben, den Umzug eines
Chats, Gedächtnis, Projekt-Anweisungen, Anhänge, Teilen und die Sprache der Antwort. `found.jsonl` enthält je
Test Fragen, Antworten, Karten und den Verbrauch des Abos am Ende. Die Tests sind unabhängig voneinander; einzeln
gewählt (`PYTEST_ADDOPTS="-k <Name>"`) laufen sie auf mehreren Plätzen nebeneinander. Was ein echtes Modell
antwortet, schwankt: Vor einer Änderung die Antwort und die Bilder ansehen.

`tests/e2e/test_connect_claude_real_pauses.py` läuft genauso und unterbricht die Antworten: Absturz des Programms
(auch zwischen zwei Commits), schlafender Rechner (`SIGSTOP` für alle Prozesse), aufgebrauchtes Limit, Nachrichten
dazwischen, Stopp, zwei Geräte, sehr lange Ausgabe. Das Limit ist nachgestellt: Liegt im Zwischenordner `limit.json`
(`{"after": 2, "free_in": 25}`), hält `tests/connect/timed_claude.mjs` das echte Claude Code nach dem zweiten Schritt an
und sagt dem Programm einmal, was es bei leerem Abo sagt. Einzelne Fälle wählt `PYTEST_ADDOPTS="-k 'crash'"`; über
mehrere Bahnen verteilt dauert jeder ein bis zwei Minuten. Die Mitschriften im Ausgabeordner nennen das Konto:
nicht committen.

`tests/e2e/test_connect_claude_real_code.py` geht auf demselben Weg durch den Alltag eines Entwicklers: Pull Request
mit Checks, die auf dem gepushten Commit wirklich laufen, Konflikt, Prüfer, mehrere Modelle, Helfer, ein laufendes
Projekt, Plan und Rückfragen, Skills und „/“-Befehle, ein Projekt mit Tausenden Dateien. `gh` ist dort ein Skript über einem lokalen Repository.
Einzelne Fälle wählt `PYTEST_ADDOPTS="-k '<Name>' -s"`.

## CI

[`tests.yml`](../.github/workflows/tests.yml) unterscheidet schnelle automatische
Prüfungen und bewusst angeforderte vollständige Regressionen:

| Anlass | Prüfungen |
|---|---|
| Push auf `main`, PR geöffnet/aktualisiert/wieder geöffnet | Python und JavaScript/Build, `dependency-audit`; keine Browser-/Emulator- oder Windows-Suite |
| Geplant um 19:17 UTC auf `main` | `browser-and-rules` (in sechs parallelen Jobs), `windows-entry-points` und `dependency-audit` |
| „Run workflow“ → `quick` (Standard) | Python und JavaScript/Build, `dependency-audit` |
| „Run workflow“ → einzelne Suite | Nur `backend`, `frontend`, `browser-and-rules`, `windows-entry-points`, `claude-window`, `dependency-audit` oder `ios` |
| „Run workflow“ → `browser-files` | Nur die Browser-Dateien aus dem Feld `files`, in einem Job ([Einzelne Browser-Dateien auf GitHub](#einzelne-browser-dateien-auf-github)) |
| „Run workflow“ → `full` | Alle vier Testgruppen, `ios` und `dependency-audit` |

[`desktop.yml`](../.github/workflows/desktop.yml) („Computer app“, über 20 min) läuft
geplant um 18:47 UTC auf `main` und auf Abruf (`gh workflow run desktop.yml --ref <branch>`), nie bei
Push oder PR. Die Tests aus `tests/connect/` laufen auf Linux trotzdem bei jedem Push (`tests.yml`).

Für das gemeinsame Mac-Paket allein dient `gh workflow run desktop.yml --ref <branch> -f mac_packages=true`.
Der erste Mac baut die App, prüft die Rechte beider Prozessoren und startet sie aus dem
fertigen Test-DMG. Der zweite Mac mit dem anderen Prozessor lädt dasselbe DMG. Mit zusätzlichem `-f mac=macos-15-intel` baut Intel zuerst. Beide prüfen den Umzug nach Programme,
Update und Rückfall, einen beschäftigten Dienst, einen älteren Download und eine unvollständige Sicherung. Finder wird hell und dunkel aufgenommen. Die Texterkennung von macOS prüft in der Aufnahme, dass Finder den Doppelklick und das Ziel in beiden Sprachen anzeigt. Die Finder-Aufnahmen liegen in `mac-pictures` und `mac-other-pictures`.
`desktop/tests/mac-package.test.mjs` prüft das Bauprotokoll, die Dateiliste, Apple-Antworten
mit Attrappen, die Sperre und die Fortsetzung einer lokalen Freigabe. Der zweite
Mac verpackt mit Testsignaturen erneut und nimmt diesen Vorgang wieder auf.
Die Rust-Tests beenden einen eigenen Prozess per SIGKILL in jedem Abschnitt des
Wechsels. Auf beiden Macs startet `desktop/tests/mac-recovery.mjs` danach die
App aus Programme ohne Download, auch nach erneutem Abbruch, bei fehlendem
Schreibzugriff und auf einem gefüllten Testlaufwerk. `mac-handover.mjs`
betreibt auf dem Wegwerfrechner die archivierte 1.17.19 mit Testschlüssel,
lokalem Server und Testanbieter. Eine Antwort und ein Vorschauprojekt
laufen bis zum Ende. Die Probe prüft den automatischen Wechsel, die Rückkehr
des Dienstes und die Übernahme von Verbindung und Autostart im persönlichen
Programme-Ordner. Das Fortschrittsfenster hält die Probe an, indem sie das Programm stoppt, auf das
der Installer gerade wartet (`step` in `mac-alert.mjs`), nimmt es hell und dunkel auf, verlangt eine
Bewegung zwischen zwei Aufnahmen und liest mit, was VoiceOver darin findet. Apple-Chip und Intel
zeigen je die andere Sprache. `follow` misst die Zeit ohne jedes Fenster: höchstens 500 ms.
Die Fensterprobe klickt auf die fotografierten Knöpfe. Die Bildprüfung sucht auf
jedem Installationsfenster nach der dunklen Kachel und der weißen Marke von consens.
`mac-download.mjs` öffnet ein DMG mit der Markierung eines Browser-Downloads: erster Start,
zweiter Start und Update. Der Download muss dabei aus dem Schattenordner von macOS laufen, die
installierte App aus Programme. Danach folgen dieselbe Version bei der Arbeit und ein neueres Connect.
Der Job `mac-next` wiederholt das auf macOS 26. `browsers.mjs` schickt dort Safari, Chrome und Firefox mit
unserem Seitenskript von einer https-Seite zum lokalen Empfänger und zurück. Eine Testseite auf
`http://127.0.0.1` darf mehr als consens.io und beweist das nicht.
Nur der lokale Befehl in `docs/connect.md` („Verteilung“) braucht persönliche
Zugangsdaten. Sein GitHub-Lauf prüft `--check --release` und bleibt ein Testbau.

Für den sichtbaren Start von Claude Code prüft `gh workflow run tests.yml --ref <branch> -f suite=claude-window`
gezielt die Konsolen auf Windows Server 2025 x64 und Windows 11 ARM64. Der Platzhalter in
`tests/connect/claude_console.mjs` läuft im echten Terminal, auch bei einem Start aus einem Prozess
ohne Terminal. Er prüft die Argumente, alle drei Terminalanschlüsse, das Benutzerprofil und das
Aufräumen. Auf einem Mac öffnet `node tests/connect/claude_console.mjs` dafür zweimal kurz Terminal.
Mit `manual` als Argument prüft eine Eingabetaste im Testfenster den manuellen Weg, `error` zeigt
einen Speicherfehler und `cancel` bricht einen laufenden Versuch ab. Es wird kein Abo benötigt.
Für eine isolierte Prüfung der Mac-Startdatei in einem vorhandenen Testterminal dient
`node tests/connect/claude_console.mjs success pty` (auch mit `manual`, `error` oder `cancel`).
Die Windows-Jobs prüfen auch die Rechte von Ordner und Startdaten. Die Sichtbarkeit auf
dem Desktop und die Prüfung des Sperrbildschirms bleiben eigene manuelle Schritte.

Für die Ersteinrichtung unter Windows läuft in diesem Workflow jede Nacht der Job
`windows-plans` auf Windows Server 2025 x64 und Windows 11 ARM64. Einzeln starten
mit `gh workflow run desktop.yml --ref <branch> -f windows_plans=true`. Der reguläre
manuelle Paketbau und der reine Mac-Lauf starten ihn nicht.
`./dev.ps1 check windows-plans` ist ausschließlich für kurzlebige Windows-Runner von
GitHub vorgesehen. Der Runner legt ein lokales Standardkonto an, lädt dessen Profil
und entfernt das Konto am Ende. Die VM samt Benutzerprofil wird danach verworfen.
`desktop/tests/windows-plans.mjs` prüft Identität und Gruppen, die Installation und
Erkennung von Claude Code, Codex und Antigravity CLI über Connect sowie den Beginn
der Anmeldung. Claude Code startet die Anmeldung mit `auth login --claudeai`, Gemini
mit `agy login`. Beide Prozesse enden bei der Anmeldeadresse. Bei ChatGPT prüft der
Test die Übergabe an den Browser und bricht vor dem Öffnen ab. Keine Anmeldedaten,
kein Modellaufruf. Die persönliche Bestätigung und das Zusammenspiel mit einem
echten Browser prüft man weiterhin von Hand.

**Warum abends geplant und „nachts“ genannt.** GitHub startete die geplanten Läufe um über sechs
Stunden verspätet. So sind sie meist fertig, wenn der CI-Wächter (`consens-ci-watch`) um 03:50 Uhr
liest und Rotes repariert. Vor einem Merge oder Deploy wartet niemand auf sie.

Die iPhone-App prüft der Job `ios` auf einem macOS-Runner (`xcode-27`, Xcode
27.2) bei Push und PR nur, wenn der Job `ios-scope` sie mit
`scripts/check_changed.py` wählt (etwas unter `ios/`, `native-bridge.js`,
`dev.ps1` oder `scripts/check_ios.py` geändert); ohne Vergleichsstand läuft
er immer, nachts nie. Fehler stehen als Annotation am Lauf. Details in
[ios-app.md](ios-app.md#prüfen).

**Aufteilung.** Jede Suite läuft in mehreren Jobs nebeneinander, damit ein Push
in rund 3 min und ein `full`-Lauf in rund 12 min fertig ist:

| Suite | Jobs | Aufteilung |
|---|---|---|
| `backend` | 2, je alle Kerne (`-n auto --dist loadfile`), dazu `backend-tempo` | `TEST_SHARD` |
| `frontend` | 2 | `vitest --shard`; `build:check` im ersten |
| `connect` | 2 | `node --test-shard` |
| `browser-and-rules` | 6, je zwei Prozesse | `TEST_SHARD`; Clientregeln im ersten |
| `ios` | `app` und `ui` | `check_ios.py --part` |

`TEST_SHARD=<Teil>/<Anzahl>` liest `tests/conftest.py` und behält nur die
Testdateien dieses Teils (`tests/shards.py`). Eine Datei bleibt ganz in einem
Teil, die längsten gehen zuerst an den Teil mit der wenigsten Zeit. Die Dauer
der langen Dateien steht in `tests/fixtures/file_seconds.json`, jede andere wird
aus der Zahl ihrer Tests geschätzt; eine neue Datei braucht also keinen Eintrag.
Laufen die Teile weit auseinander, misst dieser Aufruf aus den JUnit-Berichten
eines CI-Laufs neu:

```powershell
venv\Scripts\python.exe tests/shards.py <Bericht.xml> [<weitere>]
```

Wird eine Suite zu langsam, bekommt ihre Matrix einen weiteren Eintrag; die
Anzahl liest der Job selbst.

Tests mit dem Marker `tempo` messen Zeit (wie lange
der Server zu den Modellzeiten addiert) und schlugen neben drei ausgelasteten
Workern fehl. Sie laufen deshalb gleichzeitig im eigenen Job `backend-tempo`
(`-m tempo`), der `backend`-Job lässt sie aus (`-m "not tempo"`). Neue Tests, die
Zeiten oder Zeitverhältnisse prüfen, bekommen den Marker. Tests dürfen sich über
Dateigrenzen hinweg keine Dateien, festen Ports oder Prozesszustände teilen.
Ein Test, der eine Quelldatei unter `static/` ändert, ändert deshalb nie den
Checkout, sondern die Kopie aus der Fixture `own_asset_tree`
(`tests/asset_tree.py`): sonst liest ein anderer Worker die Datei halb
geschrieben, und `test_dist_is_not_stale` meldet einen veralteten Build.

Alle Jobs nehmen die Python-Version aus `.python-version`. `dependency-audit`
prüft mit `pip-audit --strict` die voll gepinnte `requirements.txt` und die
aufgelösten Test-/Browser-Abhängigkeiten aus `requirements-e2e.txt`. Er ist ein
eigener Job, damit eine neu veröffentlichte Schwachstelle ihn rot färbt, ohne zu
verdecken, ob die Tests grün sind. Der nächtliche Lauf hat eine eigene
Concurrency-Gruppe; ein Push auf `main` bricht ihn nicht ab. GitHub startet
geplante Läufe oft verspätet.

Fehlgeschlagene Tests aller Linux-Suiten stehen als Annotationen am Lauf
(`scripts/ci_annotate_failures.py`): Jobs-Logs brauchen einen GitHub-Login,
Annotationen nicht, also ist ein roter Lauf aus der Fehler-Mail heraus lesbar.
Die zweite Zeile nennt die Stelle im Test (`at tests/…:<Zeile>`), auch wenn
die Meldung selbst in Bibliotheks-Frames endet (abgelaufenes Playwright-Warten).
Läuft die Browser-Suite ins Zeitlimit des Jobs, bricht GitHub sie ab, bevor
pytest den JUnit-Bericht schreibt. Dafür protokolliert `tests/e2e/conftest.py`
mit `E2E_PROGRESS_LOG` jeden Test schon während des Laufs; die Annotation nennt
dann den Test, der noch lief, und die langsamsten davor. `ci_status.py` zählt
einen Job über dem Zeitlimit als rot, obwohl GitHub ihn „cancelled“ nennt; von
einem neueren Lauf oder von Hand abgebrochene Läufe bleiben außen vor.
Bekommt ein Job keinen Rechner (vor allem die Macs der iPhone-Tests), steht der
Lauf als `gap` da: Es ist nichts kaputt, aber auch nichts geprüft; neu anstoßen.
Rote Läufe gehen als Mail an den, der gepusht hat. Darum prüft jede Session ihren Push selbst (AGENTS.md):

```powershell
venv\Scripts\python.exe scripts\ci_status.py --wait   # Lauf des eigenen HEAD abwarten
venv\Scripts\python.exe scripts\ci_status.py          # alle Läufe auf main der letzten 26 h
```

Das Skript liest die öffentliche GitHub-API (anonym 60 Anfragen pro Stunde und
IP) und nennt je rotem Job die fehlgeschlagenen Tests. Am anonymen Limit
wiederholt es die betroffene Anfrage und liest die weiteren Seiten, Jobs und
Annotationen über `gh api` mit der vorhandenen Anmeldung bei github.com.
Es startet keine Anmeldung. Bleibt die Abfrage unvollständig, zeigt es die
bereits bekannten Ergebnisse, bei `--wait` auch den letzten abgefragten Stand,
und die Wartefrist, falls GitHub sie mitgeteilt hat. Exitcode 1 bedeutet
mindestens einen bestätigten Fehler, auch bei unvollständigem Bericht.
Exitcode 2 steht für einen unklaren Stand ohne bestätigten Fehler (etwa kein
Lauf, fehlende API-Antworten oder ein Job ohne Rechner). Nur ein vollständig
grüner Bericht liefert 0.

Die geplante Aufgabe `consens-ci-watch` (CI-Wächter, lokal, 03:50 Uhr oder beim
nächsten Start der Desktop-App) liest die letzten 30 Stunden und repariert, was
rot ist, vor allem die nächtliche Browser-Suite. Ohne `--wait` nennt das Skript auch
die Läufe von „Computer app“ auf `main`.

Die Linux-Jobs laufen fest auf `ubuntu-24.04`, nicht auf `ubuntu-latest`: der
Browser-Job installiert Chromiums Systempakete je Ubuntu-Release. Den Pin nur
bewusst und mit einem `full`-Lauf verschieben.

Auch weitere Pushes auf einen bereits reviewbereiten PR starten nur die schnellen
Prüfungen. Vor der Integration nach relevanten Folgeänderungen den vollständigen
Lauf gezielt erneut anfordern. Automatische Läufe ignorieren Änderungen, die
ausschließlich unter `docs/` oder in Markdown-Dateien im Repository-Stamm liegen;
manuelle Läufe bleiben davon unabhängig. Gleichartige überholte Läufe werden
abgebrochen; schnelle Push-Prüfungen brechen einen angeforderten vollständigen
oder einzelnen Lauf nicht ab.

Die manuelle Auswahl findet sich unter GitHub Actions → „Regression tests“ →
„Run workflow“, sobald der Workflow auf dem Default-Branch vorhanden ist.
Solange er nur im Entwurfs-PR liegt, löst dessen Wechsel zu „Ready for review“
den vollständigen Lauf aus; lokal bleiben alle `dev.ps1 check`-Befehle verfügbar.
Die Workflow-Auswahl ändert keine persönlichen GitHub-Mail-Einstellungen und
unterdrückt keine Fehler: angeforderte Tests bleiben bei Fehlern rot.

Leere Discovery und Fehler schlagen fehl; Ergebnisse/Emulatorlogs werden auch bei Fehlern archiviert.
Ein vorhandener Workflow allein ist kein bestandener Lauf; die Laufbelege und
Paketabnahme stehen im Implementierungsbericht.

Für Firebase CLI 13.35.1 **Node 24** verwenden: ihre heutigen transitiven
Abhängigkeiten können mit älterem Node 18 nicht mehr geladen werden. Java 21
bleibt Voraussetzung. Nach `npm ci` enthält das Repo auch die gepinnten
Firebase-Client-/Rules-Testbibliotheken. Bei bereits laufendem Demo-Emulator:

```powershell
$env:FIRESTORE_EMULATOR_HOST = "127.0.0.1:8085"
npm run test:rules
Remove-Item Env:FIRESTORE_EMULATOR_HOST
```

Der Rules-Harness erlaubt ausschließlich Loopback und `demo-consensio-e2e`,
seedet und entfernt nur seine eigenen Dokumente und prüft auch eine temporäre
Regelmutation. [SDK-Verfahren](https://firebase.google.com/docs/rules/unit-tests).
Lokale Socket-/TLS-Tests (`test_local_transport.py`) benötigen Loopback-Sockets,
aber keine externen Provider. Wartungsskript-/CLI-Tests sperren Netzwerkzugriffe
in ihren Subprozessen und verwenden ausschließlich synthetische Daten.

Tests dürfen nicht still von der lokalen `.env` abhängen, und `tests/conftest.py`
erzwingt das: Unter `UNIT_TEST_MODE=1` lesen `main.py` und `app/core/config.py`
keine `.env` (auch nicht in Subprozessen, die ein Test startet), `load_dotenv`
ist für den Testprozess stillgelegt (Skripte, die es beim Import aufrufen), und
jeder in `.env.example` dokumentierte Schlüssel startet ungesetzt, auch wenn
Shell oder CI ihn exportieren. Ohne diese Sperre fand `load_dotenv()` die `.env`
des Haupt-Checkouts sogar aus `.claude/worktrees/…` heraus. Nötige Werte, etwa
`OPENROUTER_API_KEY` für den serverbezahlten Pfad, setzt der Test selbst
(`monkeypatch.setenv`). Neue Konfigurationsschlüssel gehören deshalb in
`.env.example`.

Für manuelle Frontend-QA bleibt [`smoke-checklist.md`](smoke-checklist.md)
verbindlich.

## Visueller Rundgang

Mit `VISUAL_TOUR_DIR` speichert der Browserlauf PNG-Bilder und gleichnamige
JSON-Messungen in fünf Ansichten. `VISUAL_TOUR_AREA` beschränkt ihn auf
einzelne Bereiche aus `AREAS` in `tests/e2e/test_visual_tour.py`. Ohne die
Variable für das Verzeichnis überspringt die Suite den Rundgang.

```powershell
$env:VISUAL_TOUR_DIR = Join-Path $PWD 'test-results/visual'
$env:VISUAL_TOUR_AREA = 'app-start,app-agent,app-compare,app-chrome,watches,landing,public,share-legal,deutsch'
./dev.ps1 check browser -TestPath tests/e2e/test_visual_tour.py
```

`targets` zählt aktive Bedienelemente mit mindestens einer vollständig im
Fenster liegenden Fläche. `IntersectionObserver` schließt vollständig aus
einem Scrollbereich gerollte Einträge aus. Für jeden Textumbruch prüft der Rundgang bis zu
neun Punkte per `elementFromPoint`. Unter `blocked` stehen Ziele ohne Treffer
und das darüberliegende Element. Ein offenes Menü kann absichtlich etwas
verdecken. Solche Treffer immer am Bild und durch einen Klick prüfen.
Diese Messung löst selbst keine Aktionen aus.

## Lange Agent-Läufe

`tests/agent_marathon.py` spielt einen Lauf im Arbeitsplatz mit Zufall aus
einer Startzahl: viele Schritte, große Ausgaben, falsche Aufrufe, abreißende
Streams, Nachrichten des Nutzers, Zusammenfassungen. `test_agent_marathon.py`
prüft zwei kurze davon, auch mit einem Server, der mittendrin stirbt. Mehr
und länger, mit den gemessenen Werten:

```bash
AGENT_MARATHON=10-20 AGENT_MARATHON_STEPS=190 venv/bin/python -m pytest -q -s tests/test_agent_marathon.py
```
