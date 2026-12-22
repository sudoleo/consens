/** A browser with a key, as static/js signs with WebCrypto (docs/connect.md, "Unterschrift"). */
import { randomBytes, webcrypto } from "node:crypto";

const { subtle } = webcrypto;
const hex = (bytes) => Buffer.from(bytes).toString("hex");

export class Browser {
  static async make(name = "iPhone, Safari", device = "0011223344556677") {
    const browser = new Browser();
    const keys = await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
    const spki = Buffer.from(await subtle.exportKey("spki", keys.publicKey));
    return Object.assign(browser, { name, device, keys, spki: spki.toString("base64"), id: hex(await subtle.digest("SHA-256", spki)).slice(0, 32) });
  }

  /** `more` stands for whatever somebody could change about a proof. */
  async sign(action, body, more = {}) {
    const { at = Date.now(), nonce = hex(randomBytes(16)), key = this.id, device = this.device } = more;
    const text = JSON.stringify(["consens-access-1", device, action, key, at, nonce, JSON.stringify(body)]);
    const sign = await subtle.sign({ name: "ECDSA", hash: "SHA-256" }, this.keys.privateKey, Buffer.from(text));
    return { ...body, proof: { key, at, nonce, sign: Buffer.from(sign).toString("base64url") } };
  }

  async send(server, action, body = {}, more) {
    const [method, path] = action.split(" ");
    return server.ask(method, path, await this.sign(action, body, more));
  }

  /** Approved at the computer, as a person does it there. */
  async approved(app) {
    app.access.requestDevice({ action: "POST /access/devices", json: await this.sign("POST /access/devices", { spki: this.spki, name: this.name }) });
    app.access.approve(this.id);
    return this;
  }
}
