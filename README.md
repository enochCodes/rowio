# Rowio

**Data access for AI agents, with safe defaults.** This is a prototype, and it is not on npm yet.

Define who can see and change each kind of data once, on the model. Every query, update and semantic search made through Rowio follows that rule, whether a person or an agent is asking.

It works with Postgres and pgvector. It has no framework: any server that can run a function from a web `Request` to a `Response` can use it.

```ts
import { createDataLayer, fromPg, model, text } from "rowio";

const Order = model("orders", {
  fields: { customerId: text(), note: text().semantic(), status: text() },
  read: (p) => p.user.role === "support" || { customerId: p.user.id },
  write: (p) => p.user.role === "support",
});

const data = await createDataLayer({ database: fromPg(pool), embedder, models: [Order] }).setup();

const db = data.as({ user: sara, agent: { id: "assistant", scopes: ["search-orders"] } });
await db(Order).search("broken zipper"); // only Sara's orders
```

## Core ideas

- **Closed by default.** A model without a policy allows nothing.
- **Rules run in the query.** Hidden rows are never returned, counted or ranked, including in semantic search.
- **Agents act for a user.** An agent never gets more than that user has. It can also have a list of allowed actions (scopes).
- **Approvals.** A risky action is refused and saved for a person to approve. The agent can then repeat that exact call once, within 15 minutes.
- **Atomic updates.** `update(id, patch, { where })` lets only one of several simultaneous callers succeed.
- **An audit log** of successes, refusals and failures, written by the caller with `data.audit.record`.

## Use it with any framework

Rowio gives you `data.as(principal)`, the approvals, and the audit log. You write the routes. For example, with Node's built-in server:

```ts
import { createServer } from "node:http";

createServer(async (req, res) => {
  // authenticate req, then:
  const db = data.as(principal);
  const orders = await db(Order).search("broken zipper");
  res.end(JSON.stringify(orders));
});
```

The demo in `examples/demo.ts` shows the full pattern: login, search, a refund with approval, and the error responses. It takes a standard `Request` and returns a `Response`, so it works with any server that speaks those types.

For an agent that calls actions through a protocol such as MCP, check the call with `data.approvals.consumeOrRequest(principal, action, input, channel)`. It returns `true` when the call may run, and otherwise saves a request for a person to approve.

## Run the demo

Needs Node 22.12 or newer.

```bash
npm install
npm start
```

This starts a small shop on `http://127.0.0.1:3000` with an in-memory Postgres. Open that address in a browser and sign in with a demo account. The page lists the accounts.

Options, set as environment variables:

| Variable | Effect |
|---|---|
| `DATABASE_URL=postgres://...` | Use a real Postgres server that has pgvector |
| `LOCAL_MODEL=1` | Search by meaning with a local model (downloads 23 MB once) |

## Limits to know about

- The rules cover queries made **through this library**. Code that uses the database connection directly, or `data.system`, skips them.
- `devEmbedder` matches words, not meaning. Use `httpEmbedder` (any OpenAI-compatible service) or your own `Embedder`.
- Changing the embedding model means embedding existing rows again. There is no tool for that yet.
- Vector search scans every row the caller may see. There is no index yet.
- Tables are created but never changed. `data.schemaSql` gives you the SQL for your own migrations.
- An update that changes semantic text holds its row lock while the embedding is made.
- Audit entries and approvals store action inputs as sent, so keep secrets out of them.
- The demo accounts and passwords are public. Supply your own sign-in and `SESSION_SECRET`.

## Tests

```bash
npm test
npm run typecheck
```

To include the concurrency tests, start a disposable Postgres:

```bash
docker run -d --rm --name rowio-test-pg -e POSTGRES_HOST_AUTH_METHOD=trust -p 127.0.0.1:54339:5432 pgvector/pgvector:pg17
TEST_DATABASE_URL=postgres://postgres@127.0.0.1:54339/postgres TEST_MODEL=1 npm test
```
