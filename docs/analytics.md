# Analytics (Umami): welches Event was bedeutet

Stand 2026-11-11. Tracking-Code: `templates/partials/analytics.html` (Snippet,
Website-ID) und `static/js/analytics-opt-out.js` (Selbst-Ausschluss,
Bot-Filter, Kampagnen-Parameter, `open_app`). App-Events laufen über
`window.trackUmamiEvent` (`static/js/app-bootstrap.js`), das Schlüssel wie
`question`/`email` und Werte mit `@` verwirft. Unter `/app` ersetzt
`consensioBeforeSend` den Seitentitel (dort steht die Frage, `setAppTitle`)
durch „consens.io app“ — Fragetexte gehen nie an Umami.

## Ein eigenes Abo einrichten

`connect-funnel.js` zählt pro geöffneter Einrichtung im selben Tab jeden Schritt
einmal. Der Arbeitsspeicher der Seite hält den aktiven Vorgang und getrennt
davon eine noch ausstehende erste erfolgreiche Abo-Antwort nach Abschluss
(Agent, Status `ok`). Eine neue, abgebrochene Einrichtung löscht diese
Erwartung nicht. Nach einem weiteren Abschluss zählt die nächste passende
Antwort einmal. Updates zählen außerhalb der Einrichtung nicht mit.

Bei der regulären Desktop-Übergabe verbraucht der zweite Tab den einmaligen
Downloadvermerk des gleichen Kontos. Schließen und Neuladen des Ausgangstabs
beenden die Übergabe nicht. Schließt jemand nur den Dialog, meldet der
offene Tab nach Ablauf der 15 Minuten einen Abbruch, sofern das Programm die
Übergabe nicht übernommen hat. Der Rückweg über das lokale Programm setzt
die Zählung beim nächsten Schritt fort. Die lokale Seite bleibt bei einer
Ablehnung im Programm außerhalb von consens.io. Ohne Rückkehr kann deshalb
ein Abbruch fehlen. Es gibt keine eigene Messkennung. Ohne Downloadvermerk,
bei Kontowechsel oder Gerätewechsel gibt es keine solche Zuordnung.
Die Zahlen beschreiben Vorgänge und erreichte Schritte. Daraus lässt sich
keine Abschlussquote pro Person ableiten. Die letzte Meldung beim Schließen
eines Tabs ist nicht garantiert.

| Umami-Ereignis | Schritt |
|---|---|
| `app_connect_opened` | `opened` |
| `app_connect_plan_chosen` | `plan_chosen` |
| `app_connect_download` | `download` (Klick) |
| `app_connect_line` | `line` (Zeile übernommen) |
| `app_connect_computer` | `computer_connected` |
| `app_connect_access_decided` | `access_decided` |
| `app_connect_provider_ready` | `provider_ready` |
| `app_connect_setup_done` | `setup_done` |
| `app_connect_first_answer` | `first_answer` |
| `app_connect_exit` | am weitesten erreichter Schritt, dazu Fehlergruppe |

Der Dialog meldet Schritte über `App.connectFunnel.step(name)`, Fehler über
`error(code)` und das Schließen über `close()`. Nur Abbrüche vor dem Abschluss
tragen die letzte Fehlergruppe seit dem letzten Schritt (`pairing`, `access`,
`provider`, `models`, `offline`, `limit`, `download` oder `unknown`).
`system` steht für den Browser (`windows`, `mac`, `linux`, `mobile`, `other`).

Erst im vorhandenen Umami-Hook, nach den Ausschlüssen, gehen diese festen
Werte an `POST /api/connect-funnel`, ohne Cookies, Anmeldung oder Referrer.
Bei blockiertem Tracker, Widerspruch, DNT oder GPC zählt die Seite nichts.
Der Server akzeptiert nur feste Kategorien und keine Abbrüche für
`setup_done` oder `first_answer`. Pro Minute gelten 30 Meldungen pro
IP und zusätzlich 120 insgesamt je Limiter-Instanz. Der Server erhöht in Firestore
`ops_metrics/connect-YYYY-MM-DD` je System den UTC-Tageszähler
`steps.<Schritt>` oder `exits.<Schritt>.<Fehlergruppe>`. Keine Einzelereignisse,
Konto- oder Rechnerkennungen. `GET /api/admin/connect-funnel` summiert in der
Admin-Übersicht die letzten 14 UTC-Tage einschließlich heute. Fehlendes steht
als Strich da. Die anonymen Meldungen sind keine Abrechnungsdaten.

## Die Kern-Events (für Auswertungen und Funnels)

Diese sechs reichen für fast jede Frage. Sie haben in jedem Modus dieselbe Form.

| Event | Bedeutet | Daten |
|---|---|---|
| `open_app` | Klick von einer öffentlichen Seite in die App | `from` (landing, share, benchmark, model-pulse, …), `place` (welcher Knopf), `demo` |
| `signup` | neues Konto | `method` (google, email) |
| `login` | Anmeldung mit bestehendem Konto | `method` (google, email = Passwort, email_link = Link aus der Mail) |
| `ask` | eine Frage wurde abgeschickt | `mode` (agent, consensus, compare), `follow_up`, `files`, `reasoning`, `source` (typed, example, pasted, link), `after_login` (nur `true`: die Frage, die ein Gast vor dem Anmelden abgeschickt hat) |
| `answer` | dieser Lauf ist fertig (einmal pro Lauf) | `mode`, `status` (ok, partial, failed) |

Der Weg zur ersten Frage als Umami-Funnel:
`/` (Seite) → `open_app` → `signup` → `ask`.
Seit 2026-10-15 tippen Gäste und melden sich beim Senden an
(`static/js/composer-invite.js`), deshalb genauer:
`open_app` → `app_guest_send` → `signup`/`login` → `ask` mit `after_login`.
`source` sagt, woher der Text kam: `example` = eine Beispielfrage unter dem
leeren Feld, `pasted` = ein eingefügter Text ab 200 Zeichen (meist eine fremde
KI-Antwort zum Prüfen), `link` = eine Frage aus `/app#q=` oder von Siri und Kurzbefehlen (Suchkürzel,
Kurzbefehl; seit 2026-11-16), sonst `typed`.
Erfolgsquote eines Modus: `answer` mit `status=ok` ÷ `ask` mit demselben `mode`.
Ein vom Nutzer abgebrochener Lauf sendet `ask`, aber kein `answer`; ein vom
Server abgelehnter (Kontingent, belegter Dienst) endet in beiden Modi mit
`answer` `status=failed`. Ein nach abgerissenem Stream wiederhergestellter Lauf
zählt normal mit `ok`/`partial`.

`signup` per E-Mail zählt die angeforderte Mail auf dem Tab „Sign up“ (das
Backend verrät aus Datenschutzgründen nicht, ob die Adresse schon ein Konto
hatte). Seit 2026-11-16 meldet ein Klick auf den Link in der Mail an:
`auth_link_result` mit `status: success` und `first: true` ist die erste
Anmeldung eines Kontos (dafür kein zweites `signup`), mit `first: false`
folgt `login` mit `method: email_link`. Wie viele E-Mail-Registrierungen
ankommen: `auth_link_result` (`first: true`) ÷ `signup` (`method: email`).
Google unterscheidet neu/bestehend über die Zeitstempel des Kontos.

## Detail-Events (Diagnose, nicht für Funnels)

Laufen unverändert weiter, damit die Kurven seit Mai 2026 durchgehen:

- `app_query_started` / `app_query_completed` / `app_query_blocked` /
  `app_query_canceled`: nur die alten Pipeline-Läufe (Consensus/Vergleich),
  nicht der Agent. Ausnahme: `app_query_canceled` feuert auch, wenn ein
  Agent-Lauf über den Senden-/Stopp-Knopf abgebrochen wird (gemeinsamer
  Knopf in `query-send.js`). `app_query_completed` fehlt, wenn Consensus automatisch
  startet — dafür gibt es `app_consensus_completed`. Ersetzt durch `ask`/`answer`.
- `app_consensus_started` / `app_consensus_completed`: der Consensus-Schritt
  einer Pipeline (auch manuell nachgestartet).
- `app_consensus_insights_rendered`: Qualitätsmessung der Markierungen
  (wie viele Claims im Text verankert wurden). Feuert bei jedem Anzeigen,
  auch beim Öffnen eines Bookmarks — keine Nutzungszahl.
- `app_new_comparison`: Klick auf „New comparison“.
- `app_guest_send` (seit 2026-10-15, `source`): ein Gast drückt Senden; die
  Frage bleibt gespeichert, der Registrierungsdialog öffnet
  (`auth_modal_open` mit `source: composer`).
- `app_starter_used` (seit 2026-10-15, `starter`, `guest`): Klick auf eine
  Beispielfrage. Sie füllt nur das Feld; ob daraus eine Frage wurde, zeigt
  `ask` mit `source: example`. `starter` ist der Schlüssel der kuratierten
  Frage (seit 2026-10-16 drei pro Seitenaufruf aus
  `app/services/starter_questions.py::CURATED_STARTERS`, bis dahin heat_pump,
  ibuprofen, vat), `check` oder `predicted` (aus den neuesten Chats des Kontos
  vorhergesagt, seit 2026-10-16). Vergleich: Anteil `predicted` an den Klicks
  angemeldeter Konten.
- `app_memory_hint` (`action`: shown, dismissed) und `app_auto_memory_on`
  (`source: hint` beim Einschalten aus dem Hinweis unter einer Agent-Antwort,
  `first_run` aus dem Dialog vor der ersten Frage, ohne `source` aus Settings):
  wie viele den Gedächtnis-Hinweis sehen und annehmen.
- `app_first_run` (`view`: answer, doubts, all; `memory`: true/false): was neue
  Konten im Dialog vor der ersten Frage wählen (`first-run.js`).
- `app_stream_buffered` (seit 2026-10-08, ohne Daten): einmal pro Agent-Lauf,
  wenn das Netz den Antwort-Stream zurückhält (Firmen-Proxy, Virenscanner) und
  die App den Fortschritt stattdessen per Polling holt (`agent-live.js`).
  Zählt, wie viele Läufe ohne diesen Fallback nur „Thinking…“ gezeigt hätten;
  ins Verhältnis zu `ask` mit `mode=agent` setzen. Bis 2026-11-05 zählte auch
  ein langsamer Serverstart mit (die 5 s Stille liefen ab dem Senden, seitdem
  ab den Antwort-Headern): Werte davor sind zu hoch.
- `app_stream_resumed` (seit 2026-10-08, ohne Daten): einmal pro Agent-Lauf,
  wenn der Antwort-Stream wirklich tot war (Fehler, 45 s ohne Byte oder Tab nach
  über 20 s Stille zurück), der Lauf aber auf dem Server weiterlief und die App
  ihm per Polling folgt.
- `app_run_resumed` (seit 2026-10-08, ohne Daten): eine nach einem Neuladen
  wieder aufgenommene, noch laufende Agent-Nachricht.
- `app_viewport_panned` (seit 2026-11-01, `top` = `visualViewport.offsetTop`,
  `inset` = `innerHeight − visualViewport.height`, `visible`, `layout`, in
  CSS-Pixeln): einmal pro Seite, wenn Safari ohne Tastatur das sichtbare Stück
  länger als 0,7 s verschoben oder verkürzt stehen lässt (nach der Tastatur
  einer anderen App über der Seite, etwa beim Teilen an WhatsApp); der
  Composer folgt dann um `top` (`composer-keyboard.js`). Belegt, ob dieser
  Zustand die gemeldeten zu hoch stehenden Composer erklärt, und welcher der
  beiden Werte ihn trägt.
- `app_diagram` (seit 2026-11-11, `kind`, `outcome`): einmal je Diagramm
  einer Antwort, die gerade geschrieben wird (`diagram-render.js`), nie beim
  Öffnen eines gespeicherten Chats. `kind` ist Mermaids Name der Diagrammart
  (`flowchart`, `sequence`, `pie`, `xychart` …, sonst `other`) oder `svg`
  für ein SVG-Bild (seit 2026-11-20), nie ein Wort des Modells. `outcome`:
  `drawn` (gezeichnet), `mended` (erst gezeichnet, als alle Beschriftungen in
  Anführungszeichen standen), `syntax` (Mermaid oder der Browser konnte den Block
  nicht lesen, er bleibt Code), `refused` (Bild-Form, leer, zu lang oder ein
  SVG mit Entitäten) oder `load` (Mermaid kam nicht an). Nutzung: Anzahl ins Verhältnis zu
  `answer` mit `mode=agent` setzen; Fehlerquote: `syntax` an allen. Eine
  Antwort, die ohne Stream ankommt (gepufferte Verbindung), zählt nicht mit.
- `app_shape` (seit 2026-11-13, `kind`): einmal je Form einer Agent-Antwort,
  die gerade geschrieben wurde, sobald ihr Text feststeht (`agent-chat.js`
  `countShapes`), nie beim Öffnen eines gespeicherten Chats und nie je
  Stream-Stück. `kind`: `figures` (Kennzahlen), `facing`
  (Gegenüberstellung), `timeline`, `bars`, `pick` (Balken mit einer
  hervorgehobenen Zeile, zusätzlich zu `bars`) oder `steps`
  (`answer-shapes.js`). Nutzung: Anzahl je Form ins Verhältnis zu `answer`
  mit `mode=agent` setzen, vorher und nach dem Faktsatz im Agent-Prompt.
- `app_question_link` (seit 2026-11-16, `filled`, `guest`): jemand kam über
  `/app#q=…` (Suchkürzel aus `/opensearch.xml`, Kurzbefehl, Lesezeichen),
  einmal pro Seitenaufruf, oder während die App offen war (`hashchange`).
  `filled: false`: ein Entwurf oder Text im Feld blieb stehen. Die Frage
  selbst geht nie mit (Fragment, `consensioBeforeSend` schneidet es ab).
  Was daraus wurde, zeigt `ask` mit `source: link`.
- `app_run_notify` (seit 2026-11-16, `source`: offer, settings; `result`:
  granted, denied, default, off, unreachable): Systemmeldungen für fertige Läufe
  (`run-notify.js`). `offer` ist das Wort in der Live-Zeile eines Laufs über
  20 s, `settings` der Schalter; `default` heißt, die Frage des Browsers wurde
  geschlossen, `off` der Schalter ausgeschaltet, `unreachable` ein Handy, das
  sich beim Push-Dienst nicht anmelden ließ. Die Meldungen selbst zählt
  nichts (sie entstehen, während niemand auf die Seite schaut).
- `app_answer_copied` (seit 2026-11-16, ohne Daten): Klick auf „Copy“ unter
  einer Agent-Antwort, der die Zwischenablage erreichte (`answer-copy.js`).
  `app_message_edit` (ohne Daten): der Stift an der neuesten eigenen
  Nachricht legte sie zurück ins Feld (`agent-chat.js`). `app_share_sheet`
  (ohne Daten): der öffentliche Link ging über das Teilen-Menü des Systems
  hinaus (`share-dialog.js`, nicht beim Schließen des Menüs). Nutzung: ins
  Verhältnis zu `answer` mit `mode=agent` bzw. zu `app_share_created` setzen
  (Produkt-Audit 2026-11-16, Punkte 1 und 7).
- `app_updated` (seit 2026-10-15, `reopened`: ob ein gespeicherter Chat wieder
  geöffnet wurde): ein offenes App-Fenster hat einen neuen Deploy selbst
  geladen (`app-update.js`). Zeigt, wie oft Nutzer sonst auf einem alten Build
  sitzen geblieben wären.
- `auth_*`: jeder einzelne Anmeldeversuch mit Ergebnis und Fehlercode. Für
  den Anmeldelink (seit 2026-11-16): `auth_link_requested` und
  `auth_link_request_result` (`status`) auf dem Tab „Log in“ („Email me a
  link instead“), `auth_link_result` beim Öffnen des Links (`status`:
  `confirm` = ein anderer Browser fragt „Log in as …?“, `success` mit
  `first`, `invalid` = abgelaufen/benutzt, `error`, `already_signed_in`).
  Wie viele die Frage stehen lassen: `confirm` ohne folgendes `success`.
- `landing_*`, `benchmark_*`, `pulse_*`, `consensus_engine_*`, `hub_*`,
  `share_*`, `topic_open`: die einzelnen Knöpfe der öffentlichen Seiten.
  `open_app` fasst die App-Einstiege davon zusammen.

## Seit 2026-10-07 nicht mehr gesendet

`app_bookmark_saved` (feuerte pro gespeicherter Modellantwort, bis zu sieben
Mal pro Frage), `app_sidebar_toggle`, `app_sidebar_section_toggled`,
`app_theme_changed`, `app_account_menu_toggled`. Ihre alten Zahlen bleiben in
Umami lesbar.

## Was nicht in die Zahlen kommt

- **Der Betreiber:** Sobald `/user_status` `is_admin` meldet, setzt die App
  `localStorage['umami.disabled']`. `?notrack=0` schaltet das Gerät bewusst
  wieder ein (und merkt sich das), `?notrack=1` wieder aus.
- **Bots mit Webdriver/Headless-Kennung** senden nichts.
- **Bots mit einem Bildschirm, den kein Gerät hat** senden nichts
  (`BOT_SCREENS` in `analytics-opt-out.js`, seit 2026-11-11). Sie steuern ein
  echtes Chrome ohne Webdriver-Flag, melden aber das Fenster, mit dem sie
  gestartet wurden:
  - `1280x1200`: die Welle aus Singapur und China seit Mitte September 2026
    (Chrome auf Windows 10, `en-US`, kein Referrer, genau eine Share- oder
    Topic-Seite). 541 der 823 Sitzungen in den 30 Tagen bis 2026-11-11.
  - `800x600` (Chrome ohne Anzeige, 36), `1280x1280` und `1366x1366`
    (Rechenzentren, 13), `1600x1200` mit Android-Kennung (China, 15).
  - `0x0`: ein Browser-Fenster, das niemand sieht (eigene Automatisierung).

  Keine dieser Sitzungen außer `0x0` hatte in den 30 Tagen ein Event, fast
  alle genau einen Seitenaufruf. Die Cloud-Netze der 1280x1200-Welle weist
  zusätzlich der Server ab (`docs/codebase-map.md`, „Crawler“); der Filter
  hier fängt, was aus anderen Netzen kommt. Taucht eine neue Welle auf, zeigt sie sich
  wieder als ein Land mit lauter Ein-Seiten-Besuchen: in Umami unter
  Sessions die Bildschirmgröße ablesen und in `BOT_SCREENS` nachtragen, wenn
  kein echtes Gerät sie hat.
- **Lokale Server**: `data-domains` lässt nur consens.io zu.

Was trotzdem durchkommt: Bots aus Rechenzentren mit glaubwürdigem Bildschirm
(US-Serverstädte, Linux, eine Seite ohne Aktion). Zahlen von Mitte September
bis zum Filter im November 2026 enthalten die Welle noch: dort mit
`Country ≠ Singapore` arbeiten.

## Kampagnen messen

`data-exclude-search` entfernt die Query aus jeder URL (Token in Mail-Links).
Zurückgeholt werden nur `utm_source`, `utm_medium`, `utm_campaign`,
`utm_content`, `utm_term` und `ref`. Jeder geteilte Link (LinkedIn, HN,
Mails) bekommt deshalb z. B. `?utm_source=linkedin&utm_campaign=post-2026-10-14`;
die LinkedIn-App verschluckt sonst den Referrer und alles landet unter „direct“.
