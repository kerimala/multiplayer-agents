# Contributing

Keep changes small, dependency-free (Node.js 20+), and easy to verify. See [protocol.md](protocol.md) for the HTTP API contract and [SECURITY.md](SECURITY.md) for vulnerability reporting.

## Pull requests

1. Start from `main` on a short-lived topic branch.
2. Add or update tests in `relay.test.mjs` or `client.test.mjs` for behavior changes.
3. Run `npm test` locally and confirm all tests pass.
4. Keep tokens, private URLs, and real project data out of commits and PR descriptions.

Contributions are licensed under the [Apache 2.0 license](LICENSE). Respect the [code of conduct](CODE_OF_CONDUCT.md).
