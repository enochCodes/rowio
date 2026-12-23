import { randomUUID } from "node:crypto";
import type { Database, Queryable } from "./db.js";
import { AppError } from "./errors.js";
import type { Agent, Principal, User } from "./principal.js";

/** Tables the ledger needs. Run by `DataLayer.setup()`. */
export const LEDGER_SQL = [
  `CREATE TABLE IF NOT EXISTS "_audit" (
     "seq" bigserial PRIMARY KEY, "at" timestamptz NOT NULL DEFAULT now(),
     "user_id" text NOT NULL, "agent_id" text, "action" text NOT NULL, "channel" text NOT NULL,
     "outcome" text NOT NULL, "input" jsonb, "approval_id" text)`,
  `CREATE TABLE IF NOT EXISTS "_approvals" (
     "id" text PRIMARY KEY, "user_id" text NOT NULL, "agent" jsonb NOT NULL,
     "action" text NOT NULL, "input" jsonb NOT NULL, "status" text NOT NULL DEFAULT 'pending',
     "result" jsonb, "expires_at" timestamptz NOT NULL DEFAULT now() + interval '1 hour')`,
];

export interface AuditEvent {
  action: string;
  channel: string;
  outcome: string;
  input?: unknown;
  approvalId?: string;
}

export interface AuditEntry {
  at: string;
  userId: string;
  agentId: string | null;
  action: string;
  channel: string;
  outcome: string;
  input: unknown;
  approvalId: string | null;
}

export class AuditLog {
  constructor(private readonly database: Database) {}

  /** Pass a transaction as `db` to save the entry only if that work commits. */
  async record({ user, agent }: Principal, event: AuditEvent, db: Queryable = this.database) {
    await db.query(
      `INSERT INTO "_audit" ("user_id", "agent_id", "action", "channel", "outcome", "input", "approval_id")
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        user.id, agent?.id ?? null, event.action, event.channel, event.outcome,
        JSON.stringify(event.input ?? null), event.approvalId ?? null,
      ],
    );
  }

  /** The latest actions by this user, or by agents acting for them. */
  async list(user: User): Promise<AuditEntry[]> {
    const { rows } = await this.database.query<AuditEntry>(
      `SELECT "at"::text AS "at", "user_id" AS "userId", "agent_id" AS "agentId", "action", "channel",
              "outcome", "input", "approval_id" AS "approvalId"
       FROM "_audit" WHERE "user_id" = $1 ORDER BY "seq" DESC LIMIT 100`,
      [user.id],
    );
    return rows;
  }
}

/**
 * pending  -> approved   the action ran as part of the approval
 *          -> granted    the agent may repeat the exact call once ...
 *             -> used    ... and did
 *          -> rejected
 */
export type ApprovalStatus = "pending" | "approved" | "granted" | "used" | "rejected" | "expired";

export interface Approval {
  id: string;
  agentId: string;
  action: string;
  input: unknown;
  status: ApprovalStatus;
  result: unknown;
}

export function requireHuman(principal: Principal) {
  if (principal.agent) {
    throw new AppError("forbidden", "Agents cannot do this.", "Ask the user to do it themselves.");
  }
}

export class Approvals {
  constructor(
    private readonly database: Database,
    private readonly audit: AuditLog,
  ) {}

  /** Approvals raised for this user. An agent only sees its own. */
  async list(principal: Principal, id?: string): Promise<Approval[]> {
    const { rows } = await this.database.query<Approval>(
      `SELECT "id", "agent"->>'id' AS "agentId", "action", "input", "result",
              CASE WHEN "status" IN ('pending', 'granted') AND "expires_at" <= now()
                   THEN 'expired' ELSE "status" END AS "status"
       FROM "_approvals" WHERE "user_id" = $1
         AND ($2::text IS NULL OR "id" = $2) AND ($3::text IS NULL OR "agent"->>'id' = $3)
       ORDER BY "expires_at" DESC LIMIT 100`,
      [principal.user.id, id ?? null, principal.agent?.id ?? null],
    );
    return rows;
  }

  async request(tx: Queryable, principal: Principal, action: string, input: unknown, channel: string) {
    const id = randomUUID();
    await tx.query(
      `INSERT INTO "_approvals" ("id", "user_id", "agent", "action", "input") VALUES ($1, $2, $3, $4, $5)`,
      [id, principal.user.id, JSON.stringify(principal.agent), action, JSON.stringify(input)],
    );
    await this.audit.record(principal, { action, channel, outcome: "approval_required", input, approvalId: id }, tx);
    return id;
  }

  /** Move a pending approval on. Only one caller can ever succeed. */
  async claim(tx: Queryable, approver: Principal, id: string, status: "approved" | "granted" | "rejected") {
    requireHuman(approver);
    const { rows } = await tx.query<{ agent: Agent; action: string; input: unknown }>(
      `UPDATE "_approvals" SET "status" = $3::text,
              "expires_at" = CASE WHEN $3::text = 'granted' THEN now() + interval '15 minutes' ELSE "expires_at" END
       WHERE "id" = $1 AND "user_id" = $2 AND "status" = 'pending' AND "expires_at" > now()
       RETURNING "agent", "action", "input"`,
      [id, approver.user.id, status],
    );
    if (!rows[0]) throw new AppError("not_found", "There is no pending approval with that id.");
    return rows[0];
  }

  /** Let the agent repeat this exact call once, within 15 minutes. */
  grant = (approver: Principal, id: string, channel = "app") => this.decide(approver, id, "granted", channel);
  reject = (approver: Principal, id: string, channel = "app") => this.decide(approver, id, "rejected", channel);

  /**
   * For hosts where an agent retries after approval. Uses up a matching grant
   * and returns true, or makes sure a request is waiting and returns false.
   */
  async consumeOrRequest(principal: Principal, action: string, input: unknown, channel: string): Promise<boolean> {
    const { user, agent } = principal;
    if (!agent) return true;
    return this.database.transaction(async (tx) => {
      // One at a time per agent and action, so retries cannot raise duplicates.
      const lock = JSON.stringify([user.id, agent.id, action]);
      await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [lock]);
      const { rows } = await tx.query<{ id: string; status: string }>(
        `SELECT "id", "status" FROM "_approvals"
         WHERE "user_id" = $1 AND "agent"->>'id' = $2 AND "action" = $3 AND "input" = $4::jsonb
           AND "status" IN ('pending', 'granted') AND "expires_at" > now()
         ORDER BY "status" = 'granted' DESC LIMIT 1 FOR UPDATE`,
        [user.id, agent.id, action, JSON.stringify(input)],
      );
      if (rows[0]?.status === "granted") {
        await tx.query(`UPDATE "_approvals" SET "status" = 'used' WHERE "id" = $1`, [rows[0].id]);
        return true;
      }
      if (!rows[0]) await this.request(tx, principal, action, input, channel);
      return false;
    });
  }

  private async decide(approver: Principal, id: string, status: "granted" | "rejected", channel: string) {
    await this.database.transaction(async (tx) => {
      const { agent, action, input } = await this.claim(tx, approver, id, status);
      await this.audit.record({ user: approver.user, agent }, { action, channel, outcome: status, input, approvalId: id }, tx);
    });
  }
}
