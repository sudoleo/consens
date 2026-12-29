/**
 * Galaxie aus Buchstaben im leeren Startbildschirm (body.is-hero).
 *
 * Schräg hinter Begrüßung und Composer liegt ein Band aus Zeichen, wie das
 * Sternenband der Landing: dicht in der Mitte, mit einer dunklen Staubspur,
 * einem Hauch Farbe und einzelnen Sternen. Es treibt sehr langsam; ein Klick
 * auf eine freie Stelle schickt eine unregelmäßige Welle hindurch, und jeder
 * weitere Klick eine weitere. Mit der ersten Frage, einem geöffneten Chat
 * oder der Watch-Seite blendet die Ebene aus und die Schleife hält ganz an:
 * im Chat kostet sie nichts.
 *
 * Sparsam gebaut: unten ein Raster aus Zeichen in voller Gerätedichte (bis
 * 3x), das fast nie neu gemalt wird, darüber ein winziger Nebel-Canvas (ein
 * Punkt je 10 px), den der Browser weich hochskaliert: Er deckt die Zeichen
 * in Seitenfarbe ab, wo keine stehen sollen, und trägt den Farbhauch. Ganz
 * oben die Sterne in einfacher Dichte. Jedes Zeichen entsteht erst, wenn
 * der Nebel es freigibt. Ruhig 10 Bilder/s, zwischen denen der Tab schläft, nur während
 * einer Welle im vollen Bildtakt; ein verdeckter Tab rechnet gar nicht.
 * Reduzierte Bewegung zeigt die ruhende Galaxie ohne Welle; die Einstellung
 * „Letter animations“ aus zeigt gar keine.
 *
 * Am Handy (bis 640px Breite) gibt es sie nicht: dort dockt das
 * Eingabefeld unten an, und die Ebene wird gar nicht erst gebaut (keine
 * Leinwand, kein Bildtakt, kein Zuhörer außer dem auf die Breite).
 *
 * Öffentlich: window.App.letterClouds { state(), splash(x, y) }.
 */
(function () {
  "use strict";

  window.App = window.App || {};

  const CH = "abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHJKLMNPQRSTUVWXYZ";
  const NCH = CH.length;
  const GLYPH_A = 0.26;   // Deckkraft eines voll freigelegten Zeichens
  const PEAK = 0.5;       // die dichteste Stelle des Bandes legt so viel davon frei
  const FOG = 10;         // CSS-Pixel je Nebelpunkt
  // Das Band treibt nur ein paar Pixel pro Sekunde: 10 Bilder/s sehen wie
  // fließend aus und kosten ein Drittel weniger als 15.
  const IDLE_MS = 1000 / 10;
  const FLICKER = 0.018;  // Anteil der Zeichen, die pro Sekunde wechseln
  const FADE_IN = 7;      // Sekunden, bis die Galaxie ganz da ist
  // Das Band fällt nach rechts ab, wie das Sternenband der Landing, und
  // zwar fast entlang der Diagonale des Fensters: So läuft es durch die
  // freien Ecken oben links und unten rechts, auch wenn der Eingabeblock in
  // einem schmalen Fenster fast die ganze Breite nimmt.
  const TILT = 0.8;
  // Der Farbhauch je Nebelpunkt, als Abstand zur Seitenfarbe: kühl im Körper
  // des Bandes, warm an der Staubspur. Hell dunkelt er ab, dunkel hellt er auf.
  const HAZE = {
    dark: { cool: [13, 17, 28], warm: [30, 22, 12], wave: [12, 15, 23] },
    light: { cool: [-20, -15, -3], warm: [-7, -15, -32], wave: [-15, -12, -4] }
  };
  const STARS = {
    dark: ["", "#aabbe6", "#e3c391"],
    light: ["", "#5c6d9b", "#94703f"]
  };
  const MAX_RIPPLES = 9;  // drei Klicks samt Nachläufern
  const MONO = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
  // Klicks auf Bedienelemente und Flächen mit eigener Aufgabe lösen keine Welle aus.
  const SKIP = [
    "a", "button", "input", "textarea", "select", "label", "summary",
    "[role='button']", "[role='menu']", "[role='dialog']", "[contenteditable='true']",
    "dialog", ".modal", ".input-section", ".sidebar", ".app-nav-float",
    ".view-switch", ".app-mobile-header"
  ].join(",");

  const body = document.body;
  const recorder = document.querySelector(".dictation-bar");
  // Ohne matchMedia lässt sich „reduzierte Bewegung“ nicht respektieren:
  // dann lieber gar keine Animation (betrifft auch jsdom in den Tests).
  if (!body || !window.matchMedia) {
    window.App.letterClouds = {
      state: () => ({ supported: false, active: false, running: false, ripples: 0 }),
      splash: () => false
    };
    return;
  }

  const reduceQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
  const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");
  const phoneQuery = window.matchMedia("(max-width: 640px)");
  const reduced = () => !!reduceQuery.matches;
  const phone = () => !!phoneQuery.matches;
  const now = () => performance.now() / 1000;
  const ss = v => { v = v < 0 ? 0 : v > 1 ? 1 : v; return v * v * (3 - 2 * v); };
  const rnd = (a, b) => a + Math.random() * (b - a);

  let layer = null, gc = null, fc = null, sc = null, g = null, f = null, sx = null;
  let supported = false, mounted = false;

  let dpr = 1, cw = 7, rh = 13, W = 0, H = 0, cols = 0, rows = 0;
  let chars = null, painted = null, revealed = null, fw = 0, fh = 0, img = null, base = null, cvis = null, atlas = null;
  let noise = null, theme = "", calm = null, calmAt = -1e9;
  let active = false, raf = 0, timer = 0, lastCloud = -1e9, born = now(), stale = false;
  let paper = [255, 255, 255], ink = "#0a0a0a", tone = "light";
  let stars = null, starTick = 0, mid = null, CA = 1, SA = 0;
  const rip = [];

  // Kachelbares Wertrauschen, beim ersten Start einmal berechnet und auf
  // Mittelwert 0 / Streuung 1 gebracht, damit jeder Aufruf ähnlich viel bedeckt.
  const NS = 128;
  const OFF = NS * 64;    // hält Abtastkoordinaten positiv, siehe sample()
  function buildNoise() {
    noise = new Float32Array(NS * NS);
    for (const [p, w] of [[32, 0.5], [16, 0.3], [8, 0.2]]) {
      const n = NS / p, lat = new Float32Array(n * n);
      for (let i = 0; i < lat.length; i++) lat[i] = Math.random();
      for (let y = 0; y < NS; y++) for (let x = 0; x < NS; x++) {
        const gx = x / p, gy = y / p, x0 = Math.floor(gx), y0 = Math.floor(gy);
        const sx = ss(gx - x0), sy = ss(gy - y0), x1 = (x0 + 1) % n, y1 = (y0 + 1) % n;
        const a = lat[y0 * n + x0], b = lat[y0 * n + x1], c = lat[y1 * n + x0], d = lat[y1 * n + x1];
        const top = a + (b - a) * sx;
        noise[y * NS + x] += w * (top + ((c + (d - c) * sx) - top) * sy);
      }
    }
    let m = 0, v = 0;
    for (const x of noise) m += x;
    m /= noise.length;
    for (const x of noise) v += (x - m) * (x - m);
    const sd = Math.sqrt(v / noise.length) || 1;
    for (let i = 0; i < noise.length; i++) noise[i] = (noise[i] - m) / sd;
  }
  // u, v sind positiv (Aufrufer verschieben um OFF): dann kacheln Bitmasken,
  // statt pro Abtastung zweimal die langsame Gleitkomma-Division % zu rechnen.
  function sample(u, v) {
    const ui = u | 0, vi = v | 0, fx = u - ui, fy = v - vi;
    const x0 = ui & (NS - 1), x1 = (ui + 1) & (NS - 1);
    const y0 = (vi & (NS - 1)) * NS, y1 = ((vi + 1) & (NS - 1)) * NS;
    const a = noise[y0 + x0], b = noise[y0 + x1], c = noise[y1 + x0], d = noise[y1 + x1];
    const top = a + (b - a) * fx;
    return top + ((c + (d - c) * fx) - top) * fy;
  }

  // Seitenfarbe und Tinte so, wie sie gerade gerendert werden (hell, dunkel, System).
  function readTheme() {
    const cs = getComputedStyle(body);
    let bg = cs.backgroundColor;
    if (!bg || bg === "transparent" || /rgba\(.*,\s*0\)$/.test(bg)) bg = getComputedStyle(document.documentElement).backgroundColor;
    return { bg: bg || "rgb(255, 255, 255)", ink: cs.getPropertyValue("--ink").trim() || cs.color || "#0a0a0a" };
  }
  function rgbOf(color) {
    f.fillStyle = "#000";
    f.fillStyle = color;
    const v = String(f.fillStyle);
    if (v[0] === "#") return [1, 3, 5].map(i => parseInt(v.slice(i, i + 2), 16));
    const m = v.match(/[\d.]+/g) || [0, 0, 0];
    return [+m[0], +m[1], +m[2]];
  }

  function drawCell(k) {
    const i = k % cols, j = (k / cols) | 0;
    if (painted[k]) g.clearRect(i * cw, j * rh, cw, rh);
    painted[k] = 1;
    g.drawImage(atlas, chars[k] * cw, 0, cw, rh, i * cw, j * rh, cw, rh);
  }
  function changeCell(k) {
    chars[k] = (Math.random() * NCH) | 0;
    if (painted[k]) drawCell(k);
  }
  // Solange der Nebel undurchsichtig ist, braucht es darunter keine
  // Zeichen. Beim ersten Durchscheinen reicht sein Einfluss beim weichen
  // Hochskalieren bis zur Mitte der Nachbarpunkte, auch bei einer Welle.
  function revealLetters(pixels) {
    const dx = FOG * dpr / cw, dy = FOG * dpr / rh;
    for (let q = 0; q < revealed.length; q++) {
      if (pixels[4 * q + 3] === 255 || revealed[q]) continue;
      revealed[q] = 1;
      const x = q % fw, y = (q / fw) | 0;
      const left = Math.max(0, Math.floor((x - 0.5) * dx)), right = Math.min(cols, Math.ceil((x + 1.5) * dx));
      const top = Math.max(0, Math.floor((y - 0.5) * dy)), bottom = Math.min(rows, Math.ceil((y + 1.5) * dy));
      for (let j = top; j < bottom; j++) for (let i = left; i < right; i++) {
        const k = j * cols + i;
        if (!painted[k]) drawCell(k);
      }
    }
  }
  function prepare(tk) {
    theme = tk.bg + "|" + tk.ink;
    atlas = document.createElement("canvas");
    atlas.width = NCH * cw;
    atlas.height = rh;
    const a = atlas.getContext("2d");
    a.font = "500 " + Math.round(11 * dpr) + "px " + MONO;
    a.textBaseline = "middle";
    a.textAlign = "center";
    a.fillStyle = tk.ink;
    for (let i = 0; i < NCH; i++) a.fillText(CH[i], i * cw + cw / 2, rh / 2);
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, gc.width, gc.height);
    g.globalAlpha = GLYPH_A;
    painted = new Uint8Array(chars.length);
    revealed = new Uint8Array(fw * fh);
    paper = rgbOf(tk.bg);
    ink = tk.ink;
    tone = 0.299 * paper[0] + 0.587 * paper[1] + 0.114 * paper[2] < 128 ? "dark" : "light";
    const [r, gr, b] = paper;
    for (let p = 0; p < base.length; p += 4) { base[p] = r; base[p + 1] = gr; base[p + 2] = b; base[p + 3] = 255; }
    img.data.set(base);
    f.putImageData(img, 0, 0);
    sx.clearRect(0, 0, sc.width, sc.height);
  }
  // Ein neues Format behält die Zeichen, die schon dastehen: Öffnet sich die
  // Android-Tastatur oder dreht sich das Gerät, würfelten sonst alle Zeichen
  // auf einmal neu. Nur hinzugekommene Zellen sind neu.
  function resize() {
    stale = false;
    rip.length = 0;
    // Die Zeichen werden in voller Gerätedichte gemalt (bis 3x): auf dem
    // iPhone waren sie mit 2x um das 1,5-Fache hochskaliert und weicher als
    // der Text davor. Das Raster wird fast nie neu gemalt,
    // der Nebel bleibt grob (FOG, unabhängig von der Dichte).
    dpr = Math.min(window.devicePixelRatio || 1, 3);
    cw = Math.round(7.2 * dpr);
    rh = Math.round(13 * dpr);
    W = layer.clientWidth || window.innerWidth;
    H = layer.clientHeight || window.innerHeight;
    const tilt = Math.atan2(H, W) * TILT;
    CA = Math.cos(tilt);
    SA = Math.sin(tilt);
    gc.width = Math.round(W * dpr);
    gc.height = Math.round(H * dpr);
    const kept = chars, keptCols = cols;
    cols = Math.ceil(gc.width / cw);
    rows = Math.ceil(gc.height / rh);
    chars = new Uint8Array(cols * rows);
    for (let k = 0; k < chars.length; k++) {
      const i = k % cols, old = ((k / cols) | 0) * keptCols + i;
      chars[k] = kept && i < keptCols && old < kept.length ? kept[old] : (Math.random() * NCH) | 0;
    }
    fw = Math.ceil(W / FOG) + 1;
    fh = Math.ceil(H / FOG) + 1;
    fc.width = fw;
    fc.height = fh;
    fc.style.width = fw * FOG + "px";
    fc.style.height = fh * FOG + "px";
    img = f.createImageData(fw, fh);
    base = new Uint8ClampedArray(fw * fh * 4);
    cvis = new Float32Array(fw * fh);
    // Die Sterne in einfacher Dichte: weich hochskaliert sind sie ruhiger,
    // und eine dritte Leinwand in Gerätedichte kostete noch einmal 30 MB.
    sc.width = W;
    sc.height = H;
    calmAt = -1e9;
    lastCloud = -1e9;
    mid = null;
    prepare(readTheme());
    measureCalm(now());
    seedStars();
  }

  // Begrüßung, Composer und Hinweiszeile bleiben lesbar: um den Eingabeblock
  // herum lichtet sich das Band.
  function measureCalm(t) {
    if (t - calmAt < 1) return;
    calmAt = t;
    const el = document.querySelector(".input-section");
    const r = el && el.getBoundingClientRect();
    calm = r && r.width > 0 && r.height > 0
      ? { x0: r.left - 40, x1: r.right + 40, y0: r.top - 36, y1: r.bottom + 36 }
      : null;
  }

  // Die Mitte des Bandes liegt hinter dem Eingabeblock. Ändert der seine
  // Höhe (die Beispiele gehen, sobald jemand tippt), gleitet sie nach, statt
  // mit der nächsten Messung zu springen.
  function centre(glide) {
    const tx = calm ? (calm.x0 + calm.x1) / 2 : W / 2;
    const ty = calm ? (calm.y0 + calm.y1) / 2 : H * 0.46;
    if (!mid || !glide) mid = { x: tx, y: ty };
    else { mid.x += (tx - mid.x) * 0.2; mid.y += (ty - mid.y) * 0.2; }
    return mid;
  }
  const reach = () => Math.max(W, 1100) * 0.8;                    // halbe Länge
  const girth = () => Math.min(230, Math.max(110, H * 0.2));      // Dicke in der Mitte
  // Der Farbhauch weicht dem Eingabeblock in einer Ellipse aus: ein Rechteck
  // zeichnete dessen gerade Kanten als Schatten in den Nebel.
  function hollow(px, py) {
    if (!calm) return 1;
    const hx = (calm.x1 - calm.x0) / 2, hy = (calm.y1 - calm.y0) / 2;
    return ss((Math.hypot((px - calm.x0 - hx) / hx, (py - calm.y0 - hy) / hy) - 0.8) / 0.8);
  }
  const quiet = (px, py, soft) => !calm ? 1 : ss(Math.hypot(
    Math.max(calm.x0 - px, 0, px - calm.x1),
    Math.max(calm.y0 - py, 0, py - calm.y1)
  ) / soft);

  // Die meisten Sterne stehen im und am Band, wenige im freien Feld: dort
  // läsen sie sich auf heller Seite als Schmutz.
  function seedStars() {
    const c = centre(false), L = reach(), S0 = girth();
    const want = Math.min(420, Math.max(60, Math.round(W * H / 7000)));
    stars = [];
    for (let tries = 0; stars.length < want && tries < want * 30; tries++) {
      const x = Math.random() * W, y = Math.random() * H;
      const rx = x - c.x, ry = y - c.y, as = Math.abs(rx * CA + ry * SA) / L;
      const dn = (ry * CA - rx * SA) / (S0 * 1.6);
      const near = as < 1 ? Math.exp(-dn * dn) * (1 - ss((as - 0.55) / 0.45)) : 0;
      if (Math.random() > 0.07 + 0.93 * near) continue;
      const u = Math.random(), k = Math.random();
      stars.push({
        x, y, r: 0.45 + 0.85 * u * u * u, a: 0.16 + 0.5 * u * u,
        kind: k < 0.72 ? 0 : k < 0.9 ? 1 : 2, w: rnd(0.35, 1.2), p: rnd(0, 6.28)
      });
    }
    stars.sort((a, b) => a.kind - b.kind);
  }
  function drawStars(t, fade, act) {
    const still = reduced(), lift = tone === "dark" ? 1 : 0.62;
    sx.clearRect(0, 0, W, H);
    let kind = -1;
    for (const st of stars) {
      const q = quiet(st.x, st.y, 60);
      if (q <= 0) continue;
      let wave = 0;
      for (const r of act) {
        const z = (Math.hypot(st.x - r.x, st.y - r.y) - r.R0) / 30;
        if (z < 3 && z > -3) wave += Math.exp(-z * z) * r.fade;
      }
      if (wave > 1) wave = 1;
      const a = st.a * (still ? 1 : 0.76 + 0.24 * Math.sin(t * st.w + st.p));
      if (st.kind !== kind) { kind = st.kind; sx.fillStyle = STARS[tone][kind] || ink; }
      sx.globalAlpha = (a + wave * (1 - a)) * lift * fade * q;
      sx.beginPath();
      sx.arc(st.x, st.y, st.r * (1 + 0.8 * wave), 0, 6.2832);
      sx.fill();
    }
  }

  // Das Band in seinen eigenen Achsen: s läuft entlang, d quer dazu. Die
  // Zeichen stehen, wo ein gestrecktes Rauschen die Glockenkurve des Bandes
  // überschreitet; eine dünne Spur nahe der Achse bleibt frei (die Staubspur
  // einer Galaxie von der Kante), und der Nebel trägt dort einen Hauch Farbe.
  function clouds(t) {
    const still = reduced();
    const tt = still ? born : t;
    const fade = still ? 1 : ss((t - born) / FADE_IN);
    measureCalm(t);
    const c = centre(!still), L = reach(), S0 = girth();
    const wrap = x => OFF + x % NS;
    const ax = wrap(tt * 0.2), bx = wrap(37.3 - tt * 0.1), lx = wrap(tt * 0.03);
    // Gedrehte Abtastung, sonst zeichnet das Gitter des Rauschens gerade Kanten.
    const c1 = 0.866, s1 = 0.5, c2 = 0.643, s2 = -0.766;
    const [pr, pg, pb] = paper, hz = HAZE[tone];
    for (let j = 0, q = 0, p = 0; j < fh; j++) {
      const py = (j + 0.5) * FOG, ry = py - c.y;
      for (let i = 0; i < fw; i++, q++, p += 4) {
        const px = (i + 0.5) * FOG, rx = px - c.x;
        const s = rx * CA + ry * SA, as = Math.abs(s) / L;
        let vis = 0, haze = 0, warm = 0;
        if (as < 1) {
          const dn = (ry * CA - rx * SA) / (S0 * (0.55 + 0.45 * Math.exp(-5 * as * as)));
          if (dn < 2.8 && dn > -2.8) {
            const ends = 1 - ss((as - 0.5) / 0.5);
            // Die Zeichen halten sich an die Achse, der Farbhauch reicht weiter.
            const dl = dn * 1.9, e = Math.exp(-dl * dl) * ends;
            const u1 = s / 22, v1 = dl * 5, u2 = s / 10, v2 = dl * 7;
            const n = 0.62 * sample(u1 * c1 - v1 * s1 + ax, u1 * s1 + v1 * c1 + OFF)
              + 0.38 * sample(u2 * c2 - v2 * s2 + bx, u2 * s2 + v2 * c2 + OFF);
            const off = dl - 0.3 * sample(s / 120 + lx, 40.5);
            const lane = Math.exp(-9 * off * off) * ss(0.55 + 0.45 * sample(s / 75 + 2 * OFF - lx, 90.5));
            vis = ss((e * 1.1 + 0.5 * n * Math.sqrt(e) - 0.55) / 0.6) * (1 - 0.85 * lane);
            haze = Math.exp(-0.42 * dn * dn) * ends * Math.max(0, 0.62 + 0.2 * n);
            warm = ss(0.28 + 0.33 * sample(s / 130 + OFF + 5.5, dn * 1.6 + OFF + 9.5) + 0.55 * lane);
            vis *= (0.05 + 0.95 * quiet(px, py, 110)) * PEAK * fade;
            haze *= hollow(px, py) * fade;
          }
        }
        cvis[q] = vis;
        base[p] = pr + haze * (hz.cool[0] + (hz.warm[0] - hz.cool[0]) * warm);
        base[p + 1] = pg + haze * (hz.cool[1] + (hz.warm[1] - hz.cool[1]) * warm);
        base[p + 2] = pb + haze * (hz.cool[2] + (hz.warm[2] - hz.cool[2]) * warm);
        base[p + 3] = 255 - ((vis * 255) | 0);
      }
    }
    if (!still) {
      const n = Math.max(1, (chars.length * FLICKER * IDLE_MS / 1000) | 0);
      for (let s = 0; s < n; s++) {
        changeCell((Math.random() * chars.length) | 0);
      }
    }
    return fade;
  }

  // Eine Welle ist nie ein sauberer Kreis: Radius und Breite schwanken je
  // Richtung, sie bremst ab, zerfällt in Flecken und zieht Nachläufer hinter sich her.
  function addRipple(x, y, t, a) {
    rip.push({
      x, y, t, a, speed: rnd(170, 250), life: rnd(1.8, 2.5), sf: Math.random(),
      p: [rnd(0, 6.28), rnd(0, 6.28), rnd(0, 6.28)],
      h: [2 + ((Math.random() * 3) | 0), 5 + ((Math.random() * 4) | 0)]
    });
  }
  function splash(x, y) {
    if (!active || !supported || reduced()) return false;
    const t = now();
    addRipple(x, y, t, 0.7);
    const echoes = 1 + ((Math.random() * 2) | 0);
    for (let e = 0; e < echoes; e++) {
      const an = rnd(0, 6.28), d = rnd(15, 60);
      addRipple(x + Math.cos(an) * d, y + Math.sin(an) * d, t + rnd(0.12, 0.5), rnd(0.25, 0.4));
    }
    while (rip.length > MAX_RIPPLES) rip.shift();
    wake();
    return true;
  }

  function frame(t, doClouds) {
    for (let k = rip.length - 1; k >= 0; k--) if (t - rip[k].t > rip[k].life) rip.splice(k, 1);
    const fade = doClouds ? clouds(t) : reduced() ? 1 : ss((t - born) / FADE_IN);
    const act = [];
    for (const r of rip) {
      const age = t - r.t;
      if (age <= 0) continue;
      // Radius 0.76–1.24 R0, Breite höchstens 36, |z| <= 3: außerhalb dieses
      // Rings trägt kein Punkt bei, die engere Grenze spart nur Rechnung.
      const R0 = r.speed * Math.pow(age, 0.78);
      const lo = Math.max(0, R0 * 0.6 - 60, R0 * 0.76 - 109), hi = Math.min(R0 * 1.35 + 60, R0 * 1.24 + 109);
      const p1 = r.p[1] + age * 1.7, p2 = r.p[2] + age;
      act.push({
        x: r.x, y: r.y, R0, lo2: lo * lo, hi, hi2: hi * hi, fade: Math.pow(1 - age / r.life, 1.5) * r.a,
        h0: r.h[0], h1: r.h[1], sf: r.sf,
        c0: Math.cos(r.p[0]), s0: Math.sin(r.p[0]), c1: Math.cos(p1), s1: Math.sin(p1), c2: Math.cos(p2), s2: Math.sin(p2)
      });
    }
    const d = img.data, rowAct = [], glow = HAZE[tone].wave;
    d.set(base);
    for (let j = 0; act.length && j < fh; j++) {
      const py = (j + 0.5) * FOG;
      rowAct.length = 0;
      for (const r of act) if (Math.abs(py - r.y) < r.hi) rowAct.push(r);
      const nr = rowAct.length;
      if (!nr) continue;
      const cj = ((py * dpr / rh) | 0) * cols;
      for (let i = 0, q = j * fw; i < fw; i++, q++) {
        const px = (i + 0.5) * FOG;
        let a = 0;
        for (let s = 0; s < nr; s++) {
          const r = rowAct[s], dx = px - r.x;
          if (dx > r.hi || dx < -r.hi) continue;
          const dy = py - r.y, d2 = dx * dx + dy * dy;
          if (d2 < r.lo2 || d2 > r.hi2) continue;
          // sin(k·θ + p) ohne atan2 und Math.sin: cos/sin von θ aus dx, dy,
          // Vielfache per Tschebyschow-Rekursion, die Phase per Additionstheorem.
          const dd = Math.sqrt(d2), c = dd > 0 ? dx / dd : 1, sn = dd > 0 ? dy / dd : 0;
          let ck = c * c - sn * sn, sk = 2 * c * sn, cp = c, sp = sn, ca = ck, sa = sk;
          const cos2 = ck, sin2 = sk;
          for (let k = 3; k <= r.h1; k++) {
            const cn = 2 * c * ck - cp, snk = 2 * c * sk - sp;
            cp = ck; sp = sk; ck = cn; sk = snk;
            if (k === r.h0) { ca = ck; sa = sk; }
          }
          const R = r.R0 * (1 + 0.16 * (sa * r.c0 + ca * r.s0) + 0.08 * (sk * r.c1 + ck * r.s1));
          const z = (dd - R) / (24 * (1 + 0.5 * (sin2 * r.c2 + cos2 * r.s2)));
          if (z > 3 || z < -3) continue;
          let gq = Math.exp(-z * z) * r.fade, h = q * 0.6180339 + r.sf;
          h -= Math.floor(h);
          if (h > gq * 1.6) gq *= 0.25;
          a += gq;
        }
        if (a <= 0) continue;
        if (a > 1) a = 1;
        // Unter der Wellenfront springen einzelne Zeichen um.
        if (a > 0.5 && Math.random() < 0.05) {
          const ci = (px * dpr / cw) | 0, k = cj + ci;
          if (ci < cols && k < chars.length) changeCell(k);
        }
        const p = q * 4, vis = cvis[q] + a * (1 - cvis[q]);
        d[p] += a * glow[0];
        d[p + 1] += a * glow[1];
        d[p + 2] += a * glow[2];
        d[p + 3] = 255 - ((vis * 255) | 0);
      }
    }
    revealLetters(d);
    f.putImageData(img, 0, 0);
    // Ruhig funkeln die Sterne so langsam, dass jedes zweite Bild reicht.
    if (act.length || (doClouds && (fade < 1 || reduced() || starTick++ % 2 === 0))) drawStars(t, fade, act);
  }

  // Während einer Welle läuft jedes Bild. Ruhig weckt ein Timer erst das
  // nächste fällige Bild: der Tab schläft dazwischen, statt bei jedem
  // Bildschirmtakt aufzuwachen und gleich wieder aufzugeben. Fällig misst die
  // Uhr, nicht ts: ts ist der Beginn des Bildtakts und kann vor dem Timer liegen.
  function loop(ts) {
    raf = 0;
    if (!active || document.hidden || recorder?.hidden === false) return;
    const at = performance.now(), due = at - lastCloud >= IDLE_MS - 12;
    if (rip.length || due) {
      if (due) lastCloud = at;
      frame(ts / 1000, due);
    }
    if (rip.length) raf = window.requestAnimationFrame(loop);
    else if (!reduced()) timer = setTimeout(wake, lastCloud + IDLE_MS - 8 - performance.now());
  }
  function wake() {
    if (timer) { clearTimeout(timer); timer = 0; }
    if (!raf && active && supported && !document.hidden && recorder?.hidden !== false) raf = window.requestAnimationFrame(loop);
  }

  // Einstellungen > Anzeige > Buchstaben-Animationen aus (Kontoeinstellung):
  // keine Galaxie, auch keine ruhende. Raw HTML zeigt ebenfalls keine.
  function wanted() {
    if (phone() || !body.classList.contains("is-hero")) return false;
    if (window.App.userSettings?.get("letter_animations") === false) return false;
    if (window.App.userSettings?.get("raw_display") === true) return false;
    return !document.querySelector(".watch-page:not([hidden])");
  }
  function themeCheck() {
    if (!active || !img) return;
    const tk = readTheme();
    if (tk.bg + "|" + tk.ink !== theme) { prepare(tk); lastCloud = -1e9; wake(); }
  }
  function sync() {
    if (!supported) return;
    const want = wanted();
    if (want && !active) {
      active = true;
      // Wurde nur die laufende Ausblendung umgekehrt, steht das Bild
      // noch da. Auch die langsame Einblendung läuft an dieser Stelle weiter.
      if (!img) born = now();
      if (!noise) buildNoise();
      if (!img || stale) resize(); else themeCheck();
      lastCloud = -1e9;
      layer.classList.remove("is-off");
      wake();
    } else if (!want && active) {
      active = false;
      rip.length = 0;
      layer.classList.add("is-off");
      if (raf) { window.cancelAnimationFrame(raf); raf = 0; }
      if (timer) { clearTimeout(timer); timer = 0; }
    } else if (want) {
      themeCheck();
    }
  }

  // Hinter einem Chat bleibt die Ebene unsichtbar liegen. Sobald sie
  // ausgeblendet ist, gibt sie ihre Leinwände frei (bei DPR 2 rund 30 MB),
  // statt sie für den nächsten leeren Startbildschirm aufzuheben; der baut
  // ohnehin neu auf und blendet ein.
  function release() {
    if (active || !img) return;
    gc.width = gc.height = 0;
    fc.width = fc.height = 0;
    sc.width = sc.height = 0;
    img = base = cvis = chars = painted = revealed = atlas = stars = null;
    cols = rows = 0;
  }

  // Die Ebene samt Leinwänden und Zuhörern entsteht erst, wenn das Fenster
  // breiter als ein Handy ist; ein Handy baut sie nie.
  function mount() {
    if (mounted) return;
    mounted = true;
    layer = document.createElement("div");
    layer.className = "letter-clouds is-off";
    layer.setAttribute("aria-hidden", "true");
    gc = document.createElement("canvas");
    gc.className = "letter-clouds-glyphs";
    fc = document.createElement("canvas");
    fc.className = "letter-clouds-fog";
    sc = document.createElement("canvas");
    sc.className = "letter-clouds-stars";
    layer.append(gc, fc, sc);
    body.prepend(layer);
    g = gc.getContext("2d");
    f = fc.getContext("2d");
    sx = sc.getContext("2d");
    supported = !!(g && f && sx);
    if (!supported) {
      layer.remove();
      return;
    }
    new MutationObserver(sync).observe(body, { attributes: true, attributeFilter: ["class"] });
    layer.addEventListener("transitionend", event => {
      if (event.target === layer && event.propertyName === "opacity") release();
    });
    const watchPage = document.querySelector(".watch-page");
    if (watchPage) new MutationObserver(sync).observe(watchPage, { attributes: true, attributeFilter: ["hidden"] });
    window.App.userSettings?.onChange?.("letter_animations", sync);
    window.App.userSettings?.onChange?.("raw_display", sync);
    darkQuery?.addEventListener?.("change", themeCheck);
    reduceQuery?.addEventListener?.("change", () => { rip.length = 0; lastCloud = -1e9; wake(); });
    document.addEventListener("visibilitychange", wake);
    // Let the meter own the frames during dictation. Keep the last
    // background frame so an edit or a cancellation needs no repaint.
    if (recorder) new MutationObserver(wake).observe(recorder, { attributes: true, attributeFilter: ["hidden"] });
    let resizeTimer = 0;
    // Hinter einem Chat malt die Ebene bei einer Größenänderung nichts neu;
    // sie misst beim nächsten Start neu.
    window.addEventListener("resize", () => {
      clearTimeout(resizeTimer);
      if (!active) { stale = true; return; }
      resizeTimer = setTimeout(() => {
        if (!img) return;
        if (active) { resize(); wake(); } else stale = true;
      }, 150);
    }, { passive: true });
    // Ein Klick, der eine Welle auslöst, wählt keinen Text: Doppel- und
    // Dreifachklick oder Ziehen markierten sonst die nächste Zeile am
    // Eingabefeld (meist den Hinweis darunter) in Browser-Blau.
    let waving = false;
    document.addEventListener("pointerdown", event => {
      waving = false;
      if (!active || event.button !== 0) return;
      const target = event.target;
      if (target && target.closest && target.closest(SKIP)) return;
      waving = splash(event.clientX, event.clientY);
    }, { passive: true });
    const waveDone = () => { waving = false; };
    document.addEventListener("pointerup", waveDone, { passive: true });
    document.addEventListener("pointercancel", waveDone, { passive: true });
    document.addEventListener("selectstart", event => {
      if (waving) event.preventDefault();
    });
    sync();
  }

  if (!phone()) mount();
  phoneQuery.addEventListener?.("change", () => {
    if (!phone()) mount();
    sync();
  });

  window.App.letterClouds = {
    state: () => ({ supported, active, running: !!(raf || timer), ripples: rip.length }),
    splash
  };
})();
