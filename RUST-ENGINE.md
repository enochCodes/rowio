# Rowio engine in Rust: design

**Tagline:** Data access for AI agents, with safe defaults.

## What changes and what stays

- **Engine:** moves to Rust. It compiles access rules into SQL, runs queries, handles approvals and writes the audit log.
- **npm package:** stays TypeScript. It is the public API, and it loads the Rust engine as a native module.
- **No framework code in the package.** The Hono and Agent-Native adapters were removed. Any framework can call `data.as(principal)` and the approvals and audit APIs.
- **Public API stays close to today's.** `model()`, `createDataLayer()`, `data.as(principal)`, `db(Model).search()`, and the same test suite should pass against the new engine.

## Why Rust

- The rules that decide who sees which row are the most sensitive code. A Rust engine has no garbage collector pauses, is memory-safe, and is easier to review for injection bugs.
- Vector search, row filtering and SQL building are CPU-heavy at scale, and Rust is fast there.
- One engine can later serve other languages (Python, Go) through the same core.

## Architecture

```
TypeScript (npm: rowio)
  model(), createDataLayer(), data.as(principal), adapters
        │  napi-rs binding (prebuilt .node per platform)
        ▼
Rust engine (crate: rowio-core)
  ├─ policy: Where IR, principal, scopes
  ├─ sql: compile Where → parameterised SQL (policy always inside the query)
  ├─ store: Postgres + pgvector via a connection pool
  ├─ ledger: approvals state machine, audit log
  └─ embed: HTTP embedder (OpenAI-compatible), plus callback to a JS embedder
```

### Rules stay as JavaScript functions

Today a rule is a function: `read: (p) => isSupport(p) || { customerId: p.user.id }`. The function runs in JavaScript with the principal and returns a plain `Where` object. Only that object crosses into Rust, and Rust turns it into SQL. The rule never sees a row, and it cannot run queries. This keeps the API the same and keeps the security property: every row filter is compiled into the query itself.

Rules that look up data (a database call inside the rule) are not allowed. The engine rejects them.

### Safety rules kept in Rust

- Every read, search, update and delete goes through the compiler. No raw query path exists for agent calls.
- Values are always bound as parameters. Field names are checked against the model, never built from input.
- Updates that need atomicity use a conditional `UPDATE ... WHERE` in one statement, or a row lock in a transaction.
- Approvals are a state machine (pending, approved, granted, used, rejected, expired) with tests for each transition.

## Testing

- **Rust:** unit tests for the Where compiler, including generated-SQL snapshots, and property tests (random rules and principals must never return a row the rule forbids).
- **Integration:** the existing TypeScript suite runs against the native module, on Postgres 17 with pgvector.
- **Security regression tests:** the five broken-safeguard checks from the prototype stay in the suite.
- **CI:** build the native module for macOS arm64, macOS x64, Linux x64 and Linux arm64. Run the tests on each.

## Packaging

- `rowio` on npm: TypeScript code plus `optionalDependencies` for each platform's binary (the same method used by esbuild and SWC).
- A later WASM build may cover browsers and edge runtimes, which cannot load native modules.

## Milestones

1. **M0, setup (1 week):** install the Rust toolchain. Create `rowio-core` with the Where IR and SQL compiler, and tests for the compiler only.
2. **M1, store (2 weeks):** Postgres access, get/find/search/create/update/delete, pgvector search, atomic updates.
3. **M2, bindings (1 week):** napi-rs module. The TypeScript wrapper keeps the same API. The demo and tests run on it.
4. **M3, ledger (1 week):** approvals and audit log, same rules as the prototype.
5. **M4, release (1 week):** prebuilt binaries, CI matrix, npm package `rowio` 0.2.

Estimated effort: about 6 weeks for one engineer. Milestone 0 is small and can be checked first.

## Decisions needed

1. **Install Rust.** This needs `rustup` (or Homebrew). It writes to the Mac, so it needs your yes.
2. **Who owns the database connection?** Recommended: the Rust engine, so every query passes through it. This replaces the `pg` pool that users pass in today.
3. **Embeddings.** Recommended: HTTP embedder in Rust for production, and the JavaScript embedder kept for tests and demos. Running a local model inside Rust is possible but heavy, so it is out of scope for 0.2.
4. **Keep the same public API?** Recommended: yes, so the current demo and tests remain valid.

## Risks

- **Rule expressiveness.** Rules that need more than a `Where` object (for example, a check against another table) are not possible without a new design.
- **Binary size and build time.** Native builds for four platforms add CI time.
- **Two languages to maintain.** Each change touches the Rust engine and the TypeScript wrapper.
