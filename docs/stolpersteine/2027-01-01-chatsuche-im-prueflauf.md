# Die Chatsuche fällt im gemeinsamen Prüflauf durch und besteht einzeln

- Status: neu
- Bereich: Tests
- Bremse: mittel

**Passiert:** Auf dem stark belegten Mac schlug ein Test der Chatsuche bei `dev.ps1 check changed` fehl. Im selben Klon bestand die unveränderte Prüfung einzeln.

**Belege:** Am 01.01.2027 in `tests/connect/consens_chats.test.mjs:37` erschien „✖ one search finds chats of this computer and of consens, and says where each lies and from when it is“. In Zeile 43 war die Liste der Anfragen leer (`actual: []`). Einzeln meldete Node „pass 1“ und „fail 0“.

**Vorschlag:** Die Antwort des lokalen Testservers und die Wartezeit unter paralleler Last prüfen.
