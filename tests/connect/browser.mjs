/** A browser with a key, as static/js signs with WebCrypto (docs/connect.md, "Unterschrift"). */
import { KeyObject, randomBytes, sign as signNow, webcrypto } from "node:crypto";

const { subtle } = webcrypto;
const hex = (bytes) => Buffer.from(bytes).toString("hex");

export class Browser {
  static async make(name = "iPhone, Safari", device = "0011223344556677") {
    const browser = new Browser();
    const keys = await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    const spki = Buffer.from(await subtle.exportKey("spki", keys.publicKey));
    return Object.assign(browser, { name, device, keys, spki: spki.toString("base64"), id: hex(await subtle.digest("SHA-256", spki)).slice(0, 32) });
  }

  /** `more` stands for whatever somebody could change about a proof. */
  async sign(action, body, more = {}) {
    const { proof, text } = this.proof(action, body, more);
    const sign = await subtle.sign({ name: "ECDSA", hash: "SHA-256" }, this.keys.privateKey, Buffer.from(text));
    return { ...body, proof: { ...proof, sign: Buffer.from(sign).toString("base64url") } };
  }

  /** The same without waiting, for a request that has to be on its way at once. */
  signNow(action, body) {
    const { proof, text } = this.proof(action, body);
    const sign = signNow("sha256", Buffer.from(text), { key: KeyObject.from(this.keys.privateKey), dsaEncoding: "ieee-p1363" });
    return { ...body, proof: { ...proof, sign: sign.toString("base64url") } };
  }

  proof(action, body, { at = Date.now(), nonce = hex(randomBytes(16)), key = this.id, device = this.device } = {}) {
    return { proof: { key, at, nonce }, text: JSON.stringify(["consens-access-1", device, action, key, at, nonce, JSON.stringify(body)]) };
  }

  /** `server` as a page of this browser uses it whose chats all work in `project`. */
  at(server, project) {
    const request = (method, target, body, options) => {
      if (method !== "POST") return server.request(method, target, body, options);
      const asked = server.clicked(method, target, target === "/agent" ? { ...body, project } : body);
      return server.request(method, target, this.signNow(`${method} ${target}`, asked), options);
    };
    return Object.assign(Object.create(server), { request, ask: (...given) => request(...given).finish() });
  }

  async send(server, action, body = {}, more) {
    const [method, path] = action.split(" ");
    return server.ask(method, path, await this.sign(action, server.clicked(method, path, body), more));
  }

  /** Approved at the computer, as a person does it there. */
  async approved(app) {
    app.access.requestDevice({ action: "POST /access/devices", json: await this.sign("POST /access/devices", { spki: this.spki, name: this.name }) });
    app.access.approve(this.id);
    return this;
  }
}
