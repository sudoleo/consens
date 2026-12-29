# Tippen bei laufender Antwort

Die lokale Messprobe ist für einen Vergleich auf demselben Gerät gedacht.
Der Dateiname hält sie aus der regulären Testsuche heraus. Für einen eigenen
Lauf im Repository unter macOS mit eingerichtetem Browser-Testprofil genügt

```sh
pwsh ./dev.ps1 check browser -TestPath tests/e2e/measure_stream_typing.py
```

Der Aufruf prüft den Build und verwendet die gemeinsame Emulator-Warteschlange.
Die Probe schreibt je Messfenster einen Datensatz und einen auf Paint und
EventTiming beschränkten Trace nach `test-results/stream-typing/`. Ein weiterer
Lauf überschreibt die Dateien. Nur Ergebnisse eines vollständig bestandenen
Laufs verwenden.

## Aufbau

- Gebautes `/app`, lokaler Testserver, simuliertes Konto, zwei gespeicherte
  Chats, Agent-Modus und eingeschaltete Textanimation. Der Browser erhält
  synthetische SSE-Ereignisse über einen ReadableStream am Fetch-Aufruf.
  Die Anwendung verarbeitet sie selbst. Keine Anfragen an Modellanbieter.
- Vier frische Browserkontexte im selben Chromium-Prozess. Erst ohne, mit,
  dann mit, ohne laufende Antwort. Identische Frage und Einleitung. Ohne
  Stream ist die Antwort vor Messbeginn abgeschlossen. Mit Stream folgt ab
  Messbeginn alle 50 ms ein Textstück aus einer festen Folge mit Markdown
  und Absatzwechseln. Die Textlänge wird jede Sekunde geprüft.
- 6.000 Zeichen Entwurf und zwei kleine lokale Textdateien. In 30 s tippt
  Playwright per Tastatur 150 Zeichen an das Ende. Das Raster von 200 ms
  erhält pro Zeichen einen festen Versatz von 0 bis 78 ms, damit die
  Tastendrücke verschiedene Phasen des Streams und der Bildfolge treffen.
  Nach der letzten Taste wartet die Probe auf zwei Bildzeitstempel, damit
  Chromium die Messungen auch bei einem verspäteten Tastendruck abschließt.
  Text, Dateinamen, Anzahl der Eingaben und Laufzustand werden geprüft.
- P95 ist der 143. Wert der 150 aufsteigend sortierten Zeiten je Fenster.
  Der Chromium-Trace liefert für alle 150 `keydown`-Ereignisse am Eingabefeld
  die EventTiming-Daten. `processingStart − timeStamp` misst die Wartezeit
  bis zum Beginn der Ereignisverarbeitung. `duration` misst vom Tastendruck
  bis zur nächsten von Chromium gemeldeten Darstellung. Diese Zeit enthält
  auch die Verarbeitung und das Warten auf den Frame. Sie ist eine Annäherung
  an die Sichtbarkeit des Zeichens auf einem echten Display. Der Trace erfasst
  auch kurze Ereignisse unter der Schwelle des PerformanceObserver.
  Der Browser meldet lange Hauptthread-Aufgaben ab 50 ms.
- MutationObserver zählen Änderungen an Attributen, Text und Kindknoten.
  Die Befehlssuche wird vor der Messung einmal geöffnet und geschlossen.
  Die eingeklappte Seitenleiste enthält die separat gezählte Chatliste.
  Zusätzlich erfasst die Probe die geschlossene Seite „Alle Chats“ und den
  leeren, ausgeblendeten Verlauf früherer Nachrichten im aktuellen Chat.
  Als Gegenprobe dient der Antworttext.
- Chromium ordnet Paint-Ereignisse über ihre Knoten-ID zu. Gezählt werden
  Treffer in den bei Messbeginn erfassten Teilbäumen. Übergeordnete Paints
  können mehrere Bereiche betreffen. Neu erstellte Knoten bleiben bei dieser
  Zuordnung außen vor. Null Treffer belegen deshalb keine vollständige
  Abwesenheit von Zeichenarbeit oder JavaScript-Berechnungen.

## Messung vom 26.12.2026

Stand `eabfc7c48466a80b34981e7e78a0e512c5c64fd0`, Apple M6, macOS 27.2.1,
Playwright 1.64.0, Chromium 156.0.8078.4 headless, 1280 × 820 CSS-Pixel.
Die vier Messfenster dauerten je 30,001 bis 30,011 s. Die Tabelle zeigt
P95 in Millisekunden. „Bis Verarbeitung“ ist die Wartezeit am Anfang,
„bis Darstellung“ die Gesamtdauer ab Tastendruck.

| Fenster | Stream | Bis Verarbeitung | Bis Darstellung | DOM-Änderungen Seitenleiste | DOM-Änderungen Antwort | Paints gesamt |
|---|---|---:|---:|---:|---:|---:|
| 0 | aus | 0,172 | 5,664 | 0 | 0 | 300 |
| 1 | an | 0,123 | 19,349 | 0 | 1.371 | 1.825 |
| 2 | an | 0,563 | 20,233 | 1 | 1.373 | 1.832 |
| 3 | aus | 0,220 | 12,097 | 0 | 0 | 300 |

Alle 600 Tastendrücke hatten je eine eigene Interaktions-ID und eine
Eingabe. Jedes Fenster endete mit dem erwarteten Text von 6.150 Zeichen
und beiden Anhängen. Der Antworttext wuchs bei je 600 Textstücken von
23 auf 4.001 bzw. 4.016 Zeichen. In beiden Kontrollen blieb er bei 23.
Keine langen Aufgaben, JavaScript-Ausnahmen oder HTTP-Fehler im Messfenster.
Die Vorläufe mit abgelehnten Nebenanfragen des Testkontos sind ausgeschlossen.

Die einzige Änderung der geschlossenen Seitenleiste betraf Kindknoten
außerhalb der Chatliste. Chatliste, Befehlssuche, „Alle Chats“ und der
ausgeblendete Verlauf hatten jeweils null DOM-Änderungen. Keinem der
geschlossenen Bereiche wurde ein Paint direkt zugeordnet. Beim Eingabefeld
waren es jeweils 150. Auch das Antwort-Element selbst hatte trotz Wachstum
keine direkten Paint-Treffer. Die Zahl der DOM-Änderungen ist daher hier
der aussagekräftigere Beleg gegen einen laufenden Neuaufbau der Sidebar.

## Einordnung

Mit Stream stieg die P95 bis zur Darstellung in beiden Paaren, um 13,685
und 8,136 ms. Bereits die Kontrollen streuen um 6,433 ms. Das zeigt eine
Richtung, erlaubt aber keine genaue Prognose für andere Geräte. Die
Wartezeit vor der Verarbeitung lag in allen Fenstern unter 0,6 ms am P95.
Es gibt keinen Hinweis auf einen Neuaufbau der geschlossenen Bereiche
pro Textstück. Aus der Messung lässt sich die Ursache der längeren
Gesamtdauer nicht bestimmen.

Ich empfehle, die geschlossenen Bereiche unverändert zu lassen. Als Nächstes
mit mittlerer Priorität auf einem langsameren Gerät die Zeit zwischen
Eingabeverarbeitung und Darstellung untersuchen, einmal mit und einmal ohne
Textanimation. Die Probe erfasst weder eine physische Tastatur und Anzeige
noch Mobilgeräte, größere Chatbestände, aktive Helfer oder echte Netzlast.
Andere Prozesse auf dem Mac waren nicht kontrolliert. Der Entwurf nutzt das
[Limit von zwei Anhängen](../static/js/attachments.js). Der verwandte Fall
R-C31 mit drei Anhängen bleibt damit offen.

## Kontrollmessung im integrierten Build

Auf Basis von `72f2f535c`, Chromium 156.0.8078.4,
`app.c8146834580d.js`, vor der zusätzlichen Fokuskorrektur im Modellmenü.
Das Menü blieb während der Messung geschlossen. Die vier Fenster dauerten
je 30,002 bis 30,007 s.
In jedem Fenster blieben alle 150 eingegebenen Zeichen und beide Anhänge erhalten.
Die Tabelle zeigt das 95. Perzentil in Millisekunden.

| Fenster | Stream | Bis Verarbeitung | Bis Darstellung | DOM-Änderungen Seitenleiste | DOM-Änderungen Antwort | Paints gesamt |
|---|---|---:|---:|---:|---:|---:|
| 0 | aus | 0,135 | 10,579 | 1 | 0 | 301 |
| 1 | an | 0,184 | 18,869 | 0 | 3.200 | 1.849 |
| 2 | an | 0,121 | 19,179 | 1 | 3.120 | 1.842 |
| 3 | aus | 0,120 | 4,832 | 0 | 0 | 300 |

Die Chatliste, die Befehlssuche, „Alle Chats“ und der verborgene Verlauf
blieben in allen vier Fenstern unverändert. Keine lange Aufgabe ab 50 ms.
Die Antwort wuchs in beiden Streams auf 4.016 Zeichen. Davon unabhängig
zählte der Beobachter am Antworttext 1.826 bzw. 1.744 Änderungen an
`data-lit` für die Textanimation. Ohne diese Attributänderungen bleiben
1.374 bzw. 1.376 DOM-Änderungen. Wegen der unterschiedlichen Basis und
der Streuung der Kontrollen eignet sich der Vergleich mit der ersten Messung
nicht als Nachweis eines Geschwindigkeitsgewinns.

## Leseposition während des Nachladens

Die [Geometrieprüfungen](../tests/e2e/test_chat_reading_geometry.py) im selben
Chromium messen die Verschiebung in CSS-Pixeln. Beim Einklappen einer
langen Frage bewegte sich der erste Antwortabsatz mit und ohne reduzierte
Bewegung um 0,375 px. Beim Öffnen der Helferleiste mit nachgeladener Schrift
blieb der gemessene Absatz bzw. der Abstand zum Chatende unverändert.
Nach dem Laden eines Bildes ohne gespeicherte Größe verschob sich der Absatz
um 0,4375 px, auch nach einer eigenen Scrollbewegung. Am Chatende änderte
sich der Abstand um 1 px. Die Grenze liegt in jedem Fall bei 2 px.

Bei simuliertem Tastaturwechsel blieb der Absatz während der mehrzeiligen
Eingabe stehen. Nach einem eigenen Scrollen um 240 px gab es keine
nachträgliche Korrektur. Das Verhalten auf einem echten iPhone bleibt zu prüfen.
