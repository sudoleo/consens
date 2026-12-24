/** `POST /v1/responses` with the built-in web search, as recorded from OpenAI with a ChatGPT plan. */
import { once } from "node:events";
import http from "node:http";

const page = (url, title) => ({ type: "url_citation", start_index: 0, end_index: 4, title, url: `${url}?utm_source=openai` });

/** One search that finds something: the calls of the built-in search and the report, each as its stream event. */
export const found = ({ actions, text = "Snow until noon. ([weather.example](https://weather.example/today?utm_source=openai))", usage = { input_tokens: 8421, output_tokens: 98 } } = {}) => [
  { type: "response.created", response: { id: "r", status: "in_progress" } },
  ...(actions || [{ type: "search", query: "weather today", queries: ["weather today"], sources: [{ type: "url", url: "https://weather.example/today" }, { type: "url", url: "https://other.example/" }] }])
    .map((action, index) => ({ type: "response.output_item.done", output_index: index, item: { id: `ws_${index}`, type: "web_search_call", status: "completed", action } })),
  { type: "response.output_text.delta", delta: "Snow" },
  { type: "response.output_item.done", item: { type: "message", role: "assistant", content: [{ type: "output_text", text, annotations: [page("https://weather.example/today", "Weather today")] }] } },
  { type: "response.completed", response: { id: "r", status: "completed", usage } },
];

/** `answer` takes the request's body and returns `{status, json}`, a list of events, or `{events, hold}`: with `hold` the stream stays open. */
export async function openai(t, answer = () => found()) {
  const fake = { asked: [], left: 0, answer };
  const server = http.createServer(async (request, response) => {
    let text = "";
    for await (const chunk of request) text += chunk;
    const body = text ? JSON.parse(text) : {};
    fake.asked.push({ url: request.url, key: request.headers.authorization, body });
    response.on("close", () => { if (!response.writableFinished) fake.left += 1; });
    const said = await fake.answer(body, fake.asked.length);
    if (said.status) {
      response.writeHead(said.status, { "content-type": "application/json" }).end(typeof said.json === "string" ? said.json : JSON.stringify(said.json));
      return;
    }
    response.writeHead(200, { "content-type": "text/event-stream" });
    for (const event of said.events || said) response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    if (said.broken) response.destroy();
    else if (!said.hold) response.end();
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  fake.base = `http://127.0.0.1:${server.address().port}/v1`;
  return fake;
}
