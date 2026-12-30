import { afterEach, beforeEach, expect, it } from "vitest";
import { createDemo } from "../examples/demo.js";
import { issueSession, Order, Product, seed } from "../examples/models.js";
import { createDataLayer, devEmbedder, type DataLayer } from "../src/index.js";
import { openDatabase } from "./support.js";

let data: DataLayer;
let handler: (request: Request) => Promise<Response>;
let close: () => Promise<void>;

beforeEach(async () => {
  const opened = await openDatabase();
  close = opened.close;
  data = await createDataLayer({ database: opened.database, embedder: devEmbedder(), models: [Product, Order] }).setup();
  await seed(data);
  handler = createDemo(data);
});
afterEach(() => close());

const base = "http://shop.test";

async function call(path: string, body: unknown, cookie?: string, method = "POST") {
  const res = await handler(
    new Request(`${base}${path}`, {
      method,
      headers: { "content-type": "application/json", ...(cookie && { cookie }) },
      body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
    }),
  );
  return { status: res.status, body: (await res.json()) as any, headers: res.headers };
}

async function signIn(name: string, password: string): Promise<string> {
  const res = await handler(
    new Request(`${base}/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name, password }) }),
  );
  expect(res.status).toBe(200);
  return res.headers.get("set-cookie")!.split(";")[0]!;
}

it("serves the page without signing in", async () => {
  const res = await handler(new Request(`${base}/`));
  expect(res.status).toBe(200);
  expect(await res.text()).toContain('id="login"');
});

it("signs in with the right password, and sets an HttpOnly cookie", async () => {
  const res = await handler(
    new Request(`${base}/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "sara", password: "sara-demo-pass" }) }),
  );
  expect(res.status).toBe(200);
  expect(res.headers.get("set-cookie")).toContain("HttpOnly");
});

it("refuses a wrong password and an unknown account", async () => {
  expect((await call("/login", { name: "sara", password: "nope" })).status).toBe(401);
  expect((await call("/login", { name: "nobody", password: "sara-demo-pass" })).status).toBe(401);
  expect((await call("/login", { name: "constructor", password: "x" })).status).toBe(401);
});

it("refuses calls without a session", async () => {
  expect((await call("/api/orders/search", { query: "broken" })).status).toBe(401);
});

it("a customer searches only her own orders", async () => {
  const cookie = await signIn("sara", "sara-demo-pass");
  const { body } = await call("/api/orders/search", { query: "broken" }, cookie);
  expect(body.result.map((o: { id: string }) => o.id)).toEqual(["o1"]);
});

it("a support login sees every order", async () => {
  const cookie = await signIn("omar", "omar-demo-pass");
  const { body } = await call("/api/orders/search", { query: "broken" }, cookie);
  expect(body.result.map((o: { id: string }) => o.id).sort()).toEqual(["o1", "o2"]);
});

it("a customer cannot refund, even for her own order", async () => {
  const cookie = await signIn("sara", "sara-demo-pass");
  const res = await call("/api/orders/refund", { orderId: "o1", reason: "broken pole" }, cookie);
  expect(res.status).toBe(403);
  expect((await data.system(Order).get("o1"))?.status).toBe("paid");
});

it("a support agent's refund waits for a person's approval, then runs once", async () => {
  const agent = await signIn("omar-agent", "omar-agent-demo-pass");
  const person = await signIn("omar", "omar-demo-pass");

  const first = await call("/api/orders/refund", { orderId: "o2", reason: "broken zipper" }, agent);
  expect(first.status).toBe(202);
  expect(first.body.status).toBe("approval_required");
  expect((await data.system(Order).get("o2"))?.status).toBe("paid");

  const pending = (await call("/approvals", undefined, person, "GET")).body.result;
  const request = pending.find((a: { agentId: string; status: string }) => a.agentId === "omar-assistant" && a.status === "pending");
  expect(request).toBeDefined();
  expect((await call(`/approvals/${request.id}/grant`, {}, person)).status).toBe(200);

  const retry = await call("/api/orders/refund", { orderId: "o2", reason: "broken zipper" }, agent);
  expect(retry.status).toBe(200);
  expect((await data.system(Order).get("o2"))?.status).toBe("refunded");

  // The grant is used up, so a further attempt asks again.
  expect((await call("/api/orders/refund", { orderId: "o2", reason: "broken zipper" }, agent)).status).toBe(202);
});

it("a read-only agent is refused even for a support user", async () => {
  const cookie = await signIn("omar-readonly-agent", "omar-reader-demo-pass");
  const res = await call("/api/orders/refund", { orderId: "o2", reason: "broken zipper" }, cookie);
  expect(res.status).toBe(403);
});

it("support refunds an order once, and the second attempt is refused", async () => {
  const cookie = await signIn("omar", "omar-demo-pass");
  expect((await call("/api/orders/refund", { orderId: "o2", reason: "broken zipper" }, cookie)).status).toBe(200);
  const again = await call("/api/orders/refund", { orderId: "o2", reason: "broken zipper" }, cookie);
  expect(again.status).toBe(409);
  expect((await data.audit.list({ id: "omar", role: "support" })).some((e) => e.outcome === "ok")).toBe(true);
});

it("a forged or expired session is refused", async () => {
  const cookie = await signIn("sara", "sara-demo-pass");
  const [payload, sig] = cookie.replace("rowio_session=", "").split(".");
  expect((await call("/api/orders/search", { query: "x" }, `rowio_session=${payload}x.${sig}`)).status).toBe(401);
  expect((await call("/api/orders/search", { query: "x" }, `rowio_session=${issueSession("sara", Date.now() - 7200_000)}`)).status).toBe(401);
});

it("signs out by clearing the cookie", async () => {
  const res = await call("/logout", {});
  expect(res.headers.get("set-cookie")).toMatch(/Max-Age=0/);
});
