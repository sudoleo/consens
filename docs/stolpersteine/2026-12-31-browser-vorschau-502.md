# Die lokale Vorschau bleibt gelegentlich leer

- Status: neu
- Bereich: Browser
- Bremse: niedrig

**Passiert:** Im Chat-Browser lud dieselbe lokale Testseite einmal vollständig und einmal ohne einzelne Skripte oder Stile. Nach erneutem Öffnen war der Dialog sichtbar. Die Ursache ist unklar.

**Belege:** 31.12.2026, `act_on_page` nach `start_project`, zweimal `GET /static/js/modal-dialog.js → 502`. Beim ersten Laden über die einzelnen Stylesheets fehlten auch CSS-Dateien. Die Vorschau lief über einen lokalen Python-Testserver.

01.01.2027, beim Öffnen einer lokalen Vorschau mit einzelnen Stylesheets über `act_on_page` meldete der Browser `GET /css/settings-memory.css → 502`. Die Helferansicht war sichtbar.
Beim erneuten Öffnen fehlte auch `GET /js/field-bar.js → 502`, dadurch blieb die Leiste leer.
