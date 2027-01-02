/** Draws what the app hands over and passes on what was clicked. It decides nothing and knows no address. */
(() => {
  const send = (message) => window.ipc.postMessage(message);
  const SHAPES = {
    folder: "M3.5 7.2a2 2 0 0 1 2-2h3.7a2 2 0 0 1 1.5.7l1 1.2h6.8a2 2 0 0 1 2 2v7.7a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z",
    chat: "M5.5 5h13a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2H11l-4.5 3.4v-3.4h-1a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z",
    why: "M12 3.8l1.7 5.1a2.2 2.2 0 0 0 1.4 1.4l5.1 1.7-5.1 1.7a2.2 2.2 0 0 0-1.4 1.4L12 20.2l-1.7-5.1a2.2 2.2 0 0 0-1.4-1.4L3.8 12l5.1-1.7a2.2 2.2 0 0 0 1.4-1.4z",
    browser: "M5.5 5h13a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM3.5 9.2h17",
    check: "M5 12.6l4.6 4.6L19 7.6",
  };
  const MARK = "M95.43 44.45A100 100 0 0 1 278.58 99.97C226.84 82.75 154.84 59.05 95.43 44.45ZM95.43 44.45C85.37 41.97 75.68 39.76 66.5 37.88C54.64 35.46 2.13 23.8 0 40.5C-1.46 51.97 27.18 76.29 36 83.5C50.54 95.39 65.26 106.58 80.13 117.52A100 100 0 0 1 95.43 44.45ZM80.13 117.52C98.07 130.73 116.22 143.58 134.5 156.88C156.88 173.18 162.12 175.98 186.34 199.7A100 100 0 0 1 80.13 117.52Z";

  const make = (tag, name, ...inside) => {
    const element = document.createElement(tag);
    if (name) element.className = name;
    element.append(...inside.filter((part) => part !== null && part !== ""));
    return element;
  };
  const drawing = (box, look, d) => {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    svg.setAttribute("viewBox", box);
    svg.setAttribute("aria-hidden", "true");
    for (const [name, value] of Object.entries(look)) svg.setAttribute(name, value);
    path.setAttribute("d", d);
    svg.append(path);
    return svg;
  };
  const icon = (name) => drawing("0 0 24 24", { fill: "none", stroke: "currentColor", "stroke-width": 1.6, "stroke-linecap": "round", "stroke-linejoin": "round" }, SHAPES[name]);
  const button = (name, command, off, ...inside) => {
    const element = make("button", name, ...inside);
    element.type = "button";
    if (off) element.setAttribute("aria-disabled", "true");
    else element.dataset.command = command;
    return element;
  };

  // Kept when the state is told again: it is the person's, not the app's.
  let picked = -1;
  let forChoices = "";
  function choices(view, go) {
    const scope = JSON.stringify([view.name, view.button.command, view.choices.map((choice) => choice.command)]);
    if (scope !== forChoices) {
      picked = view.choices.findIndex((choice) => choice.command === view.button.command);
      forChoices = scope;
    }
    const group = make("div", "choices", ...view.choices.map((choice) => {
      const one = make("button", "choice", make("span", "", make("b", "", choice.title), make("small", "", choice.text)), icon("check"));
      one.type = "button";
      one.setAttribute("role", "radio");
      return one;
    }));
    const all = [...group.children];
    const pick = (index, focus) => {
      picked = index;
      all.forEach((one, at) => {
        one.setAttribute("aria-checked", String(at === index));
        one.tabIndex = at === Math.max(index, 0) ? 0 : -1;
      });
      if (!view.busy) {
        const choice = view.choices[index];
        go.disabled = !choice;
        if (!choice || choice.confirm) delete go.dataset.command;
        else go.dataset.command = choice.command;
      }
      if (focus) all[index].focus();
    };
    // Only the second button can send the command. Keep the keyboard on
    // Cancel so a held key cannot approve both steps.
    const confirmChoice = () => {
      const choice = view.choices[picked];
      if (!choice?.confirm || view.busy) return;
      window.show({
        ...view, title: choice.title, text: choice.text, careful: true, choices: [], more: null,
        button: { text: choice.confirm, command: choice.command }, confirming: true, previous: view.back ? view : null,
      });
      document.querySelector(".cancel")?.focus();
    };
    go.addEventListener("click", confirmChoice);
    group.setAttribute("role", "radiogroup");
    if (view.busy) group.inert = true;
    group.addEventListener("click", (event) => {
      const index = all.indexOf(event.target.closest(".choice"));
      if (index < 0 || view.busy) return;
      pick(index, false);
      if (view.access && view.choices[index].confirm) confirmChoice();
    });
    group.addEventListener("keydown", (event) => {
      const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
      if (!step) return;
      event.preventDefault();
      pick(picked < 0 ? (step > 0 ? 0 : all.length - 1) : (picked + step + all.length) % all.length, true);
    });
    pick(picked, false);
    return group;
  }

  // Cut where it would take too much room, so the pointer brings the whole of it.
  function fact({ icon: name, text }) {
    const line = make("span", "", text);
    line.title = text;
    return make("div", `fact ${name}`, icon(name), line);
  }

  function question(view) {
    const go = button("go", view.button.command, view.busy, make("span", "", view.button.text));
    const title = view.access && view.confirming && !view.title.endsWith("?") ? view.button.text + "?" : view.title;
    const parts = [
      make("div", "app", drawing("0 0 279 200", { fill: "currentColor" }, MARK)),
      ...(view.full_access || view.confirming || (view.access && view.quote) ? [make("p", "sender", "consens")] : []),
      make("h1", "", title),
    ];
    if (view.name) parts.push(make("p", "name", view.name));
    if (view.full_access && view.facts.length) parts.push(make("div", "facts", ...view.facts.map(fact)));
    if (view.code) parts.push(make("p", "code", view.code));
    if (view.text) parts.push(make("p", "text", view.text));
    if (view.quote) {
      const quote = make("pre", "quote", view.quote);
      quote.tabIndex = 0;
      parts.push(quote);
      if (view.to_the_end) parts.push(make("p", "to-the-end", view.to_the_end));
    }
    if (view.folders?.length) {
      const list = make("ul", "", ...view.folders.map(path => make("li", "", path)));
      list.tabIndex = 0;
      list.setAttribute("aria-label", view.folder_label);
      parts.push(make("section", "folders", make("strong", "", view.folder_label), " ", list));
    }
    if (view.choices.length) parts.push(choices(view, go));
    if (view.confirming && view.change_access) parts.push(make("p", "change", view.change_access));
    if (!view.full_access && view.facts.length) parts.push(make("div", "facts", ...view.facts.map(fact)));
    if (view.busy) {
      const spin = drawing("0 0 18 18", { class: "spin", fill: "none", stroke: "currentColor", "stroke-width": 2, "stroke-linecap": "round" }, "M9 1.5A7.5 7.5 0 0 1 16.5 9");
      go.append(spin);
      go.setAttribute("aria-label", view.button.text);
      go.setAttribute("aria-busy", "true");
    }
    if (view.next_step) parts.push(make("p", "change next", view.next_step));
    parts.push(go);
    if (view.previous) {
      const back = make("button", "cancel back", view.back);
      back.type = "button";
      back.addEventListener("click", () => {
        window.show(view.previous);
        document.querySelector('.choice[aria-checked="true"]')?.focus();
      });
      parts.push(back);
    }
    if (view.more) parts.push(button("cancel", view.more.command, view.busy, view.more.text));
    if (view.cancel.text) parts.push(button("cancel", view.cancel.command, view.busy, view.cancel.text));
    const main = make("main", "question", ...parts);
    main.setAttribute("role", "dialog");
    main.setAttribute("aria-label", title.replace("\n", " "));
    if (view.access) main.dataset.access = "";
    if (view.confirming || view.choices.length) main.dataset.choice = "";
    if (view.full_access) main.dataset.pair = "";
    if (view.careful) main.dataset.careful = "";
    if (view.confirming) main.dataset.confirming = "";
    return main;
  }

  function fit(main, limit) {
    if (main.getBoundingClientRect().height <= limit) return;
    main.dataset.compact = "";
    const quote = main.querySelector(".quote");
    // Nobody chooses well between levels while one of them is out of sight.
    if (main.querySelector(".choices") && main.getBoundingClientRect().height > limit) main.dataset.tight = "";
    const excess = main.getBoundingClientRect().height - limit;
    // Keep at least three lines readable. For even smaller screens the page
    // itself can still scroll, including the button to refuse.
    const options = main.querySelector(".choices");
    if (options && excess > 0) options.style.maxHeight = `${Math.max(88, options.getBoundingClientRect().height - excess)}px`;
    if (quote && excess > 0) quote.style.maxHeight = `${Math.max(88, quote.getBoundingClientRect().height - excess)}px`;
  }

  /** Nobody agrees to a command whose end they have not seen. */
  function untilTheEnd(main, limit) {
    const quote = main.querySelector(".quote");
    if (!quote || quote.scrollHeight <= quote.clientHeight + 1) return;
    const yes = [...main.querySelectorAll("[data-command]")].filter((one) => one !== main.lastChild).map((one) => [one, one.dataset.command]);
    for (const [one] of yes) {
      delete one.dataset.command;
      one.setAttribute("aria-disabled", "true");
    }
    main.dataset.long = "unread";
    // The reading hint takes up space even after it becomes invisible.
    fit(main, limit);
    quote.addEventListener("scroll", () => {
      if (main.dataset.long !== "unread" || quote.scrollTop + quote.clientHeight < quote.scrollHeight - 4) return;
      main.dataset.long = "read";
      for (const [one, command] of yes) {
        one.dataset.command = command;
        one.removeAttribute("aria-disabled");
      }
    });
  }

  let guardedUntil = 0;
  const guard = () => { guardedUntil = performance.now() + 650; };
  window.addEventListener("blur", guard);
  window.addEventListener("focus", guard);
  let last = "";
  window.show = (view) => {
    if (view.confirming && view.full_access) [view.title, view.text] = view.full_access;
    const text = JSON.stringify(view);
    if (text === last) return;
    last = text;
    // What had the keyboard keeps it.
    const held = document.activeElement?.dataset?.command;
    const choosing = document.activeElement?.matches(".choice");
    if (view.confirming || view.choices.length && !view.busy) guard();
    const main = question(view);
    document.body.replaceChildren(main);
    // Leave room for the native title bar and the gap around a floating window.
    const available = window.screen.availHeight;
    const limit = available > 100 ? available - 60 : Infinity;
    fit(main, limit);
    untilTheEnd(main, limit);
    if (held) document.querySelector(`[data-command="${CSS.escape(held)}"]`)?.focus();
    if (choosing && !view.busy) document.querySelector('.choice[aria-checked="true"]')?.focus();
    const height = Math.ceil(main.getBoundingClientRect().height);
    send(`height ${Math.min(height, limit)}`);
  };

  // A single question that opened behind the person's own window takes their first click, which is also the one that brings it forward.
  document.addEventListener("click", event => {
    if (event.isTrusted && event.target.closest("[data-choice] .go") && performance.now() < guardedUntil) event.stopImmediatePropagation();
  }, true);
  document.addEventListener("click", (event) => {
    // A real click only: nothing in the page may press "Connect" by itself.
    if (event.detail > 1 && event.target.closest("[data-confirming]")) return;
    const command = event.isTrusted && event.target.closest("[data-command]")?.dataset.command;
    if (command) send(`do ${command}`);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") send("close");
    if (event.repeat && event.target.closest("[data-confirming]")) event.preventDefault();
    // The return key belongs to whatever is being typed; the space bar still presses the button.
    if (event.key === "Enter" && event.target.closest("[data-careful]")) event.preventDefault();
  });
  for (const name of ["contextmenu", "dragstart", "drop", "dragover"]) document.addEventListener(name, (event) => event.preventDefault());
  if (/Mac/.test(navigator.platform)) document.documentElement.classList.add("mac");
  window.show(window.first);
})();
