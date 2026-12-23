import { createTableSql, scopedDb, type Database, type Db, type Queryable } from "./db.js";
import type { Embedder } from "./embedder.js";
import { Approvals, AuditLog, LEDGER_SQL } from "./ledger.js";
import type { Model } from "./model.js";
import type { Principal } from "./principal.js";

export interface DataLayerOptions {
  database: Database;
  embedder: Embedder;
  models: Model<any>[];
}

/** One place that decides who can see what, for people and agents. */
export class DataLayer {
  readonly audit: AuditLog;
  readonly approvals: Approvals;
  /** Skips every policy. For seeding and trusted server code only. */
  readonly system: Db;

  constructor(private readonly options: DataLayerOptions) {
    this.audit = new AuditLog(options.database);
    this.approvals = new Approvals(options.database, this.audit);
    this.system = scopedDb(options.database, options.embedder, "system");
  }

  /** The SQL `setup()` runs, for teams that manage their own migrations. */
  get schemaSql(): string[] {
    const { models, embedder } = this.options;
    return [
      "CREATE EXTENSION IF NOT EXISTS vector",
      ...models.map((m) => createTableSql(m, embedder.dimensions)),
      ...LEDGER_SQL,
    ];
  }

  /** Create missing tables. Safe when several servers start at once. */
  async setup(): Promise<this> {
    await this.transaction(async (tx) => {
      await tx.query("SELECT pg_advisory_xact_lock(hashtextextended('rowio-setup', 0))");
      for (const sql of this.schemaSql) await tx.query(sql);
    });
    return this;
  }

  /** A database handle limited to what this caller may see and change. */
  as(principal: Principal, tx?: Queryable): Db {
    return scopedDb(tx ?? this.options.database, this.options.embedder, principal);
  }

  transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T> {
    return this.options.database.transaction(fn);
  }
}

export const createDataLayer = (options: DataLayerOptions) => new DataLayer(options);
