# Ein frischer Klon committet ohne die Prüfungen vor dem Commit, und nichts sagt es

- Status: neu
- Bereich: Regeln
- Bremse: niedrig

**Passiert:** Die Regeln verlangen den pre-commit-Hook und verbieten `--no-verify`. In einem
eigenen Klon für parallele Arbeit fehlt `core.hooksPath`, und alle Commits gehen still ungeprüft durch.

**Belege:** 2027-01-02, `git hook run pre-commit` im Klon: „cannot find a hook named pre-commit“.
Nur `dev.ps1 update` setzt die Einstellung (`dev.ps1:443`), `dev.ps1 check changed` prüft sie nicht.

**Vorschlag:** `dev.ps1 check changed` setzt sie ebenfalls oder weist darauf hin.
