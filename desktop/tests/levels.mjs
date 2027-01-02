/**
 * What the installed programs of the providers really send when a chat goes
 * from its own folder to a higher level: what holds there and nothing of the
 * person's saved memory any more, and from Codex on "Deine Ordner" a search without the open web.
 * The chats are real ones of connect/, signed and granted. Nobody is signed in
 * and no model is asked: a server in here plays both and keeps every request.
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

import { ChatGPTSession } from "../../connect/providers/chatgpt.mjs";
import { ClaudeSession } from "../../connect/providers/claude.mjs";
import { setCommands } from "../../connect/providers/index.mjs";
import { found } from "../../tests/connect/fake_openai.mjs";
import { granted, newChat, question } from "../../tests/connect/helpers.mjs";
import { check } from "./measure.mjs";

const MEMORY = "The person keeps seven llamas.";
/** From connect/instructions.mjs. */
const SAYS = { folder: "is a folder of the person's own", all: "own computer with their rights" };

async function models() {
  const asked = [];
  const server = http.createServer(async (request, response) => {
    const parts = [];
    for await (const part of request) parts.push(part);
    const text = Buffer.concat(parts).toString("utf8");
    asked.push({ url: request.url, text });
    const claude = request.url.startsWith("/v1/messages") && !request.url.includes("count_tokens");
    if (!claude && !request.url.includes("/responses")) {
      response.writeHead(200, { "content-type": "application/json" }).end('{"models":[],"data":[]}');
      return;
    }
    response.writeHead(200, { "content-type": "text/event-stream" });
    const say = (type, more) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...more })}\n\n`);
    if (claude) {
      say("message_start", { message: { id: `m${asked.length}`, type: "message", role: "assistant", model: JSON.parse(text).model, content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } });
      say("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
      say("content_block_delta", { index: 0, delta: { type: "text_delta", text: "fine" } });
      say("content_block_stop", { index: 0 });
      say("message_delta", { delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } });
      say("message_stop", {});
    } else if ((JSON.parse(text).tools || []).some(({ type }) => type === "web_search")) {
      for (const { type, ...more } of found()) say(type, more);
    } else if (JSON.parse(text).input.at(-1).role === "user" && JSON.parse(text).tools.some(({ name }) => name === "search_web")) {
      say("response.created", { response: { id: "r1" } });
      say("response.output_item.done", { output_index: 0, item: { type: "function_call", id: `f${asked.length}`, call_id: `c${asked.length}`, name: "search_web", arguments: '{"question":"Will it snow?"}' } });
      say("response.completed", { response: { id: "r1", usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } });
    } else {
      say("response.created", { response: { id: "r1" } });
      say("response.output_item.done", { output_index: 0, item: { type: "message", role: "assistant", id: `m${asked.length}`, content: [{ type: "output_text", text: "fine" }] } });
      say("response.completed", { response: { id: "r1", usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } });
    }
    response.end();
  });
  await new Promise((resolve) => { server.listen(0, "127.0.0.1", resolve); });
  return { asked, server, base: `http://127.0.0.1:${server.address().port}` };
}

/** `claude` and `codex` are the programs; one that is missing is left out. */
export async function levels({ claude, codex }) {
  const after = [];
  const { asked, server, base } = await models();
  try {
    const { app, server: line, browser, folder, drivers, paths, home } = await granted({ after: (work) => after.unshift(work) });
    app.runs.known = { at: Date.now(), value: { memory: MEMORY, language: "de" } };
    const token = path.join(home, "token.mjs");
    fs.writeFileSync(token, "console.log('not-a-token');\n");
    const opened = [];
    drivers.chatgpt.open = async ({ home: own, ...options }) => {
      opened.push(options);
      return new ChatGPTSession({ ...options, command: codex, codexHome: path.join(own, "codex"), tokenCommand: [process.execPath, token], token: async () => "not-a-token", baseUrl: `${base}/v1` });
    };
    drivers.claude.open = async (options) => {
      opened.push(options);
      const user = path.join(home, "user");
      fs.mkdirSync(user, { recursive: true });
      const session = new ClaudeSession({ ...options, command: claude, model: "claude-sonnet-5-2", overrides: {
        HOME: user, USERPROFILE: user, CLAUDE_CONFIG_DIR: path.join(user, "claude"), ANTHROPIC_BASE_URL: base, ANTHROPIC_API_KEY: "sk-ant-pretend", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      } });
      // No plan pays here, and nothing costs anything.
      session.refuse = session.settle;
      const { receive } = session;
      session.receive = (event) => receive.call(session, event.subtype === "init" ? { ...event, apiKeySource: "none" } : event);
      return session;
    };
    /** Sends one message and returns what the provider's program asked its model meanwhile. */
    const send = async (chat, provider, text, project) => {
      const from = asked.length;
      const answer = await browser.send(line, "POST /agent", question(chat, text, { model_id: provider === "claude" ? "plan:claude:opus" : "plan:chatgpt:gpt-test", project }));
      const last = answer.frames.at(-1);
      if (last?.type !== "final" || last.data.turn.status !== "completed") check(`${provider} answers`, false, JSON.stringify(last || answer.text).slice(0, 500));
      return asked.slice(from).filter(({ url }) => /\/(messages|responses)/.test(url)).map(({ text: body }) => body);
    };
    const searches = (bodies) => [...new Set(bodies.flatMap((body) => JSON.parse(body).tools || []).filter(({ type }) => type === "web_search").map(({ external_web_access: live }) => live))].join();

    for (const provider of [...(codex ? ["chatgpt"] : []), ...(claude ? ["claude"] : [])]) {
      const name = provider === "claude" ? "Claude Code" : "Codex";
      // Without commands the rules are the same on each level, so nothing but the memory makes Codex begin anew.
      for (const commands of [undefined, false]) {
        setCommands(paths, provider, commands);
        for (const [id, access] of [["", "all"], [folder, "folder"], [folder, "all"]]) {
          const chat = await newChat(line);
          const first = await send(chat, provider, "the first question", { id, access: "own" });
          const begun = app.store.get(chat).sessions[provider]?.id;
          // Only with Full Auto, confirmed on the computer, is the whole computer more than the folder.
          const higher = await send(chat, provider, "the second question", { id, access, ...(access === "all" && { follow_auto: true, consent: 2 }) });
          const { session } = opened.at(-1);
          const lower = await send(chat, provider, "the third question", { id, access: "own" });
          const good = first.some((body) => body.includes(MEMORY)) && higher.length && lower.length && ![...higher, ...lower].some((body) => body.includes(MEMORY))
            && higher.some((body) => body.includes("the first question") && body.includes(SAYS[access])) && session === (provider === "claude" && !id ? begun : "");
          check(`${name}: from the chat's own folder to "${access}"${id ? " in a folder" : ""}${commands === false ? ", without commands" : ""}: the chat goes on, the memory does not`, good, good ? "" : JSON.stringify({ begun, session, first: first.length, higher: higher.map((body) => body.includes(MEMORY)), lower: lower.map((body) => body.includes(MEMORY)) }));
          if (provider === "chatgpt") check(`${name}: the search on "own" reads the web, on "${access}" ${access === "folder" ? "only OpenAI's copy of it" : "as well"}`, searches(first) === "true" && searches(higher) === String(access !== "folder"), `${searches(first)} ${searches(higher)}`);
        }
      }
    }
  } finally {
    for (const work of after) await work();
    server.closeAllConnections();
    server.close();
  }
}
