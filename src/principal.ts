export interface User {
  id: string;
  role?: string;
  [key: string]: unknown;
}

export interface Agent {
  id: string;
  /** Actions this agent may call, such as "orders.refund", "orders.*" or "*". */
  scopes: string[];
}

/**
 * Who is calling. An agent always acts for a user, so it can never do more
 * than that user can, and its scopes usually allow less.
 */
export interface Principal {
  user: User;
  agent?: Agent;
}

export function scopeAllows(agent: Agent, actionName: string): boolean {
  return agent.scopes.some(
    (s) => s === "*" || s === actionName || (s.endsWith(".*") && actionName.startsWith(s.slice(0, -1))),
  );
}
