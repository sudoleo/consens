# Die lokale Vorschau bleibt gelegentlich leer

- Status: neu
- Bereich: Browser
- Bremse: niedrig

**Passiert:** Im Chat-Browser lud dieselbe lokale Testseite einmal vollständig und einmal ohne einzelne Skripte oder Stile. Nach erneutem Öffnen war der Dialog sichtbar. Die Ursache ist unklar.

**Belege:** 31.12.2026, `act_on_page` nach `start_project`, zweimal `GET /static/js/modal-dialog.js → 502`. Beim ersten Laden über die einzelnen Stylesheets fehlten auch CSS-Dateien. Die Vorschau lief über einen lokalen Python-Testserver.
