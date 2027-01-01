# Der Worktree-Test sieht den abgebrochenen SSH-Prozess noch

- Status: neu
- Bereich: Tests
- Bremse: mittel

**Passiert:** Während des Browserlaufs schlug in der Connect-Suite die unmittelbare Prüfung fehl, ob der nachgebaute SSH-Prozess nach dem Abbruch verschwunden ist. Der Test und die beteiligten Module für Git und das Prozessende sind gegenüber main unverändert.

**Belege:** 31.12.2026, `tests/connect/tree.test.mjs:209` meldete `AssertionError [ERR_ASSERTION]: Missing expected exception.` Der gleiche Test bestand einzeln je dreimal auf main und dem Integrationsstand. Der Zeitpunkt der Prozessfreigabe als Ursache ist eine Vermutung.

01.01.2027, GitHub auf macOS, derselbe Test in `tests/connect/tree.test.mjs:211` meldete nach der Wartezeit von fünf Sekunden `Missing expected exception.`

**Vorschlag:** Messen, wann der Prozess nach dem Signal verschwindet und ob der Test ein noch laufendes Programm von einem bereits beendeten Prozess unterscheiden kann.
