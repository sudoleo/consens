# `check changed` überspringt die Backend-Tests, wenn die Unterschrift von Connect noch fehlt

- Status: neu
- Bereich: Tests
- Bremse: mittel

**Passiert:** Auf einem Zweig mit neuer, noch nicht unterschriebener Connect-Version bricht `check changed` nach den Connect-Tests ab. Die ausgewählten Backend-Tests laufen dann nicht, und die Meldung sagt das nicht. Die Unterschrift gibt es nur auf dem dafür vorgesehenen Rechner.

**Belege:** 30.12.2026, „Connect release signature missing or invalid. Run npm run build:connect on the signing computer.“ aus `tests/connect/update.test.mjs`, 3170 andere Connect-Tests bestanden. In `dev.ps1` steht der Schritt „Signed program for own plans“ vor `Invoke-BackendTests`.
Am 30.12.2026 blieben beim Prüfen der Weboberfläche gegen `origin/main` alle 62 ausgewählten Backend-Testdateien aus. Der Vergleich mit dem gemeinsamen Entwicklungszweig erfasste nur 36 davon.
Am 30.12.2026 endete auch der Lauf zur Ordnerwahl vor den Backend-Tests mit derselben Meldung. 3185 Connect-Tests bestanden, einer wurde übersprungen.

**Vorschlag:** Die Backend-Tests vor dem Connect-Schritt starten oder am Ende nennen, was nicht mehr lief.
