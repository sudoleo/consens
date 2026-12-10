# iPhone-App

Die App ist eine Swift-Hülle um `https://www.consens.io/app`. Web und Backend
bleiben die eine Oberfläche, die gemeinsam deployt wird. Nativ ist nur, was
das Web in einer WebView nicht kann: Mit Google anmelden, Dateien sichern,
Dateien und Fotos auswählen, fremde Links in Safari öffnen und das
Erscheinungsbild der App. Später kommen Apple-Login, Universal Links, Push
und „Frag consens“ über Siri und Kurzbefehle dazu.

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
  Simulator, Run. Signieren braucht erst ein Gerät oder TestFlight
  (`DEVELOPMENT_TEAM` in `ios/Config/Base.xcconfig` ist leer).

## Aufbau

```
ios/Consens.xcodeproj     Projekt mit synchronisierten Ordnern: neue Dateien ändern die .pbxproj nicht
ios/Config/               xcconfig (Base, Debug, Release, Ziele), Info.plist (Herkunft, Google-Client)
ios/Consens/              App: Hülle, Brücke, Dialoge, Dateiauswahl, Offline-Bild, Texte, Assets
ios/ConsensTests/         Tests in der App (Brücke gegen das echte native-bridge.js)
ios/ConsensKit/           Swift-Package mit der Logik, ohne Simulator testbar (swift test)
ios/.swift-format         Format: 4 Leerzeichen, 120 Zeichen
static/js/native-bridge.js   die Web-Seite der Brücke
```

- **Strenge Einstellungen** (`ios/Config/Base.xcconfig`): iOS 26 als
  Minimum (SwiftUI `WebView`/`WebPage`), Swift 6, `SWIFT_STRICT_CONCURRENCY
  = complete`, Warnungen als Fehler, Standard-Isolation `MainActor`. Xcode
  27.2 lässt manche Concurrency-Warnungen trotz `-warnings-as-errors` durch;
  `scripts/check_ios.py` fängt sie (unten).
- **ConsensKit**: `AppConfig` (Herkunft prüfen: nur HTTPS, HTTP nur für
  `localhost`), `HostPolicy` (wohin eine Navigation geht), `Bridge` (Nachrichten
  lesen und beantworten, Dateinamen säubern), `GoogleSignIn` (Googles
  Anmeldung mit PKCE, ohne Netz testbar). Das App-Target bleibt dünn.
- **App**: `Shell` (die `WebPage`, ihr Zustand, Offline-Erkennung),
  `ShellView`, `Router` (`NavigationDeciding` nach `HostPolicy`),
  `BridgeHandler` (`WKScriptMessageHandlerWithReply`), `Dialogs`
  (`alert`/`confirm`/`prompt` und `<input type="file">`), `FilePicker`,
  `Presenter` (Teilen-Sheet, Safari-Sheet, Alerts), `GoogleLogin`
  (`ASWebAuthenticationSession` und Token-Tausch), `OfflineView`.
- **Icon und Zeichen** erzeugt `scripts/render_brand_assets.py` aus
  `static/brand` mit (`AppIcon.png` 1024 px, `Mark.imageset/mark.svg`);
  nicht von Hand ändern ([brand.md](brand.md)).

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
  eigenes Bild mit „Noch einmal versuchen“ statt einer weißen Seite.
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

## Die Brücke (Vertrag v1)

Die einzige Schnittstelle zwischen Web und App. Sie ist versioniert und
nennt ihre Fähigkeiten; das Web prüft Fähigkeiten, **nie User-Agent oder
App-Version**.

- Die App setzt beim Dokumentstart im obersten Frame ein eingefrorenes
  `window.consensNative = {version: 1, capabilities: [...]}` und den
  Message-Handler `consens` (`WKScriptMessageHandlerWithReply`). Der
  Handler antwortet nur dem obersten Frame der eigenen Herkunft.
- `static/js/native-bridge.js` (Head-Bundle, vor `app-bootstrap.js` und
  `firebase.js`) macht daraus `App.native`: `null` im Browser, sonst
  `{version, can(name), saveFile(blob, name), openExternal(url),
  setAppearance('light'|'dark'), signInWithGoogle()}`. Jede Methode gibt ein
  Promise; eine Absage wirft einen `Error` mit `.code`.
- Anfrage `{v: 1, type, payload}`, Antwort `{ok: true, ...}` oder `{ok:
  false, error}` mit `invalid`, `unsupported` (unbekannte Version oder
  Fähigkeit), `too-large` (Datei über 64 MB), `failed`, `forbidden` (fremde
  Herkunft oder Frame), `cancelled` (die Person hat Googles Seite
  geschlossen).

| Fähigkeit | Payload | Antwort | Im Web |
|---|---|---|---|
| `save-file` | `{name, mime, data}` (Base64) | `{completed}`: im Teilen-Sheet gesichert oder geteilt | `App.saveFile(blob, name)`; im Browser ein Download |
| `open-external` | `{url}` (nur `http(s)`) | `{}` | Safari-Sheet statt `window.open` (Integrations-App, Telegram) |
| `appearance` | `{scheme}` | `{}` | `App.windowColour` meldet das Theme der Seite |
| `sign-in.google` | `{}` | `{idToken}` | `firebase.js` meldet sich damit an (`signInWithCredential`); unten |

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

## Dateien auswählen

Eine `WebPage` zeigt für `<input type="file">` **keine** Auswahl, auch ohne
eigenen `dialogPresenter`: Ohne `Dialogs.handleFileInputPrompt` bricht die
Auswahl unsichtbar ab. `FilePicker` fragt zuerst Fotomediathek, Foto
aufnehmen (nur mit Kamera) oder Datei auswählen. `WKOpenPanelParameters`
nennt unter iOS nur Mehrfachauswahl und Ordner, kein `accept`; die Seite
prüft Typ und Größe selbst. Fotos kommen als JPEG oder PNG
(`FileName.picked`), Kopien liegen bis zum nächsten Start in `tmp/picks`.

## Texte

Jeder sichtbare Text hat Deutsch: `ios/Consens/Localizable.xcstrings`
(Ansichten, Alerts) und `ios/Consens/InfoPlist.xcstrings` (was iOS für die
App zeigt, etwa die Kamera-Frage, und `CFBundleName` „consens“, mit dem iOS
die App in eigenen Fragen nennt; ohne ihn hieße sie dort wie das Modul
„Consens“). Xcode trägt einen Text aus dem Code nur
beim Öffnen in Xcode ein, nie in einer Build von der Kommandozeile:
`tests/test_ios_strings.py` findet Texte ohne Eintrag und Einträge ohne
Deutsch. Glossar wie im Web ([i18n.md](i18n.md)).

## Prüfen

- `pwsh ./dev.ps1 check ios` (`scripts/check_ios.py`, nur auf einem Mac mit
  Xcode): `swift format lint --strict`, `swift test` (ConsensKit) und
  `xcodebuild test` im Simulator „iPhone 18 Pro“. Jede Warnung in einer
  Swift-Datei unter `ios/` lässt die Prüfung scheitern.
- `check changed` startet sie, wenn sich etwas unter `ios/`,
  `static/js/native-bridge.js`, `dev.ps1` oder `scripts/check_ios.py`
  geändert hat (`IOS_READS` in `scripts/check_changed.py`). Die Dateinamen
  der App wählen keine Web-Tests; eine Änderung an den Fixtures wählt
  `tests/js/native-bridge.test.mjs`.
- CI: Job `ios` in `.github/workflows/tests.yml` auf `runs-on: xcode-27`
  mit `DEVELOPER_DIR` auf Xcode 27.2, nur wenn `ios-scope` (dieselbe Regel)
  ihn wählt, oder per `workflow_dispatch` mit `ios`/`full`. Fehler stehen als
  Annotation im Lauf (`scripts/ci_status.py` liest sie ohne Login).
- **Xcode-Version wechseln:** lokal und in der CI zusammen, mit dieser Seite
  und einem grünen `check ios` (Runner-Label, `DEVELOPER_DIR`, Simulatorname
  in `scripts/check_ios.py`).
- Von Hand ([smoke-checklist.md](smoke-checklist.md)): Kamera (nur am Gerät),
  echte Anmeldung, Teilen-Sheet.

## Veröffentlichen

Noch nicht eingerichtet: Es braucht die Team-ID des Apple-Developer-Kontos
(Einzelperson). Eine Einreichung im App Store oder bei TestFlight gibt es nur
auf ausdrückliche Ansage, wie einen Deploy.

Offen, in dieser Reihenfolge:

1. Mit Apple anmelden (Pflicht neben Google-Login), Universal Links
   (`/.well-known/apple-app-site-association`, Fähigkeit `universal-links`),
   Push über APNs, TestFlight.
2. App Intent „Frag consens“ (öffnet `/app#q=…`, sendet nie) und der
   App-Store-Eintrag.
