# Die Browserhilfe meldet einen sichtbaren Knopf als verdeckt

- Status: neu
- Bereich: Browser
- Bremse: niedrig

**Passiert:** In der lokalen Vorschau scheiterte ein Klick per Elementreferenz auf „Was passiert auf dem Mac?“. Der Klick auf die Mitte desselben Textes an derselben Stelle funktionierte direkt danach.

**Belege:** 31.12.2026, `act_on_page`, Auflösung 390 × 754, `Step 1 (click) did not work: e13 is covered by something else.` Der Knopf war eine `.connect-link` im offenen Dialog.
