import type { z } from "zod";
import type { Db } from "../db.js";
import type { Principal } from "../principal.js";

export interface ActionContext<I> {
  input: I;
  db: Db;
  principal: Principal;
}

export interface Action<I extends z.ZodObject = z.ZodObject, R = unknown> {
  /** Written for the agent: what the action does and when to use it. */
  description: string;
  input: I;
  /** Which callers may use this action. Checked for humans and agents alike. */
  allow: (principal: Principal) => boolean | Promise<boolean>;
  agent?: {
    /** Changes nothing. Shown to MCP clients as a hint. */
    readOnly?: boolean;
    /** "human": an agent's call waits until the user it acts for approves it. */
    approval?: "human";
  };
  run: (ctx: ActionContext<z.output<I>>) => Promise<R>;
}

export const action = <I extends z.ZodObject, R>(definition: Action<I, R>) => definition;

export interface Controller {
  name: string;
  actions: Record<string, Action<any, any>>;
}

const IDENTIFIER = /^[a-z][a-zA-Z0-9]{0,30}$/;
const RESERVED = ["approvals"];

/** Group actions. Each one becomes both a REST route and an MCP tool. */
export function controller(name: string, actions: Controller["actions"]): Controller {
  for (const id of [name, ...Object.keys(actions)]) {
    if (!IDENTIFIER.test(id)) throw new Error(`Invalid controller or action name: "${id}"`);
  }
  if (RESERVED.includes(name)) throw new Error(`Controller name "${name}" is reserved`);
  return { name, actions };
}
