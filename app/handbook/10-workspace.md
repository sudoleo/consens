# The workspace
One Linux computer in the cloud that the agent and the person share: commands, files, a browser and apps.

## What the workspace is {#workspace}
words: VM, virtual machine, cloud computer, Linux, terminal, sandbox, Arbeitsplatz, Rechner in der Cloud, Computer, server, run code, Code ausführen, Python, programmieren, coding, Rechner in der Wolke, eigener Computer der KI, cloud machine, wo läuft das, Programme ausführen, was ist der Arbeitsplatz, gehört der mir, virtual computer, has its own computer, run a script
needs: workspace
The workspace is a Linux computer in the cloud that belongs to the account. The agent runs commands there, writes files, programs, and uses a browser; the person can look at it and take over at any time. All chats share it, each chat has its own folder. The agent opens it by itself when a task needs it, or when asked.

It is not the person's own computer: files at home are not visible there. For that there are chats on the own Claude or ChatGPT plan.

## Open and watch the workspace {#open-workspace}
words: see browser, watch agent, zusehen, zuschauen, öffnen, Ansicht, panel, live view, screen, take over, übernehmen, steuern, klicken, zusehen was er macht, Browser vom Agenten sehen, watch it work, Maus übernehmen, selbst klicken, what is it doing in the browser, computer icon, reinschauen
needs: workspace
(+) → [[Open cloud computer]], or /workspace; on the empty start page also the computer icon at the message field. It opens beside the chat and shows the browser live. Click into it to take over: the agent waits while the person has the browser. Hand it back when done, then the agent goes on.

The tab [[Terminal]] is a command line there with the same rights as the agent. The view closes after an hour; open it again to go on. In a hidden browser tab it pauses after a minute and continues when one comes back.

## Log in to websites there {#workspace-logins}
words: login website, password, Passwort eingeben, einloggen auf Seite, Zugangsdaten, two-factor, 2FA, captcha, logins in the workspace, cookies, sign in site, Konto auf anderer Seite, soll sich für mich anmelden, log in for me, mein Passwort geben, braucht mein Passwort, give it my password, bei einer Seite einloggen, Stromanbieter, bank, shop account, is my password safe, für mich bestellen, order for me
needs: workspace
The agent never types a password. When a site needs a login, it asks the person to take over the browser: log in there oneself, then hand the browser back. The browser stays logged in for later chats.

[[Settings]] → [[Connections]] → [[Logins in the workspace]] lists the sites the agent noted; removing one there only takes it off the list. [[Settings]] → [[Agent]] → [[Workspace]] → [[Log out everywhere]] really logs the browser out of all sites and closes its tabs; not while the agent works there. A key for a program (not a password) goes into the card the agent shows for it.

## Workspace time per day {#workspace-time}
words: time limit, minutes, used up, Zeit aufgebraucht, wie lange, Arbeitsplatz Zeit, Time today, two hours, zwanzig Minuten, limit workspace, Minuten verbraucht, wie lange darf er am Computer, workspace time up, Rechnerzeit, computer time, zwei Stunden
needs: workspace
{% if tier == "pro" %}This account (Pro) has {{ vm_pro_hours }} hours a day.{% else %}This account has {{ vm_minutes }} minutes a day.{% endif %} Free and Plus: {{ vm_minutes }} minutes, Pro: {{ vm_pro_hours }} hours. [[Settings]] → [[Agent]] → [[Workspace]] shows the time used today. Commands, programs running in the background and the open view count; the agent's own browser steps and work with files do not. It is full again at 00:00 UTC. The daily allowance is separate and applies as well.

[[The workspace’s time for today is used up. It is back tomorrow.]] Until then the agent runs no commands there and the view cannot be opened; it can still use its files and its browser.

## Workspace does not start or is not reachable {#workspace-trouble}
words: stuck, broken, not starting, hängt, startet nicht, kaputt, nicht erreichbar, slow, langsam, new computer, neuer Rechner, reconnect, connection ended, Verbindung beendet, Rechner startet nicht, cloud computer won't start, Verbindung zum Rechner weg, bleibt schwarz, black screen, lädt ewig, workspace gone, safety rules closed, gesperrt
needs: workspace
The first start can take a minute or two, later ones are quick. If the connection ends, reconnect; if it opened in another window, it closes here.

If it does not start: it tries again by itself, then from its last restore point. After that it offers [[Start a new computer]]. That one is empty: the files and browser logins of the old one are lost. What the agent already shared in the chats stays there. One can also try again a few minutes later first. A new computer is possible once an hour, and not while the agent is working there.

[[The workspace is closed on this account until tomorrow: it was used in a way consens.io’s safety rules do not allow.]] If it says that the workspace is closed until it has been looked at, or for questions: contact@consens.io.

## Go back to an earlier state {#workspace-restore}
words: restore, undo changes, zurücksetzen, wiederherstellen, rückgängig, backup, restore point, Wiederherstellungspunkt, revert, Dateien wie gestern, back the way they were, hat alles kaputt gemacht, broke my files, broke everything, älterer Stand, früherer Stand, undo what it did, Stand von gestern, cloud files back
needs: workspace
Open the steps of an answer that used the workspace → [[Restore the workspace to before this message]] → [[Restore]]. The whole workspace goes back to how it was before that message: the folders of all chats and the browser with its logins. Everything changed there since is lost. It works for about {{ vm_restore_days }} days back, not for temporary chats, not while an answer is running, and not to a time before the last [[Log out everywhere]], a deleted chat or a new computer.

## Apps and websites the agent builds there {#workspace-apps}
words: show app, preview, run website, Webseite ansehen, App öffnen, localhost, port, web app, laufen lassen, hosten, publish, veröffentlichen, link to app, die App ansehen die du gebaut hast, open the app it built, anderen zeigen, online stellen, put it online, App läuft nicht mehr, app link dead, Seite veröffentlichen, website online
needs: workspace
If the agent starts an app or website there, a card in the chat opens it in the person's own browser. Only the account can open it, and it ends with the workspace: the card says until when it runs, and the agent can start it again. It is not a place to publish something permanently; take the files along for that.

## GitHub {#github}
words: repository, repo, pull request, PR, clone, code, Git, GitHub verbinden, push, branch, commit, Quellcode, mit meinem Repo arbeiten, work on my repository, Code bei GitHub ändern, private repo, open source project, GitHub Zugriff
needs: github
[[Settings]] → [[Connections]] → [[GitHub]] → [[Connect GitHub]]; on GitHub one chooses which repositories consens may see; for more later, [[Connect again]]. The agent can then bring a repository into the workspace, change it and prepare a pull request.

Nothing goes to GitHub until the person clicks [[Create pull request]] on the card after looking at the changes. It always makes a new branch. The card is valid for an hour; after that ask the agent to prepare it again. [[Check GitHub]] only looks whether branch and pull request exist. [[Disconnect]] ends it; the access itself can also be removed at GitHub ([[Manage on GitHub]]).
