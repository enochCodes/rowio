import type { DataLayer } from "../data.js";
import type { Queryable } from "../db.js";
import { AppError, toAppError } from "../errors.js";
import { scopeAllows, type Principal } from "../principal.js";
import type { Action, Controller } from "./controller.js";

export type Channel = "rest" | "mcp";

export type Outcome =
  | { status: "ok"; result: unknown }
  | { status: "approval_required"; approvalId: string; message: string };

/** Runs every action the same way, whichever channel it came from. */
export class Runtime {
  readonly actions = new Map<string, Action>();

  constructor(
    readonly data: DataLayer,
    controllers: Controller[],
  ) {
    for (const c of controllers) {
      for (const [name, a] of Object.entries(c.actions)) {
        const full = `${c.name}.${name}`;
        if (this.actions.has(full)) throw new Error(`Duplicate action "${full}"`);
        this.actions.set(full, a);
      }
    }
  }

  async mayCall(principal: Principal, name: string): Promise<boolean> {
    const a = this.actions.get(name);
    if (!a || (principal.agent && !scopeAllows(principal.agent, name))) return false;
    return a.allow(principal);
  }

  async execute(principal: Principal, name: string, rawInput: unknown, channel: Channel): Promise<Outcome> {
    try {
      const { action } = await this.check(principal, name, rawInput);

      if (principal.agent && action.agent?.approval === "human") {
        // The raw input is stored, and checked again when it runs.
        const approvalId = await this.data.transaction((tx) =>
          this.data.approvals.request(tx, principal, name, rawInput, channel),
        );
        return {
          status: "approval_required",
          approvalId,
          message:
            "Nothing has happened yet. The user must approve this first. " +
            "Tell them, then check approvals_status. Do not call the action again.",
        };
      }

      const result = await this.data.transaction((tx) => this.run(tx, principal, name, rawInput, channel));
      return { status: "ok", result };
    } catch (err) {
      throw await this.recordFailure(err, principal, name, channel, rawInput);
    }
  }

  /** Approve and run in one transaction. If the action fails, it stays pending. */
  async approve(approver: Principal, id: string, channel: Channel): Promise<Outcome> {
    let attempt: { principal: Principal; action: string; input: unknown } | undefined;
    try {
      const result = await this.data.transaction(async (tx) => {
        // Claiming the row first means two approvals cannot both run the action.
        const { agent, action, input } = await this.data.approvals.claim(tx, approver, id, "approved");
        const principal: Principal = { user: approver.user, agent };
        attempt = { principal, action, input };
        const value = await this.run(tx, principal, action, input, channel, id);
        await tx.query(`UPDATE "_approvals" SET "result" = $2 WHERE "id" = $1`, [id, JSON.stringify(value)]);
        return value;
      });
      return { status: "ok", result };
    } catch (err) {
      if (!attempt) throw toAppError(err);
      throw await this.recordFailure(err, attempt.principal, attempt.action, channel, attempt.input, id);
    }
  }

  private async run(
    tx: Queryable, principal: Principal, name: string, rawInput: unknown, channel: Channel, approvalId?: string,
  ): Promise<unknown> {
    const { action, input } = await this.check(principal, name, rawInput);
    const value = await action.run({ input, principal, db: this.data.as(principal, tx) });
    await this.data.audit.record(principal, { action: name, channel, outcome: "ok", input: rawInput, approvalId }, tx);
    return value ?? null;
  }

  private async check(principal: Principal, name: string, rawInput: unknown) {
    const action = this.actions.get(name);
    if (!action) throw new AppError("not_found", `There is no action called "${name}".`);
    if (!(await this.mayCall(principal, name))) {
      throw new AppError("forbidden", `You are not allowed to call "${name}".`, "Do not retry. Tell the user.");
    }
    const parsed = action.input.safeParse(rawInput);
    if (!parsed.success) {
      throw new AppError(
        "invalid_input",
        `The input for "${name}" is not valid.`,
        "Fix the fields listed in issues, then call it again.",
        parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      );
    }
    return { action, input: parsed.data };
  }

  private async recordFailure(
    err: unknown, principal: Principal, action: string, channel: Channel, input: unknown, approvalId?: string,
  ): Promise<AppError> {
    const appError = toAppError(err);
    await this.data.audit.record(principal, { action, channel, outcome: appError.code, input, approvalId });
    return appError;
  }
}
