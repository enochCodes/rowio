import {
  fail,
  type ActionApprovalRequest,
  type ActionContextInput,
  type ActionErrorInfo,
  type ActionMiddlewareParams,
  type ActionsRegistry,
} from "@agent-native/actions";
import type { DataLayer } from "./data.js";
import type { Db } from "./db.js";
import { AppError, toAppError } from "./errors.js";
import { scopeAllows, type Principal } from "./principal.js";

export interface SecureContext {
  principal: Principal;
  /** Limited to what this caller may see and change. */
  db: Db;
}

export interface SecureActionsOptions {
  data: DataLayer;
  /** Work out who is calling. Return null to refuse the request. */
  authenticate: (request: Request) => Principal | null | Promise<Principal | null>;
}

/**
 * Add this library's rules to an @agent-native/actions registry:
 *
 *   const secure = secureActions({ data, authenticate });
 *   const actions = createActions({ actions: { ... }, ...secure.options });
 *   const handler = secure.handler(actions);
 */
export function secureActions({ data, authenticate }: SecureActionsOptions) {
  const recorded = new WeakSet<object>();

  const requireScope = ({ agent }: Principal, action: string) => {
    if (agent && !scopeAllows(agent, action)) {
      fail(`This agent is not allowed to call "${action}".`, { statusCode: 403, errorCode: "forbidden" });
    }
  };

  const options = {
    async createContext({ request, caller }: ActionContextInput): Promise<SecureContext> {
      const principal = request ? await authenticate(request) : null;
      if (!principal) return fail("Sign in first.", { statusCode: 401, errorCode: "unauthenticated" });
      if (caller === "mcp" && !principal.agent) {
        // A person's token has no agent limits, so approval would never apply.
        return fail("MCP needs an agent token.", { statusCode: 403, errorCode: "forbidden" });
      }
      return { principal, db: data.as(principal) };
    },

    /** Decides calls marked `needsApproval`. People pass; agents need a grant. */
    async verifyApproval({ actionName, input, ctx, caller }: ActionApprovalRequest<unknown, SecureContext>) {
      requireScope(ctx.principal, actionName);
      return data.approvals.consumeOrRequest(ctx.principal, actionName, input, caller);
    },

    middleware: [
      async ({ name, input, ctx, caller, next }: ActionMiddlewareParams<SecureContext>): Promise<unknown> => {
        const event = { action: name, channel: caller, input };
        let result: unknown;
        try {
          requireScope(ctx.principal, name);
          result = await next();
        } catch (err) {
          const error = err instanceof AppError ? asActionError(err) : err;
          if (typeof error === "object" && error) recorded.add(error);
          await data.audit.record(ctx.principal, { ...event, outcome: codeOf(error) });
          throw error;
        }
        // The action has committed, so failing here would invite a second run.
        await data.audit.record(ctx.principal, { ...event, outcome: "ok" }).catch(console.error);
        return result;
      },
    ],

    /** Refusals that happen before the middleware runs. */
    onError(error: unknown, { name, caller, ctx }: ActionErrorInfo<SecureContext>) {
      const outcome = codeOf(error);
      if (!ctx || outcome === "approval_required" || recorded.has(error as object)) return;
      data.audit.record(ctx.principal, { action: name, channel: caller, outcome }).catch(console.error);
    },

    mcp: {
      authenticate: async (request: Request) => Boolean((await authenticate(request))?.agent),
      instructions:
        "If a call returns approval_required, nothing has happened. Tell the user what you want to do " +
        "and ask them to approve it. After they do, make exactly the same call again.",
    },
  };

  return {
    options,
    /** Serves HTTP and MCP. Each agent is only shown the tools in its scopes. */
    handler(actions: ActionsRegistry<SecureContext, any>, { basePath }: { basePath?: string } = {}) {
      return async (request: Request): Promise<Response> => {
        const agent = (await authenticate(request))?.agent;
        const include = agent ? actions.list().filter((name) => scopeAllows(agent, name)) : [];
        return actions.createHandler({ ...(basePath && { basePath }), mcp: { include } })(request);
      };
    },
  };
}

const codeOf = (error: unknown): string =>
  (error as { errorCode?: string } | undefined)?.errorCode ?? toAppError(error).code;

function asActionError(err: AppError): unknown {
  try {
    fail(err.message, { statusCode: err.status, errorCode: err.code, details: { hint: err.hint } });
  } catch (error) {
    return error;
  }
}
