# Die Prüfung der Anleitung endet vor dem zweiten Scrollen

- Status: neu
- Bereich: Tests
- Bremse: mittel

**Passiert:** Bei hoher Last endete die Wartezeit von 80 ms, bevor die Anleitung nach dem Laden erneut zum Abschnitt gescrollt hatte. Die Einzelprüfung mit derselben Anleitung bestand.

**Belege:** Am 01.01.2027 meldete Vitest in `tests/js/connect-guide.test.mjs:41` „AssertionError: expected 1 to be greater than 1“. `static/js/connect-guide.js:19` wartet auf zwei Animationsbilder.

**Vorschlag:** Die Prüfung kann auf diese beiden Bilder warten und dann die Position vergleichen.
