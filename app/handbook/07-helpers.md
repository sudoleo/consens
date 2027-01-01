# Helpers
Several AI sessions that work on parts of a task at the same time.

## Helpers of the consens agent {#helpers}
words: subagents, sub-agent, parallel, agents, Helfer, Unteragent, Teilaufgaben, gleichzeitig, delegate, delegieren, team, orchestrate, multi-agent, mehrere gleichzeitig losschicken, Aufgabe aufteilen, split the work, mehrere Leute, work in parallel, Team aus KIs, several agents, gleichzeitig recherchieren, Arbeit verteilen, sub tasks
needs: helpers
The agent can give parts of a task to helpers when the person asks for it, for example “let three helpers look at one country each”. A helper searches the web and reads sources and files, then reports; the agent puts the reports together. Helpers cannot use the workspace, the browser, Google or the memory, and cannot start helpers of their own. Up to four work side by side.

They use the same daily allowance as the answer.

## Helpers in a chat on the own plan {#plan-helpers}
words: helpers Claude, helpers ChatGPT, subagents Claude Code, Codex helper, Helfer eigenes Abo, stop helper, Helfer stoppen, write to helper, helper window, helper waiting, mehrere KIs gleichzeitig, Unteraufgaben, was machen die einzelnen, subtasks started, wo sehe ich die Helfer, helper stuck, background agents, spawned agents, Unteragenten, move helpers, helpers sidebar, Helfer verschieben, Helfer in die Seitenleiste, Helfer rechts anzeigen
needs: own_plans
In a chat on the own Claude or ChatGPT plan, asking for helpers starts up to {{ helpers }} per answer, or as many as the person names, at most {{ helpers_most }}. Each uses the limit of the plan its model belongs to, so several at once use it up faster. The person can name a model and how much it thinks for each helper, and ask what their plans have left. A helper on a consens model works at consens and uses the daily allowance; it can only be stopped, but the model for its next orders can be chosen. Some helpers only read. [[This helper can’t receive messages while it works. You can stop it.]] applies to some kinds of helper.

## Open a helper and switch between helpers {#open-helper}
words: helper window, helper stuck, helper not loading, Helfer öffnet nicht, Helfer wechseln, Helfer lädt, Helfer verschieben, Helfer neben dem Chat
needs: own_plans
A line above the message field shows how many are working, done or waiting. Tap the line to open a helper directly. A helper waiting for you comes first, then one working, then the most recent result. Tap a name in the window to switch helpers, or use the arrow on the line for an overview. In the native app the line can open the list first. In the helper window you can write to the helper, answer a question or stop it.

The window shows the helper’s name and status while the details load. If the window or the conversation fails to load, check your connection and that your computer is online, then choose [[Retry]]. This only reloads the view. It doesn’t restart the task.

On a wide window the button on the helper line ([[Show the helpers beside the chat]]) moves them into the panel at the right, below the plan; [[Show the helpers over the message field]] brings them back. Where the plan stands there too, its line has the one button for both. This browser remembers the choice. While the panel is closed or shows something else, they are above the message field.

Once all helpers have stopped working, tap × ([[Hide finished helpers]]) to hide the line. When a helper starts again, only the new group and anyone still working appear. Previous results stay in the steps of the finished answer, and in the panel under [[Earlier]].

## Choose a review level for a helper {#plan-helper-review}
words: reviewer for a helper, live review, Quick, Normal, Thorough, Prüfer für Helfer, Prüfstufe, live mitlesen, Gründlich, Schnell, Prüfer anhalten
needs: own_plans
Ask for a reviewer and the level before the helper starts. Quick reads the answer and conversation. Normal also reads available commands and changes at the end. Thorough reads in stages and can send findings to the working helper or pause it for you. If the helper has already finished, only Quick and Normal are possible. A new round can have a reviewer of its own. The agent gets the result of the check and can tell whether a live round finished in time. A reviewer uses the limit of its own plan. This applies to helpers and reviewers on your own plans.
