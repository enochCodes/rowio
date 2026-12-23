import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Order, Product, seed } from "../examples/models.js";
import { createShop } from "../examples/shop/shop.js";
import { createDataLayer, devEmbedder, type DataLayer } from "../src/index.js";
import { connect, http, openDatabase } from "./support.js";

let data: DataLayer;
let app: ReturnType<typeof createShop>;
let close: () => Promise<void>;

beforeEach(async () => {
  const opened = await openDatabase();
  close = opened.close;
  data = await createDataLayer({ database: opened.database, embedder: devEmbedder(), models: [Product, Order] }).setup();
  await seed(data);
  app = createShop(data);
});
afterEach(() => close());

const rest = (token: string, path: string, body?: unknown) => http(app, token, path, body);

async function agent(token: string) {
  const { tools, call } = await connect(app, token);
  return {
    tools,
    async call(name: string, args: Record<string, unknown>) {
      const result = await call(name, args);
      return { isError: result.isError ?? false, body: JSON.parse(result.content[0].text) };
    },
  };
}

const orderStatus = async (id: string) => (await data.system(Order).get(id))?.status;
const refund = { orderId: "o1", reason: "broken pole" };

describe("one action, two channels", () => {
  it("gives the same answer over REST and MCP", async () => {
    const viaRest = await rest("demo-sara", "/api/products/search", { query: "camping tent" });
    const viaMcp = await (await agent("demo-sara-agent")).call("products_search", { query: "camping tent" });
    expect(viaRest.status).toBe(200);
    expect(viaRest.body.result[0].name).toBe("Trail tent");
    expect(viaMcp.body).toEqual(viaRest.body);
  });

  it("publishes the input schema to agents", async () => {
    const tool = (await (await agent("demo-omar-agent")).tools()).find((t) => t.name === "orders_refund");
    expect(tool?.inputSchema.required).toEqual(["orderId", "reason"]);
    expect(tool?.description).toContain("must approve");
  });

  it("explains invalid input the same way on both channels", async () => {
    const viaRest = await rest("demo-omar", "/api/orders/refund", { orderId: "o1" });
    const viaMcp = await (await agent("demo-omar-agent")).call("orders_refund", { orderId: "o1" });
    expect(viaRest.status).toBe(422);
    expect(viaRest.body.issues[0].path).toBe("reason");
    expect(viaMcp).toEqual({ isError: true, body: viaRest.body });
  });
});

describe("permissions", () => {
  it("rejects missing, unknown and prototype-named tokens", async () => {
    for (const token of ["", "nope", "constructor"]) {
      expect((await rest(token, "/api/products/search", { query: "x" })).status).toBe(401);
    }
  });

  it("never returns another customer's rows from semantic search", async () => {
    const query = { query: "tent broken zipper" };
    const sara = await (await agent("demo-sara-agent")).call("orders_search", query);
    expect(sara.body.result.map((o: any) => o.id)).toEqual(["o1"]);
    const omar = await rest("demo-omar", "/api/orders/search", query);
    expect(omar.body.result.map((o: any) => o.id)).toEqual(["o2", "o1"]);
  });

  it("hides and blocks tools the user is not allowed to use", async () => {
    const sara = await agent("demo-sara-agent");
    expect((await sara.tools()).map((t) => t.name).sort()).toEqual(["approvals_status", "orders_search", "products_search"]);
    expect((await rest("demo-sara", "/api/orders/refund", refund)).status).toBe(403);
    expect(await orderStatus("o1")).toBe("paid");
  });

  it("limits an agent to its scopes, even over REST", async () => {
    const reader = await agent("demo-omar-readonly-agent");
    expect((await reader.tools()).map((t) => t.name).sort()).toEqual(["approvals_status", "orders_search"]);
    expect((await rest("demo-omar-readonly-agent", "/api/orders/refund", refund)).status).toBe(403);
  });

  it("does not accept a human token on the MCP endpoint", async () => {
    expect((await rest("demo-omar", "/mcp", {})).status).toBe(403);
  });
});

describe("human approval", () => {
  const request = async () => (await (await agent("demo-omar-agent")).call("orders_refund", refund)).body.approvalId;

  it("runs a human's refund at once but holds an agent's, on both channels", async () => {
    const viaMcp = await (await agent("demo-omar-agent")).call("orders_refund", refund);
    const viaRest = await rest("demo-omar-agent", "/api/orders/refund", refund);
    expect(viaMcp.body.status).toBe("approval_required");
    expect(viaRest.status).toBe(202);
    expect(await orderStatus("o1")).toBe("paid");

    expect((await rest("demo-omar", "/api/orders/refund", refund)).status).toBe(200);
    expect(await orderStatus("o1")).toBe("refunded");
  });

  it("runs once after approval, and the agent can read the result", async () => {
    const id = await request();
    const results = await Promise.all([1, 2].map(() => rest("demo-omar", `/approvals/${id}/approve`, {})));
    expect(results.map((r) => r.status).sort()).toEqual([200, 404]);
    expect(await orderStatus("o1")).toBe("refunded");
    const status = await (await agent("demo-omar-agent")).call("approvals_status", { approvalId: id });
    expect(status.body).toMatchObject({ status: "approved", result: { id: "o1", status: "refunded" } });
  });

  it("cannot be approved by an agent or by another user", async () => {
    const id = await request();
    expect((await rest("demo-omar-agent", `/approvals/${id}/approve`, {})).status).toBe(403);
    expect((await rest("demo-sara", `/approvals/${id}/approve`, {})).status).toBe(404);
    expect(await orderStatus("o1")).toBe("paid");
  });

  it("does nothing once rejected", async () => {
    const id = await request();
    expect((await rest("demo-omar", `/approvals/${id}/reject`, {})).status).toBe(200);
    expect((await rest("demo-omar", `/approvals/${id}/approve`, {})).status).toBe(404);
    expect(await orderStatus("o1")).toBe("paid");
  });

  it("stays pending if the approved action fails", async () => {
    const id = await request();
    await data.system(Order).update("o1", { status: "cancelled" });
    expect((await rest("demo-omar", `/approvals/${id}/approve`, {})).status).toBe(409);
    const [approval] = (await rest("demo-omar", "/approvals")).body;
    expect(approval).toMatchObject({ id, status: "pending" });
  });
});

describe("audit log", () => {
  it("records who acted, for whom, and what happened", async () => {
    const omarAgent = await agent("demo-omar-agent");
    const { approvalId } = (await omarAgent.call("orders_refund", refund)).body;
    await rest("demo-omar", `/approvals/${approvalId}/approve`, {});
    await omarAgent.call("orders_refund", { orderId: "o1" });
    const log = (await rest("demo-omar", "/audit")).body;
    expect(log.map((e: any) => [e.agentId, e.channel, e.outcome])).toEqual([
      ["omar-assistant", "mcp", "invalid_input"],
      ["omar-assistant", "rest", "ok"],
      ["omar-assistant", "mcp", "approval_required"],
    ]);
    expect((await rest("demo-sara", "/audit")).body).toEqual([]);
    expect((await rest("demo-omar-agent", "/audit")).status).toBe(403);
  });
});
