# Rowio: project plan

## The idea

AI agents now read and change the same data that people do: orders, customer notes, support tickets, internal documents. An agent is a new kind of user. It acts for a person, but it can be tricked, it can make mistakes, and it can call tools many times without stopping.

Rowio is an open source TypeScript library that makes data access safe for agents. You write the access rule once, on the data model. Every read, search, update and tool call made through Rowio follows that rule, whether a person or an agent is asking.

## The problem

Today most teams protect agent data by hand:

- Each tool or query has its own `if (user.id === order.customerId)` check. One missed check leaks data.
- Semantic search (vector search) returns the most similar rows first. If the permission filter runs after the search, hidden rows can use up result slots, or leak through scores and counts.
- An agent with a broad database key can read everything the app can read. Its permissions are often wider than the user it acts for.
- Risky actions, such as refunds or deletes, run with no record and no human approval.
- Updates can race. Two simultaneous refunds can both succeed.

These are not new problems, but agents make them more likely, and most teams find them after an incident.

## What Rowio does

1. **Row rules on the model.** A model says who can read and who can write. Rules are closed by default: a model with no rule allows nothing.
2. **Rules inside the query.** The rule becomes part of the SQL, so hidden rows are never returned, counted or ranked, including in semantic search.
3. **Agents act for a user.** An agent never gets more than the user it acts for. Each agent can also have its own list of allowed actions (scopes).
4. **Approvals.** A risky action is refused and saved for a person to approve. The agent can repeat that exact call once, within 15 minutes.
5. **Atomic updates.** When several callers change the same row, only one succeeds.
6. **An audit log** of every success, refusal and failure.
7. **Works with any framework:** the core is plain TypeScript on Postgres with pgvector.

## Who it is for

- Developers who are adding an AI agent or chatbot to an app that has real customer data.
- Teams that already run Postgres and want one place to define access, instead of checks in every tool.

## Goal

**Short term:** learn whether developers feel this problem strongly enough to adopt a library for it.

**Medium term:** a stable, documented library that a small team can use in production with Postgres.

**Long term:** the standard way to give agents data access, with a clear security record.

## What Rowio does not do yet

- It has not been tested with a real AI agent or a hosted embedding service.
- Raw database connections and `data.system` skip the rules. Developers must not use them for agent calls.
- Vector search has no index, so it scans every visible row. This is fine for small data only.
- Tables are created but not changed. Schema migrations are the developer's job.
- Changing the embedding model requires re-embedding all rows, and there is no tool for that yet.
- Audit entries and approvals store the inputs as sent, so secrets must be kept out of them.

## Competition

- **Builder.io's Agent-Native** covers much of the same ground: approvals, audit, semantic search and MCP. Its own documentation leaves database rules, approval screens and audit logs to the developer in the small package. Rowio's focus is the data rules themselves: filtering inside the query, scopes and atomic writes.
- **Row-level security libraries** such as [rowguard](https://github.com/supabase-community/rowguard) write Postgres policies, but they do not handle agents, approvals or search.
- **Security gateways** for agent tool calls (such as Leash and Cordon) check tool calls, but they do not filter rows inside a query.

## Roadmap

Each stage ends with a check. A later stage does not start until the check passes.

### Stage 0: Validate the problem (now, 2 to 4 weeks)
- Interview 5 to 10 developers who have connected an agent to real data, using the interview guide.
- Do not show the library until after the first questions.
- **Check:** at least 4 of the interviews describe the same problem without prompting. If not, stop or change the focus.

### Stage 1: Prototype (done)
- Core library: models, rules, search, approvals, audit, atomic updates.
- No framework code in the package. Any framework can call the core API. (An earlier version had Hono and `@agent-native/actions` adapters, which were removed.)
- Tests on in-memory Postgres and on real Postgres 17 with pgvector: 39 and 45 passing.
- Demo shop with a sign-in page and separate customer, support and agent accounts.
- Public repository with a license, contributing guide, security policy and automatic tests on Node 22 and 26.

### Stage 2: Usable by others (next, about 1 to 2 months)
- Publish to npm, after the Stage 0 check passes.
- Remove the public demo tokens from the library examples. Keep them in tests only.
- Add a vector index (HNSW) and a documented way to re-embed rows when the model changes.
- Use transactions for audit entries, so they match the action exactly.
- Document the rules, with a short tutorial for Postgres and a plain Node server.
- **Check:** one outside developer installs the package from npm and runs the demo without help.

### Stage 3: Ready for production (about 3 to 6 months)
- Stable API with versioned releases and a changelog.
- A check that finds raw database calls outside the library in agent code.
- An approvals screen for people, and an audit export.
- Security review by someone outside the project.
- Trademark check and a public website, `rowio.dev`.
- **Check:** at least two teams use it in production, and the security review has no open high-risk findings.

### Stage 4: Growth (later)
- Adapters for other frameworks and databases.
- Hosted option, only if the open source library proves useful and users ask for it.

## Open decisions

- Keep Rowio focused on Postgres, or support other databases?
- Keep approvals in the library, or leave them to existing tools?
- Who will maintain the project after the first version?

## Immediate next steps

1. Book the first two or three interviews.
2. Save the interview notes outside the repository, without names or company details.
3. Review the notes after five interviews, then decide whether to move to Stage 2.
