# Die Prüfung eines Bilds beim Scrollen meldet je nach Lauf unterschiedliche Maße

- Status: neu
- Bereich: Tests
- Bremse: mittel

**Passiert:** Auf dem Mac erwartete die Prüfung eines Zwischenbilds im Browser 700 × 500 Pixel. Sie erhielt 1400 × 1000 Pixel.

**Belege:** Am 01.01.2027 auf GitHub in `tests/connect/screen.test.mjs:253` innerhalb der Prüfung ab Zeile 224. Meldung `Expected values to be strictly deep-equal`. Derselbe Test mit denselben Connect-Dateien bestand im vorherigen Mac-Lauf und in der lokalen Änderungsprüfung.

Vermutete Ursache: Ein scharfes Bild zeichnet die Seite kurz mit doppelter Punktzahl. `connect/screen.mjs` lässt Filmbilder danach 100 ms aus (`RESTORED`). Auf einem ausgelasteten Mac meldet der Browser auch später noch ein solches Bild unter der gewöhnlichen Größe.

**Vorschlag:** Die Bildfolge mit Zeitpunkt und Auflösung beim Übergang vom Scrollen zum Standbild prüfen.
