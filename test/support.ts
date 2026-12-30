import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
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
