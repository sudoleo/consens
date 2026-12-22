/** Draws what the app hands over and passes on what was clicked. It decides nothing and knows no address. */
(() => {
  const send = (message) => window.ipc.postMessage(message);
  const SHAPES = {
    folder: "M3.5 7.2a2 2 0 0 1 2-2h3.7a2 2 0 0 1 1.5.7l1 1.2h6.8a2 2 0 0 1 2 2v7.7a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z",
    lock: "M7.4 10.5h9.2a2.4 2.4 0 0 1 2.4 2.4v4.7a2.4 2.4 0 0 1-2.4 2.4H7.4A2.4 2.4 0 0 1 5 17.6v-4.7a2.4 2.4 0 0 1 2.4-2.4zM8.2 10.5V8a3.8 3.8 0 0 1 7.6 0v2.5M12 14.2v2",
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

  function question(view) {
    const parts = [
      make("div", "app", drawing("0 0 279 200", { fill: "currentColor" }, MARK)),
      make("h1", "", view.title),
    ];
    if (view.text) parts.push(make("p", "text", view.text));
    if (view.account) {
      parts.push(make("div", "account", make("span", "letter", view.account[0].toUpperCase()), make("div", "", make("b", "", view.account_label), make("small", "", view.account))));
    }
    if (view.facts.length) parts.push(make("div", "facts", ...view.facts.map((fact) => make("div", "fact", icon(fact.icon), make("span", "", fact.text)))));
    const go = button("go", view.button.command, view.busy, make("span", "", view.button.text));
    if (view.busy) {
      const spin = drawing("0 0 18 18", { class: "spin", fill: "none", stroke: "currentColor", "stroke-width": 2, "stroke-linecap": "round" }, "M9 1.5A7.5 7.5 0 0 1 16.5 9");
      go.append(spin);
      go.setAttribute("aria-label", view.button.text);
      go.setAttribute("aria-busy", "true");
    }
    parts.push(go, button("cancel", view.cancel.command, view.busy, view.cancel.text));
    const main = make("main", "question", ...parts);
    main.setAttribute("role", "dialog");
    main.setAttribute("aria-label", view.title.replace("\n", " "));
    return main;
  }

  let last = "";
  window.show = (view) => {
    const text = JSON.stringify(view);
    if (text === last) return;
    last = text;
    // What had the keyboard keeps it.
    const held = document.activeElement?.dataset?.command;
    document.body.replaceChildren(question(view));
    if (held) document.querySelector(`[data-command="${CSS.escape(held)}"]`)?.focus();
    send(`height ${Math.ceil(document.body.firstChild.getBoundingClientRect().height)}`);
  };

  document.addEventListener("click", (event) => {
    // A real click only: nothing in the page may press "Connect" by itself.
    const command = event.isTrusted && event.target.closest("[data-command]")?.dataset.command;
    if (command) send(`do ${command}`);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") send("close");
  });
  for (const name of ["contextmenu", "dragstart", "drop", "dragover"]) document.addEventListener(name, (event) => event.preventDefault());
  if (/Mac/.test(navigator.platform)) document.documentElement.classList.add("mac");
  window.show(window.first);
})();
