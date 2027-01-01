# Das Aufräumen hat auch den Bildzuschnitt angehalten

- Status: neu
- Bereich: Chat
- Bremse: niedrig

**Passiert:** Ein Shell-Aufruf für einen Fensterausschnitt und das anschließende Entfernen seiner eigenen temporären Eingabedatei wurde als Ganzes abgewiesen. Der Zuschnitt und einfaches Löschen ohne Erzwingen klappten getrennt.

**Belege:** 2027-01-01, Meldung beim Werkzeugaufruf: „rm -f style commands are not permitted. Use a safer approach“. Quelle der Einschränkung unbekannt.
