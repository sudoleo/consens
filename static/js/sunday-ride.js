(() => {
  const root = document.documentElement;
  if (!root.dataset.mode) {
    const pref = matchMedia("(prefers-color-scheme:dark)");
    const setMode = () =>
      (root.dataset.mode = location.hash === "#dark" || (!location.hash && pref.matches) ? "night" : "day");
    setMode();
    pref.addEventListener("change", setMode);
    addEventListener("hashchange", setMode);
  }
  const $ = (s) => document.querySelector(s);
  let seed = 58;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  function addShape(parent, tag, attributes) {
    const shape = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [name, value] of Object.entries(attributes)) shape.setAttribute(name, value);
    parent.append(shape);
  }
  for (const id of ["forest", "front"]) {
    const forest = id === "forest";
    const layer = $("#" + id);
    for (let i = 0; i < 100; i++) {
      const x = forest ? 802 + rand() * 218 : 838 + rand() * 190;
      const y = forest ? 213 - (x - 789) * 0.28 + rand() * 26 : 333 - (x - 838) * 0.24 + rand() * 26;
      const k = (forest ? 0.17 : 0.31) + rand() * (x - 820) * 0.018;
      if (k > 0.12)
        addShape(layer, "use", {
          href: "#pine",
          fill: forest ? "#104541" : "#103930",
          transform: "translate(" + x + " " + y + ") scale(" + k + ")",
        });
    }
  }
  for (let i = 0; i < 55; i++) {
    addShape($("#shine"), "rect", {
      x: 490 + rand() * 324,
      y: 214 + rand() * 62,
      width: rand() * 50,
      height: rand() * 1.7,
      opacity: 0.68,
    });
  }
  const routes = [
    {
      d: 36,
      time: "1:30 h",
      points: [
        [0, 220],
        [3, 265],
        [5, 243],
        [7, 278],
        [9, 269],
        [12, 325],
        [15, 283],
        [19, 346],
        [21, 328],
        [22, 346],
        [26, 262],
        [31, 246],
        [34, 229],
        [36, 220],
      ],
    },
    {
      d: 72,
      time: "3:15 h",
      points: [
        [0, 220],
        [4, 289],
        [8, 244],
        [15, 427],
        [18, 385],
        [22, 456],
        [24, 441],
        [26, 502],
        [29, 572],
        [32, 676],
        [38, 962],
        [40, 921],
        [43, 760],
        [46, 781],
        [52, 494],
        [55, 470],
        [58, 521],
        [62, 313],
        [70, 225],
        [72, 220],
      ],
    },
  ];
  const slider = $("input");
  let selected = 0;
  function height(x) {
    const pts = routes[selected].points;
    let j = 1;
    while (j < pts.length - 1 && x > pts[j][0]) j++;
    const [a, b] = pts[j - 1],
      [c, d] = pts[j];
    return Math.round(b + ((x - a) * (d - b)) / (c - a));
  }
  function mark(value) {
    const r = routes[selected],
      x = Math.min(Math.max(0, Math.round(value)), r.d),
      h = height(x);
    slider.value = x;
    $("#pin").setAttribute("transform", "translate(" + (420 * x) / r.d + " 0)");
    $("#pin circle").setAttribute("cy", 87 - (h - 200) / 10);
    $("#readout").textContent = "km " + x + " · " + h + " m";
    slider.setAttribute("aria-valuetext", "km " + x + ", " + h + " m");
  }
  function draw(i) {
    selected = i;
    const r = routes[i],
      pts = r.points;
    $("#lake-title").hidden = !!i;
    $("#pass-title").hidden = !i;
    $("#lake").style.display = i ? "none" : "inline";
    $("#pass").style.display = i ? "inline" : "none";
    $("#short").setAttribute("aria-pressed", String(!i));
    $("#long").setAttribute("aria-pressed", String(!!i));
    $("#dist").textContent = r.d + " km";
    $("#time").textContent = r.time;
    $("#climb").textContent = pts.slice(1).reduce((a, p, k) => a + Math.max(0, p[1] - pts[k][1]), 0) + " m";
    let path = "M" + pts.map(([x, h]) => [(420 * x) / r.d, 87 - (h - 200) / 10].join(" ")).join("L");
    $("#area").setAttribute("d", path + "V88H0Z");
    $("#track").setAttribute("d", path);
    slider.max = r.d;
    mark(i ? 38 : 19);
  }
  $("#short").onclick = () => draw(0);
  $("#long").onclick = () => draw(1);
  slider.oninput = () => mark(+slider.value);
  slider.onpointermove = (e) => {
    if (e.pointerType === "mouse") {
      const r = slider.getBoundingClientRect();
      mark(((e.clientX - r.left) * routes[selected].d) / r.width);
    }
  };
  draw(0);
})();
