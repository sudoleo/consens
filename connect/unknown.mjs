/**
 * What a provider program says that this one does not know: a newer version of
 * it may. It goes by without harm, and its name goes into the log once, so that
 * it can be found. The name alone: what it says can hold anything.
 */
// Protocol names can contain segments like turn/plan/updated. Never accept drive prefixes or URL schemes.
const NAME = /^[A-Za-z][\w-]*(?:[./][\w-]+)*$/;
/** A program that invents names without end must not fill the log. */
const MOST = 50;

export class Unknown {
  constructor(provider, log = () => {}) {
    Object.assign(this, { provider, log });
    this.told = new Set();
  }

  heard(kind, name) {
    if (typeof name !== "string" || name.length > 80 || !NAME.test(name)) name = "";
    const what = `${kind} ${name}`;
    if (this.told.size >= MOST || this.told.has(what)) return;
    this.told.add(what);
    this.log("unknown_event", { provider: this.provider, kind, name });
  }
}
