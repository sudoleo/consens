/** A browser's own POST over the test line, held back until the account changed. */
import { createInterface } from "node:readline";
import { computer, newChat } from "./helpers.mjs";

const cleanup = [];
try {
  const { app, server, drivers } = await computer({ after: fn => cleanup.unshift(fn) });
  const chat = await newChat(server);
  const driver = drivers.chatgpt;
  const ready = await driver.look();
  let active = "first";
  driver.look = async () => ({ ...ready, account: active === "first" ? "a…a@example.org" : "b…b@example.org",
    models: [{ ...ready.models[0], id: "gpt-5.6-sol" }], owner: active, registration: active });
  await app.providers.refresh("chatgpt");
  const report = answer => console.log(JSON.stringify({ chat, provider: app.providers.shown().chatgpt, claude: app.providers.shown().claude,
    turns: app.store.get(chat).turn_count, status: answer?.status, data: answer?.json }));
  report();
  for await (const line of createInterface({ input: process.stdin })) {
    const message = JSON.parse(line);
    if (!message) break;
    if (active === "first") {
      driver.login = async (tell, check) => { tell("signing_in"); check(); active = "second"; };
      await app.providers.login();
    }
    const answer = await server.ask("POST", "/agent", message);
    report(answer.status === 200 ? { status: 200 } : answer);
  }
} finally {
  for (const fn of cleanup) await fn();
}
