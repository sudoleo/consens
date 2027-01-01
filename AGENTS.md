# Agent-Hinweise

## Zusammenarbeit

- Der Nutzer wünscht eine stärkere eigene, begründete Meinung: klare Empfehlungen
  aussprechen, Annahmen kritisch prüfen und bei guten Gründen widersprechen.
  Nicht bloß zustimmen oder die Position bei jedem Einwand wechseln; sie anhand
  von Evidenz und den Zielen des Nutzers überprüfen und Änderungen begründen.
- Einrichtung und Fehlermeldungen aus Sicht eines Erstnutzers prüfen. Wer
  consens zum ersten Mal öffnet, soll ohne Vorwissen erkennen, was fehlt,
  wo der nächste Schritt stattfindet und wie es danach in consens weitergeht.
  Technische Ausweichwege wie Terminalbefehle gehören in die Hilfe, wenn
  sich der Schritt direkt in der Oberfläche anbieten lässt.
- Änderungen als gesamten Nutzerweg prüfen. Bei einem neuen Anbieter auch
  Einrichtung, Modellauswahl, Chat, Limits, Nutzungsübersicht und Handbuch
  abgleichen. Fehlende Messwerte kenntlich machen und aus Summen heraushalten.
- **Stolpersteine sofort aufschreiben:** Hält dich consens selbst auf (ein
  Werkzeug schlägt fehl, eine Meldung führt in die Irre, etwas kommt beim Nutzer
  nicht an, eine Regel oder ein Testlauf steht im Weg), lege gleich eine kurze
  Datei in `docs/stolpersteine/` an und committe sie mit deiner Arbeit. Form und
  Grenzen stehen in [`docs/stolpersteine/README.md`](docs/stolpersteine/README.md).
  Das Repo ist öffentlich: keine privaten Inhalte, mögliche Sicherheitslücken nur
  in der Antwort an den Nutzer. Nicht nebenbei beheben; umgesetzt wird erst, was
  der Nutzer nach der Prüfung freigibt. Wer nur liest oder nichts committet,
  nennt den Fund am Ende seiner Antwort.

## Features eigenständig liefern und integrieren

- Einzelne Feature-/Umsetzungsaufträge ohne parallele Arbeit standardmäßig
  direkt auf `main` im bestehenden Checkout erledigen, einschließlich passender
  Tests/Builds und Dokumentation. Dafür nicht eigens Branch, Worktree oder PR
  anlegen. Einen bestehenden abweichenden Arbeitskontext nicht blind auf `main`
  umstellen; laufende Arbeit und uncommittete Änderungen zuerst berücksichtigen.
- Wenn der Nutzer ausdrücklich einen PR verlangt oder mehrere Aufgaben am
  Projekt parallel bearbeitet werden, pro Aufgabe einen eigenen Branch und
  Worktree verwenden. Dieser Ablauf umfasst Commit, Push, PR und Merge in den
  vorgesehenen Zielbranch und ist vom Nutzer autorisiert. Nicht erneut nach
  routinemäßiger Freigabe oder manueller Orchestrierung fragen. Explizite
  Einschränkungen im jeweiligen Auftrag (z. B. „nur Entwurf“, „nicht mergen“)
  gehen vor.
- **Geplante Aufgaben arbeiten pro Lauf in einem eigenen Worktree:** Läufe aus
  `~/.claude/scheduled-tasks` starten mehrmals am Tag und oft
  gleichzeitig, auch dieselbe Aufgabe doppelt. Ein Lauf, der am Repo etwas
  ändert, legt zu Beginn im Hauptordner mit `venv/Scripts/python.exe
  scripts/task_worktree.py new <aufgabe>` einen frischen Worktree von
  `origin/main` an (letzte Ausgabezeile = Pfad, mit `node_modules` und
  venv-Junction). Er arbeitet, testet und committet nur dort, pusht mit
  `git push origin HEAD:main` und gibt ihn am Ende im Hauptordner mit
  `... task_worktree.py remove <pfad>` zurück. Das Skript verweigert das
  Entfernen bei Ungesichertem; bewusst Verworfenes braucht `--discard`. Den
  Hauptordner und fremde Worktrees nicht anfassen, nie einen Worktree mit
  festem Namen wiederverwenden. Rein lesende Aufgaben brauchen keinen.
- Vor Änderungen den Arbeitskontext und relevante laufende Tasks prüfen, um
  parallele Arbeit zu erkennen. Im PR-/Parallelbetrieb auch offene PRs prüfen
  und Abhängigkeiten, Überschneidungen sowie die Merge-Reihenfolge eigenständig
  abstimmen. Verfügbare Task-Werkzeuge zum Lesen und Koordinieren dieser Arbeit
  verwenden. Keine fremden uncommitteten Änderungen überschreiben oder mitcommitten.
- Im PR-/Parallelbetrieb die eigene Änderung bis zur Integration begleiten:
  aktuellen Zielbranch
  einbeziehen, Konflikte unter Erhalt der beteiligten Features lösen, das
  kombinierte Ergebnis prüfen und erforderliche CI-/Branch-Regeln einhalten.
  Bei zwischenzeitlichen Zielbranch-Änderungen betroffene Prüfungen wiederholen.
  Keine Schutzregeln umgehen und keine unbeteiligten PRs pauschal mergen.
  Vor dem Merge genügen die kurze CI (läuft bei jedem Push, rund 3 min) und
  lokal `.\dev.ps1 check changed` samt den Browser-Dateien, die es nennt. Die
  langen Läufe (Browser, Windows, Mac) gehören der Nacht: Weder vor dem Merge
  noch vor einem Deploy starten oder auf sie warten, außer der Nutzer verlangt es.
- **Deploys nur auf Ansage:** Nach Commit, Push oder Merge nicht von selbst
  nach Prod (Render) deployen. Nur deployen, wenn der Nutzer es in der
  laufenden Session ausdrücklich verlangt; eine Freigabe aus einer früheren
  Session oder Aufgabe gilt nicht. Im Abschluss stattdessen sagen, dass die
  Änderung auf `main` liegt, aber noch nicht live ist. Für die iPhone-App
  gilt dasselbe: TestFlight oder App Store nur auf ausdrückliche Ansage in
  der laufenden Session.
- **Connect-Programm nur zum Veröffentlichen bauen:** Eine Änderung an
  `connect/` braucht weder neue Version noch `npm run build:connect`. Beides
  geschieht einmal vor dem Deploy (`docs/connect.md`, „Eine Fassung
  veröffentlichen“); davor prüft `node scripts/build_connect.mjs --check --release`.
- **CI nach jedem Push prüfen, ohne darauf zu warten:** Ein rotes `main` bremst
  alle folgenden Sessions, und die verursachende Session kennt den Fehler am
  besten. Nach jedem Push auf `main` deshalb
  `venv/Scripts/python.exe scripts/ci_status.py --wait` im Hintergrund starten
  und den Auftrag trotzdem sofort abschließen; der Nutzer wartet nicht auf die
  CI. In einem consens-Chat gibt es keinen Hintergrund, ein wartender Befehl
  hält dort die Antwort auf: `scripts/ci_status.py` als letzten Schritt einmal
  ohne `--wait` aufrufen und im Abschluss sagen, falls die CI noch läuft.
  Meldet sich der Hintergrundlauf grün (Exit 0), nichts dazu sagen. Meldet
  er rot (Exit 1), reparieren: veraltete Tests an gewolltes Verhalten anpassen,
  echte Fehler im Code beheben, wackelige (zeitabhängige) Tests
  deterministisch machen statt sie erneut anzustoßen. Bei UI-Änderungen die
  Browser-Tests mitziehen, die geänderte Texte, IDs oder Selektoren verwenden
  (`.\dev.ps1 check changed` nennt sie), denn die Browser-Suite läuft
  nur nachts. Was dort rot wird, repariert der tägliche CI-Wächter (geplante
  Aufgabe `consens-ci-watch`).
- Nur bei fehlenden Zugängen, einem nicht eigenständig lösbaren Blocker oder
  einer wesentlichen ungeklärten Produktentscheidung den Nutzer einbeziehen.
  Abschluss mit tatsächlicher Validierung und gegebenenfalls PR-/Merge-Status berichten;
  unvollständige Integration ausdrücklich benennen.
- Nach jedem Merge auf `main` den lokalen Checkout des Nutzers aktualisieren:
  steht eine Shell auf seinem Rechner zur Verfügung, dort `.\dev.ps1 update`
  selbst ausführen und das Ergebnis berichten; sonst den Befehl als einzigen
  nötigen Schritt nennen (installiert geänderte Abhängigkeiten, ein laufender
  `uvicorn --reload` lädt neu).

## Codebase

**Gezielt nachschlagen:** [`docs/codebase-map.md`](docs/codebase-map.md) ist die
Architektur-Referenz für Stack, Routing, Module, Kern-Flows, Daten und kritische
`window.*`/DOM-Verträge. Bei unbekannten Abläufen und übergreifenden Änderungen
die relevanten Abschnitte über Überschriften oder Suche finden und lesen;
weitere Abschnitte bei erkennbaren Abhängigkeiten nachladen. Für klar begrenzte
Text-, Stil- oder Dokumentationskorrekturen genügt der betroffene Kontext.

**Pflicht:** Wenn du **Architektur, Module, API-Endpoints oder Kern-Flows**
änderst, dokumentiere das im selben Commit/PR in `docs/codebase-map.md` mit
(siehe Abschnitt „Bei Änderungen aktualisieren" dort). Die Karte muss zum Code
passen — bei Abweichung gilt der Code, und die Karte wird korrigiert.

**Kommentare:** Der Code ist die Doku. Kommentare und Docstrings nur fürs
*Warum* (Vertrag, Randfall, Browser- oder Anbieter-Eigenheit, Sicherheitsgrund),
nicht fürs *Was* und nie als Verlauf („früher“, „neu seit …“, Daten,
Ticket-Bezüge; das steht in git). Wer Code ändert, prüft die Kommentare
daneben und in den Tests mit und passt sie im selben Commit an oder löscht sie.
Ein falscher Kommentar ist schlimmer als keiner.

**Schnell-Hinweise:**
- Frontend-Module reden über `window.*` / `window.App` (keine ES-Imports). Die
  Script-Ladereihenfolge ist ein Vertrag — für `/app` steht sie in
  `static/js/bundles.json`, nicht mehr in `templates/index.html`.
- **Deutsch:** Jeder sichtbare englische Text hat eine deutsche Fassung in
  `app/i18n/de/*.json` ([`docs/i18n.md`](docs/i18n.md)). Wer Text ändert oder
  hinzufügt, trägt sie im selben Commit ein; `venv/Scripts/python.exe
  scripts/i18n.py missing` listet die Lücken, `tests/test_i18n.py` bricht sonst
  ab. Skripte nie gegen sichtbaren Text vergleichen (`window.App.t(text)`),
  Einzahl/Mehrzahl als ganze Sätze.
- **Handbuch:** Was die App kann, lesen alle Agenten in `app/handbook/*.md`. Wer
  eine sichtbare Funktion hinzufügt, ändert oder entfernt, zieht den Abschnitt im
  selben Commit mit; `venv/Scripts/python.exe scripts/handbook.py place` gibt neuen
  Texten ihren Platz, `tests/test_handbook*.py` nennen, was fehlt (Regeln in
  [`docs/handbook.md`](docs/handbook.md)).
- Nach Änderungen unter `static/` für `/app`: `npm run build` (Marke kommt aus
  dem Inhalt, es gibt dort nichts mehr von Hand zu bumpen) — Details in
  [`docs/frontend-build.md`](docs/frontend-build.md). Öffentliche Seiten und
  `admin.html` binden Assets über `{{ asset_url('/static/...') }}` (Inhalts-Hash
  inkl. verschachtelter Imports); handgeschriebene `?v=`-Marken gibt es nirgends
  mehr, ein Test verbietet sie.
- **iPhone-App** (`ios/`, [`docs/ios-app.md`](docs/ios-app.md)): eine
  Swift-Hülle um `/app`, ohne Fremdabhängigkeiten. Änderungen dort nur mit
  grünem `.\dev.ps1 check ios` auf einem Mac (Format, Tests, keine Warnung);
  wo das nicht geht, nicht an `ios/` arbeiten. Die Brücke Web↔App
  (`static/js/native-bridge.js`) ist ein Vertrag mit Version: eine Fähigkeit
  verschwindet nie ohne Versionssprung, das Web prüft Fähigkeiten, nie den
  User-Agent.
- Der pre-commit-Hook („Prüfungen vor dem Commit“ in `docs/testing.md`) lehnt
  Commits ab, deren `static/dist` nicht zu den Quellen passt oder deren
  englischer Text kein Deutsch hat. Die Ursache beheben, nie `--no-verify`.
- Einstieg für Tests: `.\dev.ps1 check changed` vor dem Push, für
  einzelne Suiten `.\dev.ps1 check frontend|backend|browser|ios`,
  optional `-TestPath <Datei oder Verzeichnis>[,<weitere>]`; direkte Runner-Befehle und Setup
  stehen in `docs/testing.md`. Unter macOS gilt jeder `.\dev.ps1`-Aufruf hier
  als `pwsh ./dev.ps1 …` und jedes `venv/Scripts/python.exe` als
  `venv/bin/python`. Bei Änderungen an Test-/Build-Einstiegspunkten
  oder Voraussetzungen `dev.ps1` und die zugehörige Dokumentation im selben
  Auftrag mitpflegen. Prüfumfang nach betroffenem Verhalten und Risiko wählen;
  vollständige Suiten bei übergreifenden Änderungen oder vorgeschriebenen Checks.
  Nach erfolgreichen Prüfungen nur bei weiteren Änderungen, Fehlern oder
  konkreten offenen Risiken erneut oder breiter testen.
- **Laufzeitbudget:** Vor jedem Push `.\dev.ps1 check changed` ausführen,
  statt passende Testdateien zu schätzen oder ganze Suiten zu starten. Der
  Befehl leitet aus den geänderten Dateien (Commits gegenüber `origin/main`
  plus Arbeitsverzeichnis) die betroffenen Backend- und Frontend-Tests ab,
  führt nur diese aus und sagt, warum (Regeln und Messung unter „Vor dem
  Push“ in `docs/testing.md`). Die vollständigen Suiten gehören der CI, die
  sie bei jedem Push ohnehin ausführt: Lokal dauern sie auf dem Mac rund 2 min
  und belegen dabei die meisten Kerne, das bremst andere Sessions. Ganz laufen
  sie lokal nur, wenn `check changed` es bei übergreifenden Änderungen selbst so entscheidet
  (Abhängigkeiten,
  Python-Version, `conftest.py`, `dev.ps1`, eine Auswahl ab 40 % einer Suite).
  Browser-Tests startet der Befehl nicht: Er nennt die betroffenen Dateien
  und den fertigen Aufruf (`.\dev.ps1 check browser -TestPath
  <Datei>,<Datei>`). Diese Dateien starten: Sie laufen nebeneinander, und
  Browser-Tests, die eine UI-Änderung nicht mitgezogen hat, sind die häufigste
  Ursache roter `full`-Läufe. Nennt er sehr viele, genügen die zum geänderten
  Verhalten. Die vollständige Browser-Suite (`tests/e2e`, auf dem Mac rund
  11 min bei der Hälfte der Kerne) wird lokal
  **nicht** nach einer Implementierung gestartet. Sie
  läuft in der CI (`workflow_dispatch` → `browser-and-rules`) und nur lokal,
  wenn der Nutzer sie ausdrücklich verlangt. Browser- und Rules-Läufe nur über
  `dev.ps1` starten: Es reiht sie rechnerweit ein (feste Ports
  8085/8031/8033 und folgende) und meldet, hinter wem sie warten. Im Hintergrund starten
  und abwarten; kein direktes `emulators:exec`/`pytest tests/e2e`, keinen
  Lauf „nochmal“ anstoßen, keine fremden Prozesse beenden. Stehen auf dem Rechner
  schon Läufe davor, die Dateien des gepushten Commits stattdessen mit `-OnGitHub` auf GitHub
  prüfen (derselbe Aufruf; mit `-NoWait`, ohne zu warten). Grün für genau diesen Commit
  zählt als Browserprüfung vor dem Merge; Regeln und Grenzen in `docs/testing.md`,
  „Einzelne Browser-Dateien auf GitHub“. Für Verhalten ohne
  Auto-Tests die betroffenen Punkte in `docs/smoke-checklist.md` prüfen;
  reine Dokumentationskorrekturen auf Inhalt, Links und Diff prüfen.
