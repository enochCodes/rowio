import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { Pool } from "pg";
import { fromPg, type Database } from "../src/index.js";

/** Set to run the same tests on a real server. Each test gets its own database. */
export const POSTGRES = process.env.TEST_DATABASE_URL;

export async function openDatabase(): Promise<{ database: Database; close: () => Promise<void> }> {
  if (!POSTGRES) {
    const pg = new PGlite({ extensions: { vector } });
    return { database: pg, close: () => pg.close() };
  }
  const name = `test_${randomUUID().replaceAll("-", "")}`;
  const admin = new Pool({ connectionString: POSTGRES, max: 1 });
  await admin.query(`CREATE DATABASE ${name}`);
  const url = new URL(POSTGRES);
  url.pathname = `/${name}`;
  const pool = new Pool({ connectionString: url.href, max: 10 });
  return {
    database: fromPg(pool),
    async close() {
      await pool.end();
      await admin.query(`DROP DATABASE ${name}`);
      await admin.end();
    },
  };
}

interface FetchApp {
  request(url: string, init?: RequestInit): Response | Promise<Response>;
}

export async function http(app: FetchApp, token: string, path: string, body?: unknown) {
  const res = await app.request(path, {
    method: body === undefined ? "GET" : "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
}

/** The official MCP client, talking to the app without opening a port. */
export async function connect(app: FetchApp, token: string, path = "/mcp") {
  const client = new Client({ name: "test-agent", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`http://shop.test${path}`), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
      fetch: async (url, init) => app.request(String(url), init as RequestInit),
    }),
  );
  return {
    tools: async () => (await client.listTools()).tools,
    call: async (name: string, args: Record<string, unknown>) =>
      (await client.callTool({ name, arguments: args })) as any,
  };
}
