import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Order, Product, authenticate, seed } from "../examples/models.js";
import { createShop } from "../examples/shop/shop.js";
import { createDataLayer, devEmbedder, type DataLayer, type Embedder } from "../src/index.js";
import { POSTGRES, http, openDatabase } from "./support.js";

const omar = { user: { id: "omar", role: "support" } };
const omarAgent = { ...omar, agent: { id: "bot", scopes: ["*"] } };
const times = <T>(n: number, fn: (i: number) => Promise<T>) => Promise.all(Array.from({ length: n }, (_, i) => fn(i)));

/** These need several connections at once, which PGlite does not have. */
describe.skipIf(!POSTGRES)("concurrent use of a real Postgres server", () => {
  let data: DataLayer;
  let close: () => Promise<void>;
  const base = devEmbedder();
  // Real models are slow, which widens the gap between a check and its write.
  const slow: Embedder = {
    ...base,
    embed: async (t) => (await new Promise((r) => setTimeout(r, 20)), base.embed(t)),
  };

  beforeEach(async () => {
    const opened = await openDatabase();
    close = opened.close;
    data = createDataLayer({ database: opened.database, embedder: slow, models: [Product, Order] });
    await times(5, () => data.setup());
    await seed(data);
  });
  afterEach(() => close());

  it("lets only one of many simultaneous refunds through", async () => {
    const results = await times(10, (i) =>
      data.as(omar)(Order).update("o1", { status: "refunded", note: `refund ${i}` }, { where: { status: "paid" } }),
    );
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it("keeps the embedding in step with the text when edits overlap", async () => {
    const orders = data.as(omar)(Order);
    await Promise.all([orders.update("o1", { item: "kayak" }), orders.update("o1", { note: "paddle missing" })]);
    const [top] = await orders.search("kayak paddle missing", { limit: 1 });
    expect(top).toMatchObject({ id: "o1", item: "kayak", note: "paddle missing" });
    expect(top!.score).toBeCloseTo(1, 5);
  });

  it("runs an approved action once when approved many times at once", async () => {
    const app = createShop(data);
    const { body } = await http(app, "demo-omar-agent", "/api/orders/refund", { orderId: "o1", reason: "broken" });
    const results = await times(8, () => http(app, "demo-omar", `/approvals/${body.approvalId}/approve`, {}));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect((await data.audit.list(omar.user)).filter((e) => e.outcome === "ok")).toHaveLength(1);
  });

  it("raises one request, and uses a grant once, when an agent retries in parallel", async () => {
    const ask = () => times(8, () => data.approvals.consumeOrRequest(omarAgent, "refund-order", { orderId: "o1" }, "mcp"));
    expect(await ask()).not.toContain(true);
    const requests = await data.approvals.list(omar);
    expect(requests).toHaveLength(1);
    await data.approvals.grant(omar, requests[0]!.id);
    expect((await ask()).filter(Boolean)).toHaveLength(1);
  });

  it("rolls back everything when a transaction fails", async () => {
    await expect(
      data.transaction(async (tx) => {
        await data.as(omar, tx)(Order).update("o1", { status: "refunded" });
        throw new Error("stop");
      }),
    ).rejects.toThrow("stop");
    expect((await data.system(Order).get("o1"))?.status).toBe("paid");
  });
});

it("authenticates only known demo tokens", () => {
  expect(authenticate(new Request("http://x", { headers: { authorization: "Bearer toString" } }))).toBeNull();
});
