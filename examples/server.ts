import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { serve } from "@hono/node-server";
import { Pool } from "pg";
import { createDataLayer, devEmbedder, fromPg } from "../src/index.js";
import { createAgentNativeShop } from "./agent-native/shop.js";
import { Order, Product, seed } from "./models.js";
import { createShop } from "./shop/shop.js";

const { DATABASE_URL, LOCAL_MODEL, SHOP, PORT = "3000" } = process.env;

const data = await createDataLayer({
  database: DATABASE_URL ? fromPg(new Pool({ connectionString: DATABASE_URL })) : new PGlite({ extensions: { vector } }),
  embedder: LOCAL_MODEL ? await (await import("./local-embedder.js")).localEmbedder() : devEmbedder(),
  models: [Product, Order],
}).setup();
await seed(data);

const agentNative = SHOP === "agent-native";
const app = agentNative ? createAgentNativeShop(data) : createShop(data);

// Local only: the demo tokens are public.
serve({ fetch: app.fetch, port: Number(PORT), hostname: "127.0.0.1" }, () => {
  console.log(`MCP on http://127.0.0.1:${PORT}${agentNative ? "/api/agent-native" : ""}/mcp`);
});
