import { AppError, type DataLayer } from "../src/index.js";
import { scopeAllows, type Principal } from "../src/principal.js";
import { PAGE } from "./page.js";
import { Order, authenticate, checkPassword, isSupport, issueSession, SESSION_SECONDS } from "./models.js";

const json = (status: number, body: unknown, headers: HeadersInit = {}) => Response.json(body, { status, headers });
const cookie = (value: string, maxAge: number) => `rowio_session=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}`;

async function readBody(request: Request): Promise<Record<string, unknown>> {
  const value = await request.json().catch(() => null);
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new AppError("invalid_input", "Send a JSON object.");
  }
  return value as Record<string, unknown>;
}

function text(value: unknown, name: string): string {
  if (typeof value !== "string" || !value.trim()) throw new AppError("invalid_input", `"${name}" must be text.`);
  return value;
}

/**
 * A demo shop as a plain fetch-style handler: Request in, Response out.
 * It runs on any server that speaks Web Request and Response, or can be called in a test.
 */
export function createDemo(data: DataLayer) {
  const handle = async (request: Request, principal: Principal | null): Promise<Response> => {
    const { pathname } = new URL(request.url);
    if (!principal) throw new AppError("unauthenticated", "Sign in first.", "Log in at / and try again.");
    const db = data.as(principal);

    if (request.method === "POST" && pathname === "/api/orders/search") {
      const input = await readBody(request);
      return json(200, { status: "ok", result: await db(Order).search(text(input.query, "query")) });
    }

    if (request.method === "POST" && pathname === "/api/orders/refund") {
      const input = await readBody(request);
      const orderId = text(input.orderId, "orderId");
      const reason = text(input.reason, "reason");
      if (!isSupport(principal)) throw new AppError("forbidden", "Only support staff can refund orders.", "Do not retry.");
      if (principal.agent && !scopeAllows(principal.agent, "orders.refund")) {
        throw new AppError("forbidden", "This agent may not refund orders.", "Do not retry.");
      }
      // An agent needs a person's approval first. The agent retries the same call once after the grant.
      const allowed = await data.approvals.consumeOrRequest(principal, "orders.refund", { orderId, reason }, "http");
      if (!allowed) {
        return json(202, {
          status: "approval_required",
          message: "Nothing has happened yet. A person must approve this first.",
          hint: "Tell the user, then retry this exact call once after they approve it.",
        });
      }
      const order = await db(Order).update(orderId, { status: "refunded" }, { where: { status: "paid" } });
      if (!order) throw new AppError("conflict", "That order does not exist or is not in the paid state.");
      await data.audit.record(principal, { action: "orders.refund", channel: "http", outcome: "ok", input: { orderId, reason } });
      return json(200, { status: "ok", result: order });
    }

    if (request.method === "GET" && pathname === "/approvals") {
      return json(200, { status: "ok", result: await data.approvals.list(principal) });
    }

    const decision = /^\/approvals\/([^/]+)\/(grant|reject)$/.exec(pathname);
    if (request.method === "POST" && decision) {
      const [, id, verb] = decision as unknown as [string, string, "grant" | "reject"];
      if (verb === "grant") await data.approvals.grant(principal, id, "http");
      else await data.approvals.reject(principal, id, "http");
      return json(200, { status: "ok" });
    }

    throw new AppError("not_found", "No such route.");
  };

  return async (request: Request): Promise<Response> => {
    try {
      const { pathname } = new URL(request.url);

      if (request.method === "GET" && pathname === "/") {
        return new Response(PAGE, { headers: { "content-type": "text/html; charset=utf-8" } });
      }

      if (request.method === "POST" && pathname === "/login") {
        const input = await readBody(request);
        const name = typeof input.name === "string" ? input.name : "";
        const password = typeof input.password === "string" ? input.password : "";
        if (!checkPassword(name, password)) {
          return json(401, { error: "unauthenticated", message: "Wrong account or password." });
        }
        return json(200, { name }, { "set-cookie": cookie(issueSession(name), SESSION_SECONDS) });
      }

      if (request.method === "POST" && pathname === "/logout") {
        return json(200, { ok: true }, { "set-cookie": cookie("", 0) });
      }

      return await handle(request, authenticate(request));
    } catch (err) {
      if (err instanceof AppError) return json(err.status, err);
      console.error(err);
      return json(500, { error: "internal", message: "Something went wrong on the server." });
    }
  };
}
