# atproto-client

Server-side TypeScript client for the AT Protocol. Covers standard
`server` and `repo` methods and the mainline Spaces extensions (`space`,
`memberspace`). Ships only the public surface named in `src/index.ts`.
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

// Reads of private space data go through a credential that binds a
// fresh P-256 keypair to the current audience. Each returned `read`
// signs its requests with that keypair (RFC 9421 HTTP message
// signatures, as the mainline AT Protocol Spaces spec requires).
const read = await client.credential(session, space);
const page = await read("com.atproto.space.listRecords", {
  repo: ownerDid,
  limit: 100,
});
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

// Create a member-managed space, add a member, then write a record.
const { space } = await client.rpc(
  "com.atproto.space.createSpace",
  {
    spaceType: "org.example.community",
    policy: {
      $type: "com.atproto.memberspace.policy",
      publicRead: false,
      publicWrite: false,
    },
  },
  session,
);

await client.rpc(
  "com.atproto.memberspace.putMembers",
  {
    space,
    members: [{ did: friendDid, read: true, write: true }],
  },
  session,
);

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
- Tracks mainline AT Protocol Spaces (upstream `@atproto/pds@0.6.1`+,
  released 2026-12-01). Spaces is a recent upstream feature and may
  evolve in near-term releases; pin a minor version if you need stability.
- `did:plc:` space authorities only
- Responses are validated with zod, capped at 1 MiB and 10 s, redirects
  disabled
- Thrown errors carry `.status` (400/401/403/429/502) and a sanitised `.code`

Not covered: federation, encryption, record schema validation, membership
policy for managed spaces, cursor pagination orchestration, credential
persistence, response caching, retries. The caller owns these concerns.

## License

[MIT](LICENSE).
