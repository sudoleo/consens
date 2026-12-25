// App.connectContext: how full a long chat of an own plan is, and the button
// that has it summarized (docs/connect.md, "Lange Chats"). It costs a part of
// the plan, so it says so and begins on a click only. model-picker.js gives it
// its place in the menu; what it is doing stays known while that is closed.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const t = (text, vars) => App.t(text, vars);
  const AGAIN_MS = 3000;
  const UNALLOWED = ["device_unknown", "proof_required"];
  /** Chat id -> {request, stopping, said, barred, host}. `barred`: the computer did not take it from this browser. */
  const jobs = new Map();

  const element = (tag, className, text = "") => Object.assign(document.createElement(tag), { className, textContent: text });
  const note = (text, className = "") => element("p", `model-picker-plan-note${className && ` ${className}`}`, text);
  const headers = async user => ({ Authorization: `Bearer ${await user.getIdToken()}`, "Content-Type": "application/json" });

  function button(label, run, key) {
    const press = element("button", "connect-btn is-quiet is-small model-picker-side-action", label);
    press.type = "button";
    press.dataset.focusKey = key;
    press.addEventListener("click", event => { event.preventDefault(); event.stopPropagation(); run(); });
    return press;
  }

  // Why it did not work, in the words of the card a message would get.
  function words(failure, room) {
    const { code } = failure;
    if (["", "cancelled"].includes(code)) return "";
    // Over the button instead (`barred`), where it can be allowed right away.
    if (UNALLOWED.includes(code)) return "";
    if (code === "busy") return t("An answer is already running in this chat");
    const card = ["not_shortened", "nothing_to_shorten", "interrupted"].includes(code) ? null
      : App.connect.card({ ...failure, plan: room.plan, device_name: App.connect.deviceName(room.device) }, { retry: false, device: room.device });
    const unproven = App.connectAccess?.unproven(room.device, code);
    if (unproven) return unproven;
    return card ? [card.title, card.tone === "partial" && code === "limit_reached" ? card.body : ""].filter(Boolean).join(". ")
      : t("This chat can’t be summarized right now. It goes on as it was.");
  }

  // The last frame of the stream, or null where the line broke before it.
  function ended(stream) {
    const last = stream.split("\n\n").filter(part => /^event: (final|error)$/m.test(part)).at(-1);
    try { return last ? { type: /^event: (\w+)$/m.exec(last)[1], ...JSON.parse(/^data: (.*)$/m.exec(last)[1]) } : null; } catch (_) { return null; }
  }

  // The line is gone and the computer goes on: the chat says when it is over.
  async function later(id, user) {
    for (;;) {
      await new Promise(resolve => setTimeout(resolve, AGAIN_MS));
      if (window.auth?.currentUser !== user) return { type: "error", code: "" };
      const response = await App.connect.fetch(`/bookmarks/${encodeURIComponent(id)}/conversation?limit=1&order=newest`, { headers: await headers(user), cache: "no-store" }).catch(() => null);
      if (!response?.ok) { if ([401, 403, 404].includes(response?.status)) return { type: "error", code: "" }; continue; }
      const data = await response.json().catch(() => null);
      if (!data || data.shortening) continue;
      const context = data.turns?.at(-1)?.agent_context;
      return context?.shortened ? { type: "final", context } : { type: "error", code: "interrupted" };
    }
  }

  // The server lets nothing through to a plan it cannot name (docs/connect.md).
  async function run({ id, turn }, user, request) {
    let response = null;
    try {
      response = await App.connect.fetch(`/agent/chats/${encodeURIComponent(id)}/shorten`, { method: "POST", headers: await headers(user), body: JSON.stringify({ client_request_id: request, model_id: turn.agent_settings.model_id }) });
      if (response.ok) return ended(await new Response(response.body).text()) || await later(id, user);
    } catch (_) {
      return later(id, user);
    }
    const data = await response.json().catch(() => null);
    return { type: "error", code: data?.code || "provider_error" };
  }

  async function begin(room) {
    const user = window.auth?.currentUser;
    const id = room.id;
    if (!user || jobs.get(id)?.request) return;
    const job = { ...jobs.get(id), request: crypto.randomUUID(), stopping: false, said: "", barred: false };
    jobs.set(id, job);
    draw(job.host);
    const end = await run(room, user, job.request);
    job.request = "";
    if (window.auth?.currentUser !== user) { jobs.delete(id); return; }
    if (end.type === "final") {
      // The turn on the page may be a newer copy of the one this began with.
      for (const turn of new Set([room.turn, App.agentChat?.shownTurn?.()])) if (turn?.plan_chat === id) turn.agent_context = App.connect.readContext(end.context) || undefined;
      if (!job.host?.isConnected) App.toast?.({ message: t("Earlier messages summarized") });
    } else {
      job.said = words(end, room);
      job.barred = UNALLOWED.includes(end.code);
      const why = job.said || (job.barred && unallowed(room));
      if (why && !job.host?.isConnected) App.toast?.({ message: why });
    }
    draw(job.host);
  }

  const unallowed = room => t("Allow this device on {computer} once.", { computer: App.connect.deviceName(room.device) });

  // Nothing begins with the yes: that still takes the click on the button, which is back then.
  async function allow(room) {
    const job = jobs.get(room.id);
    if (!await App.connectAccess.ready(room.device)) return;
    job.barred = false;
    draw(job.host);
  }

  async function stop(room) {
    const job = jobs.get(room.id), user = window.auth?.currentUser;
    if (!job?.request || job.stopping || !user) return;
    job.stopping = true;
    draw(job.host);
    await App.connect.fetch(`/agent/chats/${encodeURIComponent(room.id)}/requests/${encodeURIComponent(job.request)}/stop`, { method: "POST", headers: await headers(user), body: "{}" }).catch(() => {});
  }

  // Everything below the back row of the menu's level.
  function draw(host) {
    if (!host) return;
    const room = App.connect.room();
    if (!room) { host.replaceChildren(); return; }
    const job = jobs.get(room.id) || {};
    job.host = host;
    jobs.set(room.id, job);
    const focused = host.contains(document.activeElement);
    const parts = [note(t("This chat fills {share} of what the AI can take in at once.", { share: room.words }))];
    if (job.request) {
      const line = element("p", "model-picker-plan-note model-picker-plan-busy");
      const spin = element("span", "connect-spin");
      spin.setAttribute("aria-hidden", "true");
      line.append(spin, element("span", "", t("Summarizing earlier messages…")));
      line.setAttribute("role", "status");
      const press = button(t("Stop"), () => stop(room), "context-stop");
      if (job.stopping) press.setAttribute("aria-disabled", "true");
      parts.push(line, press);
    } else if (room.turn.agent_context.shortened) parts.push(note(t("Earlier messages are summarized. Everything stays readable here.")));
    else if (room.can) {
      parts.push(note(t("A summary makes room and uses some of your plan. Everything stays readable here.")));
      const ahead = App.connectAccess?.blocker(room.device);
      const barred = ahead?.action === "approve" ? ahead : job.barred ? { message: unallowed(room), label: "Allow" } : null;
      if (barred || job.said) parts.push(Object.assign(note(barred?.message || job.said), { role: "status" }));
      parts.push(barred ? button(t(barred.label), () => allow(room), "context-allow") : button(t("Summarize chat"), () => begin(room), "context-start"));
    }
    host.replaceChildren(...parts);
    if (focused) host.querySelector("button")?.focus({ preventScroll: true });
  }

  App.connectContext = Object.freeze({ draw });
})();
