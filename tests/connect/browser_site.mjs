/** A small project to look at, and what the tests need around a real browser. */
import http from "node:http";

export const PAGES = {
  "/": `<!doctype html><title>Shop</title><h1>Shop</h1><p>Two <b>things</b> to buy</p><nav><a href="/cart">Cart</a></nav>
    <label>Name <input id="name"></label><label>Size <select id="size"><option>Small</option><option>Large</option></select></label>
    <button id="buy" onclick="document.querySelector('#out').textContent = document.querySelector('#name').value + ' ' + document.querySelector('#size').value">Buy</button><p id="out"></p>
    <button disabled>Sold out</button>`,
  "/cart": "<!doctype html><title>Cart</title><h1>Cart</h1><a href='/'>Back to the shop</a>",
};

/** `pages`: path to html or a request handler. */
export async function site(t, pages = PAGES, host = "127.0.0.1") {
  const asked = [];
  const server = http.createServer((request, response) => {
    asked.push(request.url);
    const page = pages[request.url.split("?")[0]];
    if (typeof page === "function") page(request, response);
    else response.writeHead(page === undefined ? 404 : 200, { "content-type": "text/html; charset=utf-8" }).end(page || "not here");
  });
  await new Promise((resolve) => { server.listen(0, host, resolve); });
  t.after(() => { server.closeAllConnections(); server.close(); });
  const { port } = server.address();
  return { server, asked, port, origin: `http://localhost:${port}`, project: { id: `p${port}`, host, title: "Shop", port, origin: `http://localhost:${port}`, state: "up" } };
}
