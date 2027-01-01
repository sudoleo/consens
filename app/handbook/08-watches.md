# Watches and scheduled tasks
Have something looked at regularly or done at a certain time, and be told by email, Telegram or in the chat.

## What a Watch is {#watch}
words: monitor, alert, observe, price drop, Preisalarm, beobachten, überwachen, Bescheid geben, benachrichtigen wenn, regelmäßig prüfen, auf dem Laufenden, keep an eye, tracking, Änderung, Wächter, Beobachtung, im Auge behalten, watch a page, sag mir wenn sich was ändert, tell me when it changes, Überwachung, automatisch nachsehen, billiger geworden, notify me if, dauerhaft beobachten
A Watch lets the agent look at something again on a schedule: a price, a page, a date, news. Each look is a normal answer in the chat of the Watch, with the chat's model and reviewers. It writes to the person only when it found something, needs them, or reached its goal. It runs without the page being open.

Every look uses the daily allowance. A chat has at most one Watch.

## Start a Watch {#start-watch}
words: create watch, set up, Watch anlegen, einrichten, starten, eye, Auge, neue Überwachung, done when, fertig wenn, goal, Ziel, jeden Tag nachsehen, check every day, von allein nachschauen, look every morning, billiger, cheaper, Preis beobachten, price check, Tickets, regelmäßig nachsehen, sag mir Bescheid wenn, jeden Morgen, notify when available, follow the news, neue Beobachtung, daily news
Three ways:
- [[Scheduled]] in the sidebar (once something is planned: → [[New]]): write what to look for, choose how often, and if wanted “[[Done when]]”: the goal at which it ends. The first look starts right away in a chat of its own.
- [[Watch]] (the eye) under the newest answer, on a phone under “…”: the Watch then runs in this chat. In a chat on the own plan there is none; there one asks for a planned task.
- Ask in the chat (“tell me when …”). The agent prepares a card; it starts only with [[Start Watch]].

The task has {{ task_min_chars }} to {{ task_chars }} characters, the goal up to {{ goal_chars }}. Without a goal it runs until it is ended. There is no Watch in temporary chats and in chats with Google data.

## How often a Watch looks and how many there can be {#watch-limits}
words: interval, frequency, hourly, stündlich, täglich, wöchentlich, monatlich, wie oft, wie viele, limit, slots, Plätze, all in use, Intervall, max watches, alle belegt, wie viele Beobachtungen, öfter nachsehen, more often, every five minutes, alle Plätze belegt, stündlich möglich, how many watches
{% if tier == "free" %}This account (Free): {{ watches_free }} active Watches, {{ intervals_free }}.
{% elif tier == "plus" %}This account (Plus): {{ watches_plus }} active Watches, {{ intervals_plus }}.
{% else %}This account (Pro): {{ watches_pro }} active Watches, {{ intervals_pro }}.
{% endif %}
- Free: {{ watches_free }} Watches; {{ intervals_free }}.
- Plus: {{ watches_plus }} Watches; {{ intervals_plus }}.
- Pro: {{ watches_pro }} Watches; {{ intervals_pro }}.

Paused and ended ones do not count. [[All your Watches are in use. End one in its chat first.]]: pause or end one, or make it a one-time task, which has its own places.

## A task at a certain time (reminder) {#one-time-task}
words: once, remind me, reminder, erinnere mich, Erinnerung, einmalig, morgen um, later today, Termin, tomorrow, at 9, one-off, geplante Aufgabe, erinner mich, am Freitag um drei, remind me on Friday, Wecker, alarm, Termin nicht vergessen, einmal um acht Uhr, once at a certain time, später am Tag ausführen, do this tomorrow, Erinnerung einrichten, zu einem Zeitpunkt
Ask in the chat (“remind me tomorrow at 9”, “look again on 3 January”) and confirm the card with [[Plan it]], or choose once on the page [[Scheduled]]. It runs once and always reports, even if the run failed: by email and Telegram, unless switched off, and to devices with notifications on.

Tasks waiting at the same time: Free {{ once_free }}, Plus {{ once_plus }}, Pro {{ once_pro }}. They do not count as Watches. If it could not start within {{ watch_late_hours }} hours of its time, it does not run any more and says so. The time can be changed before it runs; [[Delete task]] removes it. A finished task disappears from the list after a while; its chat stays.

## Change, pause, run now or end a Watch {#manage-watch}
words: edit watch, pause, resume, stop watch, Watch beenden, pausieren, ändern, fortsetzen, löschen, abbestellen, run now, jetzt ausführen, change schedule, Zeit ändern, Uhrzeit, Beobachtung stoppen, nicht mehr nachsehen, stop checking, Beobachtung ändern, turn off the watch, Beobachtung löschen, andere Uhrzeit, get it going again, nochmal laufen lassen
[[Scheduled]] → tap the Watch: its last looks, goal and schedule (with a new result, the first tap opens its chat). There: [[Run now]], [[Pause]] / [[Resume]], [[Change]] beside the task, the goal and the schedule, email and Telegram for this Watch, [[Open chat]], [[End Watch]]. A one-time task has no pause. The card in the chat can end it, or resume it when it is paused. Ended ones stand under [[Ended]] at the bottom of the page.

In the chat, use [[Pause schedule]] or [[Resume schedule]] next to the time of the latest visible report from a repeating Watch. This changes future runs. If the Watch has moved on to another chat, open that chat or go to [[Scheduled]].

A look keeps the time zone in which the Watch was set up. If you change the task, goal or schedule during a look, its result still arrives. It cannot pause or end the updated Watch. Ending stops the looks. The chat and what was found stay. Deleting its chat ends the Watch.

## Email and Telegram messages {#watch-messages}
words: notification, email, Mail, Telegram bot, verbinden, connect Telegram, unsubscribe, abbestellen, Benachrichtigung, no email from watch, keine Mail, messenger, WhatsApp, Nachricht, dauernd Mails, zu viele Mails von euch, stop sending me emails, soll aufhören, keine Mails mehr, unsubscribe, bekomme keine Mail, per Telegram statt Mail, mails of the watch, Mail abstellen, no message came
Mail goes to the address of the account. [[Notifications]] at the bottom of the page [[Scheduled]] (once something is planned) switches email on or off for everything and connects Telegram: [[Connect Telegram]], then press Start in Telegram within {{ telegram_minutes }} minutes; [[Send test]] checks it. [[Telegram did not confirm in time. Connect again to get a new link.]]: the link was not opened in time. Each Watch can have both switched off on its own. The mail has a “Stop emails” link for just that Watch.

WhatsApp, SMS and Slack are not available. If nothing arrives, look whether the Watch found something at all: it stays silent when there is nothing new. Then check spam.

## The page Scheduled {#scheduled-page}
words: overview, Geplant, Übersicht, Liste, upcoming, paused, New Today, Kalender, tasks list, Not in consens yet, was ist alles geplant, wo sehe ich meine Beobachtungen, list of my watches, was läuft von selbst, what is scheduled, Übersicht der Aufgaben, Punkt an Geplant, Ladekreis an Geplant, dot at Scheduled
[[Scheduled]] in the sidebar (tab on the iPhone) lists everything that runs by itself: new results first, then today, upcoming and paused. With an own plan connected, tasks on the computers stand there too, also those planned in the Claude or ChatGPT app ([[Not in consens yet]]).

[[Scheduled]] in the sidebar itself shows a ring while a task runs and a green dot once there is a result, until it was opened; a dark dot means it needs the person. The list of chats shows neither for such a run.

Signs at a result: [[Needs you]] (it waits for a decision), [[Found something]], [[Goal reached]], [[Did not finish]], [[Did not run]].

## A Watch did not run, or stopped {#watch-problems}
words: missed, skipped, not running, did not finish, läuft nicht, übersprungen, ausgefallen, funktioniert nicht, hört auf, ended by itself, allowance used up, keine Ergebnisse, verspätet, hat nicht nachgesehen, heute nichts passiert, was supposed to run, nothing happened this morning, didn't check, paused after errors, Beobachtung läuft nicht, ist stehen geblieben, missed the time, Fehler pausiert, keine Meldungen mehr, läuft nicht mehr
- The allowance of the day was used up: the look fails and the next one tries again. A webhook task is paused instead; a one-time task is over and says so.
- More than {{ watch_late_hours }} hours late (for example because the chat was busy): that look is skipped, not made up for.
- A reviewer or the agent stopped it because it needs a decision: open the chat, answer, and press [[Resume]] if the Watch is paused.
- The chat now holds Google data: the Watch ends there; start it in another chat.
- The chat was full: it goes on in a new chat by itself, linked from the old one.
- It reached its goal: then it has ended.

[[Nothing new.]] is a normal result.

## Webhooks: start a task from another service {#webhooks}
words: webhook, trigger, API, automation, event, Zapier, Make, n8n, GitHub Actions, auslösen, Ereignis, automatisieren, HTTP, header, aus meiner CI starten, trigger a run, POST request, curl, von außen auslösen, bei jedem Release, kick off, pipeline, von einem Skript aus starten
[[Scheduled]] → [[Set up a webhook]]: write the task and an exact event type, for example release.published. The page then shows an address and a secret header, once. The service sends a POST with JSON that holds only “type” and “id”; the header is X-Consens-Webhook. The same id counts once.

The agent gets only the saved task, never the data of the event. It can read this chat and public web pages, nothing else, and the result stands in the chat: no email or Telegram. An event that could not start within {{ watch_late_hours }} hours expires; a paused webhook rejects new ones. The task and the key cannot be changed afterwards: end the Watch and set up a new one, also if the key was lost. Whoever has the key can start the task.

## Old Watches from before {#old-watches}
words: earlier watches, archived, archiviert, alte Watches, consensus watch, morning brief, früher, meine alten Beobachtungen, previous watches, archivierte Watches, Watch von früher weg
Watches that asked several models the same question again are archived: nothing checks them any more, and their pages stay as they last were. They are under [[Earlier Watches]] on the page [[Scheduled]]. To go on, start a new Watch with the same question.
