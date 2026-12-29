(function () {
  "use strict";
  const App = window.App;
  // Only an approved browser gets image bytes. A folder name is never a
  // domain to look up, and no icon is persisted with the offline chat list.
  const images = new Map();
  const dark = () => document.body.classList.contains("dark-mode");
  // Sites use both naming conventions for dark favicons. Only reverse a
  // monochrome mark that would disappear against this theme.
  function contrast(image) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 16;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(image, 0, 0, 16, 16);
    const pixels = ctx.getImageData(0, 0, 16, 16).data;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i + 3] < 64) continue;
      const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2];
      if (dark() ? Math.max(r, g, b) > 85 : Math.min(r, g, b) < 180) return;
    }
    image.style.filter = "invert(1)";
  }

  const requested = new WeakMap();
  function decorate(host, device, id) {
    const own = id && App.connectAccess?.of(device);
    const online = own && App.connect.devices?.().some(item => item.id === device && item.online);
    if (online && own.status === "idle") App.connectAccess.refresh(device);
    // Automatically located projects have no separate folder grant. The signed request
    // is checked against the computer's current permission and directory identity.
    const listed = own && own.folders.find(folder => folder.id === id);
    const ok = online && own.icons && own.key.state === "allowed" && ["folder", "all"].includes(own.most)
      && (listed ? !listed.gone : own.autoFolder && own.most === "all") && /^[a-f0-9]{12}$/.test(id);
    const key = ok ? [App.connect.user(), device, id, dark()].join("/") : "";
    if ((requested.get(host) || "") === key) return;
    requested.set(host, key);
    host.querySelector("img")?.remove();
    host.classList.remove("with-icon");
    if (!key) return;
    if (!images.has(key)) {
      if (images.size >= 100) images.delete(images.keys().next().value);
      images.set(key, App.connect.ask(device, "POST", `/access/folders/${id}/icon`, { dark: dark() }, { sign: true })
        .then(data => typeof data?.image === "string" && data.image.length < 87500
          && /^data:image\/(?:png|x-icon);base64,[A-Za-z0-9+/]+=*$/.test(data.image) ? data.image : "").catch(() => ""));
    }
    images.get(key).then(src => {
      if (!src || requested.get(host) !== key) return;
      const image = new Image();
      image.alt = "";
      image.draggable = false;
      image.onload = () => {
        if (requested.get(host) !== key || host.querySelector("img")) return;
        try { contrast(image); } catch { /* Canvas readback can be disabled. */ }
        host.append(image);
        host.classList.add("with-icon");
      };
      image.src = src;
    });
  }

  function refresh() {
    App.chatProjects.dressFolders();
    App.connectAccess?.chip?.();
  }

  App.folderIcons = Object.freeze({ decorate, clear: () => images.clear() });
  // While the script was in flight a different folder may have been picked.
  refresh();
  let night = dark();
  new MutationObserver(() => {
    if (night === dark()) return;
    night = dark();
    refresh();
  }).observe(document.body, { attributes: true, attributeFilter: ["class"] });
})();
