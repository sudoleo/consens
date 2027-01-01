# Die Windows-Prüfung nennt die übrig gebliebene Datei nicht

- Status: neu
- Bereich: Tests
- Bremse: mittel

**Passiert:** Auf Windows ARM waren Installation, Kopplung, Reparatur und Rückkehr zur vorherigen Fassung erfolgreich. Die Prüfung nach dem Entfernen brach nach 20 Sekunden ab. Aus dem Fehler geht nicht hervor, welcher der drei Pfade noch vorhanden war.

**Belege:** 2027-01-01, `desktop/tests/installation.mjs:162`, „Error: waited in vain: () => !fs.existsSync(start) && !fs.existsSync(entry) && !fs.existsSync(path.join(root, "node"))“.

Die zusätzliche Diagnose zeigte im nächsten Lauf als einzige verbliebene Datei `node.exe` im Laufzeitordner. Die genaue Ursache ist offen.
