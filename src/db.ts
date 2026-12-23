import { randomUUID } from "node:crypto";
import type { Embedder } from "./embedder.js";
import { AppError } from "./errors.js";
import type { Insert, Model, Policy, Row, Shape, Where } from "./model.js";
import type { Principal } from "./principal.js";

export interface Queryable {
  query<T>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}

/** The small part of a Postgres client the framework needs. PGlite fits as is. */
export interface Database extends Queryable {
  transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T>;
}

const PG_TYPE = { text: "text", number: "double precision", boolean: "boolean" } as const;
const q = (identifier: string) => `"${identifier}"`;
const semanticFields = (m: Model<any>) => Object.keys(m.fields).filter((k) => m.fields[k].isSemantic);

export function createTableSql(m: Model<any>, dimensions: number): string {
  const columns = Object.entries(m.fields as Shape).map(
    ([name, f]) => `${q(name)} ${PG_TYPE[f.kind]}${f.isOptional ? "" : " NOT NULL"}`,
  );
  if (semanticFields(m).length) columns.push(`"_embedding" vector(${Number(dimensions)}) NOT NULL`);
  return `CREATE TABLE IF NOT EXISTS ${q(m.name)} ("id" text PRIMARY KEY${columns.map((c) => ", " + c).join("")})`;
}

/** Reuse the caller's transaction, or open one if there is none yet. */
const atomically = <T>(db: Queryable | Database, fn: (tx: Queryable) => Promise<T>): Promise<T> =>
  "transaction" in db ? db.transaction(fn) : fn(db);

export interface Table<S extends Shape> {
  get(id: string): Promise<Row<S> | null>;
  find(where?: Where<S>, options?: { limit?: number }): Promise<Row<S>[]>;
  /** Search by meaning. Rows the caller may not read are excluded inside the query. */
  search(query: string, options?: { where?: Where<S>; limit?: number }): Promise<(Row<S> & { score: number })[]>;
  create(values: Insert<S>): Promise<Row<S>>;
  /** Update one row. Returns null if it is missing, not writable, or `where` no longer matches. */
  update(id: string, patch: Partial<Insert<S>>, options?: { where?: Where<S> }): Promise<Row<S> | null>;
  delete(id: string): Promise<boolean>;
}

export type Db = <S extends Shape>(m: Model<S>) => Table<S>;

/** A database handle limited to what `principal` may see. "system" skips every policy. */
export function scopedDb(db: Queryable | Database, embedder: Embedder, principal: Principal | "system"): Db {
  return <S extends Shape>(m: Model<S>): Table<S> => {
    const columns = ["id", ...Object.keys(m.fields)];
    const select = columns.map(q).join(", ");
    const semantic = semanticFields(m);
    const rule = (policy: Policy<S>) => (principal === "system" ? true : policy(principal));

    const condition = (where: boolean | Where<S>, params: unknown[]): string => {
      if (typeof where === "boolean") return where ? "TRUE" : "FALSE";
      const parts = Object.entries(where).map(([key, value]) => {
        if (!columns.includes(key)) throw new Error(`Unknown field "${key}" on "${m.name}"`);
        // Ignoring undefined would silently widen access, so refuse it.
        if (value === undefined) throw new Error(`Filter "${m.name}.${key}" is undefined`);
        if (value === null) return `${q(key)} IS NULL`;
        params.push(value);
        return `${q(key)} = $${params.length}`;
      });
      return parts.length ? parts.join(" AND ") : "TRUE";
    };

    const checkKeys = (values: object) => {
      for (const key of Object.keys(values)) {
        if (!columns.includes(key)) throw new Error(`Unknown field "${key}" on "${m.name}"`);
      }
    };

    /** The row being written must itself satisfy the write policy. */
    const checkWritable = (row: Record<string, unknown>) => {
      const policy = rule(m.write);
      const allowed =
        typeof policy === "boolean"
          ? policy
          : Object.entries(policy).every(([k, v]) => v !== undefined && row[k] === v);
      if (!allowed) throw new AppError("forbidden", `You may not write this ${m.name} record.`);
    };

    const embed = async (row: Record<string, unknown>) =>
      JSON.stringify(await embedder.embed(semantic.map((k) => row[k] ?? "").join("\n")));

    const find: Table<S>["find"] = async (where = {}, { limit = 50 } = {}) => {
      const params: unknown[] = [];
      const filter = `${condition(rule(m.read), params)} AND ${condition(where, params)}`;
      params.push(limit);
      const sql = `SELECT ${select} FROM ${q(m.name)} WHERE ${filter} ORDER BY "id" LIMIT $${params.length}`;
      return (await db.query<Row<S>>(sql, params)).rows;
    };

    return {
      find,
      get: async (id) => (await find({ id } as Where<S>, { limit: 1 }))[0] ?? null,

      async search(query, { where = {}, limit = 5 } = {}) {
        if (!semantic.length) throw new Error(`"${m.name}" has no semantic() field to search`);
        const params: unknown[] = [JSON.stringify(await embedder.embed(query))];
        const filter = `${condition(rule(m.read), params)} AND ${condition(where, params)}`;
        params.push(limit);
        const sql =
          `SELECT ${select}, 1 - ("_embedding" <=> $1::vector) AS "score" FROM ${q(m.name)} ` +
          `WHERE ${filter} ORDER BY "_embedding" <=> $1::vector LIMIT $${params.length}`;
        return (await db.query<Row<S> & { score: number }>(sql, params)).rows;
      },

      async create(values) {
        checkKeys(values);
        const row: Record<string, unknown> = { ...values, id: values.id ?? randomUUID() };
        checkWritable(row);
        const names = columns.map(q);
        const params = columns.map((c) => row[c] ?? null);
        const slots = columns.map((_, i) => `$${i + 1}`);
        if (semantic.length) {
          names.push(`"_embedding"`);
          params.push(await embed(row));
          slots.push(`$${params.length}::vector`);
        }
        const sql = `INSERT INTO ${q(m.name)} (${names.join(", ")}) VALUES (${slots.join(", ")}) RETURNING ${select}`;
        return (await db.query<Row<S>>(sql, params)).rows[0]!;
      },

      async update(id, patch, { where = {} } = {}) {
        checkKeys(patch);
        if ("id" in patch) throw new Error("A record's id cannot be changed");
        // The row stays locked from the check to the write.
        return atomically(db, async (tx) => {
          const params: unknown[] = [id];
          const filter = `"id" = $1 AND ${condition(rule(m.write), params)} AND ${condition(where, params)}`;
          const locked = `SELECT ${select} FROM ${q(m.name)} WHERE ${filter} FOR UPDATE`;
          const current = (await tx.query<Row<S>>(locked, params)).rows[0];
          if (!current) return null;

          const changes = Object.entries(patch).filter(([, v]) => v !== undefined);
          if (!changes.length) return current;
          const next = { ...current, ...Object.fromEntries(changes) };
          checkWritable(next);

          const values: unknown[] = [id];
          const sets = changes.map(([k, v]) => `${q(k)} = $${values.push(v)}`);
          if (changes.some(([k]) => semantic.includes(k))) {
            sets.push(`"_embedding" = $${values.push(await embed(next))}::vector`);
          }
          const sql = `UPDATE ${q(m.name)} SET ${sets.join(", ")} WHERE "id" = $1 RETURNING ${select}`;
          return (await tx.query<Row<S>>(sql, values)).rows[0] ?? null;
        });
      },

      async delete(id) {
        const params: unknown[] = [id];
        const sql = `DELETE FROM ${q(m.name)} WHERE "id" = $1 AND ${condition(rule(m.write), params)} RETURNING "id"`;
        return (await db.query(sql, params)).rows.length > 0;
      },
    };
  };
}
