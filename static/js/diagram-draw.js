// =====================================================================
// diagram-draw.js
// How a drawing of an answer is made: Mermaid in the app's colors and type,
// and an SVG source as a picture that runs and loads nothing. Few answers
// hold one, so in /app this is the later group "diagrams"; diagram-render.js
// has the drawing's place in the text and asks for it. On public pages both
// are loaded one after the other.
// Mermaid comes from static/vendor, imported when an answer first holds a
// diagram: its core and one kind of diagram are about 230 KB compressed.
// Export: window.ConsensusDiagramDrawing.{draw, drawSvg, warm, readings}.
// =====================================================================

(function initConsensusDiagramDrawing() {
  "use strict";

  const { SVG, themeName, isSvg, parseSvg, measure, kindOf, sourceKind } = window.ConsensusDiagram.parts;
  const ENTRY = "/static/vendor/mermaid/12.4.1/dist/mermaid.esm.min.mjs";
  const MAX_SVG_CHARS = 300000;
  // diagram.css shows a drawing no smaller than --diagram-min-scale of its
  // size (labels of 14 px at 10.5 px or more). A flowchart or timeline that
  // would come out smaller than TURN_BELOW in its place is laid out the
  // other way round as well (turned()).
  const TURN_BELOW = 0.85;
  // A Gantt chart is at least this wide: narrower, the names of its tasks
  // stand over each other and over its sections. On a phone it pans.
  const GANTT_LEAST = 760;
  // The diagram is an image (below), and an image loads nothing, not even
  // the page's web font: the app's Inter travels inside each drawing as
  // data (fontRule). Mermaid measures its labels in the page, where the
  // same bytes are a FontFace under the same name, so a label is measured
  // and drawn in one font and never runs over its box. Without the font
  // file both fall back to the system's sans serif.
  const FAMILY = "consens-diagram";
  const FONT = `"${FAMILY}", system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif`; // i18n-ignore
  // Settings a diagram's own "%%{init}%%" line or front matter may not
  // change: Mermaid's defaults, the look (the app's theme decides),
  // everything that would bring markup or style rules of the model's into
  // the drawing, and the layout (configure(); the ELK engine is not
  // shipped, scripts/vendor_frontend.mjs).
  const LOCKED = ["secure", "securityLevel", "startOnLoad", "maxTextSize", "suppressErrorRendering", "maxEdges",
    "theme", "themeVariables", "themeCSS", "darkMode", "fontFamily", "altFontFamily", "htmlLabels", "look",
    "handDrawnSeed", "layout"];

  const FALLBACK = {
    light: { ground: [255, 255, 255], ink: [10, 10, 10], muted: [94, 94, 94], accent: [33, 120, 99] },
    dark: { ground: [5, 5, 5], ink: [245, 245, 245], muted: [161, 161, 161], accent: [109, 192, 164] }
  };

  // "rgb(10, 10, 10)", "rgba(…)" or "color(srgb 0.04 0.04 0.04)" as [r, g, b].
  function parseColor(value) {
    const numbers = (String(value || "").match(/-?\d*\.?\d+(?:e-?\d+)?%?/g) || []).slice(0, 3);
    if (numbers.length < 3) return null;
    const unit = /^color\(/.test(value) ? 255 : 1;
    const channels = numbers.map(part => part.endsWith("%") ? parseFloat(part) * 2.55 : parseFloat(part) * unit);
    return channels.every(Number.isFinite) ? channels.map(channel => Math.max(0, Math.min(255, Math.round(channel)))) : null;
  }

  // A page in the other theme has the other theme's variables.
  function tokens(theme) {
    const fallback = FALLBACK[theme];
    if (!document.body || themeName() !== theme) return fallback;
    const probe = document.createElement("span");
    probe.style.position = "absolute";
    probe.style.visibility = "hidden";
    document.body.append(probe);
    const read = (name, spare) => {
      probe.style.color = "";
      probe.style.color = `var(${name})`;
      return (probe.style.color && parseColor(getComputedStyle(probe).color)) || spare;
    };
    const palette = {
      ground: read("--ground", fallback.ground), ink: read("--ink", fallback.ink),
      muted: read("--ink-3", fallback.muted), accent: read("--agree", fallback.accent)
    };
    probe.remove();
    return palette;
  }

  const hex = color => `#${color.map(channel => channel.toString(16).padStart(2, "0")).join("")}`;
  // `share` of `to` in `from`.
  const mix = (from, to, share) => hex(from.map((channel, index) => Math.round(channel + (to[index] - channel) * share)));

  // Monochrome like the app: shapes are a tone of the ground without a
  // frame, a group is a fainter tone behind them, lines and words are ink,
  // and the house green is the one accent (a chart's first series, the task
  // that runs, today's line). Mermaid derives what is not named here from
  // these, so a grey stays grey.
  function palette(theme) {
    const { ground, ink, muted, accent } = tokens(theme);
    return {
      dark: theme === "dark", ground, ink, paper: hex(ground), text: hex(ink), quiet: hex(muted), green: hex(accent),
      shape: mix(ground, ink, 0.075), group: mix(ground, ink, 0.035), hair: mix(ground, ink, 0.16),
      soft: mix(ground, ink, 0.1), bar: mix(ground, ink, 0.15), strong: mix(ground, ink, 0.72)
    };
  }

  function themeVariables(colors) {
    const { ground, ink, paper, text, quiet, green, shape, group, hair, soft, bar, strong } = colors;
    // Tones a label in ink stays readable on, neighbors apart: a pie's
    // slices, and lighter ones for the sections of a timeline or mind map.
    const ramp = [0.3, 0.14, 0.4, 0.2, 0.08, 0.34, 0.17, 0.26, 0.11, 0.37, 0.23, 0.05].map(share => mix(ground, ink, share));
    const sections = [0.1, 0.06, 0.14, 0.08, 0.12, 0.05, 0.11, 0.07, 0.13, 0.09, 0.15, 0.04].map(share => mix(ground, ink, share));
    const variables = {
      darkMode: colors.dark, background: paper, fontFamily: FONT, fontSize: "14px",
      // Flat: no shadow under a shape and no gradient in it.
      dropShadow: "none", useGradient: false,
      primaryColor: shape, primaryTextColor: text, primaryBorderColor: shape,
      secondaryColor: shape, secondaryTextColor: text, secondaryBorderColor: shape,
      tertiaryColor: group, tertiaryTextColor: text, tertiaryBorderColor: group,
      lineColor: quiet, textColor: text, titleColor: text, mainBkg: shape, nodeBorder: shape, nodeTextColor: text,
      clusterBkg: group, clusterBorder: group, edgeLabelBackground: group, arrowheadColor: quiet, defaultLinkColor: quiet,
      noteBkgColor: group, noteTextColor: text, noteBorderColor: group,
      actorBkg: shape, actorBorder: shape, actorTextColor: text, actorLineColor: hair, signalColor: quiet,
      signalTextColor: text, labelBoxBkgColor: shape, labelBoxBorderColor: shape, labelTextColor: text, loopTextColor: quiet,
      activationBkgColor: soft, activationBorderColor: soft, sequenceNumberColor: paper,
      sectionBkgColor: group, altSectionBkgColor: paper, sectionBkgColor2: group, gridColor: hair,
      taskBkgColor: bar, taskBorderColor: bar, taskTextColor: text,
      taskTextLightColor: text, taskTextDarkColor: text, taskTextOutsideColor: text, taskTextClickableColor: text,
      activeTaskBkgColor: green, activeTaskBorderColor: green, doneTaskBkgColor: shape, doneTaskBorderColor: shape,
      critBkgColor: strong, critBorderColor: strong, todayLineColor: green, vertLineColor: quiet,
      labelColor: text, errorBkgColor: shape, errorTextColor: text,
      classText: text, attributeBackgroundColorOdd: paper, attributeBackgroundColorEven: group,
      relationColor: quiet, relationLabelBackground: paper, relationLabelColor: text,
      transitionColor: quiet, transitionLabelColor: text, stateLabelColor: text, stateBkg: shape, labelBackgroundColor: paper,
      compositeBackground: group, compositeTitleBackground: shape, compositeBorder: group, innerEndBackground: quiet,
      specialStateColor: quiet, altBackground: group,
      pieStrokeColor: paper, pieStrokeWidth: "2px", pieOuterStrokeColor: paper, pieOuterStrokeWidth: "0px", pieOpacity: "1",
      pieTitleTextColor: text, pieSectionTextColor: text, pieLegendTextColor: text,
      pieTitleTextSize: "15px", pieSectionTextSize: "13px", pieLegendTextSize: "14px",
      quadrant1Fill: group, quadrant2Fill: paper, quadrant3Fill: group, quadrant4Fill: paper,
      quadrant1TextFill: quiet, quadrant2TextFill: quiet, quadrant3TextFill: quiet, quadrant4TextFill: quiet,
      quadrantPointFill: green, quadrantPointTextFill: text, quadrantXAxisTextFill: text, quadrantYAxisTextFill: text,
      quadrantInternalBorderStrokeFill: hair, quadrantExternalBorderStrokeFill: hair, quadrantTitleFill: text,
      xyChart: {
        backgroundColor: "transparent", titleColor: text, xAxisLabelColor: quiet, xAxisTitleColor: quiet,
        xAxisTickColor: hair, xAxisLineColor: hair, yAxisLabelColor: quiet, yAxisTitleColor: quiet, yAxisTickColor: hair,
        yAxisLineColor: hair, plotColorPalette: [green, quiet, ...ramp.slice(0, 6)].join(",")
      },
      gitInv0: paper, gitBranchLabel0: paper, commitLabelColor: text, commitLabelBackground: shape, tagLabelColor: text,
      tagLabelBackground: shape, tagLabelBorder: shape
    };
    ramp.forEach((color, index) => {
      variables[`pie${index + 1}`] = color;
      // A timeline underlines each box in cScaleInv: in its own tone, unseen.
      variables[`cScale${index}`] = sections[index];
      variables[`cScaleLabel${index}`] = text;
      variables[`cScaleInv${index}`] = sections[index];
      if (index < 8) {
        variables[`git${index}`] = index ? mix(ground, ink, 0.35 + index * 0.06) : green;
        variables[`gitBranchLabel${index}`] = paper;
      }
    });
    return variables;
  }

  // The app's own look on top of Mermaid's rules: shapes without a frame and
  // with round corners (tidy()), quiet lines, small grey axis words, titles
  // in the weight of a heading, a bar's words readable on its tone. A model's
  // own style rules stay out (LOCKED); these are the app's.
  function themeCSS(colors) {
    const { paper, text, quiet, hair } = colors;
    const range = names => [0, 1, 2, 3].map(index => names.map(name => `.${name}${index}`).join(",")).join(",");
    const inside = selector => selector.split(",").map(name => `${name}:not(.taskTextOutsideLeft):not(.taskTextOutsideRight)`).join(",");
    return [
      ".node rect,.node polygon,.node circle,.node ellipse,.node path,.node .outer-path,.cluster rect"
        + ",[data-look=neo].node rect,[data-look=neo].node polygon,[data-look=neo].node path,[data-look=neo].node circle"
        + ",[data-look=neo].cluster rect{stroke:none}",
      `.cluster-label text,.cluster text{fill:${quiet};font-weight:500}`,
      ".flowchart-link,.edgePaths .path,.transition,.relation{stroke-width:1.25px}",
      ".edgeLabel rect{opacity:1}",
      `.titleText,.flowchartTitleText,.sequenceTitleText,.pieTitleText{font-size:15px;font-weight:600;fill:${text}}`,
      // Gantt: tone bands, hairline grid, flat bars.
      ".section,.section1,.section3{opacity:1}",
      `.grid .tick line{stroke:${hair};opacity:1}`,
      `.grid .tick text{fill:${quiet};font-size:12px;stroke:none}`,
      "rect.task{stroke-width:0}",
      `.sectionTitle{fill:${quiet};font-weight:500}`,
      `${inside(range(["activeText", "critText", "activeCritText"]))}{fill:${paper}!important}`,
      ".today{stroke-width:1.5px}",
      // Sequence: tone boxes, hairline lifelines.
      `.actor{stroke:none}.actor-line{stroke:${hair}}.note{stroke:none}.labelBox{stroke:none}`,
      `.loopLine{stroke:${hair};stroke-width:1px}.messageLine0,.messageLine1{stroke-width:1.25px}`,
      `.labelText,.labelText>tspan,.loopText,.loopText>tspan{fill:${quiet}}`,
      // Charts and state diagrams.
      `.pieOuterCircle{stroke:none}.legend text{fill:${text}}`,
      `.lineWrapper line{stroke:${hair};stroke-width:1.5px}`,
      ".statediagram-state rect,.statediagram-cluster rect{stroke:none}"
    ].join("");
  }

  // ---- Mermaid ---------------------------------------------------------------
  let library = null;
  function load() {
    if (!library) {
      library = import(ENTRY).then(module => module.default);
      // A failed download may be tried again by the next diagram.
      library.catch(() => { library = null; });
    }
    return library;
  }

  // The app's Inter (see FONT): the Latin file every page preloads
  // (partials/font_preload.html), as a FontFace for measuring and as an
  // @font-face rule for the drawing. "" when there is none: system fonts.
  let font = null;
  function loadFont() {
    if (!font) {
      font = (async () => {
        const links = [...document.querySelectorAll('link[rel~="preload"][as="font"]')];
        const link = links.find(item => !/italic/i.test(item.href)) || links[0];
        if (!link || typeof FontFace !== "function" || !document.fonts || typeof fetch !== "function") return "";
        const response = await fetch(link.href, { credentials: "same-origin" });
        if (!response.ok) return "";
        const bytes = new Uint8Array(await response.arrayBuffer());
        const face = new FontFace(FAMILY, bytes, { weight: "100 900" });
        await face.load();
        document.fonts.add(face);
        return `@font-face{font-family:"${FAMILY}";src:url(data:font/woff2;base64,${base64(bytes)}) format("woff2");font-weight:100 900}`;
      })().catch(() => "");
    }
    return font;
  }

  // Everything that depends on the width of the place: a Gantt chart and a
  // bar chart span it, where Mermaid would take the width of the whole
  // window, and a sequence on a phone has narrower participants.
  function settings(colors, width) {
    const narrow = width < 520;
    return {
      startOnLoad: false, securityLevel: "strict", suppressErrorRendering: true, secure: LOCKED,
      // Labels as SVG text: HTML labels sit in <foreignObject>, which Safari
      // misplaces inside an image.
      htmlLabels: false, theme: "base", themeVariables: themeVariables(colors), themeCSS: themeCSS(colors),
      fontFamily: FONT, fontSize: 14,
      // Mermaid 12 lays out with ELK unless told otherwise: 1.6 MB more to
      // load, with regex lookbehinds Safari before 16.4 cannot parse. Dagre
      // is in the core's reach and draws the same diagrams.
      layout: "dagre",
      // A label wraps at 200 px, where Mermaid 12 wraps at 120 and cut
      // "Mehrheitsbeschluss" in two; a word wider than this is still cut.
      flowchart: { useMaxWidth: false, wrappingWidth: 200, padding: 14, nodeSpacing: narrow ? 28 : 36,
        rankSpacing: narrow ? 36 : 44, diagramPadding: 8, subGraphTitleMargin: { top: 4, bottom: 6 } },
      gantt: { useMaxWidth: false, useWidth: Math.max(width, GANTT_LEAST), fontSize: 13, sectionFontSize: 13, barHeight: 26, barGap: 6,
        topPadding: 44, leftPadding: narrow ? 64 : 84, rightPadding: 12, gridLineStartPadding: 32, titleTopMargin: 22 },
      sequence: { useMaxWidth: false, mirrorActors: false, width: narrow ? 100 : 132, height: 40,
        actorMargin: narrow ? 20 : 40, boxMargin: 8, boxTextMargin: 4, noteMargin: 8, messageMargin: 32,
        actorFontSize: 14, messageFontSize: 14, noteFontSize: 13, diagramMarginX: 8, diagramMarginY: 8 },
      pie: { useMaxWidth: false, textPosition: 0.7 },
      xyChart: { useMaxWidth: false, width: Math.min(width, 720), height: Math.round(Math.max(240, Math.min(400, width * 0.56))),
        titleFontSize: 15, titlePadding: 12,
        xAxis: { labelFontSize: 13, titleFontSize: 13 }, yAxis: { labelFontSize: 13, titleFontSize: 13 } },
      timeline: { useMaxWidth: false }, mindmap: { useMaxWidth: false }, journey: { useMaxWidth: false },
      class: { useMaxWidth: false }, state: { useMaxWidth: false }, er: { useMaxWidth: false, fontSize: 13 },
      quadrantChart: { useMaxWidth: false, chartWidth: Math.min(width, 520), chartHeight: Math.min(width, 520) }
    };
  }

  let configured = "";
  function configure(mermaid, config) {
    const name = JSON.stringify(config);
    if (configured === name) return;
    mermaid.initialize(config);
    configured = name;
  }

  function base64(content) {
    const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
    let binary = "";
    for (let index = 0; index < bytes.length; index += 0x8000) {
      binary += String.fromCharCode.apply(null, bytes.subarray(index, index + 0x8000));
    }
    return btoa(binary);
  }

  // What Mermaid drew, tidied for the app: no frame or shadow of its own,
  // round corners on its boxes, and an axis that names each day once.
  // ``bottom`` is the lower edge of Mermaid's frame.
  function tidy(svg, bottom) {
    // Some kinds of diagram shade their shapes with a filter of their own,
    // whatever the theme says.
    svg.querySelectorAll("filter").forEach(node => node.remove());
    svg.querySelectorAll("[filter]").forEach(node => node.removeAttribute("filter"));
    svg.querySelectorAll("[style*='filter']").forEach(node => {
      node.setAttribute("style", node.getAttribute("style").replace(/(^|;)\s*filter\s*:[^;]*/gi, "$1"));
    });
    const round = (selector, radius) => svg.querySelectorAll(selector).forEach(node => {
      if (!(Number(node.getAttribute("rx")) > 0)) {
        node.setAttribute("rx", String(radius));
        node.setAttribute("ry", String(radius));
      }
    });
    round(".node rect.label-container, .node rect.basic, rect.actor, rect.note, rect.labelBox, .statediagram-state rect", 6);
    round(".cluster > rect, .statediagram-cluster rect", 10);
    round("rect.task, .edgeLabel rect.background", 4);
    // A timeline's title is set at 4ex in bold, larger than the answer's
    // headings.
    svg.querySelectorAll(":scope > text[font-size='4ex']").forEach(title => {
      title.setAttribute("font-size", "15");
      title.setAttribute("font-weight", "600");
    });
    // A sequence without its participants repeated below draws their
    // lifelines 2000 units long, far past its frame.
    svg.querySelectorAll("line.actor-line, line[data-et='life-line']").forEach(line => {
      if (Number(line.getAttribute("y2")) > bottom) line.setAttribute("y2", String(bottom - 4));
    });
    // A Gantt chart marks today with a line wherever today falls, also
    // months beside its bars, and the drawing grows to reach whatever has ink
    // (picture()): a chart of last spring came out too wide to draw at all.
    // The line stays only from its first bar's start to its last bar's end.
    let from = Infinity, to = -Infinity;
    svg.querySelectorAll("rect.task").forEach(bar => {
      const x = Number(bar.getAttribute("x")), width = Number(bar.getAttribute("width"));
      if (Number.isFinite(x) && Number.isFinite(width)) {
        from = Math.min(from, x);
        to = Math.max(to, x + width);
      }
    });
    svg.querySelectorAll("g.today").forEach(today => {
      const line = today.querySelector("line");
      const at = line ? Number(line.getAttribute("x1")) : NaN;
      if (!(at >= from - 1 && at <= to + 1)) today.remove();
    });
    // A Gantt chart's ticks every twelve hours under a format of days say
    // every day twice, and on a phone its dates run into each other: a tick
    // that repeats the one before or stands too close to it goes.
    let last = null;
    svg.querySelectorAll(".grid .tick").forEach(tick => {
      const label = tick.textContent.trim();
      const at = Number((/translate\(\s*(-?[\d.]+)/.exec(tick.getAttribute("transform") || "") || [])[1]);
      const room = last ? (last.label.length + label.length) * 3.6 + 10 : 0;
      if (label && last && (label === last.label || (Number.isFinite(at) && at - last.at < room))) tick.remove();
      else if (label) last = { label, at };
    });
  }

  // Where the drawing has ink, in its own units: measured in the page,
  // since a Gantt chart's words beside a bar and a long title can stand
  // outside the frame Mermaid gives it. The drawing is laid out in a hidden
  // place of the document for the moment it takes, as Mermaid laid it out to
  // draw it; what could load or run is gone before (picture()).
  function inked(svg) {
    const holder = document.createElement("div");
    holder.setAttribute("aria-hidden", "true");
    holder.style.cssText = "position:absolute;left:-100000px;top:0;width:0;height:0;overflow:hidden;visibility:hidden";
    holder.append(svg);
    document.body.append(holder);
    try {
      const box = svg.getBBox();
      return box && box.width > 0 && box.height > 0 ? box : null;
    } catch (_) {
      return null;
    } finally {
      holder.remove();
    }
  }

  // Mermaid's markup as an image of its own size, the app's font inside.
  // The template is an inert document, so nothing in the markup loads or
  // runs while it is read, and XMLSerializer writes what an image needs:
  // well-formed XML (Mermaid's string is HTML, with "&nbsp;" and unclosed
  // <br>).
  function picture(markup, fontRule) {
    const template = document.createElement("template");
    template.innerHTML = markup;
    const svg = template.content.querySelector("svg");
    if (!svg) throw new Error("diagram without a size");
    svg.querySelectorAll("script, foreignObject, image, iframe, object, embed").forEach(node => node.remove());
    svg.querySelectorAll("[href], [*|href]").forEach(node => {
      for (const name of ["href", "xlink:href"]) {
        if (node.hasAttribute(name) && !node.getAttribute(name).startsWith("#")) node.removeAttribute(name);
      }
    });
    const view = (svg.getAttribute("viewBox") || "").trim().split(/[\s,]+/).map(Number);
    if (view.length !== 4 || !view.every(Number.isFinite)) throw new Error("diagram without a size");
    tidy(svg, view[1] + view[3]);
    let [left, top, right, bottom] = [view[0], view[1], view[0] + view[2], view[1] + view[3]];
    const ink = inked(svg);
    if (ink) {
      // Grown to what stands out, never cut to less than Mermaid's frame.
      left = Math.min(left, ink.x - 4);
      top = Math.min(top, ink.y - 4);
      right = Math.max(right, ink.x + ink.width + 4);
      bottom = Math.max(bottom, ink.y + ink.height + 4);
    }
    const width = Math.ceil(right - left), height = Math.ceil(bottom - top);
    if (!(width > 0) || !(height > 0) || width > 20000 || height > 20000) throw new Error("diagram without a size");
    svg.setAttribute("viewBox", `${left} ${top} ${width} ${height}`);
    svg.setAttribute("width", String(width));
    svg.setAttribute("height", String(height));
    svg.removeAttribute("style");
    if (fontRule) {
      const style = document.createElementNS(SVG, "style");
      style.textContent = fontRule;
      svg.prepend(style);
    }
    const title = svg.querySelector(":scope > title");
    return {
      data: base64(new XMLSerializer().serializeToString(svg)), width, height,
      title: title ? title.textContent.trim().slice(0, 200) : ""
    };
  }

  // Elements that run, embed another document or fetch, in a file opened on
  // its own; and an animation may set an address or a handler.
  const UNSAFE = "script, foreignObject, iframe, object, embed, audio, video, canvas"; // i18n-ignore

  // CSS that fetches: an import, a url() that names no part of the picture
  // or data of its own, and escapes, which could spell either.
  const FETCHES = /@import|\\|url\(\s*['"]?\s*(?!#|data:)/i;

  function cleanSvg(svg) {
    svg.querySelectorAll(UNSAFE).forEach(node => node.remove());
    // The page's parser knows no prefixes: "h:script" is an SVG element here,
    // but in the downloaded file, beside xmlns:h for XHTML, a script that
    // runs. HTML stands inside only where <title> and <desc> allow it.
    for (const node of [...svg.querySelectorAll("*")]) {
      if (node.namespaceURI !== SVG || node.localName.includes(":")) node.remove();
    }
    svg.querySelectorAll("set, animate").forEach(node => {
      const target = String(node.getAttribute("attributeName") || "").toLowerCase();
      if (/(^|:)href$|^on/.test(target)) node.remove();
    });
    svg.querySelectorAll("style").forEach(node => {
      if (FETCHES.test(node.textContent)) node.remove();
    });
    for (const node of [svg, ...svg.querySelectorAll("*")]) {
      for (const { name, value } of [...node.attributes]) {
        const bare = name.toLowerCase();
        if (bare.startsWith("on")) node.removeAttribute(name);
        else if (/(^|:)href$/.test(bare) && !/^(#|data:image\/)/i.test(value.trim())) node.removeAttribute(name);
        else if ((bare === "style" || /url\(/i.test(value)) && FETCHES.test(value)) node.removeAttribute(name);
      }
    }
    // The size of the picture is its attributes' (measure()), not a page's style.
    for (const property of ["width", "height", "min-width", "min-height", "max-width", "max-height"]) {
      svg.style.removeProperty(property);
    }
    if (!svg.getAttribute("style")) svg.removeAttribute("style");
  }

  // ---- Paper behind a picture ----
  // An SVG brings its own colors. Black lines on no background of their own
  // vanish on the dark page, white ones on the light page: such a picture
  // stands on the other theme's paper, as it would stand there. A picture
  // with a background of its own, or whose lines stand out, stands as drawn.
  // The browser draws it once, small, to look.
  const LOOK_SIDE = 64;
  const MIN_CONTRAST = 1.6;
  function luminance([red, green, blue]) {
    const linear = channel => {
      const value = channel / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue);
  }
  async function paperFor(data, width, height, theme) {
    const image = new Image();
    image.src = `data:image/svg+xml;base64,${data}`;
    // A browser without decode() (jsdom) draws the picture as it is.
    if (typeof image.decode !== "function") return "";
    // What the browser cannot draw is no picture: the code stays.
    await image.decode();
    if (!image.naturalWidth) throw new Error("no picture");
    const scale = Math.min(1, LOOK_SIDE / Math.max(width, height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    let pixels;
    try {
      const context = canvas.getContext("2d", { willReadFrequently: true });
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    } catch (_) {
      return "";
    }
    const ground = tokens(theme).ground;
    const groundLight = luminance(ground);
    let edge = 0, edgeFilled = 0, ink = 0, seen = 0;
    for (let y = 0; y < canvas.height; y += 1) {
      for (let x = 0; x < canvas.width; x += 1) {
        const at = (y * canvas.width + x) * 4;
        const alpha = pixels[at + 3] / 255;
        if (x === 0 || y === 0 || x === canvas.width - 1 || y === canvas.height - 1) {
          edge += 1;
          if (alpha > 0.9) edgeFilled += 1;
        }
        if (alpha < 0.15) continue;
        ink += 1;
        const shown = luminance([0, 1, 2].map(index => pixels[at + index] * alpha + ground[index] * (1 - alpha)));
        if ((Math.max(shown, groundLight) + 0.05) / (Math.min(shown, groundLight) + 0.05) >= MIN_CONTRAST) seen += 1;
      }
    }
    if (!ink || edgeFilled >= edge * 0.6 || seen >= ink * 0.5) return "";
    return hex(FALLBACK[theme === "dark" ? "light" : "dark"].ground);
  }
  // The picture inside a sheet of its own size, a margin of paper around it.
  // Built in the picture's own inert document: nothing of it is adopted
  // into the page, where an element would start to load.
  function onPaper(svg, width, height, color) {
    const margin = Math.round(Math.max(8, Math.min(24, Math.min(width, height) * 0.06)));
    const doc = svg.ownerDocument;
    const sheet = doc.createElementNS(SVG, "svg");
    sheet.setAttribute("viewBox", `0 0 ${width} ${height}`);
    sheet.setAttribute("width", String(width));
    sheet.setAttribute("height", String(height));
    const paper = doc.createElementNS(SVG, "rect");
    paper.setAttribute("width", String(width));
    paper.setAttribute("height", String(height));
    // Inline, so a rule of the picture's own <style> for every rect leaves it.
    paper.setAttribute("style", `fill:${color}`);
    const inner = svg.cloneNode(true);
    inner.setAttribute("x", String(margin));
    inner.setAttribute("y", String(margin));
    inner.setAttribute("width", String(Math.max(1, width - 2 * margin)));
    inner.setAttribute("height", String(Math.max(1, height - 2 * margin)));
    sheet.append(paper, inner);
    return sheet;
  }

  async function drawSvg(source, theme) {
    if (source.length > MAX_SVG_CHARS || /<!ENTITY/i.test(source) || !isSvg(source)) {
      throw Object.assign(new Error("no picture"), { refused: true });
    }
    const svg = parseSvg(source);
    cleanSvg(svg);
    const serialize = node => new XMLSerializer().serializeToString(node);
    const file = serialize(svg);
    const { view, width, height } = measure(svg);
    svg.setAttribute("viewBox", view.join(" "));
    svg.setAttribute("width", String(width));
    svg.setAttribute("height", String(height));
    // currentColor is the answer's ink, as it is for an icon in the text.
    if (!svg.hasAttribute("color") && !svg.style.color) svg.setAttribute("color", hex(tokens(theme).ink));
    const title = svg.querySelector(":scope > title");
    const name = (title ? title.textContent : svg.getAttribute("aria-label") || "").trim().slice(0, 200);
    let data = base64(serialize(svg));
    const paper = await paperFor(data, width, height, theme);
    if (paper) data = base64(serialize(onPaper(svg, width, height, paper)));
    return { data, width, height, title: name, kind: "svg", file };
  }

  // How large a drawing shows in a place of this width (diagram.css).
  function scaleIn(result, width) {
    return Math.min(1, width / result.width);
  }

  // A flowchart or timeline the other way round: left to right becomes top
  // to bottom and back. A long chain the model laid out sideways is too
  // wide for a phone; standing, it fits. "" for any other diagram.
  const FLOW_HEAD = /^(\s*)(flowchart|graph|timeline)(?:\s+(LR|RL|TD|TB|BT))?(\s*;?\s*)$/i;
  const TURN = { LR: "TD", RL: "BT", TD: "LR", TB: "LR", BT: "RL" };
  function turned(source) {
    const lines = String(source || "").split("\n");
    let index = 0;
    if (lines[0].trim() === "---") index = lines.findIndex((line, at) => at > 0 && line.trim() === "---") + 1 || lines.length;
    for (; index < lines.length; index += 1) {
      const line = lines[index].trim();
      if (!line || line.startsWith("%%")) continue;
      const head = lines[index].match(FLOW_HEAD);
      if (!head) return "";
      const timeline = head[2].toLowerCase() === "timeline";
      // A timeline knows LR and TD only, and runs sideways unless told.
      const way = (head[3] || (timeline ? "LR" : "TD")).toUpperCase();
      if (timeline && !["LR", "TD"].includes(way)) return "";
      lines[index] = `${head[1]}${head[2]} ${TURN[way]}${head[4]}`;
      return lines.join("\n");
    }
    return "";
  }

  // ---- The words of a label ----------------------------------------------------
  // Mermaid changes some words without a word about it: in a flowchart every
  // ">" of a label is gone ("Price >= 500" read "Price = 500") and "#quot;"
  // shows as "&quot;", a chart's axis swallows the spaces of "New York", and
  // a mind map drops what stands before a bracket. Such words are handed
  // over in quotes, always. Others it refuses unless they are quoted
  // ("Rent (cold)", "Mär" on an axis), and models write them without: a
  // source it refused is tried once more with every label quoted.
  const ENTITIES = { quot: '"', amp: "&", lt: "<", gt: ">", apos: "'" };
  const ENTITY = /#(\d{1,6}|quot|amp|lt|gt|apos);/g;
  const TAG = /<\/?[a-z][^<>]*>/gi;
  const unquoted = text => (/^"[^]*"$/.test(text) && text.length > 1 ? text.slice(1, -1) : text);
  // A straight quote would end the label: inside one it becomes a curly one.
  function curly(text) {
    let open = false;
    return text.replace(/"/g, () => ((open = !open) ? "“" : "”"));
  }
  const quoted = text => `"${curly(unquoted(text.trim()))}"`;
  // What a flowchart's label would lose: a ">" that closes no tag, an entity.
  const loses = text => text.replace(TAG, "").includes(">") || text.search(ENTITY) !== -1;
  function label(text) {
    const words = unquoted(text.trim());
    let out = "", from = 0;
    const plain = part => part.replace(/>/g, "&gt;")
      .replace(ENTITY, (whole, name) => {
        const point = Number(name);
        const sign = ENTITIES[name] || (point >= 32 && point <= 0x10FFFF ? String.fromCodePoint(point) : whole);
        return { "<": "&lt;", ">": "&gt;", "&": "&amp;" }[sign] || sign;
      });
    for (const tag of words.matchAll(TAG)) {
      out += plain(words.slice(from, tag.index)) + tag[0].replace(/"/g, "'");
      from = tag.index + tag[0].length;
    }
    return `"${curly(out + plain(words.slice(from)))}"`;
  }

  // Longer first: "[(" is a cylinder unless its ")]" is missing.
  const SHAPES = [["(((", ")))"], ["([", "])"], ["[[", "]]"], ["[(", ")]"], ["((", "))"], ["{{", "}}"],
    ["[/", "/]"], ["[/", "\\]"], ["[\\", "\\]"], ["[\\", "/]"], ["[", "]"], ["(", ")"], ["{", "}"]];
  // What may follow a shape: another statement, a class, a link or nothing.
  const AFTER_SHAPE = /\s*(?:$|[;&]|:::|%%|[<xo]?(?:--|==|-\.|~~~))/y;
  function shapeAt(line, at) {
    for (const [open, close] of SHAPES) {
      if (!line.startsWith(open, at)) continue;
      const from = at + open.length;
      for (let end = line.indexOf(close, from); end !== -1; end = line.indexOf(close, end + 1)) {
        AFTER_SHAPE.lastIndex = end + close.length;
        const words = line.slice(from, end).trim();
        if (words && AFTER_SHAPE.test(line) && (words[0] !== '"' || /^".*"$/.test(words))) return { open, close, words, to: end + close.length };
      }
    }
    return null;
  }
  // The words on a link: -->|words|, -- words --> and -. words .->.
  const LINK_WORDS = [/([-=.]{2,}[>xo]?\s*\|)([^|]+)(\|)/y, /((?:--|==)\s+)(\S.*?)(\s+(?:-{2,}|={2,})[>xo]?)/y, /(-\.\s+)(\S.*?)(\s+\.-+[>xo]?)/y];
  function linkAt(line, at) {
    if (!"-=.".includes(line[at]) || (at && "-=.".includes(line[at - 1]))) return null;
    for (const pattern of LINK_WORDS) {
      pattern.lastIndex = at;
      const found = pattern.exec(line);
      if (found) return { open: found[1], words: found[2], close: found[3], to: pattern.lastIndex };
    }
    return null;
  }
  const NAME_END = /[\p{L}\p{N}_]/u;
  function flowLine(line, all) {
    if (/^\s*(?:style|classDef|class|click|linkStyle|direction|accTitle|accDescr)\b/.test(line)) return line;
    // A group named by its title alone: in quotes, or with more in it than a name may hold.
    const group = /^(\s*subgraph\s+)("[^"]*"\s*|[^"[\]]*[^\s\p{L}\p{N}_"[\]-][^"[\]]*)$/u.exec(line);
    if (group) return all || loses(group[2]) ? group[1] + label(group[2]) : line;
    let out = "";
    for (let at = 0; at < line.length;) {
      const found = "[({".includes(line[at]) && at && NAME_END.test(line[at - 1]) ? shapeAt(line, at) : linkAt(line, at);
      if (found) out += all || loses(found.words) ? found.open + label(found.words) + found.close : line.slice(at, found.to);
      else out += line[at];
      at = found ? found.to : at + 1;
    }
    return out;
  }
  // [a, b, c] with each word quoted; a comma inside quotes belongs to its word.
  const listed = text => (text.match(/(?:"[^"]*"|[^",])+/g) || []).filter(word => word.trim()).map(quoted).join(", ");
  function chartLine(line) {
    const title = /^(\s*title\s+)(\S.*)$/.exec(line);
    if (title) return title[1] + quoted(title[2]);
    const axis = /^(\s*[xy]-axis\b\s*)(.*?)\s*(\[.*\]|-?[\d.]+\s*-->\s*-?[\d.]+)?\s*$/.exec(line);
    if (!axis) return line;
    const scale = !axis[3] ? "" : axis[3].startsWith("[") ? `[${listed(axis[3].slice(1, -1))}]` : axis[3];
    return axis[1] + [axis[2] && quoted(axis[2]), scale].filter(Boolean).join(" ");
  }
  // Without a range of its own an axis starts at the smallest value, and the
  // smallest bar has no height: bars of 1 and 2 read as nothing and all.
  // Bars stand on zero. A range the model gave is its own, lines may float.
  function barsFromZero(lines) {
    const values = [];
    let bars = false, axis = -1;
    lines.forEach((line, index) => {
      const series = /^\s*(bar|line)\b[^[]*\[([^\]]*)\]/.exec(line);
      if (series) {
        bars = bars || series[1] === "bar";
        values.push(...series[2].split(",").map(Number));
      } else if (/^\s*y-axis\b/.test(line)) axis = index;
    });
    if (!bars || !values.every(Number.isFinite) || (axis !== -1 && lines[axis].includes("-->"))) return;
    const least = Math.min(0, ...values), most = Math.max(0, ...values);
    if (least === most) return;
    if (axis === -1) lines.push(`  y-axis ${least} --> ${most}`);
    else lines[axis] += ` ${least} --> ${most}`;
  }
  function mindLine(line) {
    const words = /^(\s*)([^\s"()[\]{}:][^()[\]{}]*\s\(.*)$/.exec(line);
    if (words) return `${words[1]}[${quoted(words[2])}]`;
    const node = /^\s*[\p{L}\p{N}_]*(?=[[({])/u.exec(line);
    const shape = node && shapeAt(line, node[0].length);
    return shape && /[()[\]{}]/.test(shape.words) ? node[0] + shape.open + quoted(shape.words) + shape.close : line;
  }
  function quadrantLine(line, all) {
    if (!all) return line;
    const axis = /^(\s*[xy]-axis\s+)(\S.*?)(?:\s*-->\s*(\S.*))?$/.exec(line);
    if (axis) return axis[1] + quoted(axis[2]) + (axis[3] ? ` --> ${quoted(axis[3])}` : "");
    const field = /^(\s*quadrant-[1-4]\s+)(\S.*)$/.exec(line);
    if (field) return field[1] + quoted(field[2]);
    const point = /^(\s*)(\S.*?)\s*:\s*(\[[^\]]*\].*)$/.exec(line);
    return point ? `${point[1]}${quoted(point[2])}: ${point[3]}` : line;
  }
  function pieLine(line, all) {
    const slice = all && /^(\s*)([^\s:].*?)\s*:\s*(\d+(?:\.\d+)?)\s*%?\s*$/.exec(line);
    return slice ? `${slice[1]}${quoted(slice[2])} : ${slice[3]}` : line;
  }
  // A semicolon ends a statement, also in the middle of a message.
  function sequenceLine(line, all) {
    const said = all && /^([^:]*(?:-|\)|note\s)[^:]*:)(.*)$/i.exec(line);
    return said ? said[1] + said[2].replace(/(#\w+;)|;/g, (_, entity) => entity || "#59;") : line;
  }
  const LINES = { flowchart: flowLine, xychart: chartLine, mindmap: mindLine, quadrant: quadrantLine, pie: pieLine, sequence: sequenceLine };
  function worded(source, all) {
    const line = LINES[sourceKind(source)];
    // The data in "@{ … }" decides whether a drawing would fetch a picture
    // (diagram-render.js loadsImage); a quote more could move its end.
    if (!line || source.includes("@{")) return source;
    const lines = source.split("\n");
    let index = 0;
    if (lines[0].trim() === "---") index = lines.findIndex((text, at) => at > 0 && text.trim() === "---") + 1 || lines.length;
    // The line that names the kind stays, and so does what stands on it.
    while (index < lines.length && (!lines[index].trim() || lines[index].trim().startsWith("%%"))) index += 1;
    for (index += 1; index < lines.length; index += 1) {
      // No label is this long, and the search for its end grows with the square.
      if (lines[index].length <= 1000 && !lines[index].trim().startsWith("%%")) lines[index] = line(lines[index], all);
    }
    if (line === chartLine) barsFromZero(lines);
    return lines.join("\n");
  }
  // What to try, in order: the words made safe, every label quoted, and the
  // source as the model wrote it.
  function readings(source) {
    const text = String(source || "");
    return [...new Set([worded(text, false), worded(text, true), text])];
  }

  // One drawing at a time: Mermaid's settings are global, and a theme or
  // width change between two drawings sets them anew. The colors are the
  // theme's when it was asked for: by the drawing's turn in the queue the
  // page may show the other one, and the drawing is kept under the theme it
  // was asked for.
  let queue = Promise.resolve();
  let serial = 0;
  function draw(source, theme, width) {
    const config = settings(palette(theme), width);
    const job = queue.then(async () => {
      const mermaid = await load().catch(() => { throw Object.assign(new Error("Mermaid did not load"), { again: true }); });
      const fontRule = await loadFont();
      configure(mermaid, config);
      const once = async text => {
        serial += 1;
        const result = await mermaid.render(`consens-diagram-${serial}`, text);
        return Object.assign(picture(result.svg, fontRule), { kind: kindOf(result.diagramType) });
      };
      const texts = readings(source);
      let drawn = null, read = "", failure = null;
      for (const text of texts) {
        read = text;
        drawn = await once(text).catch(error => { failure = error; return null; });
        if (drawn) break;
      }
      if (!drawn) throw failure;
      // Counted apart: how often a model's diagram needed the quotes.
      drawn.mended = read !== texts[0] && read !== source;
      const other = ["flowchart", "timeline"].includes(drawn.kind) && scaleIn(drawn, width) < TURN_BELOW ? turned(read) : "";
      if (other) {
        const standing = await once(other).catch(() => null);
        // The viewer (figureOf) shows whichever of the two fits its window.
        if (standing && scaleIn(standing, width) > scaleIn(drawn, width) + 0.1) return Object.assign(standing, { other: drawn, mended: drawn.mended });
      }
      return drawn;
    });
    queue = job.catch(() => {});
    return job;
  }

  // The block is still being written: Mermaid and the diagram's kind (named
  // in its first line) load meanwhile, so the finished block draws at once.
  function warm(partial, first) {
    load().then(mermaid => first && mermaid.parse(String(partial), { suppressErrors: true })).catch(() => {});
  }

  window.ConsensusDiagramDrawing = { draw, drawSvg, warm, readings };
})();
