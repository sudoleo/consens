import { describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

const CHAT = "a".repeat(32), TURN = "b".repeat(32), JPEG = "data:image/jpeg;base64,";
function setup({ plan = true, text = "Result", size = 0, made_images = 0 } = {}) {
  const calls = [], drawn = [];
  const { window } = loadScripts(["answer-copy", "answer-share", "share-pictures", "share-dialog", "link-credentials", "plan-share"].map(file => `static/js/${file}.js`), {
    body: `<section><div id="agentAnswerBody"></div></section>
      <dialog id="shareModal"><h2 id="shareModalTitle"></h2><div id="shareModalBody"></div></dialog>`,
    before(win) {
      win.auth = { currentUser: { uid: "u", getIdToken: async () => "token" } };
      win.App = { connect: { chat: () => true, isTemporary: () => false, isAside: () => false, planOf: () => "claude" },
        trackAppEvent: vi.fn() };
      win.injectMarkdown = (el, md) => { el.textContent = md; };
      win.fetch = vi.fn(async (url, init) => {
        calls.push({ url, body: init.body && JSON.parse(init.body) });
        return { ok: true, status: 200, json: async () => url === "/api/share" ? { url: "https://consens.io/s/example" } : { result_id: "result" } };
      });
      win.HTMLCanvasElement.prototype.getContext = function () {
        const canvas = this;
        return { fillRect() { canvas.background = this.fillStyle; }, drawImage(img) {
          canvas.label = img.dataset.label;
          drawn.push([canvas.label, canvas.width, canvas.height, canvas.background]);
        } };
      };
      win.HTMLCanvasElement.prototype.toDataURL = function (mime) {
        expect(mime).toBe("image/jpeg");
        return JPEG + (size ? "A".repeat(Math.ceil(size * (this.width / 1600) ** 2 / 4) * 4) : win.btoa(this.label));
      };
    },
  });
  const { document, App } = window;
  const body = document.getElementById("agentAnswerBody");
  function bind(node, id) {
    const turn = { id, status: "completed", question: "Please show me", consensus: text, made_images,
      ...(plan ? { plan_chat: "pc_dev_" + CHAT, agent_settings: { model_id: "plan:claude:opus" } } : {}) };
    App.answerShare.button(node, { chatId: CHAT, turnId: id, eligible: true, turn });
  }
  bind(body, TURN);
  function figure(root, id, src = "data:image/png;base64,AAAA") {
    const node = document.createElement("figure");
    node.className = "agent-vm-picture";
    node._picture = { fileId: id, name: "/private/secret.png" };
    node.innerHTML = '<button class="agent-vm-picture-open"><img alt="secret caption"></button>';
    const img = node.querySelector("img");
    img.dataset.label = id;
    img.src = src;
    Object.defineProperties(img, { naturalWidth: { value: 3200 }, naturalHeight: { value: 1600 } });
    root.append(node);
    return node;
  }
  return { window, document, App, calls, drawn, body, bind, figure,
    open: () => body._sharePill.click(), confirm: () => document.getElementById("shareConfirmBtn"),
    checks: () => [...document.querySelectorAll(".share-picture-option input")],
    published: () => calls.find(call => call.url === "/api/share")?.body };
}

describe("answer pictures in a public link", () => {
  it("uses only the selected static previews of this answer, with no request before confirmation on Connect", async () => {
    const { document, body, calls, drawn, open, checks, confirm, figure, published, window } = setup();
    body._made = { slot: document.createElement("div") };
    body.before(body._made.slot);
    body._pictures = document.createElement("div");
    body.after(body._pictures);
    figure(body._made.slot, "made");
    figure(body, "inline");
    figure(body._pictures, "last");
    figure(body._pictures, "inline");
    figure(body, "progress").classList.add("is-step");
    figure(body.parentNode, "other turn");
    const attachment = document.createElement("div");
    attachment.className = "message-attachments";
    body.append(attachment);
    figure(attachment, "upload");
    figure(body, "external", "https://example.com/hidden.png");
    open();
    expect(drawn).toEqual(["made", "inline", "last"].map(id => [id, 1600, 800, "#fff"]));
    expect(checks().map(box => box.checked)).toEqual([false, false, false]);
    expect(document.querySelector(".share-picture-warning").hidden).toBe(false);
    checks()[0].click();
    checks()[2].click();
    expect(calls).toEqual([]);
    confirm().click();
    await vi.waitFor(() => expect(published()).toEqual({ result_id: "result", pictures: ["made", "last"].map(id => JPEG + window.btoa(id)) }));
    expect(calls[0].url).toBe("/agent/connect/share-result");
    expect(JSON.stringify(calls)).not.toMatch(/secret|https:|data:image\/png/);
  });

  it("keeps the snapshot text-only without consent, also after reopening the dialog", async () => {
    const { App, body, open, checks, confirm, figure, published } = setup();
    figure(body, "one");
    open();
    checks()[0].click();
    App.sharedModal.close();
    open();
    expect(checks()[0].checked).toBe(false);
    confirm().click();
    await vi.waitFor(() => expect(published()).toEqual({ result_id: "result" }));
  });

  it("binds the picker to the precise history turn and the matching sidebar answer", async () => {
    const { App, body, bind, checks, confirm, document, figure, published, calls, window } = setup({ plan: false });
    const earlier = document.createElement("div");
    body.before(earlier);
    const id = "c".repeat(32);
    bind(earlier, id);
    figure(earlier, "history");
    figure(body, "latest");
    earlier._sharePill.click();
    await vi.waitFor(() => expect(confirm().disabled).toBe(false));
    checks()[0].click();
    confirm().click();
    await vi.waitFor(() => expect(published()?.pictures).toEqual([JPEG + window.btoa("history")]));
    expect(calls[0].url).toBe(`/agent/chats/${CHAT}/turns/${id}/share-result`);
    window.currentBookmarkShareResultContext = { chatId: CHAT, turnId: TURN };
    window.openShareDialog();
    await vi.waitFor(() => expect(confirm().disabled).toBe(false));
    expect(document.querySelector(".share-picture-option img").src).toBe(JPEG + window.btoa("latest"));
    expect(checks()).toHaveLength(1);
  });

  it("requires a preview when the answer has only a picture and picks up a late arrival", async () => {
    const { body, open, checks, confirm, figure, published, calls } = setup({ text: "![private](picture:p1)" });
    open();
    expect(confirm().disabled).toBe(true);
    figure(body, "late");
    await vi.waitFor(() => expect(checks()).toHaveLength(1));
    expect(confirm().disabled).toBe(true);
    checks()[0].click();
    confirm().click();
    await vi.waitFor(() => expect(published()?.pictures).toHaveLength(1));
    expect(calls[0].body.answer).toBe("Shared pictures");
  });

  it("never sends selected pictures across a close or account change", async () => {
    const { window, App, body, checks, confirm, open, calls, figure } = setup();
    figure(body, "one");
    for (const change of [() => App.sharedModal.close(), () => { window.auth.currentUser = { uid: "new", getIdToken: async () => "other" }; }]) {
      open();
      checks()[0].click();
      confirm().click();
      change();
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(calls).toEqual([]);
    }
  });

  it("offers rendered inline pixels without sending the source, and preserves the selection across renewal", async () => {
    const { window, document, body, open, checks, confirm, figure, calls } = setup({ text: "Shown ![private](data:image/png;base64,AAAA)" });
    const img = figure(body, "pixels").querySelector("img");
    body.replaceChildren(img);
    const fetch = window.fetch.getMockImplementation();
    let expired = true;
    window.fetch.mockImplementation(async (url, init) => {
      if (url === "/api/share" && expired) {
        expired = false;
        calls.push({ url, body: JSON.parse(init.body) });
        return { ok: false, status: 404, json: async () => ({ detail: "Expired." }) };
      }
      return fetch(url, init);
    });
    open();
    expect(checks()).toHaveLength(1);
    checks()[0].click();
    confirm().click();
    await vi.waitFor(() => expect(document.getElementById("shareUrlInput")).not.toBeNull());
    expect(calls.map(call => call.body.pictures)).toEqual([0, [JPEG + window.btoa("pixels")], 0, [JPEG + window.btoa("pixels")]]);
    expect(JSON.stringify(calls)).not.toContain("data:image/png");
  });

  it("allows a different selection after rejection and never silently falls back to text", async () => {
    const { window, document, body, open, checks, confirm, figure, calls, published } = setup();
    figure(body, "one");
    const fetch = window.fetch.getMockImplementation();
    let rejected = false;
    window.fetch.mockImplementation(async (url, init) => {
      if (url === "/api/share" && !rejected) {
        rejected = true;
        return { ok: false, status: 400, json: async () => ({ detail: { code: "invalid_pictures", error: "Try fewer pictures." } }) };
      }
      return fetch(url, init);
    });
    open();
    checks()[0].click();
    confirm().click();
    await vi.waitFor(() => expect(document.getElementById("shareDialogError").textContent).toBe("Try fewer pictures."));
    expect(calls).toHaveLength(1);
    expect(confirm().hidden).toBe(false);
    expect(checks()[0].checked).toBe(true);
    checks()[0].click();
    confirm().click();
    await vi.waitFor(() => expect(published()).toEqual({ result_id: "result" }));
  });

  it("limits the selection to 20, and shrinks pictures to fit the combined byte budget", async () => {
    // 24 KiB decoded exceeds one twentieth of the total. Oversized
    // source strings would measure jsdom's URL parser instead of resizing.
    const { window, body, checks, confirm, open, published, figure, document, drawn } = setup({ size: 32 * 1024 });
    for (let i = 1; i <= 21; i++) figure(body, String(i));
    open();
    for (const input of checks().slice(0, 20)) input.click();
    expect(checks()[20].disabled).toBe(true);
    checks()[0].click();
    expect(checks()[20].disabled).toBe(false);
    checks()[20].click();
    for (const img of document.querySelectorAll(".share-picture-option img")) {
      img.decode = async () => {};
      Object.defineProperties(img, { naturalWidth: { value: 1600 }, naturalHeight: { value: 800 } });
    }
    confirm().click();
    await vi.waitFor(() => expect(published()?.pictures).toHaveLength(20));
    expect(drawn.filter(([, width]) => width < 1600)).toHaveLength(20);
    const total = published().pictures.reduce((sum, url) => sum + window.atob(url.slice(JPEG.length)).length, 0);
    expect(total).toBeLessThanOrEqual(400 * 1024);
  });
});
