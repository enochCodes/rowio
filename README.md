# Rowio

**Safe data access for AI agents.** This is a prototype and is not on npm yet.

Define who can see what once, on the model. Every query, update and semantic search made through this library follows it, whether a person or an agent is asking.

It works with Postgres and pgvector, and plugs into the tools you already use to build agent actions: Hono, the MCP SDK, or Builder.io's `@agent-native/actions`.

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

## Run the demo

Needs Node 22.12 or newer.

```bash
npm install
```

```bash
npm start
```

This starts a small shop on `http://127.0.0.1:3000` with an in-memory Postgres. Options, set as environment variables:

| Variable | Effect |
|---|---|
| `SHOP=agent-native` | Serve the version built on `@agent-native/actions` |
| `DATABASE_URL=postgres://...` | Use a real Postgres server that has pgvector |
| `LOCAL_MODEL=1` | Search by meaning with a local model (downloads 23 MB once) |

To connect Claude Code to the default shop:

```bash
claude mcp add --transport http demo-shop http://127.0.0.1:3000/mcp --header "Authorization: Bearer demo-omar-agent"
```

## With @agent-native/actions

```ts
import { secureActions } from "rowio/agent-native";

const secure = secureActions({ data, authenticate });
const actions = createActions({ actions: { ... }, ...secure.options });
const handler = secure.handler(actions);
```

Your actions then receive `ctx.db`, already limited to the caller. This also adds:

- **Scopes per agent.** An agent is only shown, and can only call, the actions it was given.
- **Approvals that work over MCP.** Mark an action `needsApproval: true`. The agent's call is refused and saved. After the user grants it with `data.approvals.grant(user, id)`, the agent can repeat that exact call once within 15 minutes.
- **An audit log** of successes, refusals and failures.

See `examples/agent-native/shop.ts`.

## With Hono

`createApp` from `rowio/hono` serves each action over REST and MCP. Here an approved action runs at once, so the agent does not need to retry. See `examples/shop/shop.ts`.

## Rules

- **Closed by default.** A model without a policy allows nothing.
- **Agents act for a user.** They never get more than that user has.
- **Search is filtered inside the query**, so hidden rows are never returned and never use up result slots.
- **Only the user an agent acts for can approve its requests.** Pending requests expire after an hour.
- **Updates are atomic.** `update(id, patch, { where })` lets only one of several simultaneous callers succeed.

## Limits to know about

- The rules cover queries made **through this library**. Code that uses the database connection directly, or `data.system`, skips them.
- `devEmbedder` matches words, not meaning. Use `httpEmbedder` (any OpenAI-compatible service) or your own `Embedder`.
- Changing the embedding model means embedding existing rows again. There is no tool for that yet.
- Vector search scans every row the caller may see. There is no index yet.
- Tables are created but never changed. `data.schemaSql` gives you the SQL for your own migrations.
- An update that changes semantic text holds its row lock while the embedding is made.
- With `@agent-native/actions`, the audit entry is saved just after the action, not in the same transaction. Input is missing from entries for calls refused by `authorize` or validation.
- Audit entries and approvals store action inputs as sent, so keep secrets out of them.
- The demo tokens are public. Supply your own `authenticate`.

## Tests

```bash
npm test
```

```bash
npm run typecheck
```

To include the concurrency tests, start a disposable Postgres:

```bash
docker run -d --rm --name rowio-test-pg -e POSTGRES_HOST_AUTH_METHOD=trust -p 127.0.0.1:54339:5432 pgvector/pgvector:pg17
```

```bash
TEST_DATABASE_URL=postgres://postgres@127.0.0.1:54339/postgres TEST_MODEL=1 npm test
```

## License

MIT. See [CONTRIBUTING.md](CONTRIBUTING.md) to help, and [SECURITY.md](SECURITY.md) to report a security problem.
