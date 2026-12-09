# atproto-client

Server-side TypeScript client for the AT Protocol. Covers standard
`server` and `repo` methods and the mainline Spaces extensions (`space`,
`memberspace`). Ships only the public surface named in `src/index.ts`.
Private package.

## Install

After cloning, run once to install deps and enable the shared git hooks:

```sh
pnpm setup
```

Day-to-day:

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

`client.rpc(method, data?, session?)` is the single entry point for every
call. The client picks GET or POST from the method name; callers don't
specify.

### Minimal standard flow: login, write, read, logout

```ts
import { createAtprotoClient } from "atproto-client";

const client = createAtprotoClient({
  url: "https://pds.example",
});

// Log in.
const session = await client.rpc("com.atproto.server.createSession", {
  identifier: "user.test",
  password: "...",
});

// Write a record.
const { uri } = await client.rpc(
  "com.atproto.repo.createRecord",
  {
    repo: session.did,
    collection: "org.example.note",
    rkey: "welcome",
    record: { $type: "org.example.note", text: "Hello" },
  },
  session,
);

// Read it back.
const record = await client.rpc(
  "com.atproto.repo.getRecord",
  { repo: session.did, collection: "org.example.note", rkey: "welcome" },
  session,
);

// Log out — the refresh JWT, not the access JWT.
await client.rpc(
  "com.atproto.server.deleteSession",
  {},
  { did: session.did, accessJwt: session.refreshJwt },
);
```

### Spaces: closed groups with signed reads

A Space is an AT Protocol record store with a membership policy (currently
`personalspace`, `memberspace`, or `managedspace`). Writes go through
`client.rpc`; reads of private data go through a credential that signs
each request.

```ts
const client = createAtprotoClient({
  url: "https://pds.example",
  spaceType: "org.example.community", // required for Spaces calls
});

// Create a member-managed space; add a member.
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
  { space, members: [{ did: friendDid, read: true, write: true }] },
  session,
);

// Write a record in the space.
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

// Read private space records. Each `credential()` call binds a fresh
// P-256 keypair and returns a `read` that signs its requests with it
// (RFC 9421 HTTP message signatures).
const read = await client.credential(session, space);
const page = await read("com.atproto.space.listRecords", {
  repo: session.did,
  limit: 100,
});
```

Obtain a fresh `read` for every request. Do not cache or reuse it.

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
