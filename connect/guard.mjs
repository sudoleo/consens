/**
 * The way out for the pages Claude Code reads. It checks a page's name against
 * a list, but not where the name leads, and any name on the internet may point
 * to a device in the user's own network. So every connection comes through
 * here, and here the address decides: looked up once, checked, and that very
 * address is dialled.
 */
import http from "node:http";
import net from "node:net";
import os from "node:os";
import { lookup } from "node:dns/promises";
import { randomBytes } from "node:crypto";

const DIAL = 15_000;

const FIXED = [
  "0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12", "192.0.0.0/24", "192.0.2.0/24",
  "192.168.0.0/16", "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24", "224.0.0.0/3",
];

/** Only the global range of IPv6 is public, less the parts of it that wrap an IPv4 address. */
const WRAPPED = ["2001::/23", "2001:db8::/32", "2002::/16"];

const add = (list, cidr) => {
  const [address, bits] = cidr.split("/");
  list.addSubnet(address, Number(bits), net.isIPv6(address) ? "ipv6" : "ipv4");
};
const never = new net.BlockList();
[...FIXED, ...WRAPPED].forEach((cidr) => add(never, cidr));
const global = new net.BlockList();
add(global, "2000::/3");

export function isPublic(address, interfaces = os.networkInterfaces()) {
  const family = net.isIP(address);
  if (!family || address.includes("%")) return false;
  if (never.check(address, `ipv${family}`) || (family === 6 && !global.check(address, "ipv6"))) return false;
  // With IPv6 the devices at home have public addresses too.
  const own = new net.BlockList();
  for (const { cidr } of Object.values(interfaces).flat()) if (cidr) add(own, cidr);
  return !own.check(address, `ipv${family}`);
}

/** Claude's own servers are asked directly, so an answer loses no time and does not end with this program's port. */
const DIRECT = ".anthropic.com,.claude.ai,.claude.com,localhost,127.0.0.1";

export const proxyEnv = (address) => Object.fromEntries([
  ...["HTTPS_PROXY", "HTTP_PROXY", "https_proxy", "http_proxy"].map((name) => [name, address]), ["NO_PROXY", DIRECT], ["no_proxy", DIRECT],
]);

/** A proxy of the user's own knows the way out and we do not: then no page is read, only searched for. */
export const ownProxy = (env = process.env) => Object.keys(env).some((name) => /^(https?|all)_proxy$/i.test(name) && env[name]);

export class Guard {
  constructor({ find = (name) => lookup(name, { all: true }), allowed = isPublic, dial = net.connect } = {}) {
    Object.assign(this, { find, allowed, dial, secret: randomBytes(24).toString("base64url"), asks: "" });
  }

  /** Resolves to what the provider program gets as HTTPS_PROXY. */
  async address() {
    this.opened ||= new Promise((resolve, reject) => {
      const server = http.createServer((request, response) => this.plain(request, response));
      server.on("connect", (request, socket, head) => this.connect(request, socket, head));
      server.on("clientError", (_error, socket) => socket.destroy());
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolve(server));
      server.unref();
    }).catch((error) => {
      this.opened = null;
      throw error;
    });
    return `http://consens:${this.secret}@127.0.0.1:${(await this.opened).address().port}`;
  }

  /** Every program on this computer can reach the port, but only ours may use it. */
  ours({ headers }) {
    return headers["proxy-authorization"] === `Basic ${Buffer.from(`consens:${this.secret}`).toString("base64")}`;
  }

  /** Whatever is no tunnel. */
  plain(_request, response) {
    response.writeHead(405, { connection: "close" }).end();
  }

  /** The addresses a name may be dialled at, none when it may not be. */
  async reach(host) {
    const addresses = net.isIP(host) ? [{ address: host }] : await this.find(host);
    return addresses.filter(({ address }) => this.allowed(address));
  }

  async connect(request, socket, head) {
    socket.on("error", () => socket.destroy());
    const refuse = (status, more = "") => socket.end(`HTTP/1.1 ${status}\r\n${more}connection: close\r\n\r\n`);
    if (!this.ours(request)) return refuse("407 Proxy Authentication Required", this.asks);
    const [, host, port] = /^\[?([^[\]]+?)\]?:(\d{1,5})$/.exec(request.url) || [];
    if (!host || !(Number(port) > 0 && Number(port) < 65536)) return refuse("400 Bad Request");
    let open;
    try {
      open = await this.reach(host, Number(port));
    } catch {
      return refuse("502 Bad Gateway");
    }
    if (!open.length) return refuse("403 Forbidden");
    return this.pass(open, Number(port), socket, head, refuse);
  }

  pass([{ address }, ...rest], port, socket, head, refuse) {
    const line = this.dial({ host: address, port });
    let open = false;
    line.setTimeout(DIAL, () => { if (!open) line.destroy(new Error("late")); });
    line.once("connect", () => {
      open = true;
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) line.write(head);
      line.pipe(socket).pipe(line);
    });
    line.on("error", () => {
      if (open) socket.destroy();
      else if (rest.length && !socket.destroyed) this.pass(rest, port, socket, head, refuse);
      else refuse("502 Bad Gateway");
    });
    line.on("close", () => { if (open) socket.end(); });
    socket.once("close", () => line.destroy());
  }
}
