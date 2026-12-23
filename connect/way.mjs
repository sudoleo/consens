/**
 * The way out of the browser the AI looks with (browser.mjs). It has no other:
 * what does not pass here is not reached, also by what a page does behind the
 * back of whoever watches its requests. There are two places a page can go. The
 * projects this chat has started and that run right now, asked for anew with
 * every connection, and public addresses, as far as the chat may reach them
 * (page.mjs `outside`), checked as in guard.mjs. The person's own network is neither.
 */
import http from "node:http";

import { Guard } from "./guard.mjs";

/** All names of this computer that a page can use for itself. */
const HERE = ["localhost", "127.0.0.1", "::1"];
/** What belongs to the connection to us and not to the request. */
const HOP = ["proxy-authorization", "proxy-connection", "connection", "keep-alive", "te", "trailer", "upgrade"];

/** The port on this computer `url` leads to, or 0. */
export function portHere(url) {
  try {
    const { protocol, hostname, port } = new URL(url);
    return ["http:", "ws:"].includes(protocol) && HERE.includes(hostname.replace(/^\[|\]$/g, "")) ? Number(port) || 80 : 0;
  } catch {
    return 0;
  }
}

export class Way extends Guard {
  /** `inside(port)` resolves to the address a running project listens at right now, or "". `outside(host)` says whether a public name may be reached. */
  constructor({ inside, outside, ...more }) {
    super(more);
    Object.assign(this, { inside, outside, asks: 'proxy-authenticate: Basic realm="consens"\r\n' });
    this.lines = new Set();
  }

  /** The proxy for the browser. It is told the secret when it is asked for it, not here. */
  async open() {
    await this.address();
    const server = await this.opened;
    server.on("connection", (socket) => {
      this.lines.add(socket);
      socket.once("close", () => this.lines.delete(socket));
    });
    return `127.0.0.1:${server.address().port}`;
  }

  async reach(host, port) {
    if (HERE.includes(host)) {
      const address = await this.inside(port);
      return address ? [{ address }] : [];
    }
    return this.outside(host) ? super.reach(host) : [];
  }

  /** A project's pages come without encryption, so not through a tunnel. From elsewhere nothing does. */
  async plain(request, response) {
    const refuse = (status, more = {}) => response.writeHead(status, { connection: "close", ...more }).end();
    if (!this.ours(request)) return refuse(407, { "proxy-authenticate": 'Basic realm="consens"' });
    const port = portHere(request.url);
    const address = port && await this.inside(port).catch(() => "");
    if (!address) return refuse(403);
    const { host, pathname, search } = new URL(request.url);
    const headers = Object.fromEntries(Object.entries(request.headers).filter(([name]) => !HOP.includes(name)));
    const line = http.request({ method: request.method, host: address, port, path: pathname + search, headers: { ...headers, host }, agent: false });
    line.once("response", (answer) => {
      const { "keep-alive": _keep, connection: _connection, "transfer-encoding": _coding, ...kept } = answer.headers;
      response.writeHead(answer.statusCode, answer.statusMessage, kept);
      answer.pipe(response);
      answer.on("error", () => response.destroy());
    });
    line.on("error", () => {
      if (response.headersSent) response.destroy();
      else refuse(502);
    });
    response.once("close", () => line.destroy());
    return request.pipe(line);
  }

  async close() {
    const server = await this.opened?.catch(() => null);
    for (const socket of this.lines) socket.destroy();
    server?.close();
  }
}
