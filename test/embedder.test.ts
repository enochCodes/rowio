import { createServer } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDataLayer, httpEmbedder, model, text } from "../src/index.js";
import { openDatabase } from "./support.js";

describe("httpEmbedder", () => {
  let url: string;
  let reply: { status: number; body: unknown };
  let seen: any;
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    seen = { auth: req.headers.authorization, body: JSON.parse(raw) };
    res.writeHead(reply.status, { "content-type": "application/json" }).end(JSON.stringify(reply.body));
  });
  beforeAll(async () => {
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    url = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1/embeddings`;
  });
  afterAll(() => void server.close());

  it("speaks the OpenAI-compatible format", async () => {
    reply = { status: 200, body: { data: [{ embedding: [0.1, 0.2] }] } };
    const embedder = httpEmbedder({ url, model: "m", dimensions: 2, apiKey: "test-key" });
    expect(await embedder.embed("hello")).toEqual([0.1, 0.2]);
    expect(seen).toEqual({ auth: "Bearer test-key", body: { model: "m", input: "hello" } });
  });

  it("fails clearly on an error or the wrong vector size", async () => {
    const embedder = httpEmbedder({ url, model: "m", dimensions: 3 });
    reply = { status: 429, body: {} };
    await expect(embedder.embed("x")).rejects.toThrow("status 429");
    reply = { status: 200, body: { data: [{ embedding: [1, 2] }] } };
    await expect(embedder.embed("x")).rejects.toThrow("Expected 3 dimensions");
  });
});

/** Downloads a 23 MB model the first time, so it only runs when asked for. */
describe.skipIf(!process.env.TEST_MODEL)("a real embedding model", () => {
  const Doc = model("docs", {
    fields: { owner: text(), body: text().semantic() },
    read: (p) => ({ owner: p.user.id }),
  });

  it("finds text by meaning, and still only the caller's rows", async () => {
    const { localEmbedder } = await import("../examples/local-embedder.js");
    const { database, close } = await openDatabase();
    const data = await createDataLayer({ database, embedder: await localEmbedder(), models: [Doc] }).setup();
    for (const [owner, body] of [
      ["ann", "A comfortable couch for the living room"],
      ["ann", "Warm reading lamp for a desk"],
      ["ann", "How to get your money back for an order"],
      ["bob", "A blue sofa"],
    ] as const) await data.system(Doc).create({ owner, body });

    const search = async (q: string) => (await data.as({ user: { id: "ann" } })(Doc).search(q)).map((d) => d.body);
    expect((await search("sofa"))[0]).toContain("couch");
    expect((await search("refund policy"))[0]).toContain("money back");
    expect(await search("blue sofa")).not.toContain("A blue sofa");
    await close();
  }, 60_000);
});
