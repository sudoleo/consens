/**
 * Does a picture that a tool of ours returns (connect/looks.mjs) reach the model
 * as a picture, through the installed programs of both providers? Nobody is
 * signed in and no model is asked: a server in here plays both, asks for the
 * tool once and keeps what comes back.
 */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import { ChatGPTSession } from "../../connect/providers/chatgpt.mjs";
import { ClaudeSession } from "../../connect/providers/claude.mjs";
import { ToolServer } from "../../connect/tools.mjs";
import { check } from "./measure.mjs";

const TEXT = `Page: http://localhost:5173/\n\nOn the page:\n${Array.from({ length: 300 }, (_, i) => `button "Number ${i}" [e${i}]`).join("\n")}`;
const LIMIT = 60_000;
/** Eight by six pixels of a page, as a browser writes a JPEG. */
const PICTURE = "/9j/4AAQSkZJRgABAQAASABIAAD/4QBARXhpZgAATU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAAqACAAQAAAABAAAACKADAAQAAAABAAAABgAAAAD/7QA4UGhvdG9zaG9wIDMuMAA4QklNBAQAAAAAAAA4QklNBCUAAAAAABDUHYzZjwCyBOmACZjs+EJ+/+IB2ElDQ19QUk9GSUxFAAEBAAAByAAAAAAEMAAAbW50clJHQiBYWVogB+AAAQABAAAAAAAAYWNzcAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAPbWAAEAAAAA0y0AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAJZGVzYwAAAPAAAAAkclhZWgAAARQAAAAUZ1hZWgAAASgAAAAUYlhZWgAAATwAAAAUd3RwdAAAAVAAAAAUclRSQwAAAWQAAAAoZ1RSQwAAAWQAAAAoYlRSQwAAAWQAAAAoY3BydAAAAYwAAAA8bWx1YwAAAAAAAAABAAAADGVuVVMAAAAIAAAAHABzAFIARwBCWFlaIAAAAAAAAG+iAAA49QAAA5BYWVogAAAAAAAAYpkAALeFAAAY2lhZWiAAAAAAAAAkoAAAD4QAALbPWFlaIAAAAAAAAPbWAAEAAAAA0y1wYXJhAAAAAAAEAAAAAmZmAADypwAADVkAABPQAAAKWwAAAAAAAAAAbWx1YwAAAAAAAAABAAAADGVuVVMAAAAgAAAAHABHAG8AbwBnAGwAZQAgAEkAbgBjAC4AIAAyADAAMQA2/8AAEQgABgAIAwEiAAIRAQMRAf/EAB8AAAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/EAB8BAAMBAQEBAQEBAQEAAAAAAAABAgMEBQYHCAkKC//EALURAAIBAgQEAwQHBQQEAAECdwABAgMRBAUhMQYSQVEHYXETIjKBCBRCkaGxwQkjM1LwFWJy0QoWJDThJfEXGBkaJicoKSo1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoKDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uLj5OXm5+jp6vLz9PX29/j5+v/bAEMADw8PDw8PGg8PGiQaGhokMSQkJCQxPjExMTExPks+Pj4+Pj5LS0tLS0tLS1paWlpaWmlpaWlpdnZ2dnZ2dnZ2dv/bAEMBEhMTHhweNBwcNHtURVR7e3t7e3t7e3t7e3t7e3t7e3t7e3t7e3t7e3t7e3t7e3t7e3t7e3t7e3t7e3t7e3t7e//dAAQAAf/aAAwDAQACEQMRAD8A9DooooA//9k=";

function model(asked) {
  return http.createServer(async (request, response) => {
    const parts = [];
    for await (const part of request) parts.push(part);
    const claude = request.url.startsWith("/v1/messages") && !request.url.includes("count_tokens");
    if (!claude && !request.url.includes("/responses")) {
      response.writeHead(200, { "content-type": "application/json" }).end('{"models":[],"data":[]}');
      return;
    }
    const body = JSON.parse(Buffer.concat(parts).toString("utf8"));
    asked.push(body);
    response.writeHead(200, { "content-type": "text/event-stream" });
    const say = (type, more) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...more })}\n\n`);
    const text = JSON.stringify(body);
    if (claude) {
      const calls = body.tools?.some(({ name }) => name === "mcp__consens__look_at_page") && !text.includes('"tool_result"');
      say("message_start", { message: { id: `m${asked.length}`, type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } });
      say("content_block_start", { index: 0, content_block: calls ? { type: "tool_use", id: "toolu_1", name: "mcp__consens__look_at_page", input: {} } : { type: "text", text: "" } });
      say("content_block_delta", { index: 0, delta: calls ? { type: "input_json_delta", partial_json: "{}" } : { type: "text_delta", text: "seen" } });
      say("content_block_stop", { index: 0 });
      say("message_delta", { delta: { stop_reason: calls ? "tool_use" : "end_turn" }, usage: { output_tokens: 1 } });
      say("message_stop", {});
    } else {
      const calls = !text.includes("function_call_output");
      const space = body.tools?.find(({ type, tools }) => type === "namespace" && tools?.some(({ name }) => name === "look_at_page"));
      say("response.created", { response: { id: "r1" } });
      say("response.output_item.done", { output_index: 0, item: calls
        ? { type: "function_call", id: "f1", call_id: "call_1", name: space ? "look_at_page" : "mcp__consens__look_at_page", ...(space ? { namespace: space.name } : {}), arguments: "{}" }
        : { type: "message", role: "assistant", id: "m1", content: [{ type: "output_text", text: "seen" }] } });
      say("response.completed", { response: { id: "r1", usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } });
    }
    response.end();
  });
}

/** `claude` and `codex` are the programs; one that is missing is left out. */
export async function pictures({ claude, codex }) {
  const asked = [];
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "consens-pictures-")));
  const folder = (name) => { fs.mkdirSync(path.join(root, name), { recursive: true }); return path.join(root, name); };
  const server = model(asked);
  await new Promise((resolve) => { server.listen(0, "127.0.0.1", resolve); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const tools = new ToolServer();
  try {
    for (const [name, command] of [["Codex", codex], ["Claude Code", claude]].filter(([, one]) => one)) {
      let called = 0;
      const door = await tools.open({
        tools: () => [{ name: "look_at_page", description: "Shows the page.", inputSchema: { type: "object", additionalProperties: false, required: [], properties: {} }, annotations: { title: "Look", readOnlyHint: true } }],
        call: async () => { called += 1; return { parts: [TEXT, { type: "image", data: PICTURE, mimeType: "image/jpeg" }] }; },
      });
      const options = { command, workspace: folder(`${name}-work`), tmp: folder(`${name}-tmp`), home: folder(`${name}-home`), commands: "", access: "own", instructions: "x", tools: { url: door.url, token: door.token } };
      let session;
      if (name === "Codex") {
        const token = path.join(root, "token.mjs");
        fs.writeFileSync(token, "console.log('not-a-token');\n");
        session = new ChatGPTSession({ ...options, codexHome: folder("codex"), model: "gpt-test", tokenCommand: [process.execPath, token], baseUrl: `${base}/v1` });
      } else {
        const user = folder("user");
        session = new ClaudeSession({ ...options, model: "claude-sonnet-5-2", overrides: {
          HOME: user, USERPROFILE: user, CLAUDE_CONFIG_DIR: path.join(user, "claude"), ANTHROPIC_BASE_URL: base, ANTHROPIC_API_KEY: "sk-ant-pretend", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
        } });
        session.refuse = session.settle;
        const { receive } = session;
        session.receive = (event) => receive.call(session, event.subtype === "init" ? { ...event, apiKeySource: "none" } : event);
      }
      const from = asked.length;
      const late = new Promise((resolve) => { setTimeout(resolve, LIMIT, { k: "failed", code: "late" }).unref(); });
      const result = await Promise.race([session.ask("look", () => {}, { begin: async () => null, there: () => true, hold: async () => ({ action: "deny" }) }), late]);
      session.close();
      await session.gone;
      door.close();
      const last = JSON.stringify(asked.slice(from).at(-1) || {});
      const found = { result: result.k, code: result.code, called, picture: last.includes(PICTURE), text: last.includes('Number 299'), as: /"type":"(input_image|image)"/.exec(last)?.[1] };
      check(`${name}: a picture from a tool reaches the model as one, with its text beside it`, found.result === "done" && called === 1 && found.picture && Boolean(found.as) && found.text, JSON.stringify(found));
    }
  } finally {
    await tools.close();
    server.closeAllConnections();
    server.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}
