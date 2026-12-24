/** Names of files as a model reads them. */

/** A name that could be taken for more than a name is written as JSON. */
export const nameOf = (name) => (/[\p{C}\p{Zl}\p{Zp}<>"\\]/u.test(name)
  ? JSON.stringify(name).replace(/[\p{C}\p{Zl}\p{Zp}<>]/gu, (sign) => [...Array(sign.length).keys()].map((at) => `\\u${sign.charCodeAt(at).toString(16).padStart(4, "0")}`).join("")) : name);
