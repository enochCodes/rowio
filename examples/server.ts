import { createServer } from "node:http";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { Pool } from "pg";
import { createDataLayer, devEmbedder, fromPg } from "../src/index.js";
import { createDemo } from "./demo.js";
import { Order, Product, seed } from "./models.js";

const { DATABASE_URL, LOCAL_MODEL, PORT = "3000" } = process.env;

const data = await createDataLayer({
  database: DATABASE_URL ? fromPg(new Pool({ connectionString: DATABASE_URL })) : new PGlite({ extensions: { vector } }),
  embedder: LOCAL_MODEL ? await (await import("./local-embedder.js")).localEmbedder() : devEmbedder(),
  models: [Product, Order],
}).setup();
await seed(data);

const handler = createDemo(data);

// Local only: the sign-in page and demo accounts are for testing.
createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const hasBody = req.method !== "GET" && req.method !== "HEAD";
  const request = new Request(`http://${req.headers.host ?? "127.0.0.1"}${req.url}`, {
    method: req.method,
    headers: req.headers as HeadersInit,
    body: hasBody && chunks.length ? Buffer.concat(chunks) : undefined,
  });
  const response = await handler(request);
  const headers: Record<string, string | string[]> = Object.fromEntries(response.headers);
  const setCookies = response.headers.getSetCookie();
  if (setCookies.length) headers["set-cookie"] = setCookies;
  res.writeHead(response.status, headers);
  res.end(Buffer.from(await response.arrayBuffer()));
}).listen(Number(PORT), "127.0.0.1", () => {
  console.log(`Demo shop: http://127.0.0.1:${PORT}/`);
});
