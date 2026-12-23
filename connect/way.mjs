/**
 * The way out of the browser the AI looks with (browser.mjs). It has no other:
 * what does not pass here is not reached, also by what a page does behind the
 * back of whoever watches its requests. There are two places a page can go. The
 * projects this chat has started and that run right now, asked for anew with
 * every connection, and public addresses, as far as the chat may reach them
 * (page.mjs `lets`), checked as in guard.mjs. The person's own network is neither.
 *
 * Projects and public pages have a way each (`web`). On that of the public ones
 * there are no projects, and on the other a project only hears of its own kind:
 * a public page in a frame of it does not reach it either.
 */
import http from "node:http";
import net from "node:net";

import { Guard } from "./guard.mjs";

/** All names of this computer that a page can use for itself. */
export const HERE = ["localhost", "127.0.0.1", "::1"];
/** A request for a project begins with this much at most. */
const HEAD = 64 * 1024;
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

/** What a public address is called where it is asked for: its name, and its port when that is not the usual one. */
const placeOf = (host, port) => `${net.isIPv6(host) ? `[${host}]` : host}${[80, 443].includes(port) ? "" : `:${port}`}`;

export class Way extends Guard {
  /**
   * `inside(port)` resolves to the address a running project listens at right
   * now, or "". `outside(place)` resolves to whether a public one may be
   * reached, and `closed(place)` hears of one that leads nowhere public.
   */
  constructor({ web = false, inside, outside, closed = () => {}, ...more }) {
    super(more);
    Object.assign(this, { web, inside, outside, closed, asks: 'proxy-authenticate: Basic realm="consens"\r\n' });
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
      const address = !this.web && await this.inside(port);
      return address ? [{ address, project: true }] : [];
    }
    const place = placeOf(host, port);
    if (!await this.outside(place)) return [];
    const open = await super.reach(host).catch(() => []);
    if (!open.length) this.closed(place);
    return open;
  }

  /** A line to a project that stays open, a WebSocket: it says at its beginning which page wants it. */
  pass(open, port, socket, head, refuse) {
    if (!open[0].project) return super.pass(open, port, socket, head, refuse);
    let said = Buffer.alloc(0);
    const hear = (chunk) => {
      said = Buffer.concat([said, chunk]);
      const end = said.indexOf("\r\n\r\n");
      if (end < 0 && said.length < HEAD) return;
      socket.off("data", hear);
      socket.pause();
      if (end < 0 || !portHere(/^origin:[ \t]*(\S+)/im.exec(said.subarray(0, end).toString("latin1"))?.[1])) {
        socket.destroy();
        return;
      }
      const line = this.dial({ host: open[0].address, port });
      line.on("error", () => socket.destroy());
      line.once("close", () => socket.end());
      socket.once("close", () => line.destroy());
      line.write(said);
      line.pipe(socket).pipe(line);
    };
    socket.on("data", hear);
    socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    if (head.length) hear(head);
    return undefined;
  }

  /** Where a request without encryption may go, or "". */
  async target(request) {
    const { hostname, port: given, protocol } = new URL(request.url);
    if (protocol !== "http:") return {};
    const port = Number(given) || 80;
    const host = hostname.replace(/^\[|\]$/g, "");
    const { "sec-fetch-site": site, origin, referer } = request.headers;
    if (HERE.includes(host) && site === "cross-site" && !portHere(origin && origin !== "null" ? origin : referer)) return {};
    // Beside a project nothing is loaded that others on the way could read or change.
    if (!HERE.includes(host) && !this.web) return {};
    const [first] = await this.reach(host, port);
    return { address: first?.address, port };
  }

  /** What comes without encryption, so not through a tunnel: the projects, and public pages of that kind. */
  async plain(request, response) {
    const refuse = (status, more = {}) => response.writeHead(status, { connection: "close", ...more }).end();
    if (!this.ours(request)) return refuse(407, { "proxy-authenticate": 'Basic realm="consens"' });
    const { address, port } = await this.target(request).catch(() => ({}));
    if (!address) return refuse(502);
    const { host, pathname, search } = new URL(request.url);
    const headers = Object.fromEntries(Object.entries(request.headers).filter(([name]) => !HOP.includes(name)));
    const line = http.request({ method: request.method, host: address, port, path: pathname + search, headers: { ...headers, host }, createConnection: () => this.dial({ host: address, port }) });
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
