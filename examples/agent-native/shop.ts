import { createActionBuilder, createActions } from "@agent-native/actions";
import { Hono } from "hono";
import { z } from "zod";
import { secureActions, type SecureContext } from "../../src/agent-native.js";
import { AppError, type DataLayer } from "../../src/index.js";
import { Order, authenticate, isSupport } from "../models.js";

const defineAction = createActionBuilder<SecureContext>();

const searchOrders = defineAction({
  description: "Search the orders you can see by item or customer note.",
  schema: z.object({ query: z.string().min(1) }),
  readOnly: true,
  // No permission check to remember: ctx.db only reaches rows this caller may read.
  run: ({ query }, { db }) => db(Order).search(query),
});

const refundOrder = defineAction({
  description: "Refund a paid order in full.",
  schema: z.object({ orderId: z.string(), reason: z.string().min(3) }),
  destructive: true,
  authorize: (_input, { principal }) => isSupport(principal),
  needsApproval: true,
  async run({ orderId }, { db }) {
    const order = await db(Order).update(orderId, { status: "refunded" }, { where: { status: "paid" } });
    if (!order) throw new AppError("conflict", "That order does not exist or is not in the paid state.");
    return order;
  },
});

/** The shop built on Builder.io's @agent-native/actions, secured by this library. */
export function createAgentNativeShop(data: DataLayer) {
  const secure = secureActions({ data, authenticate });
  const actions = createActions({
    actions: { "search-orders": searchOrders, "refund-order": refundOrder },
    ...secure.options,
  });
  const handler = secure.handler(actions);

  const app = new Hono();
  app.all("/api/agent-native/*", (c) => handler(c.req.raw));

  // What your own approval page would call.
  app.onError((err, c) => {
    if (err instanceof AppError) return c.json(err.toJSON(), err.status);
    console.error(err);
    return c.json({ error: "internal" }, 500);
  });
  app.post("/approvals/:id/:decision{grant|reject}", async (c) => {
    const person = authenticate(c.req.raw);
    if (!person) throw new AppError("unauthenticated", "Sign in first.");
    const { id, decision } = c.req.param();
    await data.approvals[decision as "grant" | "reject"](person, id);
    return c.json({ status: decision });
  });
  return app;
}
