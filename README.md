# atproto-client

Server-side TypeScript client for the AT Protocol. Covers standard
`server` and `repo` methods and the Spaces alpha extensions (`space`,
`simplespace`). Ships only the public surface named in `src/index.ts`.
Private package.

## Install

Build the tarball:

```sh
pnpm install --frozen-lockfile
pnpm check
pnpm pack --pack-destination artifacts
```

Install the resulting tarball into another project:

```sh
npm install --ignore-scripts --no-package-lock path/to/atproto-client-*.tgz
```

## Use

```ts
import { createAtprotoClient, type Session } from "atproto-client";

const client = createAtprotoClient({
  url: "https://pds.example",
  publicOrigin: "https://pds.example",
  spaceType: "org.example.community", // optional; required only for Spaces calls
});

const session: Session = { did: user.did, fetchHandler: user.fetchHandler };
const space = `at://${ownerDid}/space/org.example.community/volunteers`;

const read = await client.credential(session, space);
const page = await read("com.atproto.space.listRecords", { limit: 100 });
```

Obtain a fresh `read` for every request. Do not cache or reuse it.

For writes and non-Spaces calls, use `client.rpc(method, data?, session?)`.
The client picks GET or POST from the method name — callers don't specify.

```ts
// Standard: log in with a handle and password.
const session = await client.rpc("com.atproto.server.createSession", {
  identifier: "user.test",
  password: "...",
});

// Spaces: write a record on the caller's behalf.
await client.rpc(
  "com.atproto.space.putRecord",
  {
    space,
    repo: session.did,
    collection: "org.example.notice",
    rkey: "welcome",
    record: { $type: "org.example.notice", text: "Volunteer meeting" },
  },
  session,
);
```

JSDoc on each exported symbol documents the full surface. See `src/index.ts`
for the authoritative list; `test/surface.test.ts` enforces it.

## Compatibility

- Node 24.17.x, pnpm 11.8.0
- Supports `did:plc:` space owners only (Spaces alpha contract)
- Responses are validated with zod, capped at 1 MiB and 10 s, redirects
  disabled
- Thrown errors carry `.status` (400/401/403/429/502) and a sanitised `.code`
- Pinned to the exact Spaces alpha contract documented in
  [PROVENANCE.md](PROVENANCE.md)

Not covered: federation, encryption, record schema validation, membership
policy, cursor pagination orchestration, credential persistence, response
caching, retries. The caller owns these concerns.

## License

[MIT](LICENSE).
