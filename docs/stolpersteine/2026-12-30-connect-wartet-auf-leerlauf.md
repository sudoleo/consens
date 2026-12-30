# Beim Warten auf ein Update bleibt unklar, was den Neustart aufhält

- Status: neu
- Bereich: Connect
- Bremse: hoch

**Passiert:** Auch nach dem Beenden einer Antwort und Neuladen der Seite lief noch die ältere Fassung. Bei mehreren aktiven Chats ist unklar, was noch abgeschlossen werden muss. Sogar die Statusfrage selbst kann den Leerlauf verhindern.

**Belege:** Am 30.12.2026 meldete der lokale Status weiterhin 1.16.4 bei bereits angebotener 1.16.9 und keinen begonnenen Download. In `connect/work.mjs`, Zeilen 86–90, hängen Download und Neustart von der Auslastung ab. Der genaue Grund je Gerät fehlt im Status.

**Vorschlag:** Die verbleibenden Gründe direkt bei der verfügbaren Version zeigen. Einen Wechsel nach Abschluss der laufenden Arbeiten vormerken und neue Aufträge bis dahin zurückstellen können.
