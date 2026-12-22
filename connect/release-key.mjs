/**
 * The public half of the key that signs releases (raw Ed25519, base64). Empty
 * means that this program never updates itself. A new pair comes from
 * `node scripts/build_connect.mjs --new-key <file>`; programs already installed
 * keep trusting the key they were built with.
 */
export const RELEASE_KEY = "gx6qUm1vMJdLW3GSgPNOSSbLGm+vz0Y5/VhXT6QGk3Q=";
