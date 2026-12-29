import { expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

function banner() {
  const { window, document } = loadScripts(["static/js/email-verify.js"], {
    body: '<section id="verifyBanner" hidden><span id="verifyBannerStatus" hidden></span>'
      + '<button id="verifyBannerResend"></button><button id="verifyBannerRecheck"></button></section>',
  });
  const { showEmailVerificationGate: show, hideEmailVerificationGate: hide } = window.App.emailVerification;
  return { window, show, hide, resend: document.getElementById("verifyBannerResend"),
    check: document.getElementById("verifyBannerRecheck"), status: document.getElementById("verifyBannerStatus") };
}

it("lets the next address request its own link and ignores the earlier result", async () => {
  const { show, hide, resend, status } = banner();
  let deliver;
  show({ email: "one@example.invalid", onResend: () => new Promise(resolve => { deliver = resolve; }) });
  resend.click();
  hide();
  show({ email: "two@example.invalid" });
  deliver();
  await new Promise(setImmediate);
  expect(status.hidden).toBe(true);
  expect(resend.disabled).toBe(false);
});

it("checks the next address on return even if the previous one was just checked", async () => {
  const { show, window, check, status } = banner();
  const onRecheck = vi.fn(async () => false);
  show({ email: "one@example.invalid", onRecheck: async () => true });
  check.click();
  show({ email: "two@example.invalid", onRecheck });
  window.dispatchEvent(new window.Event("focus"));
  await new Promise(setImmediate);
  expect(onRecheck).toHaveBeenCalledOnce();
  expect(status.hidden).toBe(true);
});

it("allows retry after a network error, but keeps the countdown for throttling and success", async () => {
  const { show, resend } = banner();
  const onResend = vi.fn().mockRejectedValueOnce({ code: "auth/network-request-failed" })
    .mockRejectedValueOnce({ code: "auth/too-many-requests" });
  show({ email: "one@example.invalid", onResend });
  resend.click();
  expect(resend.disabled).toBe(true);
  await new Promise(setImmediate);
  expect(resend.disabled).toBe(false);
  resend.click();
  await new Promise(setImmediate);
  expect(resend.disabled).toBe(true);
  show({ email: "two@example.invalid", onResend: async () => {} });
  resend.click();
  await new Promise(setImmediate);
  expect(resend.disabled).toBe(true);
});
