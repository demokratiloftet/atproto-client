# Upstream baseline

This package targets mainline AT Protocol Spaces, which shipped on the live
network in December 2026 as part of `@atproto/pds@0.6.1` (proposal
[0016-permissioned-data](https://github.com/bluesky-social/proposals/tree/main/0016-permissioned-data)).

The schemas and credential flow in this package are written against:

- `@atproto/pds` ≥ `0.6.1`
- `@atproto/space` ≥ `0.1.0` (the client-side credential + HTTP message
  signature library)
- `@atproto/dev-env` ≥ `0.7.29` (the sandbox depends on this)

Mainline Spaces is a recent release and may still move. This file records
the specific minor versions this release was validated against; bump it
when a new client release pins against a newer baseline.

No live-PDS compatibility claim is made beyond the above. Local tests use
mocked responses; `test/sandbox.test.ts` runs an opt-in integration suite
against a real PDS when `TEST_SANDBOX_URL` is set.
