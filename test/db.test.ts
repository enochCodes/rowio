import { afterAll, beforeAll, expect, it } from "vitest";
import { createDataLayer, devEmbedder, model, text } from "../src/index.js";
import { openDatabase } from "./support.js";

const Note = model("notes", {
  fields: { owner: text(), body: text().semantic() },
  read: (p) => ({ owner: p.user.id }),
  write: (p) => ({ owner: p.user.id }),
});
const Closed = model("closed", { fields: { body: text() } });
const Broken = model("broken", { fields: { owner: text() }, read: (p) => ({ owner: p.user.team as string }) });

const { database, close } = await openDatabase();
const data = createDataLayer({ database, embedder: devEmbedder(), models: [Note, Closed, Broken] });
const as = (id: string) => data.as({ user: { id } });
const { system } = data;

beforeAll(async () => void (await data.setup()));
afterAll(() => close());

it("updates the embedding when semantic text changes", async () => {
  const note = await as("ann")(Note).create({ owner: "ann", body: "bicycle repair" });
  const other = await as("ann")(Note).create({ owner: "ann", body: "garden plants" });
  expect((await as("ann")(Note).search("bicycle"))[0]!.id).toBe(note.id);
  await as("ann")(Note).update(note.id, { body: "winter soup" });
  await as("ann")(Note).update(other.id, { body: "bicycle paint" });
  expect((await as("ann")(Note).search("bicycle"))[0]!.id).toBe(other.id);
});

it("blocks writes to, or on behalf of, someone else", async () => {
  const note = await as("ann")(Note).create({ owner: "ann", body: "private" });
  expect(await as("bob")(Note).get(note.id)).toBeNull();
  expect(await as("bob")(Note).update(note.id, { body: "changed" })).toBeNull();
  expect(await as("bob")(Note).delete(note.id)).toBe(false);
  await expect(as("bob")(Note).create({ owner: "ann", body: "fake" })).rejects.toThrow("may not write");
  await expect(as("ann")(Note).update(note.id, { owner: "bob" })).rejects.toThrow("may not write");
});

it("denies access when a model has no policy", async () => {
  await system(Closed).create({ body: "secret" });
  expect(await as("ann")(Closed).find()).toEqual([]);
  await expect(as("ann")(Closed).create({ body: "x" })).rejects.toThrow("may not write");
});

it("fails instead of widening access when a policy value is undefined", async () => {
  await system(Broken).create({ owner: "ann" });
  await expect(as("ann")(Broken).find()).rejects.toThrow("is undefined");
});

it("treats values as data and rejects unknown fields", async () => {
  const attack = `'; DROP TABLE "notes"; --`;
  expect(await as("ann")(Note).find({ body: attack })).toEqual([]);
  await expect(as("ann")(Note).find({ [`x" OR 1=1`]: 1 } as never)).rejects.toThrow("Unknown field");
});
