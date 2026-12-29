# Compare: several models side by side
Ask several AI models the same question, read their answers next to each other and see where they differ.

## Compare several models {#compare}
words: side by side, multiple models, mehrere Modelle, nebeneinander, vergleichen, Vergleich, all models at once, GPT vs Claude, consensus, parallel, gegenüberstellen, drei KIs gleichzeitig fragen, same question to several AIs, mehrere fragen nebeneinander, Antworten gegenüberstellen, GPT und Claude vergleichen, all answers, wer antwortet besser, which AI is better, parallel fragen, Vergleich starten, compare models, Modelle vergleichen
In a new chat: (+) at the message field → [[Compare]], then ask. Two to {{ compare_most }} models answer independently and appear side by side. The model name at the field shows which ones; tap it to choose. [[Read one]] and [[Compare two]] in the reader show them in full; on a phone one swipes from answer to answer.

[[Settings]] → [[Agent]] → [[Mode]] makes [[Compare]] the default for new chats. A question may have {{ compare_words }} words. A chat stays in the mode it began with.

A normal chat with reviewers gives one checked answer; [[Compare]] gives the answers themselves and leaves the judgement to the reader.

## Choose the models that answer {#compare-models}
words: include, exclude, leave out, Modelle auswählen, ausschließen, weglassen, hinzufügen, at least two, mindestens zwei, limit models, Grok statt DeepSeek, anderes Modell im Vergleich, wer beim Vergleich mitmacht, swap a model, add a model, welche antworten nebeneinander, Modell tauschen, one more model
Tap the models at the message field: a preset, or [[Custom]] and then each model on or off; at least two, at most {{ compare_most }}. A changed choice counts from the next question. In a normal chat the same models are the reviewers.

In a comparison, a selected model that takes no files is paused for a question with an attachment. Only those selected models appear in the pause notice. It stays out of Agent chats, including restored drafts. A model that only cannot see pictures still answers.

## A model did not answer {#compare-failed}
words: failed, no answer, skipped, cut off, output limit, Modell antwortet nicht, fehlt, übersprungen, abgeschnitten, incomplete, unavailable, ein Modell fehlt, eine Spalte leer, one column empty, one of them did not answer, Antwort von einem Modell fehlt, only two of three answered
The others stay as they are. The card of the model says why: busy or unavailable at its provider, stopped, or cut off at its output limit (then the end is missing). Send the question again, or leave that model out next time. If the allowance left is too small for a question with [[Reasoning]], [[Send without reasoning]] is offered before anything is sent. If all fail, it is usually the connection or the allowance.

## Instructions for Compare {#compare-instructions}
words: system prompt, custom instructions, Anweisung für alle Modelle, eigene Vorgaben, Systemprompt, Rolle, tone, Compare Anweisungen, allen Modellen sagen, same instruction for all models, Vorgabe für den Vergleich
[[Settings]] → [[Agent]] → [[Instructions for Compare]]: a text sent to every model in [[Compare]]; [[Save instructions]] keeps it. The agent does not use it. For the agent, a memory or the instructions of a project do the same job.

## Agreement score, differences and older consensus answers {#agreement}
words: consensus, Konsens, score, Übereinstimmung, Widerspruch, contradictions, differences, Unterschiede, key claims, Punktzahl, coverage, high agreement, low agreement, claim counts, dissent, cite, Zahl von hundert, Prozent oben, number at the top, score out of 100, einig, uneinig, how much they agree, wie einig, Einigkeit, Bewertung, alte Antwort mit Zahl, Rating, Unterschiede der Modelle
Older chats in which consens wrote one answer out of several still show how far the models agreed: a score, [[Differences]], [[Answers]] and [[Sources]]. Contradictions and different emphasis are kept apart, and each point says which model holds what.

Agreement is a comparison of perspectives, not a fact check: models can agree on the same mistake. [[Settings]] → [[Display]] → [[Older answers]] decides whether the score and the counts are shown.

## Use an own OpenRouter key {#openrouter-key}
words: API key, OpenRouter, eigener Schlüssel, own key, API Schlüssel, bring your own key, sk-or, key not accepted, Schlüssel wird nicht angenommen, unlimited, eigener API Key, mit eigenem Schlüssel, use my own API key, OpenAI key, Anthropic key, Schlüssel eintragen, key rejected
[[Settings]] → [[Connections]] → [[Use OpenRouter]], enter the key and choose [[Save and test key]]. [[Compare]] then runs on that OpenRouter account instead of the daily allowance. The agent never uses this key.

The key stays in this browser until logging out; after that, or on another device, it has to be entered again. [[Key saved, but OpenRouter didn’t accept it. Check the key and try again.]]: usually a typing mistake, a deleted key or no credit there.
