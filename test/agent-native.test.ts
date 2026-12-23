import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createAgentNativeShop } from "../examples/agent-native/shop.js";
import { Order, Product, seed } from "../examples/models.js";
import { createDataLayer, devEmbedder, type DataLayer } from "../src/index.js";
import { connect, http, openDatabase } from "./support.js";

let data: DataLayer;
let app: ReturnType<typeof createAgentNativeShop>;
let close: () => Promise<void>;

beforeEach(async () => {
  const opened = await openDatabase();
  close = opened.close;
  data = await createDataLayer({ database: opened.database, embedder: devEmbedder(), models: [Product, Order] }).setup();
  await seed(data);
  app = createAgentNativeShop(data);
});
afterEach(() => close());

const omar = { user: { id: "omar", role: "support" } };
const refund = { orderId: "o1", reason: "broken pole" };
const agent = (token: string) => connect(app, token, "/api/agent-native/mcp");
const post = (token: string, action: string, body: unknown) => http(app, token, `/api/agent-native/actions/${action}`, body);
const codeOf = (result: any) => result.structuredContent?.error?.errorCode;
const orderStatus = async (id = "o1") => (await data.system(Order).get(id))?.status;
const pending = async () => (await data.approvals.list(omar)).filter((a) => a.status === "pending");
const log = async (user = omar.user) => (await data.audit.list(user)).map((e) => [e.agentId, e.channel, e.outcome]);

it("limits search to the caller's rows with no check in the action", async () => {
  const query = { query: "tent broken zipper" };
  const sara = await (await agent("demo-sara-agent")).call("search-orders", query);
  expect(JSON.parse(sara.content[0].text).map((o: any) => o.id)).toEqual(["o1"]);
  expect((await post("demo-omar", "search-orders", query)).body.map((o: any) => o.id)).toEqual(["o2", "o1"]);
});

it("refuses strangers, and human tokens on MCP", async () => {
  expect((await post("nope", "search-orders", { query: "tent" })).status).toBe(401);
  await expect(agent("nope")).rejects.toThrow();
  await expect(agent("demo-omar")).rejects.toThrow();
});

it("shows an agent only the tools in its scopes, and blocks the rest", async () => {
  const reader = await agent("demo-omar-readonly-agent");
  expect((await reader.tools()).map((t) => t.name)).toEqual(["search-orders"]);
  expect((await post("demo-omar-readonly-agent", "refund-order", refund)).status).toBe(403);
  expect(await pending()).toEqual([]);
});

it("lets a person refund directly", async () => {
  expect((await post("demo-omar", "refund-order", refund)).status).toBe(200);
  expect(await orderStatus()).toBe("refunded");
});

it("gives an MCP agent a working approval: ask, grant, retry once", async () => {
  const bot = await agent("demo-omar-agent");
  expect(codeOf(await bot.call("refund-order", refund))).toBe("approval_required");
  // Asking again, with the keys in another order, does not raise a second request.
  await bot.call("refund-order", { reason: refund.reason, orderId: refund.orderId });
  const requests = await pending();
  expect(requests).toHaveLength(1);
  expect(await orderStatus()).toBe("paid");

  expect((await http(app, "demo-omar", `/approvals/${requests[0]!.id}/grant`, {})).status).toBe(200);
  // The grant covers only the exact call that was approved.
  expect(codeOf(await bot.call("refund-order", { ...refund, orderId: "o2" }))).toBe("approval_required");
  expect((await bot.call("refund-order", refund)).isError).toBeFalsy();
  expect(await orderStatus()).toBe("refunded");
  expect(await orderStatus("o2")).toBe("paid");
  expect(codeOf(await bot.call("refund-order", refund))).toBe("approval_required");
});

it("does not let agents, other users or a rejected request through", async () => {
  const bot = await agent("demo-omar-agent");
  await bot.call("refund-order", refund);
  const { id } = (await pending())[0]!;
  expect((await http(app, "demo-omar-agent", `/approvals/${id}/grant`, {})).status).toBe(403);
  expect((await http(app, "demo-sara", `/approvals/${id}/grant`, {})).status).toBe(404);
  await data.approvals.reject(omar, id);
  expect(codeOf(await bot.call("refund-order", refund))).toBe("approval_required");
  expect(await orderStatus()).toBe("paid");
});

it("stops honoring a grant once it expires", async () => {
  const bot = await agent("demo-omar-agent");
  await bot.call("refund-order", refund);
  const { id } = (await pending())[0]!;
  await data.approvals.grant(omar, id);
  await data.transaction((tx) => tx.query(`UPDATE "_approvals" SET "expires_at" = now() - interval '1 second'`));
  expect(codeOf(await bot.call("refund-order", refund))).toBe("approval_required");
  expect((await data.approvals.list(omar, id))[0]!.status).toBe("expired");
  expect(await orderStatus()).toBe("paid");
});

it("records successes, refusals and failures", async () => {
  await data.system(Order).update("o1", { status: "cancelled" });
  await post("demo-omar", "refund-order", refund);
  await (await agent("demo-omar-agent")).call("search-orders", { query: "tent" });
  await (await agent("demo-omar-agent")).call("refund-order", refund);
  expect(await log()).toEqual([
    ["omar-assistant", "mcp", "approval_required"],
    ["omar-assistant", "mcp", "ok"],
    [null, "http", "conflict"],
  ]);
  await post("demo-sara", "refund-order", refund);
  await vi.waitFor(async () => expect(await log({ id: "sara", role: "customer" })).toEqual([[null, "http", "forbidden"]]));
});
