/** The server for trying the app by hand: `node desktop/tests/server.mjs [port]`. Lines typed here are questions. */
import readline from "node:readline";

import { FakeServer, newChat, question } from "../../tests/connect/helpers.mjs";

const TOKEN = `cns_dev_${"a".repeat(43)}`;
export const pages = (account = "max@beispiel.de") => ({
  "/connect/pair/inspect": ({ code }) => (code === "K7QXM-3PRTA" ? [200, { account }] : [404, { code: "invalid_code" }]),
  "/connect/pair": () => [201, { device_id: "d1", token: TOKEN, account_key: "c0".repeat(12) }],
  "/connect/device": () => [204, ""],
});

if (process.argv[1].endsWith("server.mjs")) {
  const server = new FakeServer({ pages: pages() });
  // Only so that the address is the one asked for.
  if (process.argv[2]) server.http.close(() => server.http.listen(Number(process.argv[2]), "127.0.0.1"));
  await new Promise((resolve) => { setTimeout(resolve, 200); });
  console.log(server.base);
  let chat;
  readline.createInterface({ input: process.stdin }).on("line", async (line) => {
    chat ||= await newChat(server, { title: "Reiseplan Lissabon" });
    server.request("POST", "/agent", question(chat, line));
  });
}
