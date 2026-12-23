import { model, number, text, type DataLayer, type Principal } from "../src/index.js";

export const isSupport = ({ user }: Principal) => user.role === "support";

export const Product = model("products", {
  fields: { name: text().semantic(), description: text().semantic(), priceCents: number() },
  read: () => true,
});

export const Order = model("orders", {
  fields: {
    customerId: text(),
    item: text().semantic(),
    note: text().semantic().optional(),
    totalCents: number(),
    status: text(),
  },
  // Support sees every order. Everyone else sees only their own, in search too.
  read: (p) => isSupport(p) || { customerId: p.user.id },
  write: isSupport,
});

export async function seed({ system: db }: DataLayer) {
  if ((await db(Product).find({}, { limit: 1 })).length) return;
  await db(Product).create({ name: "Trail tent", description: "Light two person tent for camping", priceCents: 18900 });
  await db(Product).create({ name: "Desk lamp", description: "Warm reading lamp for a desk", priceCents: 4500 });
  await db(Order).create({ id: "o1", customerId: "sara", item: "Trail tent", note: "tent pole arrived broken", totalCents: 18900, status: "paid" });
  await db(Order).create({ id: "o2", customerId: "lina", item: "Trail tent", note: "tent has a broken zipper", totalCents: 18900, status: "paid" });
}

const sara = { id: "sara", role: "customer" };
const omar = { id: "omar", role: "support" };

/** Demo logins for local use only. A real app would verify signed tokens. */
const DEMO_TOKENS: Record<string, Principal> = {
  "demo-sara": { user: sara },
  "demo-sara-agent": { user: sara, agent: { id: "sara-assistant", scopes: ["*"] } },
  "demo-omar": { user: omar },
  "demo-omar-agent": { user: omar, agent: { id: "omar-assistant", scopes: ["*"] } },
  "demo-omar-readonly-agent": { user: omar, agent: { id: "omar-reader", scopes: ["orders.search", "search-orders"] } },
};

export function authenticate(request: Request): Principal | null {
  const token = request.headers.get("authorization")?.replace(/^Bearer /i, "") ?? "";
  return Object.hasOwn(DEMO_TOKENS, token) ? DEMO_TOKENS[token]! : null;
}
