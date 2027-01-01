# iPhone-App

Die App verbindet die SwiftUI-Tab-Leiste und den Chat-Kopf mit einem nativen
UIKit-Textfeld. Eine gemeinsame `WebPage` für `https://www.consens.io/app`
zeigt den Verlauf, die Nachrichten, die Modellwahl und die Prüfung.
iOS übernimmt außerdem die Anmeldung mit Apple und Google, Dateien und Fotos, externe Links
in Safari, Teilen, Tastatur und Erscheinungsbild. Von außen führen
Siri, Kurzbefehle, das Menü des App-Symbols und geöffnete Dateien hinein.
Geteiltes aus anderen Apps nimmt eine Erweiterung an. Später kommen
Universal Links dazu.

Warum kein SwiftUI-Nachbau: Außer `/api/v1` hat keine Route einen festen
Vertrag (SSE-Frames ohne Schema, Modelllisten nur im HTML von `/app`,
Fehlertexte übersetzt erst der Browser). Eine App aus dem Store bleibt
monatelang auf alten Ständen, jede dieser Stellen würde eingefroren. Die
Hülle hat genau einen neuen Vertrag, die Brücke (unten).

## Einrichten

- Xcode 27.2 mit der iOS-27.2-Simulatorplattform (`xcodebuild
  -downloadPlatform iOS`) und akzeptierter Lizenz (`sudo xcodebuild -license
  accept`; ohne sie scheitern auf dem Mac auch `git` und `python3`).
- Kein Paketmanager, keine Fremdabhängigkeit: nur Apple-Frameworks.
- `ios/Consens.xcodeproj` in Xcode öffnen, Schema `Consens`, ein iPhone-
  Simulator, Run. Ein Konto in Xcode braucht erst ein Gerät oder TestFlight
  (Team: `DEVELOPMENT_TEAM` in `ios/Config/Base.xcconfig`).

## Aufbau

```
ios/Consens.xcodeproj     Projekt mit synchronisierten Ordnern: neue Dateien ändern die .pbxproj nicht
ios/Config/               xcconfig (Base, Debug, Release, Ziele), Info.plist (Herkunft, Google-Client, Schlüsselbund- und App-Gruppe), Entitlements
ios/Consens/              App: Hülle, Brücke, Dialoge, Dateiauswahl, Abdeckung und Offline-Bild, Tastatur, Texte, Assets
ios/ConsensWidget/        Widget „Übersicht“ für Home- und Sperrbildschirm (unten, „Das Widget“) und die Live-Anzeige
ios/ConsensShare/         „consens“ im Teilen-Menü anderer Apps (unten, „Aus anderen Apps teilen“)
ios/ConsensTests/         Tests in der App (Brücke gegen das echte native-bridge.js, Schlüsselbund des Widgets)
ios/ConsensUITests/       XCUITest mit eigenem App-Start und lokalem Eingabefeld
ios/ConsensKit/           Swift-Package mit der Logik, ohne Simulator testbar (swift test)
ios/.swift-format         Format: 4 Leerzeichen, 120 Zeichen
static/js/native-bridge.js   die Web-Seite der Brücke
```

- **Strenge Einstellungen** (`ios/Config/Base.xcconfig`): iOS 26 als
  Minimum (SwiftUI `WebView`/`WebPage`), Swift 6, `SWIFT_STRICT_CONCURRENCY
  = complete`, Warnungen als Fehler, Standard-Isolation `MainActor`. Xcode
  27.2 lässt manche Concurrency-Warnungen trotz `-warnings-as-errors` durch;
  `scripts/check_ios.py` fängt sie (unten).
- **Eine Kennung** (`CONSENS_BUNDLE_ID` in `ios/Config/Base.xcconfig`,
  `io.consens.app`): Daraus folgen die Bundle-IDs von App (gleich), Widget
  (`.widget`), Teilen-Erweiterung (`.share`) und Tests (`.tests`, `.uitests`),
  die Schlüsselbund-Gruppe
  `CONSENS_KEYCHAIN_GROUP` = `$(AppIdentifierPrefix)$(CONSENS_BUNDLE_ID).shared`
  und die App-Gruppe `CONSENS_APP_GROUP` = `group.$(CONSENS_BUNDLE_ID)`.
  Ein anderer Wert auf der Kommandozeile baut eine zweite App, die nichts mit
  der ersten teilt („Veröffentlichen“).
- **Entitlements** (`ios/Config/Consens.entitlements`,
  `ios/Config/ConsensWidget.entitlements`): beide `keychain-access-groups`
  mit dieser einen Gruppe. Dort legt die App den Schlüssel des Widgets ab,
  dort liest ihn das Widget. Beide Info.plist nennen dieselbe Gruppe als
  `ConsensKeychainGroup`; App und Widget lesen sie beim Start
  (`OpsKeychainGroup`). Fehlt sie oder ist sie leer, bricht der Start ab wie
  ohne Herkunft, statt still im eigenen Schlüsselbund zu suchen.
- **App-Gruppe nur für Geteiltes:** App und Teilen-Erweiterung
  (`ios/Config/ConsensShare.entitlements`) haben sie, das Widget nicht. Beide
  Info.plist nennen sie als `ConsensAppGroup`. Anders als die
  Schlüsselbund-Gruppe ist sie bei Apple registriert, das erledigt Xcode beim
  Signieren („Veröffentlichen“). Fehlt sie, ist nur das Teilen aus. Das Widget
  braucht sie nicht: Die letzten Zahlen (`ops-snapshot.json`) und eine Pause
  (`ops-pause.json`) schreibt und liest nur es selbst, im Cache-Ordner seines
  eigenen Containers.
- **ConsensKit**: `AppConfig` (Herkunft prüfen: nur HTTPS, HTTP nur für
  `localhost`), `HostPolicy` (wohin eine Navigation geht), `Bridge` (Nachrichten
  lesen und beantworten, Dateinamen säubern), `GoogleSignIn` (Googles
  Anmeldung mit PKCE, ohne Netz testbar), `KeyboardMotion` (was die
  Tastatur der Seite sagt), `Entrance` (die Wege von außen in die App),
  `AppearanceMemory` (das letzte Theme oder „wie iOS“), `StartPage` (das
  aufgehobene Dokument des Starts), für das Widget
  `OpsSnapshot`, `OpsFormat`, `OpsAccess`, `OpsStores`, `OpsWidgetState`,
  `WidgetAccess` und `AppLink`. App und Widget bleiben dünn.
- **App**: `Shell` (die `WebPage`, ihre Phase: abgedeckt, bereit,
  offline oder Dienst nicht erreichbar), `ShellView`, `Router` (`NavigationDeciding` nach `HostPolicy`),
  `BridgeHandler` (`WKScriptMessageHandlerWithReply`), `Dialogs`
  (`alert`/`confirm`/`prompt` und `<input type="file">`), `FilePicker`,
  `Presenter` (Teilen-Sheet, Safari-Sheet, Alerts), `WebSignIn`
  (`ASWebAuthenticationSession`), `GoogleLogin` (Token-Tausch), `AppleLogin` (Apples Sheet), `OfflineView` (`Cover`
  und das Offline-Bild), `WebViewHost` (die `WKWebView` hinter SwiftUIs
  `WebView` und was die App an ihr einstellt), `KeyboardRelay`, `TransparencyRelay`,
  `NetworkWatch`, `StartPages` (die aufgehobene Seite), `AppTabBar`, `Shortcuts` (App Intents) und `Door`
  (was von außen kommt, bis die Hülle es nimmt).
- **Icon, Zeichen und Farben** erzeugt `scripts/render_brand_assets.py` aus
  `static/brand` und `static/css/variables.css` (`AppIcon.png` 1024 px,
  `Mark.imageset/mark.svg`, `LaunchMark.imageset` für den Startbildschirm,
  die Farbsätze `Ink`, `Ground`, `AccentColor` der App und den Katalog
  `ios/ConsensWidget/Assets.xcassets` mit Zeichen, `Ink`, `Ground`, `Agree`,
  `Partial`, `Dispute`, je hell und dunkel); nicht von Hand ändern
  ([brand.md](brand.md)).

## Herkunft und Navigation

- Die App lädt **`https://www.consens.io`**, nicht `consens.io`: Die nackte
  Domain antwortet mit 301 auf `www` (`DEFAULT_PUBLIC_SITE_URL` in
  `app/core/site.py`), und eine andere Herkunft öffnet die App in Safari.
  `ConsensBaseURL` in `ios/Config/Info.plist`.
- `HostPolicy.target`: die eigene Herkunft im obersten Frame bleibt in der
  App; jede andere Seite, und alles, was ein neues Fenster will
  (`target="_blank"`, `window.open`, auch eigene Seiten), öffnet ein
  Safari-Sheet. `mailto:`/`tel:`/`sms:`/`facetime:` gehen an iOS. `blob:`,
  `data:` und Downloads im obersten Frame sind gesperrt: Dateien laufen über
  die Brücke. Frames in der Seite (Vorschau, Seiten im Chat) bleiben bei den
  Regeln der Seite.
- Der User-Agent endet auf `ConsensApp/<Version>`. Er ist nur zum Erkennen in
  Logs da; gespeichert wird er nicht. Das Web entscheidet nie nach ihm.
- Ohne Verbindung oder bei einem Fehler der ersten Seite zeigt die App ein
  eigenes Bild mit „Erneut versuchen“ statt einer weißen Seite (unten,
  „Der Start“).
- Die App bleibt im Hochformat (`Consens.xcconfig`): Quer ließe die Tastatur
  vom Chat keine Zeile übrig.
- Ränder: Die WebView ignoriert nur die Tastatur-Safe-Area
  (`.ignoresSafeArea(.keyboard)`). Mit `.ignoresSafeArea()` wären die
  CSS-`env(safe-area-inset-*)` 0 und der Kopf läge unter der Statusleiste.

### Gegen einen lokalen Server

Eine Debug-Build liest `CONSENS_BASE_URL` aus der Umgebung (eine
Release-Build nie). Im Simulator teilt die App das `localhost` des Macs:

```bash
SIMCTL_CHILD_CONSENS_BASE_URL=http://localhost:8000 xcrun simctl launch --terminate-running-process booted io.consens.app
```

In Xcode dasselbe unter Scheme → Run → Environment Variables. Den Server dafür wie in
[testing.md](testing.md) isoliert starten (`MOCK_LLM=1`, `MOCK_AUTH=1`,
Emulator-Projekt `demo-…`): sonst spricht ein lokaler Server mit dem
Prod-Firestore.

## Der Start

Das erste Bild von `ShellScene` ist schon `ShellView` mit dem Eingabefeld und,
wenn es einen gibt, dem gemerkten Start. Erst die `.task` der Szene erzeugt
`Shell` samt `WebPage` (rund eine Zehntelsekunde) und startet sofort die
Navigation. Die Ansichten bleiben dabei dieselben.
Schon `App.init` fragt den Datenspeicher von WebKit nach den Cookies: Damit
startet dessen Netzprozess, auf den sonst der Prozess der Seite wartet.
Entsteht dagegen die `WebPage` schon in `App.init`, kann UIKit unter iOS 27.2 beim
ersten Tipp ins Eingabefeld in der Gestenerkennung abbrechen. Auch eine
später gestartete Navigation schützt davor nicht. `@State` hält die Hülle
über weitere Aufrufe derselben Szene hinweg. Das Aufräumen alter Anhänge
läuft im Hintergrund.

- **Startbildschirm** (`UILaunchScreen` in `ios/Config/Info.plist`): die
  Farbe `Ground` und das Zeichen in der Mitte, 56 pt breit
  (`LaunchMark.imageset`, Tinte auf hell, Kreide auf dunkel).
- **Abdeckung** (`Cover` in `OfflineView.swift`): dieselbe Fläche mit dem
  Zeichen an derselben Stelle (`Cover.markWidth`, `test_brand_assets.py`
  hält beide gleich). Ohne gemerkten Start steht sie über der WebView, bis
  die Seite `ready` sagt. Kopf und Leiste stehen schon darunter, damit ihr
  Glas nicht erst beim Ausblenden entsteht. Dauert es länger als 1,3
  Sekunden, erscheint ein kleines Fortschrittsrad unter dem Zeichen. Über
  der Abdeckung ist das native Eingabefeld bereits bedienbar. Senden und
  Anhänge warten auf die Freigabe durch die Seite. Zwei Animationsframes
  nach Einrichtung des Web-Felds wartet `native-bridge.js` höchstens 150 ms
  auf die erste Rückmeldung von `App.nativeChat`, dann noch zwei Frames,
  bis die Seite ohne ihre Web-Bedienelemente gemalt ist, und meldet
  `ready`. Sonst blitzt beim Ausblenden die Web-Startseite auf. Mit `ready`
  erreichen Gesten und VoiceOver auch die Seite. Die Abdeckung blendet
  in 120 ms aus, bei „Bewegung reduzieren“ verschwindet sie sofort. Kommt kein `ready` (eine ältere
  Seite, ein Fehler im Skript), fällt sie spätestens 4 s nach dem Commit
  (`Shell.coverLimit`). Das Zeichen gehört nur zum Startbildschirm und zur
  Abdeckung.
- **Gemerkter Start** (`StartMemory`, UserDefaults `consens.start.v1`):
  Statt der Abdeckung stehen ab dem ersten Bild Modellname, Prüferzeile und
  Leiste vom letzten leeren Start. Gespeichert werden Sprache, Modell,
  Prüfertext, Anbieterkürzel, Gast und ob es den temporären Chat gibt, nie
  ein Text, ein Chat oder ein Konto. Er gilt auch nach einer Unterhaltung,
  sobald der Chat darin nicht mehr von selbst aufgeht (`ChatMemory`). An- oder
  Abmeldung hinter einer anderen Ansicht und der Entwurf eines Gasts
  löschen ihn. `Shell.start` hält ihn, bis die Seite bereit ist und ein
  Modell nennt, dann wechselt alles in einem Schritt. Nennt sie keines,
  endet er nach 1 s (`Shell.startLimit`) oder mit dem nächsten Tipp. Kopf und
  Prüferzeile nehmen bis dahin keinen Tipp an, ein Tipp auf die Leiste
  wartet auf die Seite. Nach 1,3 Sekunden erscheint das Fortschrittsrad in
  der Mitte. Bei einem Fehler, einem Widget-Link und nach einem beendeten
  Web-Prozess steht dort die Abdeckung.
- **Aufgehobene Seite** (`StartPage` in ConsensKit, `StartPages.swift`): Der
  Start lädt nicht den Server, sondern das Dokument von `/app`, das der Server
  zuletzt geschickt hat, mit dessen Headern (`load(simulatedRequest:)`, also
  dieselbe Herkunft, dieselbe Sicherheitsrichtlinie). Skripte und Stile kommen
  wie immer aus dem Zwischenspeicher von WebKit. So hängt der Start nicht am
  Netz, auch nicht nach einem Deploy.
  - **Was:** nur `/app` (auch mit `#chat=…`), Status 200, mit
    `Content-Security-Policy` und Build. Das Dokument nennt kein Konto. Cookies
    des Servers fallen weg. Eine Datei im Cache-Ordner, ohne Backup, gültig
    drei Tage und nur für dieselben Sprachen des iPhones.
  - **Auffrischen:** Nach jedem `ready` und bei der Rückkehr in die App
    (höchstens alle 10 Minuten) fragt die App den Server neu, allein mit dem
    Cookie `consens_lang`. Vor dem ersten Speichern und bei neuen Bundles
    lädt sie auch die später nötigen Gruppen aus `#laterGroups` in WebKits
    Cache (höchstens vier Abrufe zugleich, niedrige Priorität). Bei einem
    Buildwechsel kommen die übrigen Startdateien dazu. Erst wenn die Abrufe
    gelingen, ersetzt das Dokument das alte. Der erste Start nach einem
    Deploy kann also noch den vorigen Stand zeigen. `app-update.js` lädt
    einen erkannten neuen Build nur im Hintergrund und im Leerlauf. Bei
    einem Entwurf oder wenn iOS die Seite vorher anhält, kann das ausbleiben.
    Eilige Korrekturen müssen auch für offene ältere Seiten serverseitig greifen.
  - **Wenn sie nicht taugt:** Bei `ready` prüft die App die Sprachwahl
    gegen das Cookie und alle gehashten JS- und CSS-Bundles aus `/static/dist/`
    mit `only-if-cached` ohne Netzwerk. Bei einer Abweichung oder Lücke lädt
    sie vor der Freigabe die Seite vom Server. Fehlt der Seite ein Skript oder Stil
    (`StartWatch`, in eigener Skript-Welt) oder sagt sie bis zum Fall der
    Abdeckung nicht `ready`, wird sie gelöscht und der Server gefragt. Ein
    zweiter beendeter Web-Prozess binnen einer Minute und **Erneut versuchen**
    fragen gleich den Server. Ohne Netz steht das Offline-Bild wie sonst.
- **Theme vor der Seite:** Abdeckung, Statusleiste und Fenster zeigen bis
  zum ersten `appearance` der Seite das zuletzt gemeldete Theme
  (`AppearanceMemory`, UserDefaults `consens.appearance.v1`); vor der ersten
  Meldung das des Systems. Den Startbildschirm selbst malt iOS vor dem
  ersten Code der App und nur im Theme des Systems: Ist das System hell und
  die Seite dunkel, steht beim Kaltstart erst der helle Startbildschirm,
  dann blendet iOS in ~0,3 s auf die dunkle Abdeckung über. Das erste Bild
  der App ist schon dunkel; ein früheres `traitOverrides` an der Szene
  (ausprobiert) ändert daran nichts. Eine feste Farbe des Startbildschirms
  verlöre im häufigeren Fall (Seite folgt dem System), also bleibt es so.
- **Beendeter Web-Prozess** (iOS räumt ihn unter Speicherdruck ab, meist im
  Hintergrund): dieselbe Abdeckung steht über der leeren Seite, bis sie
  wieder `ready` sagt.
- **Wenn die Startseite fehlt**, bleibt die App bedienbar. `Router` fängt für
  die gerade angeforderte Startadresse HTTP-Fehler und leere Antworten
  (204, 205) vor dem Anzeigen ab. Das Zeitlimit der Anfrage beträgt 15 Sekunden.
  Meldet `NetworkWatch` bei einem Verbindungsfehler kein Netz, erklärt die App
  unter „Keine Verbindung“, dass sie es von selbst wieder versucht. Sonst
  steht dort „consens ist nicht erreichbar“. Nach dem ersten Commit der
  Navigation bleiben Frames und Vorschauen Sache der Seite. Reißt die
  Verbindung im Chat ab, bleibt der Chat sichtbar.
- **Erneut versuchen** (von Hand oder mit dem Netz) lädt, was zuletzt gewollt
  war (`Shell.address`): den Chat einer Mitteilung oder den, in dem der
  Prozess der Seite endete, nicht den Startbildschirm. Die Taste bleibt über
  dem Home-Indikator in Daumenreichweite.
  Die Texte wachsen mit Dynamic Type. Bei wenig Höhe rücken sie nach oben,
  bei Bedarf entfällt das Zeichen und nur der Text scrollt.
  Ein Tipp gibt einen leichten Impuls. Kehrt das Netz zurück
  (`NWPathMonitor`, nur der Wechsel von keinem zu einem Weg), versucht es
  die App von selbst, ohne Impuls, ebenso wenn sie wieder nach vorne kommt.
  Beim Laden bleibt der Knopf mit einem Fortschrittsrad stehen, bis die Seite
  bereit ist oder der Versuch scheitert.

## Die WebView als App

Was die App an der `WKWebView` hinter SwiftUIs `WebView` einstellt
(`WebViewHost.swift`; SwiftUI reicht sie nicht heraus, `WebViewAnchor`
sucht sie im Fenster):

- **Berührung und Bildrate.** `WebViewTuning` belässt die Zustellung und
  das Abbrechen von Berührungen bei WebKit. Insbesondere bleiben
  `delaysContentTouches` und die Verzögerungsregeln der Scrollgeste
  unverändert. UIKit koordiniert dort ausstehende Gesten. Brückenantworten
  und Tastaturmeldungen laufen erst nach dem synchronen Callback.
  `CADisableMinimumFrameDurationOnPhone` erlaubt Core Animation auf ProMotion
  höhere Bildraten. `ChatScroll.swift` fordert mit `CADisplayLink` höchstens
  120 Hz und bei langsameren Displays deren maximale Rate an. Die tatsächliche
  Rate bestimmen iOS und WebKit. Nach dem Senden und beim Mitlesen übergibt
  die Seite das geänderte Ziel einmal. Die Scrollansicht bewegt sich auch
  während WebKit ankommende Schritte zeichnet. `ChatTravel` nutzt die nächste
  Bildzeit und erhält die Geschwindigkeit bei weiterwachsendem Ziel. Die
  Bewegung ruht an der tatsächlichen Inhaltsgrenze und endet bei eigener
  Geste, einem Ansichtswechsel oder am Ziel. Während der Chat nach einem
  Wisch ausrollt, darf nur ein bewusstes Senden die Bewegung übernehmen.
  Die Seite bleibt für die
  Leseposition zuständig und übernimmt bei abgelehnter Anfrage.
- **Die Seite bewegt sich nur auf und ab.** Zur Seite gibt sie nie nach
  (`alwaysBounceHorizontal = false`, die Seite ist nie breiter als der
  Bildschirm): ein schräger Wisch zieht sie nicht von den Rändern weg. Auf
  und ab federt sie an beiden Enden weich nach wie eine iOS-Liste;
  Kopfleiste und Composer stehen dabei still. `bounces` lässt die App, wie
  WebKit es hat: WebKit setzt `bouncesHorizontally`/`Vertically` bei jeder
  Aktualisierung aus der `overscroll-behavior` der Seite, die Seite sagt
  also selbst, wo sie nachfedert. Der leere Startbildschirm federt nicht
  (`html.is-start-at-rest`, components-input.css; die Seiten darüber wie Geplant schon),
  mit offener Tastatur schon: Erst dieses Nachfedern lässt die Scroll-View
  dem Finger folgen, und nur dann nimmt ein Zug nach unten die Tastatur mit
  (`keyboardDismissMode`). Hinter der Seite liegt `Ground`
  (`underPageBackgroundColor`, Fenster), nie Schwarz.
- **Vom Verlauf in den Chat** öffnet die Seite einen gemerkten Chat direkt
  unter der Liste an seiner Lesestelle. Bei langen Antworten baut sie
  zunächst nur die nächsten Nachrichten auf. Nach dem ersten Bild reagiert
  die Seite für 600 ms auf Größenänderungen. Eine Berührung beendet das
  Nachführen sofort. Beim Senden gleitet der Chat bis zu 200 ms. Wenn die
  Seite länger als 50 ms kein Bild zeichnen konnte, geht es im zuletzt
  gemessenen Bildtakt weiter. Ohne Messung rechnet die Seite mit 16 ms.
  Das gilt auch beim Nachführen einer
  laufenden Antwort. Über mehrere Bildschirme hinweg gleiten nur die letzten 120 px.
  Bei der Sprungtaste scrollt iOS selbst (rund 0,3 s, höchstens der letzte
  Bildschirm), im Takt des Displays und auch, während die Seite rechnet
  (`ChatRideTests.swift`).
  Kommen beim Senden schon neue Zeilen, folgen sie im Tempo der laufenden
  Antwort, auch im letzten Bild der Bewegung. Unter einem Finger bleiben die
  ersten Worte stehen. Ein Tipp lässt sie weiterlaufen, ein Ziehen lässt
  die Lesestelle beim Finger. Beim Ausrollen weit vom Ende prüft die Seite
  den Platz für die sichtbare Sprungtaste erst wieder bei einer Größen-
  oder Fokusänderung.
- **Ein gesperrter Chat rutscht nicht weiter.** Legt sich der Verlauf (oder
  ein anderes Blatt) über den Chat, sperrt die Seite ihr Scrollen
  (`html.is-held`). Der Schwung der `WKScrollView` läuft trotzdem weiter, auf
  dem Gerät auch ohne Ende, und solange nimmt iOS jeden Tipp in der Seite als
  „Schwung anhalten“: Keine Zeile öffnet sich. Ein Skript kann ihn nicht
  beenden. `GlideStop` (`WebViewHost.swift`) hält ihn an, beim nächsten
  Schritt des Schwungs nach der Sperre und wenn die Seite `covered` meldet.
  `testAPageHeldInItsGlideStandsAndTakesTaps` prüft das.
- **Kein Zoom, keine Link-Vorschau, keine Zurück-Geste:**
  `webViewMagnificationGestures(.disabled)`, `webViewLinkPreviews(.disabled)`,
  `webViewBackForwardNavigationGestures(.disabled)`; der Wisch vom linken
  Rand gehört der Seite (Drawer). Bilder zoomt `image-zoom.js` selbst.
- **Statusleiste und Home-Indikator** folgen `appearance` ohne Verzug
  (`preferredColorScheme`). Steht das Theme auf „Automatisch“
  (**Profil › Anzeige › Erscheinungsbild**, `App.theme.choice`), meldet die Seite `system`:
  Die App gibt das Schema frei, und Seite, Leiste und Tastatur wechseln mit
  iOS. Ohne eigene Wahl gilt „Automatisch“, gespeichert wird nur eine Wahl.
- **Beendet iOS den Prozess der Seite**, öffnet die App den Chat wieder, der
  zu sehen war (`chat` in `chat-controls`, `/app#chat=<id>`: Die Kennung
  erreicht keinen Server). Ohne `chat` stünde danach der Start da. Den Entwurf
  bringt die Seite selbst zurück, auch wenn iOS die ganze App beendet hat
  (`tab-keep.js`). Endet der Prozess binnen einer Minute öfter
  als dreimal (`Shell.endLimit`), lädt die App nicht weiter: Es steht „consens
  ist nicht erreichbar“ da, und **Erneut versuchen** öffnet den
  Startbildschirm statt desselben Chats.
- **Beendet iOS die ganze App**, beginnt sie mit dem Chat, in dem sie verlassen
  wurde, wenn das höchstens eine Stunde her ist (`ChatMemory`, UserDefaults
  `consens.chat.v1`, nur Kennung und Zeit; `Shell.leftForeground` schreibt,
  `Shell.start` liest). Danach, aus einem neuen Chat oder aus Watches steht
  der leere Start da. Ein Widget-Link, „Neuer Chat“ am Symbol und eine
  Mitteilung gehen vor. Gehört der Chat zu einem anderen Konto oder ist er
  gelöscht, zeigt die Seite den Start (`chat-address.js`).
  Solange ein Chat oder eine andere Seite unterwegs ist
  (`Shell.opensElsewhere`), zeigt die App nur die Abdeckung und kein
  Startfeld; Feld und Chat kommen zusammen.
- **Tippen auf die Statusleiste** scrollt die Scroll-View der WebView nach
  oben (`scrollsToTop` bleibt an). Der Thread scrollt im Dokument, nicht in
  einem eigenen Kasten; ein innerer Scroll-Bereich (ein Blatt) folgt dem
  Tippen nicht.

## Navigation in der App

`ShellView` zeigt `AppTabBar` über der Seite. `AppNavigation.Tab.allCases` bestimmt die Reihenfolge
für Tasten und Ziehen von links nach rechts. Auf „Verlauf“ folgen „Chat“, „Geplant“ und „Profil“.
Die Startansicht bleibt „Chat“. Eine sichtbare `AppNavigation`
zeigt die Leiste, `ready` macht sie bedienbar. Beim Laden eines anderen
Dokuments verwirft `Shell` diesen Zustand mit `.committed`. Ein älterer
Webstand kann dadurch seine eigenen Bedienelemente weiter verwenden.

- Die Seite meldet den vordersten Bereich und ihre Sprache (Deutsch oder
  Englisch). Die Auswahl folgt damit auch dem Öffnen per Wischgeste oder
  Link. Ein Tipp markiert den Tab sofort und fordert über das abbrechbare
  Ereignis `consens-native:navigate` mit `detail.tab` einen Wechsel an. Die
  Seite nimmt ihn mit `preventDefault()` an, dann bleibt die Markierung bis
  zu ihrer nächsten Meldung. Lehnt sie ab oder ist sie älter, fällt die
  Markierung nach 350 ms zurück (`Shell.landingLimit`). Vor `ready` wartet
  der letzte Tipp in der App. `native-navigation.js` prüft die Vordergrundansicht
  erneut und bedient die vorhandenen Schalter. Liegt die Anmeldung beim
  ersten Tipp noch aus, wartet die letzte Wahl auf `DOMContentLoaded`.
  Eine begonnene Eingabe oder ein Dialog hat Vorrang.
- Beim Ziehen über die Leiste folgt die Markierung dem Finger. Ein
  Auswahl-Impuls bestätigt den Übergang in ein anderes Feld. 5 pt Spiel
  verhindern Flattern an einer Grenze. Nur die Markierung folgt jedem
  Pixel. Sie gleitet auch beim Loslassen genau in der Tabmitte zur
  Ruhegröße zurück. Erst beim Loslassen wechselt die
  Seite. Abseits der Leiste oder zurück im Ausgangsfeld bleibt sie stehen,
  auch der Fokus. Den Impuls gibt immer die App, `detail.previewed` hält
  deshalb bei jedem Tipp den zweiten im Web zurück.
  VoiceOver meldet immer die von der Seite bestätigte Auswahl.
- `chat` zeigt den Entwurf oder die zuletzt geöffnete Unterhaltung.
  Die leere Vergleichsvorschau gehört wie der Agent zum Start. Dort
  fokussiert erneutes Tippen das Feld, ohne auf die Seite zu warten.
  `history` zeigt
  Chats und Suche, `watches` die Seite „Geplant“, `profile` die Übersicht
  der Einstellungen mit dem Konto. Erneutes Tippen auf diese drei Bereiche
  scrollt nach oben. Der Wechsel zwischen Chat und Watches ersetzt im
  iPhone-Fenster den aktuellen Verlaufseintrag, damit ein ausstehendes
  Browser-Zurück keinen schnellen zweiten Wechsel rückgängig macht.
  Profil blendet an Ort und Stelle über. Zwischen Chat und Verlauf gleitet
  die Liste wie die Seiten der Einstellungen und Projekte mit dem langen
  Auslauf von iOS (`--dur-page`, `--ease-slide` in `foundation.css`). `inert` und Fokus lassen den
  ganzen Chat und jede Zeile neu berechnen. Sie folgen deshalb erst nach dem
  ersten Bild der Bewegung (`reachOnlyFront` in `app-init.js`). Aus demselben
  Grund behält `body` bei offenem Verlauf sein `touch-action`
  (`native-navigation.css`). Solange die nächste Ansicht lädt, bleibt die
  bisherige stehen. Erst dann ersetzt Watches die Liste oder Profil
  blendet darüber ein. Zurück aus dem Profil füllt der Verlauf schon beim
  ersten Bild die ganze Breite. Zurück aus Watches steht der Chat ohne Einblenden da.
  Profil und Verlauf dunkeln
  den Chat beim Wechsel nicht ab. Eingabefeld und Kopfzeile des Chats gehen
  mit dem Tipp auf einen anderen Tab (`Shell.showsChat`), nicht erst mit der
  Meldung der Seite. Zurück blenden sie in 120 ms ein und nehmen dabei schon
  Tipps an, auch wenn die Seite den Wechsel ablehnt. Der gemerkte Start
  bleibt stehen, solange noch keine Seite dahinter liegt. Das ausgeblendete
  Eingabefeld behält seinen Abstand zur Leiste, bis der nächste Chat seine
  Position vorgibt.
- **Profil** zeigt den Tarif und das übrige Tageskontingent des Kontos.
  Ein fehlender oder veralteter Wert bleibt verborgen. **Abbrechen**
  beendet die Suche im Profil. Unterseiten haben eine eigene Zurück-Taste
  mit dem Ziel als VoiceOver-Beschriftung. Die Tabs bleiben auf der
  Übersicht erreichbar, solange die Tastatur geschlossen ist.
- **Projekte** haben im Verlauf keine Zeile. Der Eintrag „Projekte“ darüber zeigt
  Punkt, Ring oder Haken, wenn eins jemanden braucht, arbeitet oder fertig ist.
- **Eine Liste über ihren Anfang hinaus nach unten ziehen** fragt nach Neuem
  (`native-pull.js`): Verlauf, Aufgaben, Projekte und „Alle Chats“ gleichen mit
  dem Server ab (`App.accountLine.refresh`), Geplant lädt die Watches neu. Die
  Listen bleiben auch ohne das aktuell. iOS bewegt die Liste, die Seite liest
  nur die negative Scrollposition. Ab 84 px gibt es einen leichten Impuls und
  die Anfrage, nach dem Loslassen hält ein Streifen den Ring, bis die Antwort
  da ist, mindestens 0,6 s. Antwortet niemand, sagt es ein Hinweis.
- **Eine Chatzeile im Verlauf nach links ziehen** zeigt daneben Anheften,
  Löschen und Erledigt (`native-list-swipe.js`): dieselben Aktionen wie im
  Menü der Zeile, mit derselben Rückfrage oder demselben „Rückgängig“. Weit
  nach links gezogen bleibt nur Erledigt stehen (mit einem kurzen Tippen in
  der Hand), und Loslassen erledigt den Chat.
  **Die Bewegung macht iOS:** Jede Zeile in Reichweite ist ein eigener
  Scrollbereich mit festen Ruhepunkten (`native-navigation.css`). So läuft sie
  mit der Bildrate des Displays, auch wenn die Seite gerade rechnet. Skripte
  bekommen von WebKit auf einem 120-Hz-iPhone nur rund 60 Bilder pro Sekunde
  ([WebKit-Fehler 294338](https://bugs.webkit.org/show_bug.cgi?id=294338)).
  Auffangen, Zurückziehen und Ausrollen brauchen deshalb keinen eigenen Code.
  Ring, Haken und die beiden zurücktretenden Tasten hängen über
  `animation-timeline: scroll()` am Ort der Zeile.
  Kann die App den Ring noch nicht laden, bleiben die Aktionen mit den
  Symbolen aus dem Menü bedienbar, bis die Leiste wieder geschlossen wird.
  Kleine Schwankungen an der Schwelle lösen keinen zweiten Impuls aus. Ein
  Tipp auf Erledigt schiebt die Zeile mitsamt den drei Tasten aus dem Bild,
  beim weiten Wisch geht nur der Haken mit. Danach schließt die Liste die
  Lücke. Auch beim Löschen mit Rückgängig gleitet die Zeile nach links. Muss
  das Löschen bestätigt werden, bleibt sie sichtbar. Beim Anheften schließt
  sich die Leiste auf dem Weg zum neuen Platz.
  Senkrecht scrollt die Liste. Ein Tipp daneben oder ein Tabwechsel schiebt
  die Zeile zurück. Im Browser schließt derselbe Zug das Menü.
- **Ein Chat aus dem Verlauf** kommt ohne Sprung: Die Liste steht still, bis
  die Seite dahinter gezeichnet ist, und gleitet dann vom Anfang an hinaus
  (`historySlides` in `firebase.js`). Der Chat entsteht erst, wenn sie läuft.
  Baut die Seite ihn vorher auf, fehlt im ersten Bild schon die halbe
  Strecke. Gewartet wird zwei Bilder lang: Nach einem steht die Seite oft noch
  nicht auf dem Schirm, und der erste Schritt nimmt bis zu 40 % des Wegs. Die
  Ladezeilen verblassen, und was der Schirm vom Chat zeigt, steigt Absatz für
  Absatz 14 px hoch und blendet ein (`chatArrives` in `firebase.js`). Ein Chat,
  der sofort da ist, blendet nur kurz ein. Das gilt auch,
  wenn hinter der Liste Geplant, Aufgaben oder Projekte steht: Dort fehlt
  `native-chat`, deshalb fragt `inNativeChat` zusätzlich nach
  `native-tabs-ready`. Mit „Bewegung reduzieren“ steht er
  gleich da.
- **Die Seiten im Profil** gleiten von rechts herein, die Seite darunter zieht
  ein Stück mit (`settings-phone.js`). Die Bewegung wartet, bis die neue Seite
  gezeichnet ist. Bis dahin stehen beide per `style.transform` am Start: Von
  einer frisch erzeugten, angehaltenen `animate()`-Bewegung zeigt WebKit
  manchmal zuerst ein späteres Bild, und die Seite springt zurück. Die
  gewählte Zeile bleibt so lange getönt. Der Seitenkopf ist im Profil höher
  als auf den Unterseiten, deshalb behält jede Seite beim Gleiten die Höhe, in
  der sie zu sehen war. `.settings-layout` schneidet mit `overflow: clip`: Bei
  `hidden` rollte WebKit die Seite zum Textfeld, das den Cursor bekam, und sie
  stand bis zum Ende neben dem Schirm.
- **Eine Projektseite** kommt und geht genauso (`slide` in `projects-page.js`):
  Beide Seiten stehen am Start, bis die neue gezeichnet ist.
- **Eine geplante Aufgabe** (`watch-dashboard.js`) öffnet im selben Tempo.
  Aufgabe, Ziel und Zeitplan kommen als eigene Seite von rechts
  (`turnDetail`). Ein Finger vom linken Rand nimmt die Aufgabe zurück
  (`native-page-back.js`), aber nicht beim Bearbeiten (`data-turns-back`
  fehlt dann): Dort ginge Getipptes verloren.
  Hinter der Tastatur steht beim Bearbeiten eine deckende Fläche, sonst
  scheint die Liste durch.
- **Hilfe, Geteilte Links und Archivierte Chats** kommen wie die Seiten im
  Profil von rechts, mit Zurück links und dem Finger vom linken Rand. Es sind
  eigene `<dialog>`; `native-page-back.js` setzt `html.native-page-turns`,
  daran hängen Bewegung und Aussehen (`native-navigation.css`). Links und
  Chats stehen in einer Karte.
- **Ein Chat aus dem Archiv:** Das Archiv geht nach links (`goes-on`), wie der
  Verlauf darunter, das Profil verschwindet sofort (`openChat` in
  `chat-archive.js`). Mit seinem Ausblenden leuchtete die Kontoseite zwischen
  Archiv und Chat kurz auf.
- **Ein Bild, das man nach unten wegwischt,** läuft vom Finger aus weiter und
  bleibt durchsichtig, bis es weg ist (`pullToClose` in `image-zoom.js`).
- **Der Chat lässt sich nicht seitlich schieben.** Tabellen, Code, Formeln und
  Diagramme reichen von Rand zu Rand und geben an ihren Enden nicht nach
  (`overscroll-behavior-x: none`), sonst sieht es aus, als rutsche die Seite.
  `html` und `body` schneiden seitlich ab, damit ein zu breiter Block die
  Seite nicht verbreitert.
- **Unter dem Finger schrumpft nichts.** Zeilen, Bilder und Knöpfe bekommen
  beim Drücken nur einen Ton (`--press-scale: 1` in `foundation.css`). Nur die
  Glasknöpfe von iOS antworten auf ihre eigene Art.
- **Limits** stehen im Profil direkt unter dem Konto: Zahl und Balken je Abo und für
  consens. Ein Tipp öffnet die Seite, Zurück führt wieder ins Profil. Im
  Modellmenü steht unter jedem Modell, wie viel übrig ist.
- **Projekte und Aufgaben** gehören zum Tab Verlauf: Die Leiste bleibt dort stehen, und ein
  Tipp auf Verlauf öffnet die Liste wieder. Oben links führt ein runder
  Pfeil dorthin zurück (`.page-back[data-to-history]`, nur in der App). Ohne
  Projekt steht dort, wofür eines gut ist.
- **Archivierte Chats** öffnet die Zeile am Ende des Verlaufs
  (`#nativeHistoryArchive`). Bei leerem Verlauf steht sie nur da, wenn im
  Archiv etwas liegt.
- **Lange auf einen Chat im Verlauf drücken** öffnet sein Blatt. Es nennt oben
  den Chat, weil es ihn verdeckt (`.bookmark-menu-name`).
- **Lässt sich ein Chat nicht öffnen,** kommt die Liste zurück, in der
  getippt wurde (Verlauf oder Geplant). Der Hinweis bietet „Noch einmal
  versuchen“ (`openChosenBookmark` in `firebase.js`).
- **Der Start** ist für angemeldete Personen leer. Gäste lesen dort die
  Begrüßung: Sonst sagt ihnen nichts, was die App macht.
- **Geplant** bietet, solange nichts läuft, vier Beispiele als Textzeilen
  mit Pfeil. Darunter steht dasselbe schmale Feld wie
  im Chat (`.wc.is-resting`). Zeitplan und „Fertig, wenn“ erscheinen, sobald
  es den Fokus oder Text hat. Eigene Ergänzungen oder ein Text
  unter „Fertig, wenn“ lassen sich erst nach Bestätigung durch ein Beispiel
  ersetzen. Die Wochentage stehen als Kurzform im Zeitplan. VoiceOver
  liest den vollen Namen. In einer laufenden oder pausierten Watch öffnet
  die ganze Zeile den Editor für Zeitplan oder „Fertig, wenn“. Bis zum
  Speichern oder Abbrechen bleiben die Aktionen der Watch ausgeblendet.
  Eingaben überstehen einen fehlgeschlagenen Speicherversuch.
- Die Leiste lässt einer Unterhaltung, Unterseiten der Einstellungen,
  modalen Blättern, Diktat und Tastatur den ganzen Bildschirm. In einer
  Unterhaltung öffnet die Menütaste oder eine Wischgeste den Verlauf
  mit Leiste. Beim Schreiben schließt oben rechts derselbe runde Knopf mit
  dem Tastatur-Symbol im nativen Chat und im Web-Feld die Tastatur und lässt
  den Text stehen.
  Das Chat-Feld hat auf beiden
  Seiten 16 Punkte Abstand zum sicheren Bereich, auch beim Vergleich. Ein iPhone mit
  Home-Taste hat unten keinen sicheren Bereich; `ShellView` gibt dort 8 Punkte dazu,
  die auch die Seite als `env(safe-area-inset-bottom)` sieht.
  Beim Schließen der Tastatur gleitet die Leiste hinter ihr zurück.
- Die Prüfer stehen auf dem regulären Startbildschirm über dem
  Eingabefeld, auch beim Schreiben und nach einem Tabwechsel.
  Im Auswahlblatt bleiben Rückweg und Schalter am oberen Rand, während
  die Modelle darunter scrollen. Nach dem Besuch einer Modellfamilie
  kehrt die Liste zur zuvor gewählten Zeile zurück.
- Die Höhe ohne unteren Schutzbereich stammt aus `BridgeManifest`
  (`tabBarHeight` in Punkten). `native-bridge.js` reserviert sie vor dem
  ersten Bild (`html.native-tabs`). Erst eine bestätigte Nachricht
  (`html.native-tabs-ready`) ersetzt die Web-Navigation. Das Telefonlayout
  gilt bis 640 CSS-Pixel. Breitere Ansichten behalten ihre eigenen Schalter.
- Die Schriftgröße der Fragen (auch der nachgeschobenen), Antworten, Einwände und Korrekturen folgt
  über `-apple-system-body` der iOS-Einstellung. Die Tab-Leiste
  unterstützt Dynamic Type und die Vergrößerung bei langem Drücken.
- **Alles andere auf der Seite** (Verlauf, Geplant, Profil, Blätter) folgt ihr
  über `-webkit-text-size-adjust`: `followTextSize` in `native-bridge.js`
  misst ein unsichtbares Wort in `-apple-system-body`, auch wenn sich die
  Einstellung bei offener App ändert. Grenzen: 0,88 bis 1,35. Was schon an
  `-apple-system-body` hängt, Überschriften und Teile mit festem Platz
  setzen den Wert auf 100 % zurück (`native-navigation.css`).
- **Das faltbare iPhone** hat zugeklappt Kamera und Uhr rechts neben der
  Seite (`safe-area-inset-right` 84 px). Jede Ansicht hält rechts denselben
  Abstand wie die Tab-Leiste: Verlauf (`#appSidebar`), Seiten aus Dialogen
  (`[data-presentation="page"]`, auch deren Kreuz) und die Abblendung unter
  dem Feld. Ein neues Element am rechten Rand rechnet den Wert mit, sonst
  liegt es unter der Kamera. Blätter von unten reichen über die volle Breite.
- Den Hinweis auf sensible Daten und mögliche KI-Fehler zeigt die App
  beim ersten Senden im Schritt „Wer liest mit?“ zusammen mit den
  KI-Anbietern und dem Datenschutzlink. Die Frage bleibt beim Schließen
  im Feld. Der Dialog und die Prüfung der Zustimmung auf dem Server sind
  dieselben wie im Browser.

## Von außen in die App

`Entrance` (ConsensKit) nennt die Wege: neuer Chat, Frage, Dateien, ein Tab,
Geteiltes („Aus anderen Apps teilen“) und ein Chat („Mitteilungen“). **Gesendet wird dabei nie etwas**, die Frage steht im Feld.

- **Siri, Kurzbefehle, Spotlight, Aktionstaste** (`Shortcuts.swift`):
  „Frag consens“ fragt nach der Frage und öffnet einen neuen Chat mit ihr,
  „Neuer Chat“ öffnet einen leeren. Die Sätze für Siri stehen in
  `AppShortcuts.xcstrings`; `INAlternativeAppNames` lässt Siri auch „Konsens“
  verstehen.
- **Menü des App-Symbols**: Neuer Chat, Verlauf, Watches
  (`UIApplicationShortcutItems` in `Info.plist`). SwiftUI kennt es nicht:
  `AppDelegate` und `SceneDelegate` (`Door.swift`) nehmen den Tipp an.
- **Dateien öffnen**: `CFBundleDocumentTypes` nennt die Typen, die der Chat
  liest, als Zweitprogramm („Teilen › consens“, „Öffnen mit“). iOS legt eine
  Kopie in den Eingang der App; `Door` liest sie und löscht sie dort. Mehrere
  Dateien kommen einzeln und sammeln sich, bis die Seite steht. Über
  15 MB kommt nur Name und Größe, die Seite nennt die Datei dann zu groß.

`Door.shared` hält den Weg, bis es eine Hülle gibt. `Shell.enter` zeigt
sofort, was ohne die Seite geht (die Frage im Startfeld, den Tab der
gemerkten Leiste). Den Rest bekommt die Seite, sobald sie steht, als
abbrechbares Ereignis `consens-native:enter` mit `{view, question?, files?}`;
`native-entry.js` nimmt es mit `preventDefault()` an, wechselt an Ort und
Stelle und lädt nichts neu. Nimmt sie es nicht an (ein Dialog wartet auf
Antwort, ein älteres Web), lädt die App die passende Adresse
(`/app#q=…`, `/app/watches`). Dateien haben keine und verfallen dann.

## Aus anderen Apps teilen

„consens“ im Teilen-Menü (`ios/ConsensShare`) nimmt Text, Links, Bilder, PDF
und die übrigen Dateiarten des Eingabefelds, bis zu zehn Dateien auf einmal.
Danach öffnet sich consens, und das Geteilte liegt im Eingabefeld eines neuen
Chats, hinter einem Entwurf, der dort schon steht. **Gesendet wird nichts.**

- **Angeboten** wird consens, sobald eines der geteilten Dinge passt
  (`NSExtensionActivationRule` in `ios/Config/ConsensShare-Info.plist`). Was
  das Feld nicht nimmt, geht mit Name und Größe mit, und die Seite sagt es wie
  bei jeder anderen Datei (`attachments.js`).
- **Kopieren** (`ShareHandover`): iOS beendet eine Erweiterung bei rund
  120 MB. Dateien werden deshalb nur auf der Platte kopiert, nie gelesen, eine
  nach der anderen. Eine Datei über 15 MB (Bilder: 64 MB) wird nur genannt.
  Bietet Fotos neben HEIC ein JPEG an, kommt das. Ein HEIC macht erst die App
  zu einem kleineren JPEG. Text über 100.000 Zeichen kommt als `text.txt`. Von
  einer Webseite kommt der Link, nicht ihr Titel.
- **Ablage** (`ShareInbox`): je Teilen ein Ordner in der App-Gruppe. Er gilt
  erst, wenn `drop.json` darin steht; ein abgebrochener wird nie angeboten.
  Die Zeit steht im Ordnernamen. Er verschwindet, wenn die Seite ihn hat, beim
  Abmelden oder Kontowechsel und nach einer Stunde (aufgeräumt beim nächsten
  Blick der App und beim nächsten Teilen). Nichts davon kommt ins Backup.
- **App öffnen:** Eine Erweiterung hat dafür keinen eigenen Aufruf; sie nimmt
  die Anwendung am Ende ihrer Responder-Kette und die Adresse
  `<Bundle-ID>.share://open` (`ShareLink`). Dieses Schema ist angemeldet und
  sagt nur „sieh nach“, eine fremde App erreicht damit nichts. Lässt iOS das
  nicht zu, bittet die Erweiterung, consens zu öffnen. Die App sieht bei jedem
  Wechsel nach vorn und nach jedem Laden der Seite nach.
- **Übernehmen:** Wartet etwas, sendet die App `consens-native:enter` mit
  `{view: "shared"}`. `native-shared.js` holt es über `shared-items`, sobald
  ein Konto angemeldet ist: `take` gibt das älteste, `done` löscht es, bis
  nichts mehr da ist. Dazwischen kann die Seite neu laden, ohne dass etwas
  verloren geht. Ein Gast sieht die Anmeldung mit dem Satz, wofür. Ein offener
  Dialog geht vor.
- Tests: `ShareInboxTests.swift`, `ShareHandoverTests.swift` (ConsensKit, mit
  denselben `NSItemProvider` wie andere Apps), `SharedItemsTests.swift` (App,
  echte App-Gruppe im Simulator), `tests/js/native-shared.test.mjs`. Das
  Teilen-Menü selbst prüft man von Hand
  ([smoke-checklist.md](smoke-checklist.md)).

## Glas oder fest

Eine Regel für jede Fläche, ob Swift oder Web sie zeichnet:

- **Glas ist, was schwebt und bedient wird:** Leisten, Knöpfe über der Seite,
  Menüs, Blätter von unten, kleine Dialoge und der kurze Hinweis.
- **Ruhig und fest ist, was man liest:** Chat, Listen, Einstellungen und jede
  Seite über den ganzen Schirm.
- Kein Glas auf Glas (Felder und Knöpfe in einem Blatt sind ein Hauch Tinte)
  und kein Glas als Schmuck.
- **Im Browser gibt es kein Glas**, auch nicht am Handy.

Die App nimmt das Glas von iOS (`glassEffect`, `UIMenu`). Was die Seite öffnet,
zeichnet `static/css/native-glass.css` nach, nur unter `html.native-app`, mit
den Maßen des Systems: 8 pt vom Rand, 34 pt Ecken, unten passend zum Display,
20 % Abdunkelung. Eine neue Fläche braucht dafür nichts, solange sie ein Blatt
von `App.popover` oder `App.modalDialog` ist.

- Beim Herunterziehen berechnet `App.popover.pull` den restlichen Weg
  aus dem CSS-Ziel. Bei einem schwebenden Blatt gehört dazu der Abstand zum
  Bildschirmrand. Auch die Rückfahrt übernimmt das Tempo beim Loslassen.
  `SwipeMotionTests` prüft die Übergabe in WebKit ebenso wie die Gesten auf
  Absätzen und Verlaufszeilen.
- **Ein hohes Blatt steht.** Ab 80 % der Höhe (`data-sheet-tall`,
  `App.popover.fitTall`) und über der Tastatur ist es fest und liegt am Rand
  an, wie die großen Blätter von iOS.
- **Das Helfer-Fenster ist in jeder Höhe fest** (`#helperDialog`): Es ist ein
  Chat zum Lesen, und Statuszeile und Antwort-Tasten decken dort den Text ab.
- **Lesbar über allem:** Schwarze und graue Schrift hat über Schwarz wie über Weiß mindestens
  4,5:1 (`tests/js/overlays.test.mjs` rechnet nach). Wer das Glas klarer
  macht, muss die graue Schrift dunkler machen.
- **„Transparenz reduzieren“ und „Kontrast erhöhen“** sagt die App der Seite
  (Fähigkeit `transparency`, `html.no-glass`, `html.more-contrast`): WebKit
  meldet in einer App `prefers-reduced-transparency` gar nicht und
  `prefers-contrast` nicht jedes Mal (Simulator, iOS 27.2). Beides macht
  die Flächen fest, bei Kontrast mit klarer Kante.

## Native Chat-Bedienung

- Ein Tipp auf einen anderen Chat im Verlauf öffnet die Ansicht mit seiner
  Frage schon während des lokalen Lesezugriffs. Eine spätere Auswahl hat
  Vorrang. Beim Wiederöffnen zählt der aktuelle Inhalt für das Seitenende,
  auch wenn beim letzten Lesen ein eingeklappter Schritt Platz freigehalten hat.
- `PlanTray` und `HelperTray` sitzen mit `FieldTray` direkt am Eingabefeld.
  Die offene Liste, der aktive Schritt und der Griff bewegen sich beim
  Aufziehen zusammen. Die Web-Leisten behalten ihre Höhe für den Verlauf
  und bleiben ohne Bestätigung der App bedienbar. Beim Einrasten kennzeichnet
  `draftMotion` die einmalige Höhenmeldung. `composer-keyboard.js` trägt
  die letzte Zeile mit der Bewegung des Felds und erhält andere Lesestellen.

- `ChatSession` hält Entwurf und Auswahl im Speicher. `ChatComposer`
  verbindet ein `UITextView` mit Plus, Mikrofon und Senden auf derselben
  Glasfläche. Auf dem Start hat es Platz: 120 pt hoch, der Text in 19 statt
  17 pt über den Tasten, zwei Zeilen passen ohne Bewegung hinein. Mit der
  ersten Antwort wird daraus dasselbe Feld in 50 pt Höhe (`arrange`). Senden
  und **Neuer Chat** sind je eine Bewegung von 0,26 s: Text, Platzhalter und
  Tasten stehen vor dem Messen fest, das Feld gleitet einmal zur endgültigen
  Größe. Die Tab-Leiste nutzt dieselbe Feder und denselben Weg, damit der
  Abstand zum Feld in jedem Bild gleich bleibt. Geht sie weg, ist sie nach
  0,09 s verblasst, sonst schimmerte sie durch das Feld des öffnenden Chats.
  Mit „Bewegung reduzieren“ steht das Feld sofort, außer die Tastatur trägt
  es gerade: Dann fährt es mit, sonst läge es kurz hinter ihr (`carried`).
  In der Kopfzeile rückt die
  Modell-Taste im selben Tempo zur Seite und gibt die Verlaufs-Taste frei.
  Beim Tippen wächst das Feld ohne Animation: Eine Feder schnitte die neue
  Zeile an, bis das Feld hoch genug ist. Im Chat
  stehen eine kurze Frage und der Platzhalter zwischen den
  Tasten. Sobald der Text dort umbricht, nutzt er die Breite über den
  Tasten mit je 16 pt Rand. Den Wechsel zurück entscheidet weiter der Platz
  zwischen den Tasten. So bleibt eine Frage, die nur oben einzeilig ist,
  beim nächsten Zeichen stabil. Die untere Tastenzeile bleibt an ihrem Ort.
  Der Text im Feld endet oben und unten an einer klaren Kante, ohne Verlauf.
  Dynamische Schrift, Eingabemethoden und das Rückgängigmachen bleiben bei
  UIKit. Die lokale Darstellung reagiert auf jede Eingabe. Erste Eingabe
  und Leeren gehen sofort an die Seite, weitere Änderungen werden bis zu
  90 ms gebündelt. Senden, Stopp und Diktat liefern die letzte Fassung
  mit. Vor einem Tabwechsel übergibt die App noch ausstehende Zeichen.
  Wartet WebKit auf eine frühere Nachricht, kann der letzte noch ungesendete
  Entwurf desselben Kanals und derselben Revision frühere Eingaben ersetzen.
  Eine Aktion wie Senden trennt die Entwürfe. Nach einem abgebrochenen Wisch
  zum Verlauf behält die Seite die bestätigte Feldhöhe. Bei einem Wechsel des
  Kanals oder zum Webfeld wird die Höhe neu übermittelt.
- Bei längeren Entwürfen und genügend Platz erscheint `DraftHandle`.
  Tippen oder vertikales Ziehen auf seinem 104 × 44 pt großen Ziel
  erweitert dasselbe Textfeld. Ist ein Entwurf schon höher als die
  maximale Öffnung von 480 pt, prüft das Feld beim Tippen in derselben
  Breite die TextKit-Absätze nur bis zu dieser Grenze. Passt der Text
  wieder hinein, misst es die genaue Höhe und den Umbruch wie sonst.
  `DraftStops` berücksichtigt Geschwindigkeit
  und Richtung beim Loslassen, und das Feld läuft im Tempo des Fingers
  weiter. Beim erneuten Greifen einer laufenden Bewegung übernimmt
  `ChatComposer` die sichtbare Höhe des Felds und die letzte sichtbare
  Textzeile aus den Präsentationsschichten von UIKit. Federt das Feld
  gerade über einen Anschlag, bremst es nur den weiteren Zug. Nur der feste obere
  Anschlag richtet sich an ganzen Zeilen aus. Unter einer beweglichen
  Tastatur ändern sich Höhe und Platz für den Griff stufenlos.
  `trayHeight` im Aufruf `chat-controls`
  reserviert optional Platz für Zitate, Anhänge und die Warteschlange.
  Kommt oder geht dort etwas, wächst das Feld in einer Bewegung, und
  `composer-tray.js` trägt den Inhalt auf demselben Weg mit.
  Die Seite erhält die Zielhöhe beim Einrasten. Bei reduzierter Bewegung
  entfällt das Nachfedern.
- Für ein Zitat einen Absatz oder einen einfachen Listenpunkt nach links
  ziehen. Erst das Loslassen nach dem Auswahl-Impuls übernimmt die Stelle.
  Zurückziehen hebt die Auswahl auf. Wer den zurückgleitenden Absatz
  erneut zieht, greift ihn an seiner sichtbaren Position. Die Tastatur
  bleibt dabei geschlossen.
  Für einzelne Wörter die iOS-Auswahl und **Dazu fragen** verwenden. Das Feld gehört
  dann dieser Stelle („Frage zu Stelle 2“): Was man tippt, wird ihr Kommentar, bei
  der nächsten Stelle beginnt es leer. Welche
  Einträge das Auswahlmenü hat, sagt die Seite mit Titel und Symbol
  (`App.selectionMenu.open(key, {list: true})`); ein neuer braucht keine
  neue App.
- Die Nummer an der Stelle öffnet ihren Kommentar. Die Karte am Feld
  zeigt die zuletzt gesammelte Stelle. Über **+2** bei drei Stellen
  öffnet sich die Übersicht ohne Tastatur. Erneutes Wischen auf derselben
  Stelle öffnet die vorhandene Notiz. Ein Tipp auf einen Auszug zeigt
  den ganzen Text. **Fertig** übernimmt Kommentare und das Entfernen
  einzelner Stellen, **Abbrechen** verwirft Änderungen an der Liste.
  Erst Senden übermittelt alle Stellen samt Kommentaren und der
  optionalen übergreifenden Frage als eine Nachricht.
- `ChatHeader` folgt Modell, Titel und Status der Seite. `native-chat.js`
  nutzt die vorhandenen Web-Aktionen und kontrolliert Konto, Entwurf,
  Sendezustand und Vordergrund vor jedem Aufruf. `channel` kennzeichnet
  Dokument und Konto, `revision` eine Ersetzung des Entwurfs durch die
  Seite. Ein verspäteter Tastendruck kann dadurch eine abgeschickte Frage
  nicht zurückholen. Hat ein Chat fertig geladen, dem das Feld schon gehört
  (`App.composerDrafts.current()`), bleibt die `revision` stehen, damit
  inzwischen Getipptes nicht verschwindet. Ein früher Entwurf und ein gleichzeitig
  wiederhergestellter Text bleiben gemeinsam editierbar.
- Während ein gespeicherter Chat lädt (`App.runRegistry.opening()`), zeigt die
  App schon dessen Bedienelemente: das Modell aus der Chatliste
  (`model_label`), den Platzhalter für eine Nachfrage und keinen Knopf für
  temporäre Chats. Kopf und Feld ändern sich dadurch nicht mehr, wenn der
  Inhalt kommt.
- Der runde Knopf wartet nicht auf die Seite: `blank` und `written` in
  `chat-controls` sagen vorab, was er bei leerem Feld und mit Text tut
  (Senden, Stopp, Demo, gesperrt). `ChatSession.submit` wählt nach dem Text im
  Feld, die Seite prüft beim Senden erneut. Nur Senden wartet auf Fotos, die
  gerade eingefügt wurden; Stopp, Verlauf und der Rest laufen daran vorbei.
- `chat-controls` greift zusammen mit `navigation` bis 640 px. Erst eine
  Bestätigung mit `completed: true` aktiviert `html.native-chat`.
  `start` und `thread` zeigen die nativen Bedienelemente, `covered`
  lässt Platz für die Vordergrundansicht und `web` für die Web-Eingabe.
  Bei `chat-header` darf die Seite mit `header` die untere Aktion selbst
  darstellen. In dieser Ansicht bleiben nur die Kopfaktionen aktiv.
  Eine ältere Seite mit Web-Eingabe kann den frühen Entwurf übernehmen.
  `AnswerSymbols` erzeugt die Masken der Antwortaktionen lokal aus SF
  Symbols. Die Aktionen bleiben mit der Antwort im Scrollbereich. Ein Symbol,
  das eine ältere App nicht mitbringt, zeigt das Zeichen des Webs: Die Maske
  gilt nur, wo ihre Variable steht (`@container style(--symbol)`).
- **Das „…“ oben rechts** (Fähigkeit `chat-actions`, `ChatMenuButton`) ist das
  Menü des offenen Chats: umbenennen, anheften, teilen, in ein Projekt
  verschieben, suchen, zum Anfang, laden, erledigen, löschen. Es zeigt, was
  auch das Menü der Zeile im Verlauf anbietet (`App.chatRow.offers`). Mit
  „Neuer Chat“ teilt es sich eine Glasfläche. In einem temporären oder noch
  nicht gespeicherten Chat bleibt „Neuer Chat“ allein.
- **… › Im Chat suchen** (nur in einem Chat, Fähigkeit `find`; ohne
  `chat-actions` unter **+**) öffnet die
  iOS-Suche mit Trefferzahl und Pfeilen über der Tastatur. Mit angeschlossener
  Tastatur geht das auch über ⌘F. Vor dem Suchen stellt `followup.findInPage()`
  alle bereits geladenen Antworten wieder her. Der Menüpunkt wartet mit
  der Trefferzählung auf frühere Seiten. Bei einem Ladefehler erscheint
  ein Hinweis, beim Chatwechsel entfällt der Aufruf. WebKit meldet der Seite
  das Schließen der Suche nicht zuverlässig. Die Texte bleiben deshalb bis
  zum Chatwechsel durchsuchbar. `html.is-finding` blendet Schublade und
  verborgene Überschrift bis zur nächsten Berührung aus. Ein anderer Chat
  oder Tab schließt die Suche.
- Beim Lesen langer Chats kann die Seite weit entfernte Antworttexte aus dem
  Dokument nehmen. Die Gesprächsdaten bleiben unverändert. Für VoiceOver
  übermittelt `ShellView` beim Öffnen und bei Änderungen den Lesemodus an
  `followup.keepForReading`. Die Seite baut die geladenen Antworten auch
  außerhalb des Bildschirms auf und behält sie, solange VoiceOver aktiv ist.
- Fragt der Agent mit einer Karte nach, bleibt das native Feld stehen.
  Nur eine Karte mit eigenem Textfeld übernimmt es (`surface: "web"`).
- Der kleine Chat neben dem Chat und Hinweise sitzen über Feld und Tastatur:
  Er rechnet mit `--keyboard-inset`, sie mit `App.nativeChat.aboveField()`.
  Den Platz, den die App über dem Feld belegt, meldet `native-chat.js` bei jeder
  Änderung (`consensio:field-room`) und als `--native-above-field`; damit endet
  auch der Hinweis am Startfeld über der Zeile der Prüfer.
- Der Pfeil zur neuesten Nachricht fehlt, solange eine Karte fragt: Mit offener
  Tastatur läge er auf der Frage.
- Eigene Abos stehen im Modellmenü gleich benannt („Nutzt dein Claude-Abo“,
  „Nutzt dein ChatGPT-Abo“). Ein einziger Computer steht unter dem Namen des
  Abos, mehrere über ihren Modellen. Die Zeile der Limits sagt nur, wie viel
  übrig ist („62 % übrig“), die Kurzwahl nennt dazu den Anbieter
  („Claude · 62 % übrig“).
- Mit `chat-menus` und `pick-files` bauen `ChatMenu.swift` und `ChatSession`
  die Menüs für Modell, Nachdenken, Prüfer, Plus und den offenen Chat als `UIMenu` auf. Sie
  liegen bereit, bevor jemand tippt. 150 ms nach Änderungen an
  `ChatSession.presentation` und nach jeder Auswahl holt die App alle mit
  `menusAhead`. Beim Wechsel aus der Projektseite reserviert `prepareThread` den Platz des nativen Felds schon vor der ersten Antwort der Brücke.
  Sobald die Nachrichten eintreffen, berücksichtigt die erste Positionierung auch wartende Nachrichten über dem Feld.
  Das Ladebild behält in WebKit einen Pixel Scrollbereich, damit die alte Position der Updates nicht kurz wieder erscheint.
  Die gemessene Höhe gilt nur für die jeweilige Ansicht. Dadurch verschiebt das höhere Startfeld den Chat beim Öffnen nicht.
  Beim Dateiversand aktualisiert die Seite auch bei leerem Text `submit` und `blank`. Eine frische Datei zählt als Nachricht.
  Die App verarbeitet ausgewählte Bilder nacheinander. Für unveränderte Dateien verwendet die Seite die Daten der Brücke erneut.
  Die Sprungtaste und die Höhe der Ablage aktualisiert
  `ChatComposer` getrennt. Das Textecho und die Cursorposition bleiben bei
  UIKit, die Seite ersetzt den Entwurf über eine neue Revision. So lösen
  Positionsmeldungen beim Scrollen keine neue Menüabfrage aus. Ein Menü, das erst beim Öffnen fragt, zeigt eine Ladezeile und
  springt danach auf seine Größe. Beim Öffnen fragt die App mit `menu` noch
  einmal nach (erst das lädt Google Drive) und ersetzt die Zeilen, falls sich
  in den ersten 200 ms etwas geändert hat. Die Tastatur bleibt dabei offen.
  Gleicher Inhalt behält seinen Schlüssel. Die App verwendet in diesem
  Fall die vorbereiteten Menüeinträge weiter und hält gerenderte
  Anbieterzeichen im Bildcache. Eine Auswahl verbraucht den Schlüssel. Die
  Seite validiert jede Auswahl über Schlüssel, Index und den weiterhin
  passenden Pfad. Kennt eine ältere Seite `menusAhead` nicht, entsteht das
  Menü beim Öffnen. Auf dem Start steht `ReviewersRow` über dem
  Feld und fährt mit ihm über die Tastatur: die Zeichen aller Prüfer, dahinter
  „Claude und DeepSeek prüfen mit“. Ab drei Prüfern und wenn die Namen nicht in
  eine Zeile passen, nennt sie die Anzahl. Die Seite liefert beides
  (`chat-controls`: `named`, `reviewers`, `providers`). Ein Tipp öffnet die
  Auswahl, bei Gästen die Anmeldung. Der Griff eines langen Entwurfs nimmt
  ihren Platz ein. Hinter dem Glas wird der Grund des Starts nach unten etwas
  dunkler, im Dunkeln heller (`StartGround`); auf reinem Weiß bliebe vom Glas
  nur ein grauer Rand. **+ › Beispielfragen** zeigt die aktuellen
  Vorschläge und übernimmt nur Text. Ausgeblendete Einträge verfallen auch
  in einem bereits geöffneten Menü.
- **Das Modell-Menü** in der Kopfzeile nennt höchstens fünf Modelle mit dem
  Zeichen des Anbieters (`mark`), zuletzt gewählte zuerst; jedes verbundene
  Abo und consens sind dabei. Darunter „Alle Modelle“, „Nachdenken“ und
  „Prüfer“ mit ihrem Wert. Darin schaltet „Antworten prüfen“ das Prüfen; wer
  Prüfer wählt, während es aus ist, schaltet es damit ein. Die Prüfer eines eigenen Abos stehen dort und an der
  Zeile über dem Feld als Liste, je Quelle eine Zeile mit ihrem Modell, das
  antwortende Abo zuletzt. Wem sie gehört, sagt das Zeichen; Worte stehen dort
  nur, wenn eine Quelle gerade nicht kann. „Modell und Stufe“ öffnet beides
  eine Ebene tiefer. Nur wer eine Quelle
  zum ersten Mal wählt, bekommt das Blatt der Seite: Dort steht, wer was liest
  und wessen Limit es kostet. Die Zeile selbst nennt den Prüfer und den Ordner;
  passt beides nicht, nur den Prüfer. Alle Einträge kommen aus
  `nativeModelMenu` über die bestehende Brücke. Ältere Clients behalten die
  Web-Menüs.
- **Anmelden** öffnet direkt den Dialog mit beiden Reitern. Im leeren
  Gastchat steht **Demo** neben dem Abspielsymbol. Während die Seite
  die Beispielfrage schreibt, ist das Feld schreibgeschützt. Die Kopfzeile
  kennzeichnet die lokale Vorschau. **Zur Antwort** lässt die Wartezeiten
  aus, die Dateien und Prüfungen bleiben erhalten. Danach ersetzt
  **Anmelden oder registrieren** das Eingabefeld. **Neuer Chat** gibt
  es auch während der Wiedergabe frei.
- Der Chat zeigt die Ankündigung einer umfangreichen Recherche sofort über
  dem laufenden Schritt, sobald die Suchaufträge vorliegen. Kurze Suchen
  bleiben bei der Statuszeile. Bei längeren Arbeiten kann er aus den tatsächlichen
  Schritten berichten. Der Aktivitätskopf nennt die abgeschlossenen Prüfungen
  und anschließend die bearbeiteten Anmerkungen. Bei kurzen Antworten ohne
  Einwand entfällt der Zähler. Bei längerer Prüfung kann unter der Antwort
  eine konkrete Prüffrage stehen, ohne den Text zu verschieben. Bei ausgeschalteten
  Prüfern erklärt die aufgeklappte Aktivität, warum die Prüfung entfiel.
- „…“ öffnet die verfügbaren Aktionen. Bei ausgeschalteten Prüfern
  und ohne Quellen oder Vergleiche stehen Kopieren und Teilen direkt unter der
  Antwort, der Rest bleibt in „…“. „Quellen“ zeigt bis zu
  drei verschiedene Websites und öffnet die Liste aller Quellseiten.
  Ein fehlendes Bild lässt die Größe der Taste unverändert.

### Direkt diktieren

Die Voreinstellung ist aus. Unter **Einstellungen › Konto › Diktieren ›
Beim Start direkt diktieren** bestätigen Nutzer die Anbieter und die
Audiofreigabe sowie die Wahl auf dem Gerät. iOS fragt nach Mikrofonzugriff.
`LaunchDictation` merkt sich lokal pro Herkunft einen SHA-256-Wert des
gewählten Kontos. Abmelden, Kontowechsel, Widerruf oder entzogene
Mikrofonfreigabe heben die Wahl auf.

Beim Kaltstart müssen in den ersten acht Sekunden eine bestätigte leere
Startansicht, der aktuelle Kontostatus mit beiden Einwilligungen und die
Systemfreigabe vorliegen. Die App muss im Vordergrund bleiben. Eine
Interaktion, ein Entwurf, ein Fehler oder eine zweite Navigation beenden
den Versuch. Für diesen einen Start gilt das WebKit-Recht einmalig bis zu
zwei Sekunden, ausschließlich für das Mikrofon im eigenen Hauptframe.
Ein Tipp auf das native Mikrofon erlaubt WebKit denselben einmaligen
Zugriff für höchstens zwei Sekunden, wenn die App im Vordergrund ist,
die Seite zu `/app` gehört und iOS das Mikrofon bereits freigegeben hat.
Eine neue Seite, ein Kontowechsel und Verlassen der App löschen den Tipp.

Die Seite zeigt Wellenform, Status und Restzeit. Bei `chat-voice` blendet
sie die eigenen Tasten erst nach Bestätigung durch die App aus.
`DictationButtons` verwendet den Schlüssel der aktuellen Phase, damit ein
Doppeltipp kein weiteres Diktat abschicken kann. „Stopp & senden“ gibt
den Text an den bestehenden Chat weiter. Der Stift übernimmt den Text
zum Bearbeiten, × verwirft ihn. Bei einem vorübergehenden Fehler ist
ein weiterer Versuch bis zu einer Minute möglich.

**Nach Sprechpause senden** ist eine eigene Option, standardmäßig aus.
Bei leerer Eingabe ohne Anhänge, Zitat oder laufende Antwort erkennt
ein lokales Modell Sprache und anschließend etwa 1,6 Sekunden Pause.
Es gilt auch beim Diktieren direkt nach dem App-Start. Weiterreden
unterbricht den Countdown. Eine Denkpause kann genügen.
Die Zeit zählt hoch, in den letzten 15 Sekunden steht dort, wie viel bleibt.
Nach 90 Sekunden wartet ein Startdiktat oder Diktat mit Pausenoption
auf Bestätigung. Beim manuellen Diktat ohne Pausenoption wird der
Text am Zeitlimit zum Entwurf. Abbruch und der Hintergrundwechsel
verwerfen die lokale Aufnahme.

## Tastatur

- Das native Feld folgt `keyboardLayoutGuide`, auch beim Ziehen und
  Zurückfedern der Tastatur. Die Seite erhält die Höhe des Felds als
  `--native-editor-height`. Ist sie noch beschäftigt, wartet je Chat nur eine
  Meldung und nimmt beim Absenden die dann gültige Höhe mit. Die erste
  Tastaturmeldung kann vor dem Laden
  der Web-Seite eintreffen. Bei der Übergabe wiederholt die App dann nur
  die aktuelle Kante ohne Animation. Return auf einer Hardware-Tastatur
  sendet eine sendebereite Frage. Shift-Return und die Bildschirmtastatur
  fügen einen Umbruch ein. Die Bestätigung einer laufenden
  Eingabemethoden-Auswahl hat Vorrang.
- Beim Web-Feld mit Tabs folgt die feste Eingabe der Tastatur über `bottom`. Ein Tipp
  fokussiert das Feld sofort. Die Größenänderung beginnt mit der
  Tastaturmeldung oder der ersten Eingabe. Bei angeschlossener Tastatur
  ohne Meldung öffnet sich das Feld spätestens nach `--dur-state`.
  „Bewegung reduzieren“ überspringt den Übergang.
  Im Thread zentrieren seitliche Ränder das Feld. Ein `transform`
  auf der Eingabe verschob in WebKit den für Bedienungshilfen
  gemeldeten Mittelpunkt der Senden-Taste und des Modellwählers.
  Beim Test mit offener Tastatur muss der erste Tipp auf „Senden“
  die Frage absenden. Die Trefferfläche ist 44 × 44 Punkte.
- **Keine Formularleiste** (Pfeile und „Fertig“ über der Tastatur):
  `WebContent` gibt WebKits Inhaltsansicht zur Laufzeit eine Unterklasse
  ohne `inputAccessoryView`. `WebViewTuningTests` prüft das gegen das
  WebKit, mit dem die App gebaut ist.
- **Textauswahl** ergänzt auf derselben Inhaltsansicht das Systemmenü
  hinter Kopieren. `SelectionMenu` fragt über ein `UIDeferredMenuElement`
  bei `App.selectionMenu.open(key)` auf der vertrauten Seite `/app` nur die
  verfügbaren Titel ab. Der markierte Text bleibt in WebKit. iOS entscheidet
  anhand des Platzes, welche Einträge direkt sichtbar sind. Vor
  `choose(key, action)` prüft die Seite Einmalschlüssel, Konto, Quelle
  und beide Endpunkte. Erst wenn die Inhaltsansicht das Menü tatsächlich
  erweitert, markiert die Hülle das bereite Dokument mit
  `native-selection-menu`. So bleibt die Web-Leiste auch dann aus, wenn iOS
  nur die Auswahlgriffe zeigt. Im Web-Fragefeld und ohne installierte
  Erweiterung bleiben die Web-Aktionen verfügbar.
- **Ziehen schließt die Tastatur** (`keyboardDismissMode = .interactive`).
  iOS nimmt dabei dem Feld den Fokus nicht; `KeyboardRelay` tut es nach
  `keyboardDidHide`, wenn nichts in der WebView mehr First Responder ist (eine
  Hardware-Tastatur tippt also weiter). `keyboardWillHide` und
  `keyboardDidHide` melden der Seite immer die Höhe null, auch wenn das Feld den
  Fokus behält: Sonst hielt sie Platz für eine Tastatur frei, die weg ist. Nimmt ein langer
  Druck auf den Text die Tastatur weg, bleibt der Text dabei stehen
  (`composer-keyboard.js`), sonst liefe er unter dem Finger durch und die Auswahl
  mit. Die leere Seite selbst ist nicht auswählbar, nur was darauf steht. Der Fokus bleibt beim Sperren des
  Geräts erhalten. `KeyboardDelivery` puffert bei inaktiver Szene nur
  die letzte Tastaturkante und liefert beim Aktivieren eine geänderte
  Höhe mit Dauer null. Die Seite verwirft beim Ausblenden laufende
  Tastatur- und Scrollbewegungen. Das Web-Feld erhält beim interaktiven
  Ziehen erst beim Loslassen das Ziel. Das native Feld bewegt sich bereits
  während des Ziehens mit der Tastatur.
- **WebKit bleibt draußen:** `KeyboardRelay` meldet die WebView von den
  Tastatur-Benachrichtigungen ab. Ohne das verkleinert WebKit den sichtbaren
  Bereich, schiebt ihn über die Seite und scrollt zum Feld; der Composer
  sprang, der Thread rutschte. So bleibt der sichtbare Bereich der
  Bildschirm, und die Seite bewegt sich nur, wie `composer-keyboard.js` es
  will. Ein Platz am Ende über `scrollView.contentInset` oder
  `obscuredContentInsets` geht nicht: WebKit verkleinert dann das Layout
  (Sprung) oder den sichtbaren Bereich (Composer hinter der Tastatur).
- **Die App sagt die Bewegung voraus** (Fähigkeit `keyboard`): bei
  `keyboardWillChangeFrame`, bevor die Tastatur fährt, das Ereignis
  `consens-native:keyboard` mit `{height, duration, easing}` (CSS-Pixel,
  Millisekunden, CSS-Kurve; die Tastaturkurve 7 als
  `cubic-bezier(0.38, 0.7, 0.125, 1)` wie `--ease-keyboard`).
  `composer-keyboard.js` hebt damit den Composer in derselben Zeit und
  Kurve (`--keyboard-lift`), setzt `body.keyboard-open` und
  `--keyboard-inset` genau so lange wie die Tastatur steht (eine hohe Frage
  des Agenten endet damit unter der Kopfzeile, `.agent-hold-card`), gibt dem Thread
  unten Platz (`body.keyboard-room`, `--keyboard-room`) und nimmt sein Ende
  über dem Feld mit hoch und wieder herunter. Für Dialoge zählt die volle
  Tastaturhöhe. Am Thread-Ende ist der Bereich des Home-Indikators schon
  frei und wird von der zusätzlich nötigen Höhe abgezogen. Bei einer Umkehr
  behält das Feld die von UIKit gemeldete Dauer, damit Text und Eingabefeld
  zusammen ankommen. Pro Bewegung setzt die Seite
  die Scrollposition einmal. WebKit bewegt den Text mit der gemeldeten
  Tastaturkurve von seiner sichtbaren Position zum Ziel, auch wenn die
  Richtung unterwegs wechselt. Beim Herunterziehen legt der Text nur
  den Weg zurück, der nach dem Wischen noch fehlt. Auf dem Startbildschirm steigt
  der Block nur so weit, dass das Feld frei bleibt
  (`body.keyboard-hero-rise`, `--keyboard-hero-room`), und wieder, wenn das
  Feld wächst: ein `ResizeObserver` am Feld, weil ein Starter oder ein
  Entwurf es ohne `input`-Ereignis füllt.

## Die Brücke (Vertrag v1)

Die einzige Schnittstelle zwischen Web und App. Sie ist versioniert und
nennt ihre Fähigkeiten; das Web prüft Fähigkeiten, **nie User-Agent oder
App-Version**.

- Die App setzt beim Dokumentstart im obersten Frame ein eingefrorenes
  `window.consensNative = {version: 1, capabilities: [...], tabBarHeight}` und den
  Message-Handler `consens` (`WKScriptMessageHandlerWithReply`). Der
  Handler antwortet nur dem obersten Frame der eigenen Herkunft.
- `static/js/native-bridge.js` (Head-Bundle, vor `app-bootstrap.js` und
  `firebase.js`) macht daraus `App.native`: `null` im Browser, sonst
  `{version, can(name), saveFile(blob, name), openExternal(url),
  setAppearance('light'|'dark'), setNavigation({tab, visible, language}),
  signInWithGoogle(), webSignIn(url), haptic(kind),
  share(content), ready(), pickFiles({source, count, maxBytes, onPicked}),
  sharedItems(action, id), widgetAccess({action, token})}`. Jede Methode gibt ein Promise; eine Absage
  wirft einen `Error` mit `.code`.
- Steht die Brücke (`App.native` nicht `null`), trägt `<html>` die Klasse
  `native-app`. CSS lässt damit weg, was der Rahmen der App schon gibt: die
  Rechtszeile „Impressum · Datenschutz · AGB“ unten in der Schublade
  (`shell.css`; sie steht in der App unten in den Einstellungen). Eine App
  mit einer Brücke, die die Seite nicht spricht, bekommt die Seite des
  Browsers.
- Immer da, auch im Browser: `App.haptic(kind)` (die eine Stelle für
  spürbare Rückmeldung; sie löst nichts aus, denn consens vibriert nicht) und `App.share({title, text, url})`
  (`Promise<boolean>`, nie abgelehnt: das Teilen-Sheet der App, im Browser
  `navigator.share`, sonst `false`; ein relativer Link wird absolut).
- Anfrage `{v: 1, type, payload}`, Antwort `{ok: true, ...}` oder `{ok:
  false, error}` mit `invalid`, `unsupported` (unbekannte Version oder
  Fähigkeit), `too-large` (Datei über 64 MB), `failed`, `forbidden` (fremde
  Herkunft oder Frame), `cancelled` (die Person hat die Anmeldeseite
  geschlossen).

| Fähigkeit | Payload | Antwort | Im Web |
|---|---|---|---|
| `save-file` | `{name, mime, data}` (Base64) | `{completed}`: im Teilen-Sheet gesichert oder geteilt | `App.saveFile(blob, name)`; im Browser ein Download |
| `open-external` | `{url}` (nur `http(s)`) | `{}` | Safari-Sheet statt `window.open` (Integrations-App, Telegram) |
| `appearance` | `{scheme}` | `{}` | `App.windowColour` meldet das Theme der Seite |
| `appearance-system` | keine eigene Anfrage | keine | `appearance` nimmt auch `scheme: "system"` an; ohne sie meldet die Seite das aufgelöste Theme |
| `find` | `{}` | `{}` | `App.native.find()` öffnet iOS' Suche über der Seite: **… › Im Chat suchen** (`native-chat.js`) |
| `navigation` | `{tab, visible, language}` | `{}` | `App.native.setNavigation` meldet Bereich (`chat`, `history`, `watches`, `profile`), Sichtbarkeit und Sprache (`de`, `en`). Nur die App sendet `consens-native:navigate`; `preventDefault()` heißt angenommen. |
| `chat-actions` | keine eigene Anfrage | keine | `chat-controls.actions` sagt, dass der offene Chat ein eigenes Menü hat. `menusAhead` und `menu` liefern es als Art `chat`; `destructive` färbt eine Zeile rot. |
| `chat-controls` | `ChatControls` mit Ansicht, Kanal, Revision, Entwurf, Aktionen und Sprache | `{completed}` | `App.native.setChatControls` und `App.nativeChat.receive` für den Rückweg |
| `chat-header` | keine eigene Anfrage | keine | Bei `project: true` zeigt die Kopfzeile links den Pfeil mit Schaft (VoiceOver „Zurück zum Projekt“), auch in angehefteten Chats. Vor der Aktion `project` prüft die Seite den aktuellen Chat und dessen Projekt erneut. `chat-controls` akzeptiert `surface: "header"` ohne Eingabeaktionen. `demoPreview` kennzeichnet die lokale Demo. |
| `chat-helpers` | keine eigene Anfrage | keine | `chat-controls.helpers` liefert die sichtbaren Zeilen mit Status, Höhe und Abstand zum Feld. `HelperTray` ist direkt am Feld verankert. Erst nach Bestätigung wird die Web-Leiste unsichtbar und behält ihren Platz. `helper` schickt die aktuelle ID und den Zeilenindex zurück, −1 mit der ersten ID für die Zusammenfassung, −2 mit der letzten zum Ausblenden. Das optionale Feld `dismiss` beschriftet das ×, sobald alle Helfer fertig sind. |
| `chat-menus` | keine Anfrage | keine | `App.nativeChat.menusAhead` liefert alle Menüs vorab, `App.nativeChat.menu` eines beim Öffnen: je einen Einmalschlüssel und die Menühierarchie. |
| `chat-plan` | keine eigene Anfrage | keine | `chat-controls.plan` liefert die Zusammenfassung, Maße und bei geöffneter Liste bis zu 20 Schritte. `plan` meldet Laufkennung und bisherigen Zustand über `key` und `index` zurück. |
| `chat-scroll` | `{channel, action, top?}` | `{completed}` | `send` und `follow` nennen ein Ziel im sichtbaren Chat. `stop` beendet die Bewegung. Nur eine ausdrückliche Bestätigung übergibt die Fahrt an UIKit. |
| `chat-suggestion` | keine eigene Anfrage | keine | `chat-controls.suggestion` trägt, was als Nächstes geschrieben werden könnte (`composer-next.js`). Die App zeigt es im leeren Feld in Grau; ihr Pfeil sendet die Aktion `suggestion` an `App.nativeChat.receive`, und die Seite setzt es als Entwurf ein. |
| `chat-voice` | keine eigene Anfrage | keine | `chat-controls.voice` trägt Phase und Schlüssel. Die App reicht die gewählte Aufnahmetaste an `App.nativeChat.receive` weiter. |
| `launch-dictation` | `{action, account}` | `{completed}` | `status` liest die Wahl, `enable` und `disable` ändern sie, `begin` prüft die einmalige Freigabe |
| `sign-in.apple` | `{}` | `{idToken, nonce, code, name?}` | `App.native.signInWithApple()`: Anmelden und die Bestätigung vor dem Löschen des Kontos; unten |
| `sign-in.google` | `{}` | `{idToken}` | `firebase.js` meldet sich damit an (`signInWithCredential`); unten |
| `web-sign-in` | `{url}` (nur `https`) | `{callback}`: die Adresse `consens-sign-in://callback?…`, bei der die Anmeldung endete | `App.native.webSignIn(url)`: Anmeldung bei einem Dienst unter „Eigene Werkzeuge“, bei GitHub, Gmail und Google Kalender (`App.mcpSignIn.inApp`, `agent-mcp-sign-in.js`); unten |
| `haptics` | `{kind}`: `selection`, `light`, `medium`, `success`, `warning`, `error` | `{}` | angenommen, ohne Wirkung: Die App vibriert nicht. Ein anderer `kind` ist `invalid` |
| `share` | `{title?, text?, url?}` (Text oder Link nötig, Link nur `http(s)`) | `{completed}`: geteilt oder Sheet geschlossen | `App.share(...)`; im Browser `navigator.share` |
| `shared-items` | `{action: "take"}`, `{action: "done", id}` oder `{action: "clear"}` | `take`: `{id, text?, files}` wie bei `pick-files`, ohne `id`, wenn nichts mehr wartet; sonst `{}` | `App.native.sharedItems(action, id)`; `native-shared.js` (oben, „Aus anderen Apps teilen“) |
| `ready` | `{}` | `{}` | `native-bridge.js` sagt es selbst, sobald die Seite gemalt hat; die Abdeckung fällt |
| `pick-files` | `{source, count, maxBytes}`: `source` `camera`, `photos` oder `files`, `count` 1–10, `maxBytes` bis 64 MB | `{files: [{name, mime, size, data?}]}`, leer, wenn die Person schließt; `data` Base64, fehlt über `maxBytes`; ohne Kamera `unsupported` | `App.native.pickFiles(...)` gibt `File`-Objekte; die Kacheln Kamera, Fotos und Dateien im (+)-Menü (unten, „Dateien auswählen“). Sobald die Auswahl schließt, sendet die App `consens-native:picked` mit `{files: [{name, mime}]}` (`PickedNames`); das Lesen und Umwandeln dauert länger |
| `microphone` | keine Anfrage | keine | `NSMicrophoneUsageDescription` ist vorhanden. WebKit fragt beim Diktieren über `getUserMedia` nach der Freigabe. Alte Versionen ohne diese Fähigkeit zeigen kein Mikrofon. |
| `keyboard` | keine Anfrage: die App sendet `consens-native:keyboard` | keine | `composer-keyboard.js` (oben, „Tastatur“); eine Anfrage ist `unsupported` |
| `transparency` | keine Anfrage: die App sendet `consens-native:transparency` mit `{reduced, contrast}` nach jedem `ready` und bei jeder Änderung | keine | `native-bridge.js` setzt `html.no-glass` und `html.more-contrast` („Glas oder fest“); eine Anfrage ist `unsupported` |
| `push` | `{action: "status"}`, `"ask"` (die Frage von iOS, nur nach einem Tipp), `"register"` oder `"unregister"` | `register`: `{token, environment}`, ohne Erlaubnis `failed`; sonst `{permission: "default" | "granted" | "denied", connected}` | `App.native.push(action)`, nur über `native-push.js` („Mitteilungen“) |
| `live-activity` | `{action: "start", chat, since}` (`since` in ms) oder `{action: "end", chat}` | `start`: `{token, environment}`, sonst `{}`; `failed`, wo iOS keine erlaubt | `App.native.liveActivity(action, chat, since)`, nur über `native-live.js` in Apps ohne `live-runs` („Live-Anzeige“) |
| `live-runs` | `{action: "start", chat, since}` (`since` in ms), `{action: "end"}` oder `{action: "address"}` | `start`: `{key, token, environment}`; `address`: `{token, environment}`, ohne `token`, wo iOS keine erlaubt; sonst `failed` | `App.native.liveRuns(action, chat, since)`, nur über `native-live.js` und `native-push.js` („Live-Anzeige“) |
| `widget-access` | `{action: "status"}`, `{action: "connect", token}` (`cns_ops_` und 43 Zeichen), `{action: "disconnect"}`; alles andere `invalid` | `{connected, tokenId?}`: `tokenId` ist der SHA-256 des Schlüssels, nie der Schlüssel; Schlüsselbund verweigert `failed` | `App.native.widgetAccess(...)` auf der Admin-Seite verbindet das Widget (unten, „Das Widget“) |

Regeln:

- Eine Fähigkeit verschwindet nie ohne Versionssprung: alte Apps bleiben im
  Umlauf. Neue Fähigkeiten kommen nur fertig in die Liste, nie als
  Platzhalter.
- Die Beispiele unter `ios/ConsensKit/Tests/ConsensKitTests/Fixtures/bridge/`
  lesen beide Seiten: `BridgeTests.swift` und
  `tests/js/native-bridge.test.mjs`. Wer den Vertrag ändert, ändert sie und
  beide Tests. `ios/ConsensTests/BridgeIntegrationTests.swift` lädt das echte
  `native-bridge.js` in die App und prüft, dass beide dieselben Fähigkeiten
  kennen.
- Was eine fehlende Fähigkeit im Web bedeutet: ohne `sign-in.google` gibt es
  keinen Google-Knopf (Google sperrt OAuth in eingebetteten WebViews), ohne
  `sign-in.apple` keinen Apple-Knopf, ohne
  `web-sign-in` steht bei der Anmeldung eines eigenen Werkzeugs, bei GitHub und Google, dass die App
  zuerst aktualisiert werden muss, ohne
  `universal-links` gilt der Weg der Home-Bildschirm-App (Passwort-Mail statt
  Anmeldelink, `HOME_SCREEN_APP` in `static/firebase.js`).

## Mit Google anmelden

Google sperrt seine Anmeldung in eingebetteten WebViews. In der App öffnet
„Continue with Google“ deshalb Googles Seite in einem
`ASWebAuthenticationSession`-Sheet (iOS fragt vorher „„consens“ möchte zum
Anmelden „accounts.google.com“ verwenden“).

- OAuth 2.0 für installierte Apps mit PKCE (S256), ohne Client-Secret,
  Bereiche `openid email profile`, `prompt=select_account`. Google leitet auf
  die umgekehrte Client-ID zurück (`com.googleusercontent.apps.…:/oauthredirect`);
  die Session fängt dieses Schema selbst, die App meldet keinen URL-Typ an.
- `firebase.js` startet in der App ohne Firebases Popup-Resolver, der auf
  Handys sonst vor der Antwort auf „Wer ist angemeldet?“ Googles Rahmen lädt.
  IndexedDB muss dabei in der Speicherliste bleiben: `getAuth` legt die
  Anmeldung während seines Starts dort ab, ein abgebrochener Start lässt sie
  liegen.
- Die App tauscht den Code bei `oauth2.googleapis.com/token` gegen das
  ID-Token und gibt es dem Web. `firebase.js` (`startAppGoogleSignIn`)
  meldet sich damit per `signInWithCredential` an: Die Sitzung gehört wie im
  Browser allein dem Firebase-Web-SDK, die App speichert nichts.
- Der Client ist der iOS-OAuth-Client „consens iPhone“ (Bundle-ID
  `io.consens.app`) im Google-Cloud-Projekt `consensai`, `ConsensGoogleClientID`
  in `ios/Config/Info.plist`. Er muss im Projekt von consens' Firebase liegen:
  Firebase nimmt nur ID-Tokens für Clients des eigenen Projekts an. Geheim ist er
  nicht, ein iOS-Client hat kein Secret.
- Schließt die Person Googles Seite, antwortet die Brücke `cancelled`, und
  der Dialog sagt dasselbe wie beim geschlossenen Pop-up im Browser.
- Tests: `GoogleSignInTests.swift` (Client-ID, PKCE, Adresse, Rückweg,
  Token-Antwort), `tests/js/native-bridge.test.mjs` und
  `tests/e2e/test_auth_dialog.py` (das Web meldet sich mit dem Token der App
  an). Den echten Weg prüft nur eine Anmeldung von Hand
  ([smoke-checklist.md](smoke-checklist.md)).

## Mit Apple anmelden

Apple verlangt den Knopf neben dem von Google. Er steht im Login-Dialog über
dem von Google, sobald der Server ihn anbietet (`offered()` in
`app/services/apple_sign_in.py`, als `window.APPLE_SIGN_IN` in der Seite).
Ohne Apples Schlüssel bleibt er überall verborgen: Es entstünden sonst Konten,
deren Zugang bei Apple beim Löschen niemand beenden kann.

- **In der App** zeigt `AppleLogin` Apples eigenes Sheet. Die Anfrage trägt den
  SHA-256 eines einmaligen Werts, die Antwort den Wert selbst; Firebase
  vergleicht beide (`signInWithCredential` mit `rawNonce`). Den Namen nennt
  Apple nur beim ersten Mal und nur der App, das Web trägt ihn ins Konto ein.
- **Im Browser** öffnet Firebase Apples Fenster, auf Handys die
  Weiterleitung wie bei Google. In den eingebauten Browsern anderer Apps fehlt
  der Knopf.
- **Konto löschen:** Apple verlangt, dass der Zugang mitendet. Wer Apple
  verbunden hat, bestätigt deshalb nach der Rückfrage noch einmal bei Apple.
  Schließt die Person das Fenster, wird nichts gelöscht; jeder andere Fehler
  bei Apple hält die Löschung nicht auf. Die App schickt den einmaligen Code
  (der Server tauscht ihn sofort), der Browser ein Zugangstoken. Der
  Löschauftrag hebt es bis zum Widerruf auf und versucht es erneut, solange
  Apple nicht antwortet.
- **Einrichten:** Apple Developer: „Sign in with Apple“ für die App-ID
  `io.consens.app`, eine Services ID mit der Domain und der Rückadresse
  `https://<authDomain>/__/auth/handler`, ein Schlüssel dafür, und der Absender
  der Mails unter „Email Communication“ (sonst kommt bei verborgener Adresse
  keine an). Firebase: die iOS-App `io.consens.app` und den Anbieter Apple mit
  Services ID, Team, Schlüssel-ID und Schlüssel. Server: `APPLE_SIGN_IN_KEY_ID`,
  `APPLE_SIGN_IN_PRIVATE_KEY` (Inhalt der `.p8`-Datei), `APPLE_SIGN_IN_TEAM_ID`
  (sonst `APNS_TEAM_ID`) und für Browser `APPLE_SIGN_IN_SERVICE_ID`. Die
  Server-Werte zuletzt: Mit ihnen erscheint der Knopf.
- Tests: `AppleSignInTests.swift`, `tests/test_apple_sign_in.py`,
  `tests/test_account_deletion_retry.py`, `tests/js/native-bridge.test.mjs`,
  `tests/e2e/test_auth_dialog.py`. Den echten Weg prüft nur eine Anmeldung von
  Hand ([smoke-checklist.md](smoke-checklist.md)).

## Bei einem eigenen Werkzeug, GitHub oder Google anmelden

Ein MCP-Server mit Anmeldung ([agent-integrations.md](agent-integrations.md),
„Your tools“), GitHub und das Google-Konto für Gmail und Kalender öffnen ihre Anmeldeseite in demselben
`ASWebAuthenticationSession`-Sheet (`WebSignIn`), das auch Googles Anmeldung
zeigt. Ein neues Fenster gibt es in der App nicht, und viele Dienste sperren
ihre Anmeldung in eingebetteten WebViews.

- Der Dienst schickt die Person zu consens zurück. Der Server erkennt am
  `state` mit dem Vorsatz `app.`, dass die App gefragt hat, und leitet auf
  `consens-sign-in://callback` weiter. Dieses Schema fängt nur die laufende
  Session; die App meldet keinen URL-Typ dafür an.
- Die App gibt die Adresse unverändert an die Seite. Einlösen kann sie nur die
  WebView, die gefragt hat: Sie hält das HttpOnly-Cookie des Versuchs. Zugangs-
  und Erneuerungstoken sieht weder die App noch die Seite.
- GitHub hat zwei Seiten, das Sheet zeigt je Anmeldung eine: zuerst die
  Anmeldung, und nur wenn die App dort noch nirgends installiert ist, danach
  die Installation. Beide Dienste rufen mit `app: true` ihr `/connect`; der
  Rückweg ist für alle drei `app/core/oauth_callback.py`.
- Tests: die Fixture `web-sign-in.json` auf beiden Seiten,
  `tests/js/agent-mcp-sign-in.test.mjs`, `agent-github.test.mjs`,
  `agent-google.test.mjs`, `tests/test_oauth_callback.py` und `tests/test_mcp_oauth.py`. Den
  echten Weg prüft nur eine Anmeldung von Hand
  ([smoke-checklist.md](smoke-checklist.md)).

## Dateien auswählen

Eine `WebPage` zeigt für `<input type="file">` **keine** Auswahl, auch ohne
eigenen `dialogPresenter`: Ohne `Dialogs.handleFileInputPrompt` bricht die
Auswahl unsichtbar ab. `FilePicker` fragt dort zuerst Fotomediathek, Foto
aufnehmen (nur mit Kamera) oder Datei auswählen. `WKOpenPanelParameters`
nennt unter iOS nur Mehrfachauswahl und Ordner, weder `accept` noch
`capture`; die Seite prüft Typ und Größe selbst.

Das (+)-Menü braucht deshalb die Brücke: Seine Kacheln Kamera, Fotos und
Dateien fragen mit `pick-files` nach genau einem Picker, und
`FilePicker.pick(_:)` öffnet ihn ohne Zwischenfrage (Kamera:
`UIImagePickerController`, Fotos: `PHPickerViewController` mit
`selectionLimit` = `count` und bei Mehrfachauswahl nummerierter Reihenfolge
(`.ordered`), Dateien: `UIDocumentPickerViewController` als
Kopie, dort ohne einstellbare Obergrenze. Bis zu zehn Dateien übergibt die
Brücke an die Seite, die meldet, was nicht mehr passt. Eine größere Auswahl
weist die Brücke als Ganzes ab). Die
Dateien liest `PickedFile.read` außerhalb des Main-Threads als Base64; eine
Datei über `maxBytes` kommt nur mit Name und Größe, damit die Seite sie als
zu groß nennt. Scheitert das Lesen eines Teils der Auswahl, meldet der
Picker `failed` für die Auswahl. So gelangen keine unbemerkt unvollständigen
Serien in den Entwurf. Ohne Kamera (Simulator) antwortet die Brücke `unsupported`.
Eine App ohne `pick-files` bekommt vom Web nur die Kachel „Files“, die das
Feld mit der Zwischenfrage öffnet. Fotos kommen als JPEG oder PNG
(`FileName.picked`), jede Sitzung hat unter `tmp/picks` einen eigenen Ordner.
Kamera-Konvertierung und Dateioperationen beim Teilen laufen außerhalb
des Main Actors. Die Brücke gibt die Auswahl direkt als Objekt an WebKit
zurück. Das spart eine weitere JSON-Kopie der Bilddaten.

## Das Widget

Das Widget „Übersicht“ zeigt dem Admin auf dem Home- und dem
Sperrbildschirm, was gerade bei consens läuft. Es lädt
`GET /api/admin/ops-snapshot` (Schema 1, Beispiel
`ios/ConsensKit/Tests/ConsensKitTests/Fixtures/ops-snapshot/snapshot.json`)
mit einem eigenen Schlüssel, nie mit der Sitzung der Seite.

- **Verbinden:** Die Admin-Seite in der App legt einen Schlüssel `cns_ops_…`
  an und gibt ihn mit `widget-access` (`connect`) der App. Die App speichert
  ihn mit ihrer Herkunft im Schlüsselbund, in der Gruppe, die sie mit dem
  Widget teilt (lesbar ab dem ersten Entsperren, nur auf diesem Gerät), und lädt
  das Widget neu. Zurück gibt sie nur die Kennung
  (`tokenId`, SHA-256 wie auf dem Server); `status` nennt sie nur für die
  eigene Herkunft. `disconnect` löscht den Schlüssel; die letzten Zahlen und
  eine Pause löscht das Widget selbst, sobald es keinen Schlüssel mehr
  findet, und zeigt „Noch nicht verbunden.“. Die Brücke antwortet nur der
  eigenen Seite im obersten Frame, keine andere Seite kommt an den
  Schlüssel.
- **Laden** (`OpsLoader`): Das Widget schickt den Schlüssel nur an die
  gespeicherte Herkunft, ohne Cookies und ohne Weiterleitungen. 200 sind die
  Zahlen; die letzte gute Antwort liegt als `ops-snapshot.json` im
  Cache-Ordner des Widgets, mit Herkunft, Schlüsselkennung und Abrufzeit
  (eine Datei statt UserDefaults: kein API mit Grundpflicht). Der Ordner
  kommt nicht ins Backup; leert iOS ihn, fehlen die Zahlen bis zum nächsten
  Abruf. Zahlen einer anderen Herkunft oder eines anderen Schlüssels zeigt
  das Widget nie und löscht sie, auch nach einem neuen Verbinden. 401/403
  heißt „Zugang beendet“, die Datei wird gelöscht. Ein anderes `schema`
  heißt „consens aktualisieren“. 429, 5xx oder kein Netz zeigen die letzten
  Zahlen mit Hinweis. Unbekannte Felder und Arten offener Punkte übergeht es;
  `spend`, `seo` und `previous_24h` dürfen fehlen, eine unlesbare Angabe
  fällt allein weg.
- **Takt** (`OpsRefresh`): 15 Minuten nach Erfolg; nach einem Fehler erst
  5 Minuten, dann ein Viertel des Alters der Zahlen, höchstens 30 Minuten.
  Der Server hält den Snapshot 60 Sekunden. iOS teilt jedem Widget ein
  Tagesbudget zu, in der Praxis kommen die Zahlen alle 15 bis 60 Minuten.
  Der Knopf ↻ (mittel und groß, `RefreshIntent`) lädt sofort. Zahlen ab
  zwei Stunden heißen „Veraltet“, auch wenn iOS bis dahin nicht neu lädt.
- **Pause** (`OpsPause`): Ein `Retry-After` bei 429 oder 5xx (Sekunden oder
  Datum, höchstens 6 Stunden) gilt für jeden Abruf, auch für ↻. Die Zeit
  liegt mit der Herkunft als `ops-pause.json` neben den Zahlen. Bis dahin
  fragt das Widget den Server nicht und zeigt die letzten Zahlen mit
  „Nicht aktualisiert“; ein Tippen auf ↻ zeichnet sie neu, ohne Fehler.
  Eine Antwort 200 hebt die Pause auf, 401, 403 und kein Netz setzen keine.
- **Größen:** Jede Größe führt mit derselben Zahl, den Antworten der
  letzten 24 Stunden, und darunter Balken, im großen Widget die letzten
  sieben Tage, sonst die 24 Stunden: Antworten an
  Menschen, fehlgeschlagene als Kappe im Rot der Übereinstimmung, eine
  Stunde ohne beides als feiner Strich, ein Punkt unter der laufenden
  Stunde. Neben der Zahl steht auf dem Home-Bildschirm die Änderung zum
  Vortag („+18 % zum Vortag“, `OpsSnapshot.answersChange`): dieselben
  Antworten in den 24 Stunden davor (`previous_24h.chats`), ganze Prozent,
  in Tinte statt Rot oder Grün, denn mehr Antworten sind weder gut noch
  schlecht. Sie fehlt ohne Vortag, bei 0 am Vortag und über +999 %, denn
  in den ersten Tagen nach dem Start ist der Vortag fast leer. Klein: dazu
  eine Statuszeile (veraltet, zu prüfen, läuft gerade
  oder alles ruhig, in dieser Rangfolge). Mittel: dazu aktive Konten, neue
  Konten, Watch-Läufe und Modellkosten der letzten 24 Stunden und „Stand
  16:51“ (die Uhrzeit wächst nicht wie „vor 5 Minuten“ und passt in die
  schmale Spalte). Groß: oben „Aktualisiert vor …“, neben der Zahl
  Antworten der sieben Tage, laufende und fehlgeschlagene Antworten und wie oft das
  Tageslimit eines Kontos erreicht war („3× Tageslimit erreicht“, `limited`:
  kein Fehler, deshalb ohne Rot, ohne Balken und kein offener Punkt); sind es
  vier Zeilen, entfällt die Wochensumme. Eine gescheiterte Antwort steht
  auch unter den offenen Punkten (`answers_failed`), sonst hieße es darunter
  „Alles ruhig“. Über jedem der sieben Balken steht die Zahl der Antworten,
  darunter der Wochentag, der letzte ist „heute“ in Tinte (`DayBars`,
  Kalendertage in Berliner Zeit). Nennt der Server keine Tage
  (`OpsSnapshot.days` ist nil), zeichnet auch das große Widget die 24
  Stunden, darunter drei Zeiten in der Uhrzeit des Telefons, und nennt die
  stärkste Stunde. Darunter die Kennzahlen in zwei Spalten (letzte
  24 Stunden; Konten und Watches, wie sie stehen), die Suche der letzten
  Woche (Impressionen mit Änderung zur Vorwoche, Klicks, Position) und die
  offenen Punkte als ganze Sätze, so viele wie Platz haben, oder „Alles
  ruhig“. Die offenen Punkte bekommen die Höhe zuerst; was übrig bleibt,
  verteilt sich gleich auf die Abstände zwischen den Blöcken, so endet ein
  ruhiger Tag nicht in einer Lücke. Sperrbildschirm: rechteckig (Zahl,
  Balken, Status; eine lange Zahl wird kleiner, statt abgeschnitten zu
  werden), rund (Zahl im Kranz der 24 Stunden, die laufende oben), eine
  Zeile („39 Antworten · 3 zu prüfen“). Im Kranz steht die Zahl so groß,
  wie der freie Kreis es zulässt: bis 9999 ohne Trennpunkt
  (`OpsFormat.tightCount`), wenn nötig in schmaler Schrift, darüber kurz
  wie überall (12K, deutsch erst ab „1,2 Mio.“). Zahlen sind
  `privacySensitive`.
- **Ohne Zahlen:** Zeichen, ein Satz und was zu tun ist: nicht verbunden
  („Im Admin verbinden ›“), Zugang beendet („Im Admin neu verbinden ›“),
  App zu alt („consens aktualisieren“), noch keine Zahlen (erster Abruf
  fehlgeschlagen oder Telefon seit dem Start nicht entsperrt). Mittel und
  groß behalten dabei den Aufbau der Übersicht: Zahl, Balken und (groß)
  die Spalten stehen als blasse leere Flächen an ihrem Platz, ohne Werte,
  daneben oder darunter Zeichen, Satz und Hinweis. Auf dem
  Sperrbildschirm steht nur ein kurzer Titel und „Admin öffnen ›“, für den
  ganzen Satz fehlt dort die Höhe. Galerie und Platzhalter zeigen erfundene
  Zahlen (`OpsSnapshot.sample`), nie echte.
- **Modellkosten** sind, was die Tageskonten aller Konten in der laufenden
  UTC-Stunde und den 23 davor für Modelle gebucht haben (gemessen und
  geschätzt, Admins eingeschlossen). Es ist nicht die Rechnung der Anbieter:
  Hintergrundarbeit ohne Konto (Topics, SEO-Puls) fehlt, und gezählt wird
  erst ab dem Tag, an dem die Zählung auf dem Server läuft. Sie kommen in
  Millionstel Euro und stehen in der Sprache des Telefons: mit Cent bis
  100 €, darüber ganze Euro, ab 10.000 € kurz, unter einem Cent „< 0,01 €“
  (`OpsFormat`). Die Suche fehlt ohne Bericht, bei einem fehlgeschlagenen
  oder einem über 10 Tage alten. Ihre Änderung zur Vorwoche folgt derselben
  Regel wie die zum Vortag (keine bei 0 davor oder über +999 %).
- **Tippen** öffnet `consens://admin`; die App lädt `<Herkunft>/admin`, ob
  sie lief oder erst startet. Beim Start kommt der Link gleich nach dem
  Laden von `/app`: die neuere Ladung ersetzt die ältere, nur ihre Ereignisse
  heben die Abdeckung (`Shell.open`, `WidgetLinkTests.swift`). `AppLink`
  kennt nur diesen Link, jeder andere bleibt ohne Wirkung. Das Schema
  `consens` steht mit Absicht nicht in `CFBundleURLTypes`, damit keine
  andere App und keine Webseite die App in den Admin schicken kann; das
  eigene Widget braucht den Eintrag nicht.
- **Aussehen:** Tinte auf Grund, hell und dunkel, Systemschrift, Ziffern
  gleich breit. Farbe nur, wo etwas nicht stimmt: Rot der Übereinstimmung
  für fehlgeschlagen und zu prüfen, Bernstein für veraltet, nicht
  aktualisiert und eine fallende Suche, Grün für das Häkchen von „Alles
  ruhig“ und eine steigende Suche. Immer mit Symbol
  oder Wort, denn auf getöntem und klarem Home- und auf dem
  Sperrbildschirm zeichnet iOS einfarbig; Zahl, Balken und Zeichen sind
  dort die Akzentfarbe.
- **Tests:** `OpsSnapshotTests.swift` und `OpsAccessTests.swift` (ConsensKit
  auf dem Mac: Lesen, Prüfen, Vortag und Vorwoche, Anfrage, Antworten,
  Takt, Pause mit fester Uhr, Formate, Link),
  `BridgeTests.swift` (`widget-access.json`), `WidgetStoreTests.swift`
  (echter Schlüsselbund im Simulator: die geteilte Gruppe schreiben und
  lesen, eine fremde Gruppe wird abgewiesen, das eingebettete Widget nennt
  dieselbe Gruppe; der eigene Cache-Ordner),
  `BridgeIntegrationTests.swift` (`widget-access` über das echte
  `native-bridge.js`), `WidgetLinkTests.swift` (Link gleich nach dem Start,
  gegen einen Server auf dem Mac).

## Mitteilungen

Das iPhone meldet Rückfragen und Fehler auch bei geschlossener App.
Die Live-Anzeige zeigt den erfolgreichen Abschluss einer Antwort. Der Server
filtert `done` für normale APNs-Mitteilungen in `app/services/push.py` aus
(`_wants`). Die App erzeugt selbst keine Mitteilung.

- **Schalter:** derselbe wie im Browser (**Profil › Agent ›
  Benachrichtigungen**, dazu das Angebot in der Live-Zeile nach 20 Sekunden).
  Erst der Tipp darauf löst die Frage von iOS aus (`push` mit `ask`). Hat der
  Server keinen Apple-Schlüssel, fehlt beides (`data-push-app` in
  `templates/index.html`). Hat iOS die Mitteilungen gesperrt, steht unter der
  Gruppe, wo man sie wieder einschaltet.
- **`native-push.js`** ersetzt in der App `App.push` (`push.js`) und meldet das
  Gerät beim Einschalten, bei einem neuen Token, bei Änderung von „Nur bei
  Rückfragen im Chat“ und einmal je Woche an. Der Filter gilt für dieses Gerät.
  Der Server meldet dann nur Rückfragen und Entscheidungen im Chat. Hinweise
  zu geplanten Aufgaben ohne Chat bleiben erhalten.
  Ausschalten, Abmelden und Kontowechsel löschen den Eintrag am Server **bevor**
  das ID-Token weg ist, melden das Gerät bei Apple ab und räumen den
  Sperrbildschirm (`unregister`). Antwortet der Server dabei nicht, gilt der
  Token trotzdem nicht mehr; der Server löscht ihn mit der nächsten Meldung.
- **`Notices`** (`ios/Consens/Notices.swift`) spricht mit iOS. Ist die App
  vorne, zeigt sie nichts. Steht der Chat auf dem Bildschirm, verschwindet
  seine Mitteilung.
- **Ein Tipp** wird zu `Entrance.chat` („Von außen in die App“). Eine offene
  Seite wechselt an Ort und Stelle. Startet die App erst, lädt sie gleich
  `/app#chat=<id>` und sagt es der Seite noch einmal, falls die ihr Konto beim
  Laden nicht kannte. Bei abgelaufener Sitzung merkt sich die Seite die
  Chat-ID für die nächste Anmeldung. Während die Seite den Kontostatus
  ermittelt, ersetzt ein weiterer Einstieg das bisherige Ziel.
- **Rückkehr** aus dem Hintergrund prüft auch die Registrierung bei Apple.
  Fehlt sie, holt die App bei eingeschalteten Mitteilungen erneut den Token.
  Nach einem Netzausfall gleicht sie die ausstehende Anmeldung oder einen
  unbestätigten Filter beim nächsten `online` ab.
- **Kein Inhalt:** kein Titel, kein Text aus dem Chat, auch nicht vom Gerät
  ergänzt. Eine Notification Service Extension gibt es deshalb nicht.

**Schnittstelle.** Beides nur mit `Authorization: Bearer <Firebase-ID-Token>`.

- `PUT /api/my/push/devices` mit `{"transport": "apns", "token": "<Hex>",
  "environment": "production" | "development", "questions_only": true, "start_token": "<Hex>"}` → `{"id": "<64 hex>"}`.
  `questions_only` ist optional und standardmäßig `false`. `start_token`, auch optional, ist die
  Adresse, unter der der Server eine [Live-Anzeige](#live-anzeige) beginnen kann.
  Derselbe Token noch einmal schadet nicht. 404: der Server hat keinen
  Apple-Schlüssel. 403: Konto wird gelöscht. 429 und 503 mit `Retry-After`.
- `DELETE /api/my/push/devices/{id}` → 204. Ein Token gehört immer dem zuletzt
  angemeldeten Konto. Meldet Apple einen Token als tot, löscht ihn der Server.
- **Umgebung:** `PushEnvironment` liest sie aus dem Profil im Bundle. Ein Build
  aus Xcode nennt dort `development`; TestFlight und App Store haben keines,
  also `production`. Beim Export ersetzt Xcode das Entitlement
  `aps-environment` selbst. Apple kennt einen Token nur in seiner Umgebung.

```json
{"aps": {"alert": {"title": "consens.io", "loc-key": "push.waiting"},
         "sound": "default", "thread-id": "<chat>", "mutable-content": 1},
 "kind": "waiting", "chat": "<chat>"}
```

Bei Chat-Mitteilungen ist `kind` jetzt `waiting` oder `failed`. Die Sätze `push.done`,
`push.waiting` und `push.failed` stehen in `Localizable.xcstrings`, gleich wie
im Browser (`push_worker()`, `app/core/web_app.py`; `test_ios_strings.py`
vergleicht sie). `apns-collapse-id` je Chat: Die nächste Mitteilung eines Chats
ersetzt die vorige.

Der Server braucht `APNS_KEY_ID`, `APNS_TEAM_ID` und `APNS_PRIVATE_KEY` (Inhalt
der `.p8`-Datei, Zeilenumbrüche auch als `\n`), dazu `APNS_TOPIC`, falls die
Bundle-ID nicht `io.consens.app` ist.

Tests: `tests/test_push.py`, `tests/js/native-push.test.mjs`,
`PushTests.swift`, `NoticesTests.swift`. Im Simulator zeigt
`xcrun simctl push booted io.consens.app <Datei>` eine Mitteilung ohne Server.

## Live-Anzeige

Eine einzige Anzeige auf dem Sperrbildschirm und in der Dynamic Island für alle
Antworten des Kontos, die gerade laufen: die vom Server, die über das eigene Abo
auf einem [verbundenen Computer](connect.md#live-anzeige), egal an welchem Gerät
sie begannen. Je Chat eine Zeile, links der Anfang seines Namens, rechts, wie es steht:

| Status | Zeichen davor | Reihenfolge |
| --- | --- | --- |
| **Braucht dich** (fett) | orange | zuerst, wer am längsten wartet |
| Fehlgeschlagen | rot | danach, das Neueste oben |
| Arbeitet | keines | ebenso |
| Fertig | grün | ebenso |

- **Zeilen:** auf dem Sperrbildschirm vier, in der aufgeklappten Insel drei, bei großer
  Schrift weniger; iOS schneidet beides bei 160 Punkten ab. Der Rest ist eine leise Zeile
  („2 weitere“). Ein einzelner Chat hat seinen Namen über die ganze Breite und darunter Status
  und Zeit. Gekürzt wird immer der Name, nie der Status.
- **Logo:** Es hat keine eigene Spalte, die Breite gehört den Namen. Auf dem Sperrbildschirm
  steht es klein am Ende der letzten Zeile, bei mehreren Chats immer an derselben Stelle, auch
  wenn links nichts steht. Fehlt die Höhe, fällt es weg, nie ein Chat. In der aufgeklappten
  Insel steht es neben der Kamera, wo sonst nichts Platz hat.
- **Name:** der aus der Liste der Chats (`title`, sonst die erste Frage). Der Server
  schneidet ihn auf 40 Zeichen, nie mitten durch ein Emoji (`live_board.short_name`). Ohne
  Namen steht dort „Neuer Chat“. Ein neuer Name kommt mit der nächsten ruhigen Meldung an, ein gelöschter Chat geht sofort.
- **Tipp:** Eine Zeile öffnet ihren Chat (`Link` auf `consens://chat/<id>`, `AppLink.chat`).
  Apple beschreibt das nur für die aufgeklappte Insel, es geht auch auf dem Sperrbildschirm.
  Daneben und in der kompakten Insel gilt `widgetURL`: der Chat, der am längsten wartet, sonst
  der einzige, sonst die App.
- **Kompakte Insel:** links die Marke, rechts das Zeichen, die Zeit oder die Zahl, kein Name.
- **Wer die Namen sieht:** Sie gehen über Apple und stehen auf dem gesperrten iPhone, anders
  als bei den Mitteilungen, die keinen Titel zeigen. Mit `privacySensitive()`
  kann iOS sie auf dem gesperrten Gerät verdecken; wann es das bei einer Live-Anzeige tut, sagt
  Apple nicht, darauf bauen wir also nichts. Am Server liegen die Namen nur im Arbeitsspeicher
  und in keinem Protokoll.

**Nur mit Apple-Schlüssel am Server.** Eine verlassene App schläft nach
Sekunden und erfährt das Ende nicht. Deshalb gibt es eine Anzeige nur, solange das
iPhone für Mitteilungen angemeldet ist (`App.push.active()`); sie hat keinen eigenen
Schalter, iOS hat einen (**Einstellungen › consens › Live-Aktivitäten**).

**Der Stand** (`app/services/live_board.py`, je Konto, nur im Arbeitsspeicher).
`live_activity.Run` sagt von jeder Antwort dieses Servers, wann sie beginnt, wartet
und endet, Connect schickt seine Antworten jedes Mal vollständig (`live`). An Apple
gehen die Zahlen, die ersten fünf Chats, die Kennung für den Tipp und der Beginn, wenn es
nur einer ist:

```json
{"working": 2, "waiting": 1, "chat": "<chat>",
 "chats": [{"id": "<chat>", "name": "Steuererklärung 2026", "state": "waiting"}]}
```

Nullen fehlen, `since` sind Unix-Sekunden. Apple nimmt höchstens 4 KB; mit fünf Namen aus
lauter Emojis sind es unter 3. `RunsActivity.ContentState` liest nachsichtig: Eine Meldung, die
iOS nicht lesen kann, verwirft es ohne ein Wort, und alte Apps bleiben lange im Umlauf. Eine
unlesbare Zeile kostet nur sich selbst, ohne Liste stehen dort die Zahlen („2 arbeiten“). So
sieht auch der erste Augenblick aus, bis der Server die Anzeige kennt.
Nicht dabei: temporäre Chats, Vergleiche und Watches. Was von selbst begann (eine
geplante Aufgabe, eine Reparatur, die Nachricht eines anderen Chats), beginnt erst dann
eine Anzeige, wenn es jemanden braucht.

**Beginn, auf zwei Wegen:**

- **Hier gefragt:** `native-live.js` schickt `live-runs` mit `start`. `RunsDisplay`
  (`ios/Consens/RunsDisplay.swift`) zeigt sie, oder nimmt die, die schon steht, und gibt
  Schlüssel und Adresse zurück. Beide gehen mit der Kennung des Geräts an
  `PUT /api/my/push/live` (`{device, key, token, environment}` → 204; 409, wenn nichts läuft:
  Dann verschwindet sie wieder; 404 ohne Apple-Schlüssel).
- **Woanders begonnen oder App zu:** Nach 10 s startet der Server sie mit einer Meldung an
  Apple (`event: start`, ab iOS 17.2). Die Adresse dafür holt die Seite mit `live-runs` und
  `address` und meldet sie als `start_token` mit dem Gerät an. iOS verlangt dazu einen
  Hinweis („Eine Antwort läuft.“, ohne Ton), weckt die App, und die meldet die Adresse der
  neuen Anzeige an `POST /api/push/live` (`{key, token, environment}`).

**Der Schlüssel** (`key`) gehört zu genau einer Anzeige. Ihn macht, wer sie beginnt: der
Server für die Meldung, sonst `RunsActivity.newKey()`. Die geweckte App hat keine
Anmeldung, er ist ihr Ausweis (am Server als SHA-256). Sie nennt ihn bei jedem Öffnen und wenn
iOS der Anzeige eine andere Adresse gibt. 204: Der Server schickt den Stand gleich noch
einmal, verpasste Meldungen sind damit aufgeholt. 404: Er kennt sie nicht, und die App nimmt
sie weg. Ohne Antwort bleibt sie stehen. Nach dem Abmelden (`io.consens.runs-display`) zeigt
die App keine mehr, auch keine, die noch unterwegs war.

Wer eine Anzeige wegwischt, bekommt keine neue, bis alles vorbei ist oder die App neu lädt
und hier noch etwas läuft. „Nur bei Rückfragen im Chat“ gilt für Mitteilungen, nicht für
die Anzeige. Beim ersten Mal fragt iOS auf dem Sperrbildschirm, ob consens Live-Aktivitäten
zeigen darf.

**Danach** spricht nur der Server: sofort (Priorität 10), wenn jemand gebraucht wird, etwas
fertig ist oder fehlschlägt, sonst höchstens alle 15 s mit Priorität 5, weil Apple dringende
Meldungen je Stunde begrenzt. Ist alles vorbei, steht das Ergebnis noch 5 Minuten in
derselben Anzeige, damit die nächste Antwort dort weitergeht, dann bis zu 30 Minuten nur
noch auf dem Sperrbildschirm. Selbst gestoppte Antworten gehen sofort, gelesene auch,
solange die Anzeige noch Meldungen nimmt. Öffnet man die App, räumt sie Beendetes ab. Nimmt
Apple eine Meldung gerade nicht an, geht sie mit wachsendem Abstand noch einmal raus, die
letzte einer Anzeige so lange, bis Apple sie hat.

**Nichts bleibt auf „Arbeitet“ stehen:**

- Jede Meldung gilt 15 Minuten, alle 10 kommt eine. Danach steht bei dem, was lief,
  **Öffnen** und keine Zeit. Was fertig ist, bleibt fertig. iOS sieht frühestens zwei Minuten
  nach einer Meldung nach, ob sie abgelaufen ist.
- Ein Computer ohne Leitung verliert seine laufenden Antworten nach 90 s. Kommt er zurück,
  schickt er alles neu. Einer, den die Person trennt, verschwindet sofort mit allen Chats.
- Vor dem Ende des Server-Prozesses beendet er seine Anzeigen. Der nächste beginnt für die
  Computer eine neue.
- iOS beendet eine Anzeige nach acht Stunden; kurz davor löst der Server sie ab.
- Hat jemand die App im App-Umschalter beendet, sagt Apple nicht zu, dass iOS sie weckt.
  Dann kennt niemand die Adresse: Die Anzeige gilt 3 Minuten, dann steht dort **Öffnen**. Nach
  20 Minuten versucht es der Server auf diesem iPhone noch einmal, danach erst wieder, wenn
  die App eine Anzeige meldet oder selbst eine beginnt, oder nach knapp acht Stunden.

**Farben** von Schrift und Grund kommen von iOS. Eigene passen nicht: Der
Sperrbildschirm löst beide in verschiedenen Schemata auf.

**Eine Anzeige je Antwort** (`live-activity`, `RunActivity`, `LiveRuns`, `RunWidget`) hat
die App 1.0 (2), die `live-runs` nicht kennt. Für sie bleibt `services/live_activity.py`:
`PUT /api/my/push/live` mit `chat` statt `device`, ein Wort und die Zeit, weg mit jedem Ende.
Eine neue App nutzt sie nur mit einer Seite, die `live-runs` noch nicht kennt.

Tests: `tests/test_live_board.py`, `tests/test_push.py`, `tests/test_connect_line.py`,
`tests/connect/standing.test.mjs`, `tests/js/native-live.test.mjs`,
`RunsActivityTests.swift`, `RunsDisplayTests.swift`, `RunActivityTests.swift`,
`LiveRunsTests.swift`. Der Simulator kann eine Anzeige zeigen, aber keine Meldung dafür
empfangen: Der Beginn durch den Server braucht ein iPhone
([smoke-checklist.md](smoke-checklist.md)).

## Texte

Jeder sichtbare Text hat Deutsch: `ios/Consens/Localizable.xcstrings`
(Ansichten, Alerts, Kurzbefehle), `ios/Consens/AppShortcuts.xcstrings` (die
Sätze für Siri) und `ios/Consens/InfoPlist.xcstrings` (was iOS für die
App zeigt, etwa die Kamera-Frage, das Menü des App-Symbols, und `CFBundleName` „consens“, mit dem iOS
die App in eigenen Fragen nennt; ohne ihn hieße sie dort wie das Modul
„Consens“). Das Widget hat eigene in `ios/ConsensWidget/` (Ansichten, Name
und Beschreibung in der Galerie, der Knopf ↻; `CFBundleDisplayName`), ebenso
die Teilen-Erweiterung in `ios/ConsensShare/`. Einzahl
und Mehrzahl sind ganze Sätze. Xcode trägt einen Text aus dem Code nur
beim Öffnen in Xcode ein, nie in einer Build von der Kommandozeile:
`tests/test_ios_strings.py` findet Texte ohne Eintrag und Einträge ohne
Deutsch. Glossar wie im Web ([i18n.md](i18n.md)).

## Prüfen

- `pwsh ./dev.ps1 check ios` (`scripts/check_ios.py`, nur auf einem Mac mit
  Xcode): `swift format lint --strict`, `swift test` (ConsensKit) und
  `xcodebuild build-for-testing` und `test-without-building` im Simulator
  „iPhone 18 Pro“; das Schema baut das Widget
  mit. Jede Warnung in einer Swift-Datei unter `ios/` lässt die Prüfung
  scheitern. Ein neuer Ordner mit Swift-Dateien gehört in `SOURCES`
  (`tests/test_check_ios.py` prüft das).
  `ConsensUITests` startet die Debug-App als eigenen Prozess. Eine kleine
  HTML-Seite auf der Loopback-Adresse des Simulators stellt ein Textfeld
  bereit. Der Test tippt hinein, schreibt, schließt das Feld und schreibt
  erneut. Ein zweiter Test startet mit sehr großer Schrift und einer
  HTTP-503-Antwort. Er tippt auf „Erneut versuchen“ und schreibt in das
  Feld der wieder erreichbaren Seite. Der Tab-Test beginnt mit einem Tipp
  auf die native Leiste, schreibt in die Seite und prüft Sprache, Auswahl,
  Text und Sichtbarkeit beim Wechsel. Der Editor-Test schreibt schon beim
  Laden und prüft Umschalt-Return und Return. Zum Aufziehen und Einklappen
  stellt die Testseite einen dreizeiligen Entwurf mit dem Cursor vor der
  letzten Ziffer wieder her. Die nächste Eingabe muss dort landen. Ein
  weiterer Fall startet mit gemerktem Start. Bei diesen beiden Tests hält
  der lokale Server alle Antworten bis zur Eingabe oder zum Tipp zurück.
  Für alle lokalen Testseiten verlängert die Debug-App mit `CONSENS_HELD_RESPONSE=1` auf
  `127.0.0.1` die Anfragefrist von 15 auf 90 Sekunden. Damit wartet die Anfrage
  bei einem langsamen WebKit-Start so lange wie der Test auf die lokale Seite.
  Ohne Freigabe antwortet der Testserver bei zurückgehaltenen Antworten nach
  60 Sekunden mit einem Fehler. Die
  Tests nutzen den regulären App-Start
  mit `CONSENS_BASE_URL` und brauchen weder einen laufenden Dev-Server noch
  eine Anmeldung.
- Worauf ein Test in der App wartet, wartet er mit `until`
  (`ios/ConsensTests/Waiting.swift`), nie mit einer Frist nach der Uhr: Der
  Simulator der CI hält die App manchmal minutenlang an.
- `pwsh ./dev.ps1 check browser -TestPath tests/e2e/test_ios_navigation.py,tests/e2e/test_ios_keyboard.py`
  prüft die Gegenrichtung mit der echten Seite und dem Manifest aus
  ConsensKit. Dazu gehören die erste Eingabe, der Wechsel während der
  Anmeldung, Entwürfe, Suche, Watch-Feld, Anmerkungen, Korrekturen und die
  Bewegung eines langen Chats beim Öffnen und Schließen der Tastatur.
- `check changed` startet sie, wenn sich etwas unter `ios/`,
  `static/js/native-bridge.js`, `dev.ps1` oder `scripts/check_ios.py`
  geändert hat (`IOS_READS` in `scripts/check_changed.py`). Die Dateinamen
  der App wählen keine Web-Tests; eine Änderung an den Fixtures wählt
  `tests/js/native-bridge.test.mjs` und `tests/js/composer-keyboard.test.mjs`
  (`keyboard.json`).
- CI: Job `ios` in `.github/workflows/tests.yml` auf `runs-on: xcode-27`
  mit `DEVELOPER_DIR` auf Xcode 27.2, nur wenn `ios-scope` (dieselbe Regel)
  ihn wählt, oder per `workflow_dispatch` mit `ios`/`full`. Zwei Macs teilen
  sich die Arbeit: `check_ios.py --part app` (Format, ConsensKit, App-Tests)
  und `--part ui` (`ConsensUITests`), beide bauen die App. Auf dem frischen
  Runner wartet `xcrun simctl bootstatus "iPhone 18 Pro" -b` vor dem App-Test
  auf den vollständigen Start des Zielgeräts, und zwar erst nach dem Bauen:
  nebeneinander brauchte ConsensKit zehn Minuten statt einer. Ein Startfehler beendet den
  Job. Fehler, die von Xcode genannten Testnamen und ihre Meldungen aus dem
  Ergebnisbündel (`ios/build/Tests.xcresult`) stehen als Annotation im Lauf
  (`scripts/ci_status.py` liest sie ohne Login). Ist der Job rot, lädt die CI
  das Bündel samt Bildschirmaufnahme als Artefakt `ios-test-results-<n>` hoch
  (7 Tage).
  Rote Tests laufen nicht noch einmal, mit einer Ausnahme: Meldet der Simulator
  das Ende der vorigen App nicht binnen 60 s („Failed to terminate“), hat der
  Test keine eigene Zeile ausgeführt. Ist das der einzige Fehler im Lauf,
  startet `check_ios.py` genau diese Tests einmal neu.
- **Xcode-Version wechseln:** lokal und in der CI zusammen, mit dieser Seite
  und einem grünen `check ios` (Runner-Label, `DEVELOPER_DIR`, Simulatorname
  in `scripts/check_ios.py`).
- Von Hand ([smoke-checklist.md](smoke-checklist.md)): Kamera
  (nur am Gerät), echte Anmeldung, Teilen-Sheet, echte Tastatur und
  Hardware-Tastatur, das Widget am Gerät.

## Veröffentlichen

Das Team in `ios/Config/Base.xcconfig` (`DEVELOPMENT_TEAM`, gilt für alle
Ziele) ist das bezahlte Apple-Developer-Konto (Einzelperson). Eine
Einreichung bei TestFlight oder im App Store gibt es nur auf ausdrückliche
Ansage, wie einen Deploy.

Aufs eigene iPhone, App und Widget zusammen, im Hauptordner (`<UDID>` nennt
`xcrun devicectl list devices`):

```sh
xcodebuild build -project ios/Consens.xcodeproj -scheme Consens -configuration Release -destination 'id=<UDID>' -derivedDataPath ios/build/device -allowProvisioningUpdates -allowProvisioningDeviceRegistration
xcrun devicectl device install app --device <UDID> ios/build/device/Build/Products/Release-iphoneos/Consens.app
```

- Die App-Gruppe `group.io.consens.app` und Mitteilungen gehören zu einer
  eigenen App-ID; das Sammelprofil des Teams (`*`) erlaubt sie nicht. Mit
  `-allowProvisioningUpdates` legt Xcode beim ersten Mal die App-IDs
  `io.consens.app` und `io.consens.app.share`, die Gruppe, die Fähigkeit
  „Push Notifications“ und die Profile selbst an. Dafür muss das Team in Xcode angemeldet sein. Das Widget bleibt
  beim Sammelprofil.
- **Zweite App daneben:** `CONSENS_BUNDLE_ID=<andere Kennung>` am Ende des
  Build-Befehls gibt App, Widget und Schlüsselbund-Gruppe eigene Kennungen;
  ein `PRODUCT_BUNDLE_IDENTIFIER` auf der Kommandozeile gälte dagegen für
  jedes Ziel, auch das Widget.

**Zu TestFlight** (App-Eintrag `io.consens.app` in App Store Connect):

```sh
xcodebuild archive -project ios/Consens.xcodeproj -scheme Consens -configuration Release -destination 'generic/platform=iOS' -archivePath <Ordner>/Consens.xcarchive -allowProvisioningUpdates
xcodebuild -exportArchive -archivePath <Ordner>/Consens.xcarchive -exportPath <Ordner>/upload -exportOptionsPlist <Datei> -allowProvisioningUpdates
```

- Die Optionsdatei nennt `method` `app-store-connect`, `destination` `upload`,
  `teamID`, `signingStyle` `automatic`, `uploadSymbols` und
  `manageAppVersionAndBuildNumber` (beide `true`). Damit vergibt Xcode die nächste
  freie Build-Nummer; `CURRENT_PROJECT_VERSION` bleibt 1, und mit dieser Nummer
  lehnt Apple den Upload ab. `destination` `export` legt dasselbe Paket nur lokal ab.
- `testFlightInternalTestingOnly` weglassen: Ein so markierter Build lässt sich
  externen Testern (öffentlicher Link) nicht geben.
- Interne Tester sind Mitglieder des Teams in App Store Connect und brauchen
  keine Prüfung. Externe brauchen für den ersten Build Apples Beta-Prüfung samt
  Testkonto.

Im Simulator signiert Xcode ohne Profil und gibt App und Widget die
Entitlements als simulierte mit. Der Schlüsselbund prüft die Gruppe dort
trotzdem (`WidgetStoreTests.swift`).

Datenschutz-Manifeste: `ios/Consens/PrivacyInfo.xcprivacy` nennt UserDefaults
mit Grund `CA92.1` (das letzte Theme, die Wahl zum Diktieren beim Start),
`ios/ConsensWidget/PrivacyInfo.xcprivacy` und
`ios/ConsensShare/PrivacyInfo.xcprivacy` nichts. Wer ein API mit
Grundpflicht einführt (Dateidaten, Startzeit des Geräts, freier Speicher,
UserDefaults), trägt es dort ein; deshalb liegt die UserDefaults-Anbindung
der App in `Shell.swift` und nicht in ConsensKit, das auch das Widget
enthält. Welche Daten die App sammelt, gehört in App Store Connect.

Offen, in dieser Reihenfolge:

1. „Mit Apple anmelden“ bei Apple, Firebase und auf dem Server einrichten (oben).
2. Universal Links (`/.well-known/apple-app-site-association`, Fähigkeit
   `universal-links`).
3. Der App-Store-Eintrag. Die Hilfe-Adresse dafür ist `/support`.
