import { z } from "zod";
import { action, controller, createApp } from "../../src/hono/index.js";
import { AppError, type DataLayer } from "../../src/index.js";
import { Order, Product, authenticate, isSupport } from "../models.js";

const products = controller("products", {
  search: action({
    description: "Search the product catalog by describing what you want.",
    input: z.object({ query: z.string().min(1) }),
    allow: () => true,
    agent: { readOnly: true },
    run: ({ input, db }) => db(Product).search(input.query),
  }),
});

const orders = controller("orders", {
  search: action({
    description: "Search the orders you can see by item or customer note.",
    input: z.object({ query: z.string().min(1) }),
    allow: () => true,
    agent: { readOnly: true },
    run: ({ input, db }) => db(Order).search(input.query),
  }),

  refund: action({
    description: "Refund a paid order in full.",
    input: z.object({ orderId: z.string(), reason: z.string().min(3) }),
    allow: isSupport,
    agent: { approval: "human" },
    async run({ input, db }) {
      // Matching on status means the same order cannot be refunded twice.
      const order = await db(Order).update(input.orderId, { status: "refunded" }, { where: { status: "paid" } });
      if (!order) throw new AppError("conflict", "That order does not exist or is not in the paid state.");
      return order;
    },
  }),
});

export const createShop = (data: DataLayer) =>
  createApp({ name: "demo-shop", data, controllers: [products, orders], authenticate });
