import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { loadScripts, ROOT } from "./helpers/appWindow.mjs";

const source = readFileSync(path.join(ROOT, "static/firebase.js"), "utf8");
const body = readFileSync(path.join(ROOT, "templates/index.html"), "utf8")
  .match(/<dialog id="loginModal"[\s\S]*?<\/dialog>/)[0];
const settle = () => new Promise(setImmediate);
const sent = { ok: true, json: async () => ({ status: "check_inbox" }) };

function dialog() {
  const { window, document } = loadScripts([], { body });
  const el = id => document.getElementById(id);
  const requests = [];
  const request = vi.fn(() => new Promise((resolve, reject) => requests.push({ resolve, reject })));
  const remember = vi.fn();
  let tick;
  window.setInterval = fn => { tick = fn; return 1; };
  window.clearInterval = () => { tick = null; };
  // Exercise the real form listeners without importing Firebase's CDN modules.
  window.Function("fetch", "sendPasswordResetEmail", "signInWithEmailAndPassword", "rememberEmail", `
    const GOOGLE_SIGN_IN_UNAVAILABLE = false, HOME_SCREEN_APP = false, auth = {};
    const trackAppEvent = () => {}, passwordSetupSettings = () => ({}), console = { error() {} };
    ${source.slice(source.indexOf("const EMAIL_PATTERN ="), source.indexOf("function mapGoogleSignInError"))}
    ${source.slice(source.indexOf('const formEl = document.getElementById("loginForm")'), source.indexOf("// --- Continue with Google"))}
    setMode("login");
  `)(request, request, request, remember);
  function address(value) {
    el("loginEmail").value = value;
    el("loginEmail").dispatchEvent(new window.Event("input", { bubbles: true }));
  }
  address("one@example.invalid");
  const submit = () => el("loginForm").dispatchEvent(new window.Event("submit", { cancelable: true }));
  async function resend() {
    el("authTabRegister").click();
    submit();
    requests[0].resolve(sent);
    await settle();
    for (let i = 0; i < 30; i++) tick();
    el("registrationResendButton").click();
  }
  return { request, window, el, submit, address, resend, requests, remember };
}

it("does not replace the new inbox or its countdown with a late resend", async () => {
  const { el, resend, address, submit, requests } = dialog();
  await resend();
  el("registrationChangeButton").click();
  address("two@example.invalid");
  submit();
  requests[2].resolve(sent);
  await settle();
  const countdown = el("registrationResendButton").textContent;
  requests[1].resolve(sent);
  await settle();
  expect(el("registrationStatus").textContent).toBe("");
  expect(el("registrationResendButton").textContent).toBe(countdown);
});

it.each(["offline", "throttled", "sent"])("resend after %s", async outcome => {
  const { el, resend, requests } = dialog();
  await resend();
  if (outcome === "offline") requests[1].reject(new TypeError("offline"));
  else requests[1].resolve(outcome === "sent" ? sent : { ...sent, ok: false, status: 429 });
  await settle();
  expect(el("registrationResendButton").disabled).toBe(outcome !== "offline");
  if (outcome === "offline") {
    el("registrationResendButton").click();
    expect(requests).toHaveLength(3);
  }
});

it.each(["authTabRegister", "emailLinkButton"])("ignores an abandoned %s request after switching back", async button => {
  const { el, submit, requests, remember } = dialog();
  el(button).click();
  submit();
  el("authTabLogin").click();
  el(button).click();
  submit();
  requests[0].resolve(sent);
  await settle();
  expect(el("loginForm").hidden).toBe(false);
  expect(remember).not.toHaveBeenCalled();
  expect(el(button === "authTabRegister" ? "confirmRegisterButton" : "sendLinkButton").disabled).toBe(true);
  requests[1].resolve(sent);
  await settle();
  expect(remember).toHaveBeenCalledOnce();
});

it("allows a corrected address immediately and ignores the earlier error", async () => {
  const { el, submit, address, requests } = dialog();
  el("emailLinkButton").click();
  submit();
  address("two@example.invalid");
  submit();
  requests[0].resolve({ ...sent, ok: false, status: 422 });
  await settle();
  expect(el("loginError").textContent).toBe("");
  expect(requests).toHaveLength(2);
  requests[1].resolve(sent);
  await settle();
  expect(el("registrationSuccessEmail").textContent).toBe("two@example.invalid");
});

it("keeps a password reset tied to the address that requested it", async () => {
  const { el, address, requests, remember } = dialog();
  const forgot = el("forgotPasswordButton");
  forgot.click();
  address("two@example.invalid");
  forgot.click();
  requests[0].resolve();
  await settle();
  expect(remember).not.toHaveBeenCalled();
  expect(el("loginNotice").textContent).toBe("");
  expect(forgot.disabled).toBe(true);
  requests[1].resolve();
  await settle();
  expect(remember).toHaveBeenCalledWith("two@example.invalid");
  expect(forgot.disabled).toBe(false);
});

it("does not repeat an abandoned reset without the return URL", async () => {
  const { el, requests } = dialog();
  el("forgotPasswordButton").click();
  el("authTabRegister").click();
  requests[0].reject({ code: "auth/unauthorized-domain" });
  await settle();
  expect(requests).toHaveLength(1);
  expect(el("loginNotice").textContent).toBe("");
});

it("does not report a password error on the registration tab", async () => {
  const { el, submit, requests } = dialog();
  el("loginPassword").value = "test";
  submit();
  el("authTabRegister").click();
  requests[0].reject({ code: "auth/wrong-password" });
  await settle();
  expect(el("loginError").textContent).toBe("");
  expect(el("loginPassword").hasAttribute("aria-invalid")).toBe(false);
});

it("retries a current reset without the return URL and keeps the response neutral", async () => {
  const { el, requests, address } = dialog();
  el("loginNotice").textContent = "Log in to open this chat.";
  address("two@example.invalid");
  expect(el("loginNotice").textContent).toBe("Log in to open this chat.");
  el("forgotPasswordButton").click();
  requests[0].reject({ code: "auth/unauthorized-domain" });
  await settle();
  requests[1].reject({ code: "auth/user-not-found" });
  await settle();
  expect(el("loginNotice").textContent).toContain("If an account exists for two@example.invalid");
  address("three@example.invalid");
  expect(el("loginNotice").textContent).toBe("");
});

it("still reports a wrong password for the current form", async () => {
  const { el, submit, requests } = dialog();
  el("loginPassword").value = "test";
  submit();
  requests[0].reject({ code: "auth/wrong-password" });
  await settle();
  expect(el("loginError").textContent).toContain("Email or password is not correct");
  expect(el("loginButton").disabled).toBe(false);
});

it.each(["authTabRegister", "emailLinkButton"])("keeps the setup in the %s request and offers another way in", async button => {
  const { window, el, submit, requests, request } = dialog();
  window.App.connectTarget = () => true;
  el(button).click();
  submit();
  requests[0].resolve(sent);
  await settle();
  expect(JSON.parse(request.mock.calls[0][1].body)).toEqual({ email: "one@example.invalid", connect: "setup" });
  expect(el("registrationLoginButton").hidden).toBe(false);
  el("registrationLoginButton").click();
  expect(el("loginForm").dataset.mode).toBe("login");
  expect(el("loginEmail").value).toBe("one@example.invalid");
});
