# Allowance and tiers
How much one can use a day, what uses it, when it is full again, and what Free, Plus and Pro differ in.

## The daily allowance {#allowance}
words: limit, quota, usage, Kontingent, Tageskontingent, Verbrauch, wie viel kann ich, how many messages, wie viele Nachrichten, credits, tokens, percentage, Prozent, remaining, übrig, unlimited, reset time, wie viel ist noch übrig, how much do I have left, Prozentzahl, was bedeutet die Zahl unten, neben Limits, zurück zum Chat, aktualisieren, refresh, wie viele Fragen am Tag, how many questions per day, tägliches Limit, daily quota, Guthaben, fragen pro Tag, Limit, limits
Every account has one daily allowance shared by everything that runs on consens: answers, reviewers, comparisons, pictures, helpers and Watches. It is shown as a share that is left{% if left %}; right now {{ left }} is left on this account{% endif %}. [[Limits]] at the bottom of the sidebar names what is left: of this allowance, or with own plans connected the two that are tightest. A click opens the page [[Limits]]; [[Back to chat]] at its bottom left, a second click on [[Limits]] or Escape lead back to where one was. [[Settings]] → [[Account]] → [[Limits]] leads there too; on a phone the overview at the top of [[Settings]] does. It is full again at 00:00 UTC (1:00 in Germany in winter, 2:00 in summer). What is left over is not carried over. While an answer runs, a part is held for it and what is not needed comes back.

At 10% or less, a brief notice shows which limit is low, how much is left and when it refills. Tap it to open [[Limits]]. It appears once per period for the model selected for the next message.

When a comparison stops or a model cannot start, the unused part of the reservation is released as soon as the models that started have been counted. A model that already started can still cost part of the allowance. With an own OpenRouter key, [[Limits]] shows that comparisons use that key.

There is no fixed number of messages: a short question uses little, a long task with files, high reasoning and several reviewers uses much.

## What uses much of the allowance, and how to save {#save-allowance}
words: save, sparen, zu schnell verbraucht, used up fast, warum so viel, reduce usage, weniger verbrauchen, cheaper, long chat, teuer, expensive model, so schnell leer, eating up my quota, verbraucht zu viel, nur zwei Fragen gestellt und leer, runs out fast, mehr Fragen schaffen, länger auskommen, last longer, geht so schnell weg, make it last, frisst
Much: long chats (the whole chat is read again with every message), strong models, high reasoning, many reviewers, [[Compare]] with many models, workspace tasks, frequent Watches.

To save:
- start a new chat for a new topic;
- choose a smaller model and [[Auto]] or low reasoning;
- fewer reviewers, or [[Only in the workspace]];
- look at Watches less often;
- run [[Compare]] on an own OpenRouter key, or use an own Claude or ChatGPT plan, where that is available: neither uses the allowance.

## The allowance is used up {#allowance-used-up}
words: You've used today's allowance, limit reached, aufgebraucht, Limit erreicht, leer, nothing left, when again, wann wieder, not enough allowance, geht nicht mehr, mehr bekommen, more usage, für heute alles verbraucht, wann darf ich wieder, ich kann nicht mehr schreiben, blocked until tomorrow, morgen wieder, no more questions today, out of quota, heute nichts mehr, when can I continue, was tun wenn leer
[[You’ve used today’s allowance.]] It is full again at 00:00 UTC; the message usually names the time in the person's own time zone. The question stays in the field.

[[Not enough of today’s allowance is left for this step.]] means that something is left, but too little for this model: a smaller model ([[Try a smaller model]]), no reasoning or fewer reviewers may still work. Where an own Claude or ChatGPT plan may be used, the message offers to go on with it.

More cannot be bought today. Someone who regularly needs more can write to contact@consens.io.

## Free, Plus and Pro {#tiers}
words: plan, subscription, Stufe, Tarif, difference, Unterschied, upgrade, what do I get, Vorteile, premium, my plan, welcher Tarif, Pro bekommen, Abo, was bringt Pro, was ist Plus, benefits of Pro, mehr Funktionen, wie bekomme ich Pro, get Pro, upgrade account, bessere Stufe, bin ich Pro, unterschied Free Plus Pro
This account is on {{ tier|capitalize }}. [[Settings]] → [[Account]] → [[Plan]] shows it.
- Allowance: Plus has {{ allowance_plus }} times, Pro {{ allowance_pro }} times that of Free.
- Models: the strongest ones, the preset [[High Quality]] and high reasoning are for Pro.
- Watches: Free {{ watches_free }}, at most daily; Plus {{ watches_plus }}, down to every 6 hours; Pro {{ watches_pro }}, down to every hour.
- Workspace: Pro {{ vm_pro_hours }} hours a day, others {{ vm_minutes }} minutes, where it is switched on.
- Stored files: Free {{ free_files }}, Plus and Pro {{ paid_files }}.

consens.io is in early access and free: Plus and Pro cannot be bought yet. They are given to selected accounts; write to contact@consens.io.

## The page Usage {#usage-page}
words: statistics, usage history, Nutzung, Verbrauch ansehen, tokens over time, API value, Statistik, Auswertung, chart, Diagramm, costs, how much used, wie viel habe ich verbraucht letzte Woche, usage over time, Verbrauchsübersicht, how many tokens, Tokens ansehen, Nutzungsstatistik, Wochenübersicht
[[Usage]]: [[Limits]] at the bottom of the sidebar → [[View usage]].

For models of consens it shows requests and tokens of the last 30 days in agent chats. With 24 hours selected, these models show today since midnight UTC. Only measured tokens count. Missing or partial measurements are marked. With a connected plan one can choose 24 hours, 7, 30 or 90 days and also sees what the Claude and ChatGPT plans used, inside and outside consens, as tokens or [[API value]]: an estimate of what the same use would cost at list prices, not a bill.

Usage shows Claude versions as recorded. If Claude Code specifies a 1M context window, it gets a separate row. Earlier totals without that detail stay together.

That comes from logs on the computer and must first be switched on on this page for each plan and computer; only sums leave it, and switching it off deletes them.

{% if has.gemini_plan %}Gemini shows the share used of each current Google limit, once per account. The date range and computer filter apply to the logs. Gemini has no log switch here and is excluded from token totals, API value and charts.{% endif %}
