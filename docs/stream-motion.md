# Bewegung im Antwortverlauf messen

Die lokale Probe spielt dieselbe Antwortfolge in der gebauten App ab. Sie
erfasst sowohl lange Bildabstände als auch Positionssprünge bei gleichmäßigem
Bildtakt. Ein Sprung um eine ganze Zeile kann auch bei 60 Bildern pro Sekunde
stören. Die [Probe für Eingaben](stream-typing.md) misst zusätzlich, wie
schnell Tastendrücke bei laufender Antwort auf dem Bildschirm ankommen.

## Ausführen

Unter macOS im eingerichteten Repository nach dem Frontend-Build

```sh
pwsh ./dev.ps1 check browser -TestPath tests/e2e/measure_stream_flow.py
```

Der Befehl reiht sich in die gemeinsame Warteschlange ein. Die Datei gehört
absichtlich nicht zur regulären Testsuche. Standardmäßig durchläuft Chromium
alle Fälle bei 390 und 1280 CSS-Pixeln Breite und bei 390 mit vierfacher
CPU-Drosselung. Die Höhe beträgt 820 CSS-Pixel. Ein kurzer Lauf für WebKit
auf schmaler Fläche gelingt mit

```sh
FLOW_ENGINE=webkit FLOW_CASES=idle,fold,detail FLOW_DEVICES=390-1 \
  pwsh ./dev.ps1 check browser -TestPath tests/e2e/measure_stream_flow.py
```

Für den 120-Hz-Vergleich stellt die Probe in Firefox den Softwaretakt
über `layout.frame_rate` auf 120. Zuerst im Kontrollfall `idle` prüfen,
welchen Takt der Testbrowser tatsächlich liefert. Für diesen optionalen
Lauf muss der Firefox von Playwright installiert sein.

```sh
venv/bin/python -m playwright install firefox
FLOW_ENGINE=firefox FLOW_CASES=idle,scroll,reasoning,reasoning-detail,list,code \
  pwsh ./dev.ps1 check browser -TestPath tests/e2e/measure_stream_flow.py
```

`FLOW_DEVICES` enthält Paare aus Breite und CPU-Faktor. WebKit und Firefox
unterstützen hier nur Faktor 1. Jeder Fall bekommt einen frischen Browserkontext. Die
App verarbeitet synthetische SSE-Ereignisse über den normalen Fetch-Pfad
im Agent-Modus. Der lokale Testserver und das simulierte Konto brauchen
keinen Modellaufruf. Die Textanimation ist eingeschaltet.

## Fälle

| Fall | Was sich im Bild bewegt |
|---|---|
| `idle` | Sechs Sekunden mit bereits fertiger Antwort als Kontrolle |
| `fold` | Drei Schritte mit Werkzeugaufrufen, automatisches Einklappen und manuelles Öffnen und Schließen |
| `detail` | Fünf Zwischenstände in der Detailansicht und Übergabe an das erste Wort |
| `prose` | 15 Absätze mit Fettdruck und unterschiedlich großen Textpaketen |
| `list` | 68 nummerierte Schritte im selben Markdown-Block |
| `text` | Chinesische Sätze ohne Leerzeichen, ein Zeichen pro Paket |
| `steps` | 24 Werkzeugaufrufe und sechs Zwischenstände, anschließend Fließtext |
| `burst` | Größere Pakete mit jeweils 540 ms Abstand |
| `code` | Ein Codeblock mit 68 Zeilen |
| `table` | Eine Tabelle mit 38 Datenzeilen und nachfolgendem Satz |
| `links` | 28 Absätze mit je einem Link |
| `scroll` | Kontrolllauf über eine längere erste Antwort, während die zweite Frage offen ist |
| `reasoning` | Gleiche Bewegung mit 24 eintreffenden Zwischenständen in der kompakten Ansicht |
| `reasoning-detail` | Gleiche Folge mit ausführlichem Fortschritt |

In den drei Scrollfällen übernimmt ein Radereignis die Bewegung vom
automatischen Mitscrollen. Die Probe gibt in jedem Bild eine Position
vor und liest im nächsten Bild vor der Bewegung die tatsächlich erreichte
Position. So lassen sich unerwartete Korrekturen von der beabsichtigten
Bewegung unterscheiden. Die Probe misst keine reale Trackpad-Geste.
Die übrigen aktiven Fälle beginnen mit einem Reasoning-Ereignis. Die ersten
Sternchen für Fettdruck treffen 175 ms vor dem ersten Wort ein. So lässt
sich erkennen, ob der Status zu früh verschwindet. Bei `fold` bleiben
Zwischenschritte neben der Antwort bis zum Abschluss sichtbar.

## Auswerten

Die Dateien in `test-results/stream-flow/<engine>/<Fall>-<Breite>-<Faktor>.json`
werden je Kombination überschrieben. Vor dem Vergleich die Ergebnisse
sichern und nur die Fälle eines erfolgreichen Laufs heranziehen.

- `summary.median_ms` ist der Median der Zeitabstände aufeinanderfolgender
  `requestAnimationFrame`-Zeitstempel. `over_1_5_frames` zählt Abstände über
  dem Anderthalbfachen dieses Werts. `max_ms` ist der längste Abstand.
- `summary.by_phase` trennt etwa Scrollen (`scroll`) und Schreiben der
  Antwort (`stream`). `raf_hz` ist der mittlere Takt der Bildzeitstempel,
  `p95_ms` und `max_ms` geben ihre Abstände an. `over_12_5_ms` zählt
  Abstände über anderthalb Bildzeiten bei 120 Hz. Schon ein regulärer
  Abstand bei 60 Hz überschreitet diese Grenze. `callback_p95_ms` und
  `callback_max_ms` messen zusätzlich, wann JavaScript tatsächlich zum Zug
  kam. Übergänge zwischen Phasen sind nur in der Gesamtmessung enthalten.
- `blank_ms` summiert beim Übergang die Zeit ohne Antworttext, Status und
  sichtbare Vorschau. `handoff_px` vergleicht den oberen Rand der letzten
  Statuszeile mit dem ersten Antwortblock, wenn die Zeile ersetzt wird.
  `max_finish_shift_px` misst den größten Bildschritt der Oberkante der
  Antwort in der Abschlussphase. Für den automatischen Einzug eignet sich
  `fold`. Bei langen Texten bewegt auch das Mitscrollen diese Kante.
- `stream_updates` zählt Bilder mit veränderter Textlänge im Abschnitt
  `stream`. `lit_changes` zählt Schreibzugriffe am Attribut `data-lit`
  während des gesamten Ablaufs. Die Rohdaten enthalten die Bildfolge,
  Paketzeiten, Laufzeiten der Renderfunktionen und DOM-Änderungen.
- `stream_p95_ms` und `activity_p95_ms` messen das 95. Perzentil einzelner
  Aufrufe von `renderMarkdownStream` während der Antwort bzw.
  `agentActivity.render` beim Scrollen. Ohne Aufrufe bleibt der Wert leer.
  Auch unter 8,33 ms pro Aufruf können mehrere Aufrufe, Layout und Zeichnen
  zusammen den Zeitrahmen eines Bildes bei 120 Hz überschreiten.
- `max_scroll_drift_px` gibt die größte Abweichung von der vorgegebenen
  Scrollposition an. `max_anchor_drift_px` misst, wie weit sich die zweite
  Frage innerhalb des Dokuments verschoben hat.

Die Messung liest pro Bild Geometrie und Stil und kostet selbst Rechenzeit.
Browserlast und CPU-Drosselung beeinflussen die Ergebnisse. Der Bildtakt
des Browsers beschreibt die Gelegenheit zum Zeichnen. Für Aussagen über
tatsächlich angezeigte Bilder auf einem bestimmten Gerät braucht es zusätzlich
einen Lauf auf diesem Gerät. Die regulären Tests halten daher die Übergänge
an definierten Zeitpunkten an und prüfen Positionen, Sichtbarkeit und Inhalt.

## Messung vom 29.12.2026

Apple M6, macOS 27.2.1, Playwright 1.64.0 und Chromium 156.0.8078.4 ohne
Browserfenster. Je ein Lauf mit 390 × 820 CSS-Pixeln, dieselben simulierten
Antworten auf dem Ausgangsstand `7b5ea7ef3` und im Messbuild
`app.461b66a6b401.js`. Die Probe wertet beide Bildfolgen mit derselben
Funktion aus. Nur die beiden letzten Zeilen verwenden CPU-Faktor 4.

| Messgröße | Ausgangsstand | Messbuild |
|---|---:|---:|
| Größter Schritt beim automatischen Einklappen (`fold`) | 76,1 px | 25,4 px |
| Erster Schritt beim manuellen Öffnen (`fold`) | 128,0 px | 2,6 px |
| Weder Status noch Antwort beim ersten Wort (`detail`) | 183 ms | 0 ms |
| Bilder mit neuem Text während der chinesischen Sätze (`text`) | 0 | 81 |
| Schreibzugriffe auf `data-lit` bei 68 Listenpunkten | 4.860 | 278 |
| Lange Bildabstände bei 68 Listenpunkten | 32 von 425 | 1 von 385 |

Beim Einklappen lag der längste Bildabstand in beiden Fassungen bei
16,8 ms. Den Unterschied zeigt hier die Strecke pro Bild. Im Messbuild
hatten alle elf Fälle bei beiden Breiten ohne Drosselung zusammen 8.124
Bildabstände, davon keiner über 16,8 ms. Bei CPU-Faktor 4 lagen 15 von
4.049 Abständen über dem Anderthalbfachen des Medians. Den längsten
Abstand von 66,6 ms gab es beim Abschluss der Antwort mit 28 Links.
Wie viel Weg nach einer Pause in einem Bild zusammenkommt, prüfen
`tests/js/chat-scroll.test.mjs` und `tests/js/stream-reveal.test.mjs`
zusätzlich mit künstlichen Bildabständen von 33,3 bis 196 ms.
