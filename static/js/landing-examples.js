(() => {
  "use strict";
  const scene = document.querySelector(".scene[data-example]");
  const choices = [...scene.querySelectorAll(".ct-choice")];
  const colours = [...scene.querySelectorAll(".ct-swatches button")];
  const photo = scene.querySelector(".ct-photo");
  const takeover = scene.querySelector("#ct-take");
  const next = scene.querySelector("#ct-next");
  const setLabel = (el, active) => {
    el.textContent = active ? el.dataset.show : el.dataset.hide;
  };

  function selectExample(name) {
    if (!choices.some((button) => button.dataset.example === name)) return;
    scene.dataset.example = name;
    for (const button of choices) {
      const current = button.dataset.example === name;
      button.setAttribute("aria-pressed", String(current));
      document.getElementById(button.getAttribute("aria-describedby")).hidden = !current;
      document.getElementById(button.getAttribute("aria-controls")).inert = !current;
    }
    if (name !== "websites" && !scene.style.getPropertyValue("--bike")) {
      setColour(colours[0]);
    }
  }

  for (const choice of choices) {
    choice.addEventListener("click", () => {
      const name = choice.dataset.example;
      selectExample(name);
      // Switching examples in place must not scroll the page back to the navigation bar.
      history.replaceState(history.state, "", "#" + name);
    });
  }
  window.addEventListener("hashchange", () => selectExample(location.hash.slice(1)));

  function setControl(mine) {
    setLabel(takeover, mine);
    setLabel(scene.querySelector("#ct-who"), mine);
    scene.querySelectorAll("#ct-help span").forEach((el, i) => {
      el.hidden = i !== (mine ? 1 : 2);
    });
    takeover.setAttribute("aria-pressed", String(mine));
  }
  takeover.addEventListener("click", () => setControl(takeover.getAttribute("aria-pressed") !== "true"));

  photo.addEventListener("click", () => {
    const zoom = photo.getAttribute("aria-pressed") !== "true";
    photo.setAttribute("aria-pressed", String(zoom));
    photo.setAttribute("aria-label", zoom ? photo.dataset.show : photo.dataset.hide);
  });

  const moods = [...scene.querySelectorAll(".ct-moods button")];
  for (const button of moods) {
    button.addEventListener("click", () => {
      for (const other of moods) other.setAttribute("aria-pressed", String(other === button));
      for (const image of scene.querySelectorAll(".ct-canvas img")) {
        if (image.dataset.mood === button.dataset.mood) image.removeAttribute("aria-hidden");
        else image.setAttribute("aria-hidden", "true");
      }
    });
  }

  function previewNotice(show) {
    setLabel(next, show);
    setLabel(scene.querySelector("#ct-status"), show);
    setLabel(scene.querySelector("#ct-time"), show);
    scene.querySelectorAll(".ct-result > div").forEach((el, i) => {
      el.hidden = (i === 1) !== show;
    });
  }
  next.addEventListener("click", () => previewNotice(!scene.querySelector(".ct-result > div").hidden));

  function setColour(selected) {
    scene.style.setProperty("--bike", 'url("' + selected.dataset.photo + '")');
    for (const button of colours) button.setAttribute("aria-pressed", String(button === selected));
    for (const label of scene.querySelectorAll(".ct-variant"))
      label.textContent = selected.getAttribute("aria-label");
  }
  for (const button of colours) {
    button.addEventListener("click", () => {
      setControl(true);
      setColour(button);
      previewNotice(false);
    });
  }

  selectExample(location.hash.slice(1));
  scene.classList.add("is-interactive");
})();
