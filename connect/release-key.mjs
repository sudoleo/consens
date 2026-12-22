/**
 * The public half of the key that signs releases (raw Ed25519, base64). Empty
 * until the operator has made one with `node scripts/build_connect.mjs
 * --new-key <file>`; until then this program never updates itself.
 */
export const RELEASE_KEY = "";
