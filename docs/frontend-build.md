# Frontend-Build & JS-Tests

Betrifft **`/app`** (`templates/index.html`). Die öffentlichen Seiten und
`admin.html` nutzen seit 2026-10-04 `asset_url()` — siehe „Öffentliche Seiten“
unten. Handgepflegte `?v=`-Marken gibt es nirgends mehr.

## Warum

Vorher lud `/app` **36 einzelne JS-Dateien (872 KB)**, deren Reihenfolge in
`index.html` beziehungsweise einem lokalen ESM-Import stand, und jede Datei
trug eine **von Hand
gepflegte `?v=`-Marke**. Vergaß man den Bump, bekamen wiederkehrende Nutzer
altes JS/CSS. Automatische Frontend-Tests gab es keine; die Absicherung waren
Python-Tests, die den JS-Quelltext nach Teilstrings durchsuchten.

Jetzt: **5 gehashte Bundles** für den Start und je eins für das, was erst auf
Wunsch kommt, Reihenfolge in einer Datei, Marke aus dem Inhalt, plus ein echter
JS-Test-Runner.

## Befehle

Unter Windows führt `.\dev.ps1 check frontend` die JS-Tests und anschließend
den Build-Abgleich aus; `-TestPath tests/js/<datei>.test.mjs` begrenzt die Tests.
Setup und weitere Prüfziele: [`testing.md`](testing.md).

```bash
npm install
```

```bash
npm run build
```

```bash
npm test
```

`npm run build:check` prüft nur, ob `static/dist/` zu den Quellen passt (Exit 1,
wenn nicht). Denselben Abgleich macht `tests/test_frontend_build.py` im
normalen pytest-Lauf, ohne Node.

Der Größenvergleich in `tests/test_frontend_build.py` normalisiert CRLF auf LF,
damit Windows und Linux dieselben Werte prüfen. Die JS-Bundles müssen mindestens
45 % kleiner als ihre Quellen sein; der bestehende LF-Stand liegt bei rund 49 %
Ersparnis. Der Spielraum berücksichtigt UI-Texte, die beim Minifizieren erhalten
bleiben. Request-Anzahl und öffentliche `window.*`-Verträge werden separat geprüft.

## Lokalen Backend-Stand prüfen

Ein neuer Frontend-Build lädt Python-Module eines laufenden Uvicorn-Workers nicht
neu. Auch mit `--reload` kann ein hängen gebliebener lokaler Watcher neue Dateien
übersehen. Wenn neue Assets zusammen mit altem API-Verhalten auftreten, den
Build-Commit in der App mit `git rev-parse --short HEAD` und die Startzeit des
Python-Workers mit den Änderungen vergleichen. Den zugehörigen lokalen Server
anschließend vollständig neu starten und einen **neuen** Lauf prüfen.
Ein neu geladener alter Bookmark bleibt weiterhin ein historisches Ergebnis.
Ein Cache-Reload im Browser allein behebt veraltete Backend-Module nicht.

## Wie es zusammenhängt

```
static/js/bundles.json      Ladereihenfolge (die EINE Quelle der Wahrheit)
        │
        ├── scripts/build_frontend.mjs   →  static/dist/*.js|css + manifest.json
        │
        └── app/core/assets.py           →  die <script>/<link>-Tags für Jinja
```

**`static/js/bundles.json`** listet die Gruppen in Ladereihenfolge. Ein neues
Skript wird **nur hier** eingetragen: in `groups`, wenn die Seite es beim Start
braucht, sonst in `later` (siehe „Was nicht zum Start gehört“), nicht mehr in `index.html`. Notizen zu
Reihenfolge-Zwängen stehen als `note` neben der Datei.

Der Browser lädt beide Stufen sofort in der im HTML festgelegten Reihenfolge.
`head`, `auth` und `firebase` können Feld und einfache Chatliste übernehmen,
während `app` noch lädt. Ein früher Sendeauftrag wartet auf die reguläre Freigabe
in `app-init.js`. Beide Stufen gehören zu den versionierten Startgruppen mit
je zwei Vorgängern. `tests/js/start-order.test.mjs` prüft direkte Zugriffe auf
`App` beim Auswerten der Dateien und ihrer sofort ausgeführten Funktionshüllen.
Aufrufe in Ereignisbehandlungen prüft der Browser mit angehaltenem App-Bundle
in `tests/e2e/test_kept_start_frontend.py`.

**Der Build** hängt die Dateien jeder Klassik-Gruppe in genau dieser Reihenfolge
aneinander und minifiziert das Ergebnis. Bewusst **Verkettung statt
Modul-Bundling**: die Dateien teilen einen globalen Scope und reden über ~85
`window.*`-Verträge miteinander. In Modul-Scopes gewickelt wäre jede implizite
Globale still weg. esbuild läuft deshalb ohne `--bundle`/`--format`, damit
Top-Level-Namen unangetastet bleiben; `tests/test_frontend_build.py` prüft das
nach. Zwischen zwei Dateien steht ein `;` als ASI-Schutz.

`firebase.js` und `demo.js` sind echte ES-Module und werden einzeln gebündelt
(Firebase-SDK bleibt externer CDN-Import). Beide veröffentlichen ihre Funktionen
über explizite Eigenschaftsnamen. Deshalb darf esbuild interne Funktionsnamen
kürzen. Auch die klassische Gruppe `app` benötigt die ursprünglichen Namen
lokaler Funktionen zur Laufzeit nicht. Sie kommt ohne `keepNames` aus, damit
esbuild beim Erzeugen von Funktionen im Chat keine zusätzlichen
`Object.defineProperty`-Aufrufe einfügt. Globale Namen und veröffentlichte
Eigenschaften bleiben erhalten. Die übrigen klassischen Gruppen behalten
`keepNames`. Die Zuordnung von Fehlern zur Quelldatei wird für beide
Varianten geprüft.
Der Build schreibt klassische Skripte und Module als UTF-8. Die App deklariert
dieselbe Kodierung im HTML. So brauchen häufige Satzzeichen in Meldungen weniger
Bytes. Der Größentest zählt die tatsächlichen Dateibytes vor der Kompression.

Die vorherigen jsDelivr-Abhängigkeiten von `/app` (Marked, DOMPurify, KaTeX)
werden aus `static/vendor/<paket>/<version>/` lokal ausgeliefert; seit
2026-10-15 laden auch `share.html`, `topic.html` und `watch_share.html` KaTeX
von dort, und die CSP erlaubt jsDelivr nicht mehr. Der Build
kopiert über `scripts/vendor_frontend.mjs` die exakt in `package.json` gepinnten
npm-Dateien samt Lizenzen und KaTeX-Fonts; `build:check` vergleicht deren Bytes.
Unveränderte Vendor-Dateien werden nicht erneut geöffnet/überschrieben; geänderte
Dateien werden über eine temporäre Datei im selben Verzeichnis atomar ersetzt.
Die Dateien sind mitcommittet und im Manifest-Fingerprint enthalten, sodass
Produktion weiterhin kein Node benötigt. Bei Versionsupdates auch die Pfade
in `templates/index.html`, die Asset-Allowlists in `static/js/error-reporter.js`
und `app/api/routers/client_errors.py` sowie die KaTeX-Pfade der
öffentlichen Seiten (`share.html`, `topic.html`, `watch_share.html`;
`tests/test_frontend_build.py` prüft sie gegen `package.json`) anpassen und das alte
Vendor-Verzeichnis entfernen. `tests/js/dompurify-vendor.test.mjs` liest die
DOMPurify-Version aus `package.json` und prüft den ausgelieferten Pfad.
`asset_url` ergänzt Inhalts-Hashes.

Mermaid (Diagramme in Antworten, `static/js/diagram-draw.js`) liegt als
ES-Module unter `static/vendor/mermaid/<version>/dist/`: der Einstieg
`mermaid.esm.min.mjs` und seine Chunks, ohne Source-Maps und ohne die
ELK-Layout-Engine (`elk-*.mjs`: 1,6 MB und Regex-Lookbehind, das
`tests/js/frontend-syntax.test.mjs` im Frontend verbietet). Bei einem
Versionsupdate `ENTRY` in `diagram-draw.js` anpassen
(`tests/js/diagram-render.test.mjs` prüft es gegen `package.json`), das alte
Vendor-Verzeichnis entfernen und `tests/e2e/test_diagram_render.py` laufen
lassen: Nur dort zeichnet das echte Mermaid, unter der Skript-Policy der App.

highlight.js (Syntax-Töne in Codeblöcken, `static/js/code-highlight.js`) kommt
aus dem npm-Paket `@highlightjs/cdn-assets` und liegt unter
`static/vendor/highlightjs/<version>/es/highlight.min.js`: ein ES-Modul mit
den gängigen Sprachen. Bei einem Versionsupdate `ENTRY` in `code-highlight.js`
und den Import in `code-highlight-worker.js` anpassen (`tests/js/code-highlight.test.mjs` prüft es gegen `package.json`),
das alte Vendor-Verzeichnis entfernen und `tests/e2e/test_code_highlight.py`
laufen lassen. Kennt die neue Fassung andere Sprachnamen, `CODE_LANGUAGES` in
`app/services/public_markdown.py` nachziehen.

Die optionale Pausenerkennung für Diktate verwendet
`@jorastechnologies/silvero-vad-js`. Der Build übernimmt die drei benötigten
ES-Module sowie Gewichte und Manifest aus der festgelegten Paketversion in
`static/vendor/silvero-vad-js/<version>/`. `static/audio/voice-activity.js`
importiert sie nur im Worker. Bei einem Versionswechsel die Pfade dort,
die Lizenz und `tests/js/voice-activity.test.mjs` mitprüfen. Der Worker
wird wie der Audioprozessor über `asset_url` ausgeliefert. Im normalen
Chat fallen keine Downloads des Sprachmodells an. Fehlt die Gewichtsdatei in
`node_modules`, weist `dev.ps1` vor Frontend- und Browserprüfungen auf
`npm ci` hin.

**Source-Maps.** Jedes JS-Bundle bekommt eine externe Map
`static/dist/<name>.<hash>.js.map` (ohne `sourcesContent`, ohne `names`, ohne
`sourceMappingURL`-Kommentar im Bundle — der Dateinamen-Hash bleibt ein Hash der
ausgelieferten Bytes). Für Klassik-Gruppen zeigt esbuilds Map zunächst in die
Verkettung; `scripts/frontend-sourcemaps.mjs` schreibt sie auf die echten Dateien
um (`sources` = `static/js/<datei>.js`). Zweck sind die Browser-Fehler-Alerts:
`app/core/sourcemaps.py` löst damit `app.<hash>.js:1:<spalte>` auf die Quellzeile
auf ([`error-alerts.md`](error-alerts.md)). Die Maps verraten nichts Neues — die
unminifizierten Quellen unter `static/js` sind ohnehin öffentlich. Sie werden mit
ihrem Bundle veröffentlicht, mitcommittet und zusammen mit ihm bereinigt
(`frontend-output.mjs`); `build:check` vergleicht auch sie.

CSS: `style.css` ist ein `@import`-Aggregator. Der Build zieht die Kette in
Kaskadenreihenfolge in **eine** Datei. `static/dist/` liegt neben `static/css/`,
deshalb zeigen `url(../fonts/…)` und `url(../icons/…)` weiter auf dieselben
Dateien.

**`app/core/assets.py`** rendert daraus die Tags. Zwei Modi:

| | wann | Ergebnis |
|---|---|---|
| **built** | `static/dist/manifest.json` liegt vor | 5 gehashte Bundles |
| **source** | kein Build-Output **oder** `FRONTEND_DEV=1` | 36 Einzeldateien, jede mit Inhalts-Hash |

Der Source-Modus ist der Entwicklungspfad: Datei speichern, neu laden, fertig —
kein Build, kein Bump. Launch-Config dafür: `consensio-mock-dev` (Port 8035).

Auch lokale Abhängigkeiten müssen direkt in `bundles.json` stehen. Deshalb ist
`email-verify.js` Teil der `head`-Gruppe und stellt
`window.App.emailVerification` bereit, statt hinter einem zweiten, unbemerkt
veraltbaren ESM-Import zu liegen. Der Build schreibt außerdem seine vollständige
Input-Liste ins Manifest; der Python-Abgleich hasht diese Liste samt
`bundles.json`, Build-Skript und Lockfile.
Text-Inputs außerhalb von `static/vendor/` werden für den Fingerprint auf
LF-Zeilenenden normalisiert, damit Windows-CRLF und Linux-Checkouts denselben
Build erkennen. Vendor-Dateien einschließlich Fonts bleiben bytegenau geprüft.
Die erzeugten Dateien unter `static/dist/` einschließlich `manifest.json`
werden über `.gitattributes` mit `-text` ebenfalls bytegenau ein- und ausgecheckt.
Git darf ihre Zeilenenden auch bei `core.autocrlf=true` nicht verändern: Sonst
weichen die ausgelieferten Bytes vom Dateinamen-Hash und vom Build-Abgleich ab.
Bereits konvertierte lokale Artefakte lassen sich mit `npm run build` neu erzeugen.

## Was nicht zum Start gehört: `later`

Was nur wenige Besuche öffnen (Einstellungen, Einrichtung des Programms,
Watches, Teilen, Chat an der Seite …), steht in `bundles.json` nicht in
`groups`, sondern in `later`. Jede dieser Gruppen wird eine eigene Datei
`later-<name>.<hash>.js`, dazu meist ein Blatt `later-<name>.<hash>.css`.
`static/js/later.js` lädt sie, sobald sie gebraucht werden.

**Der Vertrag steht neben den Dateien**, nicht verstreut bei den Aufrufern:

| Feld | sagt |
|---|---|
| `opens` | Selektoren, deren Klick auf die Gruppe wartet. Der Klick wird gehalten und danach wiederholt; Zeigen, Berühren und Fokus laden schon vorher |
| `paths` | Adressen, deren Seite sie ist: Dort steht ihr Blatt im `<head>`, und sie lädt sofort |
| `when` | ein Selektor: Passt er auf die Seite, lädt die Gruppe gleich nach dem ersten Bild |
| `wakes` | Paare `[Ereignis, Selektor]`, nach denen sie gebraucht wird (das erste Zeichen im Feld, der Druck auf eine Antwort). Das Ereignis geht weiter; was sie verpasst hat, sieht die Gruppe beim Laden selbst nach |
| `rest` | `true`: läuft von selbst, sobald die Seite zur Ruhe gekommen ist, auch bei „Datensparen“. Für alles, was der Seite nur zuhört und keinen Knopf hat |
| `afterInput` | `true` verschiebt nur das vorsorgliche Laden bis zur ersten Texteingabe. Ein Aufruf über `load` wartet darauf nie |
| `markup` | die Kennung eines `<dialog>` in `index.html`, den nur sie öffnet |
| `provides` | ihre `App.*`-Namen. `waits` sind Funktionen, die erst laden und ein Promise liefern; `until` ist, was die übrigen bis dahin antworten |
| `standIn` | statt `provides`, wenn bis dahin etwas entschieden werden muss: die Datei im Start, die diese Namen selbst vertritt (`google-gate.js`, `answer-reader-gate.js`, `late-parts.js`) |

Regeln, die `tests/js/later.test.mjs` prüft:

- Eine Datei steht in `groups` **oder** in `later`.
- Dateien aus `later` laufen nach dem ganzen Start und dürfen ihn sofort
  benutzen. Der Start darf ihre Namen erst zur Laufzeit rufen, nie beim
  Auswerten, und nur die, die in `provides` stehen.
- Wer eine `waits`-Funktion ruft, wartet auf sie oder braucht ihr Ergebnis nicht.
  Wer es sofort braucht, nennt seinen Knopf in `opens` (auch als Klasse, wie den
  Zeitplan auf der Watch-Karte): Sein Klick kommt erst an, wenn alles da ist.
- Was niemand abwartet (`quiet`, `when`), holt `later.js` erst nach dem ersten
  Bild: Eine Anfrage mitten im Start kostet ihn mehr als die Datei selbst.
- Was der Start auf ein Ereignis hin braucht, hört er selbst ab. Eine Gruppe
  hört nur für sich, denn oft ist sie gar nicht da.

**Eine Gruppe anlegen:** Dateien nach `later` verschieben, dann `npm test`: Der
Vertragstest nennt jeden Aufruf aus dem Start, der noch keinen Eintrag in
`provides` hat. Was der Start laufend braucht (ein Knopf unter jeder Antwort,
ein Zähler in der Leiste), bleibt als kleine eigene Datei im Start
(`answer-share.js`, `side-button.js`). Zeichnet die Oberfläche etwas aus einem
Zustand, der vor ihr da war, zeichnet sie es beim Laden einmal selbst.

**Das Blatt baut der Build.** Das CSS bleibt in `static/css` dort stehen, wo es
hingehört; niemand sortiert es. `scripts/frontend-styles.mjs` nimmt aus
`app.css` jede Regel, die nur treffen kann, was allein die Dateien der Gruppe (und
ihr `markup`) in die Seite bringen: Jeder ihrer Selektoren braucht eine Klasse
oder Kennung, die sonst keine Datei des Starts, keine andere Gruppe und keine der
`pages` aus `bundles.json` nennt. Erwähnt der Start eine Klasse später doch, steht
ihre Regel beim nächsten Build von selbst wieder in `app.css`. Das Blatt der Gruppe
steht hinter `app.css`; eine Regel bleibt deshalb auch dann im Start, wenn sonst
eine gleich starke, die bisher nach ihr kam, das letzte Wort verlöre. Weil
`index.html` mitentscheidet, gehört es zum Fingerabdruck: Auch nach einer Änderung
dort `npm run build`. Im Zweifel hilft `tests/js/frontend-styles.test.mjs`.

**Netz weg, Deploy, offline.** Ist die Seite zur Ruhe gekommen, holt `later.js`
alle Gruppen in den Zwischenspeicher des Browsers, ohne sie auszuführen (nicht
bei „Datensparen“). Für `helper-window` und `project-files` wartet dieses
Vorladen zusätzlich auf die erste Texteingabe. Wer vorher ohne Netz öffnet und
noch keine Kopie hat, kann es nach der Rückkehr des Netzes erneut versuchen.
Ihre Adressen sind unveränderlich, also geht der erste Klick
danach ohne Netz, auch nach einem Deploy. Fehlt eine Datei trotzdem, gibt es
einen zweiten Versuch, dann einen Satz mit dem Grund, und der nächste Klick
versucht es neu. Einen eigenen Zwischenspeicher im Service Worker braucht das
nicht. `previous_assets` hält die Vorgänger jeder Gruppe wie bei den übrigen.

**Ohne Build** (`FRONTEND_DEV=1`) lädt `later.js` die Einzeldateien der Gruppe in
derselben Reihenfolge; vorausgeholt wird dann nichts.

### Kaltstart mit geschlossenen Details

`tests/e2e/test_cold_start_details.py` öffnet je einen frischen Chromium-Kontext
für ein leeres Konto und eines mit 1.000 Chats. Bis zum ersten Zeichen darf nur
die erste Kontoseite kommen (maximal 35 Chats). Der Test erfasst auch Anfragen
nach einzelnen Chats, Helferfenstern, Live-Verläufen und Dateidifferenzen.
Er prüft, dass das erste Zeichen im Eingabefeld steht. Die Browserprüfungen in
`test_connect_helpers_frontend.py` und `test_connect_access.py` öffnen die
Details anschließend in eigenen Szenarien.

Für zehn Durchgänge je Konto `CONSENS_COLD_START_SAMPLES=10` in der Umgebung
setzen und `./dev.ps1 check browser -TestPath tests/e2e/test_cold_start_details.py`
ausführen. Im jeweiligen pytest-Tempordner stehen `cold-0.json` und
`cold-1000.json` mit Millisekunden ab Navigation bis `DOMContentLoaded` (Ende)
und bis zum ersten von Playwright getippten Zeichen nach Anmeldung und Listenaufbau.

Vergleich der ausgelieferten App-JS- und CSS-Dateien von `8d5e3d601` und
`002b6b775` bei sonst gleicher Seite, lokal mit simulierten Konten und
abwechselnder Reihenfolge, je zehn Starts pro Variante und Konto.
Die Mediane bis zur Eingabe lagen beim leeren Konto bei 421,3 und 367,6 ms,
beim großen bei 459,7 und 424,1 ms. Beim großen Konto war der zweite Stand
in fünf von zehn Paaren schneller. Die Last des geteilten Rechners schwankte
stark. Einen stabilen Zeitgewinn belegt die Messung nicht. Reproduzierbar
sind 25.055 Byte weniger JavaScript und 9.812 Byte weniger CSS im Start
(minifiziert, vor Transportkompression). Alle 40 Starts blieben ohne die
geprüften Detailanfragen.

## Deploy

`static/dist/` wird **mitcommittet**, damit der Render-Deploy kein Node braucht.
Nach jeder Änderung an `static/` also `npm run build` und das Ergebnis mit
committen. Fehlt es, fällt `assets.py` automatisch auf die Einzeldateien zurück
— die App läuft, nur eben unminifiziert.

`scripts/frontend-output.mjs` veröffentlicht vollständige JS-/CSS-Dateien vor
dem atomaren Manifestwechsel. Erst danach werden alte Bundles bereinigt;
`previous_assets` im Manifest hält je JS-/CSS-Gruppe die letzten zwei
Vorgängerversionen vor, auch bei identischen Rebuilds. Diese Dateien ebenfalls
mitcommitten: Sie überbrücken verspätete Asset-Requests beim Versionswechsel.
Das ist ein begrenztes Übergangsfenster, keine dauerhafte Archivierung alter
Deployments. `/app` und `/app/watches` liefern ihr HTML mit `private, no-store`.
Die Node-Regressionstests `tests/js/frontend-output.test.mjs` laufen im normalen
`dev.ps1 check frontend`. Der Checkoutfall benötigt das im Projekt ohnehin
verwendete Git: Ein temporäres Repository prüft mit `core.autocrlf=true`
Manifestbytes, JS-/CSS-Bytes und deren Dateinamen-Hashes. Eine ungeschützte
Textdatei dient als CRLF-Gegenkontrolle; globale Git-Einstellungen bleiben unberührt.

Beim Zusammenführen mehrerer Zweige zuerst den tatsächlich ausgelieferten
Commit ermitteln. Für den gemeinsamen Neubau dessen Manifest und die dort
genannten Dateien samt JS-Maps als Vorgänger in `static/dist/` übernehmen.
Bei zwei ausgelieferten Ständen in einem separaten, sauberen Integrationsklon
mit dem älteren beginnen, dann den jüngeren mit seinen aktiven Dateien und
den älteren Dateinamen in `previous_assets` voranstellen. Die Quellen aus
allen beteiligten Zweigen gemeinsam mit `npm run build` bauen. Vor der Freigabe
für jeden ausgelieferten Stand alle URLs aus `scripts[].src`, `later[].src`,
`later[].style` und `styles` auf Existenz und identischen Inhalt prüfen.
Den letzten Build des tatsächlichen Live-Stands dabei immer zuerst berücksichtigen.

Alternative, falls das Diff-Rauschen stört: `static/dist/` ignorieren und im
Render-Build-Command `npm ci && npm run build` ergänzen.

## `:has()` ist teuer

Nach jeder Änderung in der Seite geht Chromium vom geänderten Element die
Vorfahren hoch. Fragt eine Regel einen davon mit `:has()`, stylt der Browser
alles darunter neu, was **irgendeine** `:has()`-Regel treffen könnte: Er führt
dafür eine gemeinsame Liste über alle Stylesheets. Eine einzige Regel, die
`span` oder `*` trifft, macht so aus jedem Wort einer laufenden Antwort eine
Neuberechnung des ganzen Chats. Gemessen: 10,5 ms je Änderung bei 20 Runden,
ohne jedes `:has()` unter 0,1 ms. Deshalb:

- `<html>` und `<body>` werden nie mit `:has()` gefragt; ihre Klassen setzt
  `static/js/page-state.js`.
- Kennt ein Skript den Zustand, setzt es eine Klasse. `:has()` bleibt für
  Zustände, die nur im Markup stehen, möglichst nah am Element.
- Steht `:has()` weiter vorn im Selektor, trägt das getroffene Element eine
  eigene Klasse, keine nackte Tag-Angabe (`> span`, `svg`).

`tests/js/css-has.test.mjs` prüft alle drei und deckelt die Zahl der Regeln.
Dort stehen auch die Obergrenzen für `app.js`, `app.css` und alle Startdateien
zusammen: Was sie sprengt, lädt mit seiner Oberfläche nach (Gruppe unter
`later`), oder die Grenze wird bewusst angehoben.

## `::highlight()` nennt immer, was leuchtet

Für jede Regel mit `::highlight(name)` rechnet Chromium an jedem Element, das
sie treffen kann, einen eigenen Stil, auch wenn gerade nichts markiert ist. Das
„Licht“ einer Antwort hat 42 solche Regeln. Ohne Bedingung kostete jede
Änderung, die viel neu stylt (Dialog, Menü, Senden, Chatwechsel), rund 90 statt
5 ms bei 1x. Deshalb trägt jede Regel einen Zustand, der mit der Markierung
endet: `[data-lit]` an den gerade leuchtenden Elementen (`stream-reveal.js`),
`html[data-tint-…]` für Suche, Vorlesen und gesammelte Stellen, `.is-searching`
in den Einstellungen. `tests/js/highlight-scope.test.mjs` prüft das an den
Regeln, `tests/e2e/test_style_cost_frontend.py` an der Zahl der Stile, die
Chrome beim Öffnen von Palette und Einstellungen rechnet.

## Browser-Untergrenze

esbuild übersetzt Syntax auf `es2020`, aber weder Regex-Features noch
Laufzeit-APIs. Weil `/app` seine Klassik-Skripte zu **einem** Bundle verkettet,
reicht ein einziger Parse-Fehler, und die App startet gar nicht:

- **Kein Regex-Lookbehind** (`(?<=`, `(?<!`): Safari/iOS kann ihn erst ab 16.4
  parsen. `tests/js/frontend-syntax.test.mjs` durchsucht `static/`, die
  Templates und die aktuellen Bundles laut Manifest. Benannte Gruppen
  (`(?<name>`) sind erlaubt.
- Laufzeit-APIs werden nicht polyfillt. Der Agent-Pfad nutzt u. a.
  `Array.prototype.findLast`/`.at()` und `crypto.randomUUID()` (Safari/iOS ab
  15.4) — das ist die bewusste Untergrenze; Geräte, die bei iOS 15 stehen
  bleiben, haben 15.8.

## JS-Tests

`tests/js/*.test.mjs`, Vitest + jsdom. Die Module sind keine ES-Module und
lassen sich nicht importieren, deshalb lädt `tests/js/helpers/appWindow.mjs` sie
als `<script>` in ein frisches jsdom — genau wie der Browser:

```js
const { window } = loadScripts(["static/js/composer-quote.js"], { body: MARKUP });
window.App.quote.set("…");
```

Jeder Aufruf bekommt ein eigenes Fenster, damit ein Modul, das Listener bindet
oder Globals einfriert, nicht ins nächste Testfile leckt.

Der Helfer kompiliert jede Datei selbst und behält das Ergebnis, solange das
Fenster lebt; das `<script>`-Element stößt es nur an. jsdom wirft sein Kompilat
sofort weg, und Node vor 18.20 beendet den Prozess ohne Meldung, wenn ein
solches Skript nach einer Speicherbereinigung `import()` aufruft („Worker
exited unexpectedly“). Module, die ihre Bibliothek erst bei Bedarf importieren
(`diagram-render.js`, `code-highlight.js`, `file-viewer.js`,
`workspace-view.js`), bekommen den Import in jsdom so jedes Mal abgelehnt.
`tests/js/app-window.test.mjs` prüft das mit erzwungener Speicherbereinigung.

Für den ganzen Start von `/app` lädt `tests/js/app-init-storage.test.mjs` die
Gruppen `head` + `app` direkt aus `bundles.json` (nur das Markup, das
`initApp()` ohne `?.` anfasst, dazu Attrappen für `matchMedia`, `fetch` und das
Demo-Modul); fertig ist der Start, wenn `.global-tooltip` existiert.

Abgedeckt: `app-state.js` (Owner-Enforcement), `composer-quote.js`,
`consensus-anchor.js`. Der erste Lauf hat direkt einen echten Mangel gefunden —
`Object.freeze` auf der Owner-Tabelle war flach, jedes Skript konnte einen Owner
umschreiben und danach vorn herein schreiben. Behoben in `app-state.js`.

## Öffentliche Seiten und Admin

Templates außerhalb von `/app` binden jede lokale Datei als
`{{ asset_url('/static/...') }}` (registriert in `pages.py`, `share.py`,
`topics.py`). `asset_url` hängt `?v=<12 hex>` an, gebildet aus dem Inhalt der
Datei **und** aller lokalen Dateien, die sie per `@import url(...)` bzw.
ES-`import`/`export from`/`import()` transitiv nachlädt. Die verschachtelten
URLs selbst bleiben unversioniert. `StaticDeliveryMiddleware` liefert:

- `static/dist/<name>.<hash>` und URLs mit `?v=<12 hex>`: ein Jahr `immutable`,
  eine `?v=`-Marke nur, wenn sie der aktuelle Hash der Datei ist (sonst `no-cache`:
  beim Deploy fragt die neue Seite womöglich noch die alte Instanz);
- jede Datei unter `static/vendor/<paket>/<x.y.z>/`: ein Jahr `immutable`. Der
  Versionsordner ist der Beleg (die ES-Module von Mermaid und pdf.js laden
  einander ohne `?v=`). Eine vendorte Datei wird deshalb nie an Ort und
  Stelle geändert: neue Bytes heißen neuer Versionsordner;
- jede andere `/static`-Antwort (verschachtelte Imports, Bilder, alte
  Hand-Marken): `no-cache`, also Revalidierung per ETag (meist 304).

Damit gibt es nichts mehr hochzuzählen, und ein vergessener Bump kann kein
veraltetes CSS mehr ausliefern. `tests/test_frontend_resilience.py` verbietet
handgeschriebene `?v=` und unversionierte CSS/JS-Links in Templates;
`tests/test_frontend_assets.py` prüft, dass eine Änderung tief in der
Import-Kette die Einstiegs-URL ändert; `tests/test_static_delivery.py` prüft
die Cache-Header. Die `?v=`-Marken in `static/style.css` waren ohnehin wirkungslos:
der Build inlined die Imports in `dist/app.<hash>.css`.

**Öffentliche Stylesheets als Bundle.** `bundles.json` kennt drei
öffentliche CSS-Einstiege. `home` (`landing-chat.css`) enthält die Startseite,
`landing` (`landing.css`) die Stile für Benchmark, Consensus Engine und
Model Pulse. Beide teilen `product-base.css`. `public` (`public-pages.css`)
enthält die übrigen öffentlichen Seiten. Alle drei importieren
`public-tokens.css` und `public-nav.css`. So benötigt die Startseite
nur eine CSS-Anfrage und lädt keine Stile für Ergebnisansichten.

Der Build löst die Imports in derselben Reihenfolge auf wie bei `style.css`.
`manifest.style_sources` verzeichnet pro Bundle den Einstieg, die
eingeflossenen Dateien und deren Digest. Die Templates benennen die Quelldatei
über `asset_url`. Im Built-Modus liefert der Helfer die Bundle-URL aus,
solange die gelisteten Quellen noch diesen Digest
haben – nach einer Änderung ohne `npm run build` liefert es die Quelldatei mit
`?v=` (kein veraltetes CSS, auch nicht lokal). Mit `FRONTEND_DEV=1` immer die
Quelldatei. Fonts tragen ihren Hash im Dateinamen
(`scripts/subset_inter_font.py`) und werden `immutable` ausgeliefert; jede
Seite lädt den Latein-Teil per `partials/font_preload.html` vor. Der alte,
ungehashte Name eines Teils (`InterVariable-latin.woff2`) liefert weiter die
aktuelle Datei (`static_delivery.legacy_font_target`), damit vor einem Deploy
geöffnete Tabs ihre Schriftteile finden.

## Noch offen

- Die verbleibenden Python-Quelltext-Verträge (`source_contract` und die
  Teilstring-Prüfungen in `test_*_ui.py`) sind weiter da. Sie sollten Stück für
  Stück nach `tests/js/` wandern, wo sie Verhalten statt Schreibweise prüfen.
