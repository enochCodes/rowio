import type { Database, Queryable } from "./db.js";

interface PgClient extends Queryable {
  release(error?: Error | boolean): void;
}

/** Matches `Pool` from the `pg` package, so this library need not depend on it. */
export interface PgPool extends Queryable {
  connect(): Promise<PgClient>;
}

/** Use a normal Postgres server through a `pg` connection pool. */
export function fromPg(pool: PgPool): Database {
  return {
    query: (sql, params) => pool.query(sql, params),
    async transaction(fn) {
      const client = await pool.connect();
      let broken: Error | undefined;
      try {
        await client.query("BEGIN");
        const result = await fn({ query: (sql, params) => client.query(sql, params) });
        await client.query("COMMIT");
        return result;
      } catch (err) {
        await client.query("ROLLBACK").catch((e: Error) => void (broken = e));
        throw err;
      } finally {
        // A connection that could not roll back must not return to the pool.
        client.release(broken);
      }
    },
  };
}
