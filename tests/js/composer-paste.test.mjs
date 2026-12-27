import { describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

function review() {
  const receive = vi.fn(() => true);
  const { window, document } = loadScripts(["static/js/modal-dialog.js", "static/js/composer-paste.js"], {
    body: '<textarea id="questionInput"></textarea>',
    before(window) {
      window.localStorage.setItem("consensio.warnOnPaste", "1");
      window.App = {
        composerDrafts: { secretAsked: () => false },
        attachments: { pasteLongText: receive },
      };
    },
  });
  const input = document.getElementById("questionInput");
  return {
    receive, input,
    paste(text) {
      const event = new window.Event("paste", { bubbles: true, cancelable: true });
      event.clipboardData = { getData: kind => kind === "text/plain" ? text : "" };
      input.dispatchEvent(event);
      return event.defaultPrevented;
    },
    remove() {
      document.querySelector('dialog[open] [value="remove"]').click();
    },
  };
}

describe("whole lines with possible keys in pasted text", () => {
  const synthetic = "artificial".repeat(3);
  const key = "sk-" + synthetic;
  const lines = [
    "  NAME: " + key,
    '    "apiKey": "' + synthetic + '",',
    '{"apiKey":"' + key + '"}',
    "- " + key,
    "  - API_KEY: " + synthetic,
    '  "' + key + '",',
    "# " + key,
    "// " + key,
    "/* " + key + " */",
    "  const key = '" + key + "';",
    "Bearer " + key,
    "Authorization: Bearer " + key,
    "authorization: bearer " + key,
    '  "SecretAccessKey": "' + synthetic + '",',
    "secretAccessKey: '" + synthetic + "'",
    'export const KEY = "' + key + '";',
    "AWS_SECRET_ACCESS_KEY=" + synthetic + "/+==",
    'SECRET_KEY="' + synthetic + '" # example',
  ];

  it("holds each format on its own before any insertion or conversion to an attachment", () => {
    const app = review();
    for (const line of lines) {
      expect(app.paste(line), line).toBe(true);
      app.remove();
    }
    expect(app.input.value).toBe("");
    expect(app.receive).not.toHaveBeenCalled();
  });

  it("removes all recognized lines together, preserving prose, short examples and exact separators", () => {
    const app = review();
    const rest = [
      "  Bitte " + key + " hier erklären.  \r\n",
      "# Beispiel mit " + key + "\r",
      "  - " + key + " in a sentence\n",
      "const key = 'sk-short';\r\n",
      "SECRET_KEY=example\n",
      '{"apiKey":"sample"}\n',
      "Bearer sk-" + "x".repeat(19) + "\n",
      "NAME: " + synthetic + "\n",
      "📝\t\r\n\n",
    ].join("");
    expect(app.paste(rest)).toBe(false);
    const mixed = key + "\r\n" + rest + lines.join("\r") + "\n\tEnd  ";
    expect(app.paste(mixed)).toBe(true);
    expect(app.receive).not.toHaveBeenCalled();
    app.remove();
    expect(app.receive.mock.calls).toEqual([[rest + "\tEnd  "]]);
  });

  it("keeps long nonmatching fields, values and whitespace even around a late match", () => {
    const app = review();
    const rest = "A_".repeat(100000) + "=short\n" + key + " ".repeat(200000) + "!\n"
      + "API_KEY=" + "a".repeat(200000) + "!\n";
    expect(app.paste(rest + lines[0])).toBe(true);
    app.remove();
    expect(app.receive.mock.calls).toEqual([[rest]]);
  });
});
