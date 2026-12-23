# Contributing

Rowio is at an early stage, so please open an issue before a large change.

1. Install with `npm install`.
2. Make your change, with a test. A change to policies, scopes or approvals needs a test that fails without it.
3. Run `npm test`, `npm run typecheck` and `npm run check:package`.

The concurrency tests need Postgres. The [README](README.md#tests) shows how to start one. GitHub runs them on every pull request, except the local model test, which you turn on with `TEST_MODEL=1`.
