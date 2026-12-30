import { createHash, createHmac, timingSafeEqual } from "node:crypto";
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

/** Fixed tokens for the tests only. They are public, so never use them outside this demo. */
const TEST_TOKENS: Record<string, Principal> = {
  "demo-sara": { user: sara },
  "demo-sara-agent": { user: sara, agent: { id: "sara-assistant", scopes: ["*"] } },
  "demo-omar": { user: omar },
  "demo-omar-agent": { user: omar, agent: { id: "omar-assistant", scopes: ["*"] } },
  "demo-omar-readonly-agent": { user: omar, agent: { id: "omar-reader", scopes: ["orders.search", "search-orders"] } },
};

/**
 * Demo accounts for the browser. Passwords are public and for this demo only.
 * The server decides each account's principal, so a login cannot ask for more.
 */
export const LOGINS: Record<string, { password: string; principal: Principal }> = {
  sara: { password: "sara-demo-pass", principal: { user: sara } },
  omar: { password: "omar-demo-pass", principal: { user: omar } },
  "sara-agent": { password: "sara-agent-demo-pass", principal: { user: sara, agent: { id: "sara-assistant", scopes: ["*"] } } },
  "omar-agent": { password: "omar-agent-demo-pass", principal: { user: omar, agent: { id: "omar-assistant", scopes: ["*"] } } },
  "omar-readonly-agent": {
    password: "omar-reader-demo-pass",
    principal: { user: omar, agent: { id: "omar-reader", scopes: ["orders.search", "search-orders"] } },
  },
};

/** Set SESSION_SECRET in real use. The fallback is public. */
const SECRET = process.env.SESSION_SECRET ?? "demo-only-secret";
export const SESSION_SECONDS = 3600;

const b64 = (value: string) => Buffer.from(value).toString("base64url");
const sign = (payload: string) => createHmac("sha256", SECRET).update(payload).digest("base64url");

/** A signed session for a login name. Its expiry is checked when it is used. */
export function issueSession(name: string, now = Date.now()): string {
  const payload = b64(JSON.stringify({ sub: name, exp: Math.floor(now / 1000) + SESSION_SECONDS }));
  return `${payload}.${sign(payload)}`;
}

function sameText(a: string, b: string): boolean {
  // Compare digests so both inputs have the same length.
  return timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());
}

export function checkPassword(name: string, password: string): boolean {
  return Object.hasOwn(LOGINS, name) && sameText(LOGINS[name]!.password, password);
}

/** The account a session belongs to, or null if the signature is wrong or it has expired. */
function readSession(token: string, now = Date.now()): Principal | null {
  const [payload, signature] = token.split(".");
  if (!payload || !signature || !sameText(sign(payload), signature)) return null;
  try {
    const { sub, exp } = JSON.parse(Buffer.from(payload, "base64url").toString()) as { sub: string; exp: number };
    if (!Object.hasOwn(LOGINS, sub) || exp * 1000 <= now) return null;
    return LOGINS[sub]!.principal;
  } catch {
    return null;
  }
}

/** Accepts a session cookie or a Bearer token: a signed session, or a fixed test token. */
export function authenticate(request: Request): Principal | null {
  const header = request.headers.get("authorization")?.replace(/^Bearer /i, "") ?? "";
  const cookie = /(?:^|;\s*)rowio_session=([^;]+)/.exec(request.headers.get("cookie") ?? "")?.[1] ?? "";
  const token = header || cookie;
  if (!token) return null;
  if (Object.hasOwn(TEST_TOKENS, token)) return TEST_TOKENS[token]!;
  return readSession(token);
}
