import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Controller } from "./controller.js";
import type { DataLayer } from "../data.js";
import { AppError, toAppError } from "../errors.js";
import { requireHuman } from "../ledger.js";
import type { Principal } from "../principal.js";
import { mcpEndpoint } from "./mcp.js";
import { Runtime } from "./runtime.js";

export interface AppOptions {
  name: string;
  data: DataLayer;
  controllers: Controller[];
  /** Work out who is calling. Return null to refuse the request. */
  authenticate: (request: Request) => Principal | null | Promise<Principal | null>;
}

/** A Hono app that serves every action over both REST and MCP. */
export function createApp(options: AppOptions) {
  const { data } = options;
  const runtime = new Runtime(data, options.controllers);
  const mcp = mcpEndpoint(runtime, options.name);

  const http = new Hono<{ Variables: { principal: Principal } }>();

  http.onError((err, c) => {
    const appError = toAppError(err);
    return c.json(appError.toJSON(), appError.status);
  });

  http.use("*", async (c, next) => {
    const principal = await options.authenticate(c.req.raw);
    if (!principal) throw new AppError("unauthenticated", "Send a valid bearer token.");
    c.set("principal", principal);
    await next();
  });

  http.use("/api/*", bodyLimit({ maxSize: 1024 * 1024 }));

  for (const name of runtime.actions.keys()) {
    http.post(`/api/${name.replace(".", "/")}`, async (c) => {
      const body = await c.req.text();
      let input: unknown = {};
      try {
        if (body) input = JSON.parse(body);
      } catch {
        throw new AppError("invalid_input", "The request body is not valid JSON.");
      }
      const outcome = await runtime.execute(c.var.principal, name, input, "rest");
      return c.json(outcome, outcome.status === "ok" ? 200 : 202);
    });
  }

  http.all("/mcp", (c) => {
    // A human token has no agent limits, so approvals would never trigger here.
    if (!c.var.principal.agent) {
      throw new AppError("forbidden", "The MCP endpoint needs an agent token.", "Connect with an agent token.");
    }
    return mcp(c.req.raw, c.var.principal);
  });

  http.get("/approvals", async (c) => c.json(await data.approvals.list(c.var.principal)));
  http.post("/approvals/:id/approve", async (c) =>
    c.json(await runtime.approve(c.var.principal, c.req.param("id"), "rest")),
  );
  http.post("/approvals/:id/reject", async (c) => {
    await data.approvals.reject(c.var.principal, c.req.param("id"), "rest");
    return c.json({ status: "rejected" });
  });
  http.get("/audit", async (c) => {
    requireHuman(c.var.principal);
    return c.json(await data.audit.list(c.var.principal.user));
  });

  return http;
}
