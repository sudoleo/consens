/**
 * The tools this program adds to Claude Code and Codex (helpers.mjs), as an MCP
 * server on this computer (streamable HTTP). Every open session of a provider
 * program gets a door of its own: a random token that belongs to its chat and
 * ends with the session. There is nothing here besides those tools.
 */
import http from "node:http";
import { createHash, randomBytes } from "node:crypto";

import { VERSION } from "./version.mjs";

const PATH = "/mcp";
const BODY_LIMIT = 1024 * 1024;
/** Clients and their HTTP libraries give up on a call that stays silent, most of them after a minute or five. */
const SIGN_OF_LIFE = 15_000;
const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

const keyOf = (token) => createHash("sha256").update(token).digest("base64");
const failure = (id, code, message) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

export class ToolServer {
  constructor({ signOfLife = SIGN_OF_LIFE, log = () => {} } = {}) {
    Object.assign(this, { signOfLife, log });
    /** Hash of a token to its door, so that how long a comparison takes says nothing about a token. */
    this.doors = new Map();
  }

  listen() {
    this.opened ||= new Promise((resolve, reject) => {
      const server = http.createServer((request, response) => this.receive(request, response).catch((error) => {
        this.log("tool_failed", { error: error.code || error.name });
        if (response.headersSent) response.destroy();
        else response.writeHead(500).end();
      }));
      // A client that keeps its connection for the next call must not find it closed at that very moment.
      server.keepAliveTimeout = 0;
      server.on("clientError", (_error, socket) => socket.destroy());
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolve(server));
      server.unref();
    }).catch((error) => {
      this.opened = null;
      throw error;
    });
    return this.opened;
  }

  /**
   * `tools()` describes the tools as they are now, `call(name, input, signal)`
   * resolves to `{ parts, failed }`. `signal` says that whoever asked is no
   * longer there. `forget` ends what belongs to one answer: a session goes on
   * with the next one, and an old result must never be the answer to it.
   */
  async open({ tools, call }) {
    const { port } = (await this.listen()).address();
    const token = randomBytes(32).toString("base64url");
    const key = keyOf(token);
    const door = { tools, call, calls: new Map() };
    this.doors.set(key, door);
    return {
      url: `http://127.0.0.1:${port}${PATH}`, token, close: () => this.shut(key),
      forget: () => {
        for (const { leave } of door.calls.values()) leave();
        door.calls.clear();
      },
    };
  }

  shut(key) {
    const door = this.doors.get(key);
    this.doors.delete(key);
    for (const { leave } of door?.calls.values() || []) leave();
  }

  async close() {
    for (const key of [...this.doors.keys()]) this.shut(key);
    const server = await this.opened?.catch(() => null);
    this.opened = null;
    server?.close();
    server?.closeAllConnections();
  }

  async receive(request, response) {
    const refuse = (status) => { response.writeHead(status, { connection: "close" }).end(); };
    // A web page can make a browser on this computer send requests here, also under a name of its own that leads to 127.0.0.1.
    if (request.headers.host !== `127.0.0.1:${request.socket.localPort}` || request.headers.origin !== undefined) return refuse(403);
    const door = this.doors.get(keyOf(/^Bearer (.+)$/.exec(request.headers.authorization || "")?.[1] || ""));
    if (!door) return refuse(401);
    if (request.url !== PATH) return refuse(404);
    if (request.method !== "POST") return refuse(405);
    if (!/^application\/json\b/i.test(request.headers["content-type"] || "")) return refuse(415);
    const parts = [];
    let size = 0;
    for await (const part of request) {
      size += part.length;
      if (size > BODY_LIMIT) return refuse(413);
      parts.push(part);
    }
    const send = (value) => response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(value));
    let message;
    try {
      message = JSON.parse(Buffer.concat(parts).toString("utf8"));
    } catch {
      return send(failure(null, -32700, "Not JSON"));
    }
    if (!message || typeof message !== "object" || typeof message.method !== "string") return send(failure(null, -32600, "Not a request"));
    const { id, method, params } = message;
    // Codex connects more than once, and every connection counts its requests from the beginning.
    const session = String(request.headers["mcp-session-id"] || "");
    if (id === undefined) {
      if (method === "notifications/cancelled") door.calls.get(`${session} ${params?.requestId}`)?.leave();
      return response.writeHead(202).end();
    }
    if (method === "tools/call") return this.answer(door, `${session} ${id}`, message, response);
    if (method === "initialize") response.setHeader("mcp-session-id", randomBytes(16).toString("hex"));
    const result = this.say(door, method, params);
    return send(result ? { jsonrpc: "2.0", id, result } : failure(id, -32601, "Method not found"));
  }

  say(door, method, params) {
    if (method === "initialize") {
      const asked = params?.protocolVersion;
      return { protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0], capabilities: { tools: {} }, serverInfo: { name: "consens", version: VERSION } };
    }
    if (method === "ping") return {};
    if (method === "tools/list") return { tools: door.tools() };
    return null;
  }

  /** Answers at once with an open stream and gives signs of life on it until the result is there. */
  async answer(door, key, { id, params }, response) {
    const refuse = (words) => response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(failure(id, -32602, words)));
    if (!door.tools().some(({ name }) => name === params?.name)) return refuse("Unknown tool");
    const wanted = JSON.stringify([params.name, params.arguments]);
    if (door.calls.has(key) && door.calls.get(key).wanted !== wanted) return refuse("This id belongs to another call");
    response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
    const send = (value) => response.write(`event: message\ndata: ${JSON.stringify(value)}\n\n`);
    const progressToken = params._meta?.progressToken;
    let progress = 0;
    const sign = () => {
      progress += 1;
      if (progressToken === undefined) response.write(": still at work\n\n");
      else send({ jsonrpc: "2.0", method: "notifications/progress", params: { progressToken, progress } });
    };
    sign();
    const living = setInterval(sign, this.signOfLife);
    // The same request once more, after a broken connection, must not start the work a second time.
    if (!door.calls.has(key)) door.calls.set(key, this.begin(door, params, wanted));
    const asked = door.calls.get(key);
    asked.readers += 1;
    response.once("close", () => {
      clearInterval(living);
      asked.readers -= 1;
      if (!asked.readers) asked.leave();
    });
    const { parts, failed, sent } = await asked.result;
    // The local socket accepted the whole response. This cannot confirm the model read it.
    if (sent) response.once("finish", sent);
    send({ jsonrpc: "2.0", id, result: { content: parts.map((part) => (typeof part === "string" ? { type: "text", text: part } : part)), isError: failed === true } });
    return response.end();
  }

  begin(door, params, wanted) {
    const leaving = new AbortController();
    const asked = { wanted, readers: 0, over: false, leave: () => { if (!asked.over) leaving.abort(); } };
    asked.result = Promise.resolve().then(() => door.call(params.name, params.arguments, leaving.signal)).catch((error) => {
      this.log("tool_failed", { error: error.code || error.name });
      return { parts: ["This did not work: an error in the program on this computer."], failed: true };
    }).finally(() => { asked.over = true; });
    return asked;
  }
}
