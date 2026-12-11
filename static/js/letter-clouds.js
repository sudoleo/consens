/**
 * Buchstabenwolken im leeren Startbildschirm (body.is-hero).
 *
 * Rund um Begrüßung und Composer ziehen langsam Wolken aus Zeichen vorbei;
 * ein Klick auf eine freie Stelle legt kurz eine schräge Lichtspur frei.
 * Mit der ersten Frage, einem geöffneten Chat oder der Watch-Seite blendet
 * die Ebene aus und die Schleife hält ganz an: im Chat kostet sie nichts.
 *
 * Sparsam gebaut: unten ein Raster aus Zeichen in voller Gerätedichte (bis
 * 3x), das fast nie neu gemalt wird,
 * darüber ein winziger Nebel-Canvas in Seitenfarbe (ein Punkt je 10 px), den
 * der Browser weich hochskaliert. Pro Bild ändert sich nur der Nebel. Ruhig
 * 10 Bilder/s, zwischen denen der Tab schläft; nur während einer Welle im
 * vollen Bildtakt; ein verdeckter Tab rechnet gar nicht. Reduzierte Bewegung
 * zeigt ruhende Wolken ohne Welle; die Einstellung „Letter animations“ aus
 * zeigt gar keine.
 *
 * Am Handy (bis 640px Breite) gibt es die Wolken nicht: dort dockt das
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
  const PEAK = 0.62;      // dichteste Wolke legt so viel davon frei
  const FOG = 10;         // CSS-Pixel je Nebelpunkt
  // Die Wolken ziehen nur ein paar Pixel pro Sekunde: 10 Bilder/s sehen wie
  // fließend aus und kosten ein Drittel weniger als 15.
  const IDLE_MS = 1000 / 10;
  const FLICKER = 0.018;  // Anteil der Zeichen, die pro Sekunde wechseln
  const BAND_LIFE = 1.7;
  const FADE_IN = 7;      // Sekunden, bis die Wolken ganz da sind
  const MONO = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
  // Klicks auf Bedienelemente und Flächen mit eigener Aufgabe lösen keine Welle aus.
  const SKIP = [
    "a", "button", "input", "textarea", "select", "label", "summary",
    "[role='button']", "[role='menu']", "[role='dialog']", "[contenteditable='true']",
    "dialog", ".modal", ".input-section", ".sidebar", ".app-nav-float",
    ".view-switch", ".app-mobile-header"
  ].join(",");

  const body = document.body;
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

  let layer = null, gc = null, fc = null, g = null, f = null;
  let supported = false, mounted = false;

  let dpr = 1, cw = 7, rh = 13, W = 0, H = 0, cols = 0, rows = 0;
  let chars = null, fw = 0, fh = 0, img = null, cvis = null, atlas = null;
  let noise = null, theme = "", calm = null, calmAt = -1e9;
  let active = false, raf = 0, timer = 0, lastCloud = -1e9, born = now(), stale = false;
  let band = null, paper;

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
    g.clearRect(i * cw, j * rh, cw, rh);
    g.drawImage(atlas, chars[k] * cw, 0, cw, rh, i * cw, j * rh, cw, rh);
  }
  function paintAll() {
    const tk = readTheme();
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
    for (let k = 0; k < chars.length; k++) drawCell(k);
    paper = rgbOf(tk.bg);
    const [r, gr, b] = paper;
    const d = img.data;
    for (let p = 0; p < d.length; p += 4) { d[p] = r; d[p + 1] = gr; d[p + 2] = b; d[p + 3] = 255; }
    f.putImageData(img, 0, 0);
  }
  // Ein neues Format behält die Zeichen, die schon dastehen: Öffnet sich die
  // Android-Tastatur oder dreht sich das Gerät, würfelten sonst alle Zeichen
  // auf einmal neu. Nur hinzugekommene Zellen sind neu.
  function resize() {
    stale = false;
    band = null;
    // Die Zeichen werden in voller Gerätedichte gemalt (bis 3x): auf dem
    // iPhone waren sie mit 2x um das 1,5-Fache hochskaliert und weicher als
    // der Text davor. Das Raster wird fast nie neu gemalt,
    // der Nebel bleibt grob (FOG, unabhängig von der Dichte).
    dpr = Math.min(window.devicePixelRatio || 1, 3);
    cw = Math.round(7.2 * dpr);
    rh = Math.round(13 * dpr);
    W = layer.clientWidth || window.innerWidth;
    H = layer.clientHeight || window.innerHeight;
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
    cvis = new Float32Array(fw * fh);
    calmAt = -1e9;
    lastCloud = -1e9;
    paintAll();
  }

  // Begrüßung, Composer und Hinweiszeile bleiben lesbar: um den Eingabeblock
  // herum lichten sich die Wolken.
  function measureCalm(t) {
    if (t - calmAt < 1) return;
    calmAt = t;
    const el = document.querySelector(".input-section");
    const r = el && el.getBoundingClientRect();
    calm = r && r.width > 0 && r.height > 0
      ? { x0: r.left - 40, x1: r.right + 40, y0: r.top - 36, y1: r.bottom + 36 }
      : null;
  }

  function clouds(t) {
    const still = reduced();
    const tt = still ? born : t;
    const fade = still ? 1 : ss((t - born) / FADE_IN);
    const wrap = x => OFF + x % NS;
    const ax = wrap(tt * 0.55), ay = wrap(tt * 0.1), bx = wrap(37.3 - tt * 0.27), by = wrap(11.9 + tt * 0.32);
    // Gedrehte Abtastung, sonst zeichnet das Gitter des Rauschens gerade Kanten.
    const c1 = 0.866 / 12, s1 = 0.5 / 12, c2 = 0.643 / 8, s2 = -0.766 / 8;
    measureCalm(t);
    for (let j = 0, q = 0; j < fh; j++) {
      const py = (j + 0.5) * FOG;
      const cy = calm ? Math.max(calm.y0 - py, 0, py - calm.y1) : 0;
      for (let i = 0; i < fw; i++, q++) {
        const px = (i + 0.5) * FOG;
        const n = 0.62 * sample(px * c1 - py * s1 + ax, px * s1 + py * c1 + ay)
          + 0.38 * sample(px * c2 - py * s2 + bx, px * s2 + py * c2 + by);
        let vis = ss((n - 0.55) / 0.6) * PEAK * fade;
        if (calm && vis > 0) {
          const cx = Math.max(calm.x0 - px, 0, px - calm.x1);
          vis *= 0.12 + 0.88 * ss(Math.sqrt(cx * cx + cy * cy) / 70);
        }
        cvis[q] = vis;
      }
    }
    if (!still) {
      const n = Math.max(1, (chars.length * FLICKER * IDLE_MS / 1000) | 0);
      for (let s = 0; s < n; s++) {
        const k = (Math.random() * chars.length) | 0;
        chars[k] = (Math.random() * NCH) | 0;
        drawCell(k);
      }
    }
  }

  // Einmal pro Klick nur den Ausschnitt der Spur abtasten. Ihre Struktur
  // bleibt beim Aufblenden stabil, auch wenn die Wolken darunter weiterziehen.
  function splash(x, y) {
    if (!active || !supported || reduced()) return false;
    const t = now();
    measureCalm(t);
    const reach = Math.min(380, W * 0.52);
    const cells = [];
    for (let i = Math.max(0, Math.floor((x - reach) / FOG)); i < fw; i++) {
      const px = (i + 0.5) * FOG, dx = px - x;
      if (dx > reach) break;
      const u = Math.abs(dx) / reach;
      const spine = y + dx * 0.24 + 6 * sample(i * 1.8, 24);
      const width = 17 + 22 * (1 - u);
      const start = Math.max(0, Math.floor((spine - 2 * width) / FOG));
      for (let j = start; j < fh; j++) {
        const py = (j + 0.5) * FOG, v = (py - spine) / width;
        if (v > 2) break;
        const quiet = calm ? ss(Math.hypot(
          Math.max(calm.x0 - px, 0, px - calm.x1),
          Math.max(calm.y0 - py, 0, py - calm.y1)
        ) / 54) : 1;
        const grain = sample(i * 12.7, j * 13.3);
        const dust = Math.exp(-1.6 * v * v) * (1 - ss(u)) * quiet;
        if (dust < 0.01) continue;
        cells.push({ q: j * fw + i, u, dust, warm: ss(0.65 - Math.abs(v) + grain * 0.34),
          reveal: 0.12 + 0.6 * ss(0.52 + grain * 0.45) });
      }
    }
    if (!cells.length) return false;
    band = { t, cells };
    wake();
    return true;
  }

  function frame(t, doClouds) {
    if (doClouds) clouds(t);
    const d = img.data;
    for (let p = 3, q = 0; q < cvis.length; p += 4, q++) d[p] = 255 - ((cvis[q] * 255) | 0);
    if (band) {
      const age = t - band.t;
      const fade = 1 - ss((age - 0.34) / (BAND_LIFE - 0.34));
      const [red, green, blue] = paper;
      const dark = red < 128;
      for (const { q, u, dust, warm, reveal } of band.cells) {
        const a = dust * fade * ss((age - 0.39 * u) / 0.24);
        const p = q * 4;
        d[p] = red + a * (dark ? 18 + 34 * warm : -38 + 26 * warm);
        d[p + 1] = green + a * (dark ? 28 + 9 * warm : -25);
        d[p + 2] = blue + a * (dark ? 46 - 25 * warm : -8 - 36 * warm);
        d[p + 3] *= 1 - a * reveal;
      }
    }
    f.putImageData(img, 0, 0);
    // putImageData kopiert synchron. Die Vorlage bleibt danach neutral,
    // auch wenn der nächste Klick die laufende Spur sofort ablöst.
    if (band) {
      for (const { q } of band.cells) {
        const p = q * 4;
        d[p] = paper[0]; d[p + 1] = paper[1]; d[p + 2] = paper[2];
      }
      if (t - band.t >= BAND_LIFE) band = null;
    }
  }

  // Während einer Welle läuft jedes Bild. Ruhig weckt ein Timer erst das
  // nächste fällige Bild: der Tab schläft dazwischen, statt bei jedem
  // Bildschirmtakt aufzuwachen und gleich wieder aufzugeben. Fällig misst die
  // Uhr, nicht ts: ts ist der Beginn des Bildtakts und kann vor dem Timer liegen.
  function loop(ts) {
    raf = 0;
    if (!active || document.hidden) return;
    const at = performance.now(), due = at - lastCloud >= IDLE_MS - 12;
    if (band || due) {
      if (due) lastCloud = at;
      frame(ts / 1000, due);
    }
    if (band) raf = window.requestAnimationFrame(loop);
    else if (!reduced()) timer = setTimeout(wake, lastCloud + IDLE_MS - 8 - performance.now());
  }
  function wake() {
    if (timer) { clearTimeout(timer); timer = 0; }
    if (!raf && active && supported && !document.hidden) raf = window.requestAnimationFrame(loop);
  }

  // Einstellungen > Anzeige > Buchstaben-Animationen aus (Kontoeinstellung):
  // keine Wolken, auch keine ruhenden. Raw HTML zeigt ebenfalls keine.
  function wanted() {
    if (phone() || !body.classList.contains("is-hero")) return false;
    if (window.App.userSettings?.get("letter_animations") === false) return false;
    if (window.App.userSettings?.get("raw_display") === true) return false;
    return !document.querySelector(".watch-page:not([hidden])");
  }
  function themeCheck() {
    if (!active || !img) return;
    const tk = readTheme();
    if (tk.bg + "|" + tk.ink !== theme) { paintAll(); lastCloud = -1e9; wake(); }
  }
  function sync() {
    if (!supported) return;
    const want = wanted();
    if (want && !active) {
      active = true;
      born = now();
      if (!noise) buildNoise();
      if (!img || stale) resize(); else paintAll();
      lastCloud = -1e9;
      layer.classList.remove("is-off");
      wake();
    } else if (!want && active) {
      active = false;
      band = null;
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
    img = cvis = chars = atlas = null;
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
    layer.append(gc, fc);
    body.prepend(layer);
    g = gc.getContext("2d");
    f = fc.getContext("2d");
    supported = !!(g && f);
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
    reduceQuery?.addEventListener?.("change", () => { band = null; lastCloud = -1e9; wake(); });
    document.addEventListener("visibilitychange", wake);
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
    state: () => ({ supported, active, running: !!(raf || timer), ripples: band ? 1 : 0 }),
    splash
  };
})();
