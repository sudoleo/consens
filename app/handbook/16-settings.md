# Settings
Where every setting is and what it does.

## Find a setting {#settings}
words: preferences, options, Einstellungen, wo finde ich, konfigurieren, configuration, change settings, menu, Zahnrad, gear, search settings, wo stelle ich das ein, where are the settings, wo ist das Menü, etwas umstellen, Zahnrad finden, kannst du das für mich umstellen, change it for me
[[Settings]] is at the bottom of the sidebar (⌘, or Ctrl+,), on the iPhone the tab [[Profile]]. The search there finds a setting by its name or by what it does. Pages: [[Agent]], [[Memory]], [[Connections]], [[Display]], [[Account]]. On a phone shared links, help and feedback stand below them; on a computer shared links are in the account menu, feedback is an icon at the bottom of the sidebar, and help is the “?” at the top of the settings.

The agent can change some when asked: model, reasoning, preset of the reviewers, highlights, claim counts, agreement score and automatic corrections. It shows a card with the old and the new value, and only [[Apply]] changes something. Most settings belong to the account and apply on every device.

## Page Agent {#settings-agent}
words: Agent settings, Einstellungen Agent, mode, detailed progress, suggest, notes, automatic corrections, list of agent settings, Einstellungen zum Agenten, options for the agent
[[Settings]] → [[Agent]]:
- [[Mode]]: whether a new chat starts as [[Agent]] or [[Compare]].
- [[Reviewers]]: always, only in the workspace, off · [[Instructions for the reviewers]].
- [[Pass notes to the agent]] · [[Apply corrections automatically]].
- [[Detailed progress]]: every thought, command and output instead of one line.
- [[Suggest the next message]] · [[Notifications]] · [[Warn when pasting API keys]].
- [[Your tools]]: MCP servers · [[Workspace]]: time used today.
- [[Instructions for Compare]].

What is not switched on for the account is not shown, and what concerns the reviewers is hidden while they are off.

## Page Display {#settings-display}
words: appearance settings, Anzeige, Darstellung, list of display settings, Aussehen, Einstellungen zur Anzeige, Aussehen ändern, how it looks
[[Settings]] → [[Display]]: [[Appearance]], [[Language]], [[Streaming animation]], [[Letter animations]], [[Answer highlights]], [[Underline highlights]], [[Raw HTML]], and for older comparison answers [[Inline claim counts]] and [[Agreement score]].

## Dark or light {#appearance}
words: dark mode, light mode, Dunkelmodus, dunkel, hell, theme, Design, night, Farben ändern, automatic, schwarz, weiß, schwarzer Hintergrund, zu hell, too bright, blendet, nachts, white background, weißer Hintergrund, dark theme, augen
[[Settings]] → [[Display]] → [[Appearance]]: [[Automatic]] follows the device, or choose [[Light]] or [[Dark]]. Quicker: ⌘K → [[Switch between light and dark]]. It is set per browser. Other colours cannot be chosen.

## Language {#language}
words: German, English, Sprache, Deutsch, Englisch, change language, umstellen, übersetzen, French, Spanish, wrong language, antwortet auf Englisch, auf Deutsch umstellen, Menü ist englisch, buttons in English, alles auf Englisch, change to German, andere Sprache, Oberfläche, speaks English to me, warum antwortest du auf Englisch
[[Settings]] → [[Display]] → [[Language]]: German, English, or the language of the browser. That is the language of buttons and messages. Answers come in the language in which one writes; one can also ask for another.

In the iPhone app the default is [[iPhone language]]; German or English can be chosen there too.

## Text size and accessibility {#text-size}
words: font size, bigger text, Schriftgröße, größer, kleiner, accessibility, Barrierefreiheit, screen reader, VoiceOver, zoom, raw HTML, reduce motion, lesbar, contrast, zu klein geschrieben, winzig, kann das nicht lesen, schlecht sehen, tiny text, can't read, bigger letters, Buchstaben größer, Brille, font too small, blind, Schrift
There is no setting of its own for the text size: use the zoom of the browser (⌘+ or Ctrl+), in the iPhone app the text size of iOS, which all of its pages follow. The app can be used with the keyboard and with screen readers. It follows the system's settings for reduced motion and more contrast.

[[Underline highlights]] makes marks visible without colour. [[Raw HTML]] shows the app as plain HTML in the browser's own fonts and buttons.

## Animations {#animations}
words: streaming animation, letters, Buchstaben, Bewegung, flackern, animation off, Animation aus, typing effect, moving background, fade, es flackert, bewegt sich, too much movement, Buchstaben fliegen, letters flying around, make it still, schwebende Buchstaben, seekrank
Under [[Settings]] → [[Display]], [[Streaming animation]] lets words appear gradually as the agent writes. Turn it off even during an answer to see all the text received so far. The rest appears as it arrives. Your device’s reduced motion setting also turns this effect off.

[[Letter animations]] controls the letters drifting behind the empty start screen separately.

## Own instructions for all answers {#custom-instructions}
words: custom instructions, system prompt, personality, tone, Stil, always answer short, immer kurz antworten, duzen, eigene Anweisungen, Verhalten ändern, format, persona, wie soll es antworten, immer kurze Antworten, always short bullet points, antworte immer so, nicht so förmlich, soll mich duzen, in every chat, in allen Chats, no matter which chat, Schreibstil, general rule, keine Emojis, Stichpunkte, grundsätzlich, eigene Anweisungen für alle Chats
For the agent, the memory is the place: [[Settings]] → [[Memory]] → [[Add]] under [[How you want answers]] (while nothing is saved yet: [[Write a memory yourself]]), or, with [[Let Agent update memory]] on, just say “remember: keep answers short”. For one topic, use the instructions of a project. The reviewers and [[Compare]] have own fields under [[Settings]] → [[Agent]].

There is no separate field for a system prompt of the agent.

## Settings that belong to one browser {#device-settings}
words: not synced, only this device, Gerät, gilt nur hier, setting lost, Einstellung weg, private window, cookies deleted, API key warning, paste warning, am anderen Rechner anders, auf dem anderen Gerät wieder wie vorher, settings not the same on my other computer, Einstellungen übertragen, neu einstellen, not carried over, wieder Standard
These stay in the browser or device they were set in: appearance, language, notifications, microphone switches, the own OpenRouter key, width of panels, drafts, and the warning when pasted text looks like an API key ([[Warn when pasting API keys]]). Clearing the browser's data resets them.

## The warning about an API key in pasted text {#paste-warning}
words: possible API key, secret, password pasted, Schlüssel eingefügt, detected lines, Warnung, key leaked, einfügen Warnung, Schlüssel erkannt beim Einfügen, warns about a key, Warnung beim Einfügen, looks like a password
[[Possible API key in pasted text]]: the browser found something that looks like a key, before a draft is saved. [[Remove detected lines]] takes those lines out, [[Paste unchanged]] keeps them. It can flag examples and miss real keys. It is off until one switches on [[Settings]] → [[Agent]] → [[Warn when pasting API keys]], per browser; the iPhone app does not have it.
