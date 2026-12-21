(() => {
  "use strict";
  const page = document.querySelector(".ride-page");
  if (page) {
    const pref = matchMedia("(prefers-color-scheme: dark)");
    const setMode = () =>
      document.documentElement.classList.toggle(
        "dark-mode",
        location.hash === "#dark" || (!location.hash && pref.matches),
      );
    setMode();
    pref.addEventListener("change", setMode);
    addEventListener("hashchange", setMode);
  }
  const route = document.querySelector(".ct-route");
  const $ = (selector) => route.querySelector(selector);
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
    $(".ct-dot").style.left = (100 * x) / r.d + "%";
    $(".ct-dot").style.top = (87 - (h - 200) / 10) / 0.9 + "%";
    $("#ct-position").textContent = "km " + x + " · " + h + " m";
    slider.setAttribute("aria-valuetext", "km " + x + ", " + h + " m");
  }
  function draw(i) {
    selected = i;
    const r = routes[i],
      pts = r.points;
    $("#ct-lake-title").hidden = !!i;
    $("#ct-pass-title").hidden = !i;
    route.querySelectorAll(".ct-scenery").forEach((image, index) => {
      image.hidden = index !== i;
    });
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
  $(".ct-chart").hidden = false;
  $(".ct-routes").hidden = false;
})();
