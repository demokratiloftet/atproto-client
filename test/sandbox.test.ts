// Opt-in integration tests against a running atproto-sandbox PDS. Skipped
// unless TEST_SANDBOX_URL is set (e.g. http://127.0.0.1:2583). CI sets it
// after starting the sandbox; local runs skip by default so `pnpm test`
// stays fast and Docker-free.
import test from "node:test";
import assert from "node:assert/strict";
import { createAtprotoClient, type Session } from "../src/index.ts";

const pdsUrl = process.env.TEST_SANDBOX_URL;

const run = pdsUrl ? test : test.skip;

const fixtureHandle = "organiser.test";
const fixturePassword = "local-sandbox-only";

async function newSession(client: ReturnType<typeof createAtprotoClient>) {
  const result = await client.rpc("com.atproto.server.createSession", {
    identifier: fixtureHandle,
    password: fixturePassword,
  });
  return {
    did: result.did,
    accessJwt: result.accessJwt,
  } satisfies Session;
}

run(
  "sandbox: createSession returns a session matching the fixture",
  async () => {
    const client = createAtprotoClient({
      url: pdsUrl!,
      publicOrigin: pdsUrl!,
    });
    const session = await newSession(client);
    assert.ok(session.did.startsWith("did:plc:"));
    assert.ok(session.accessJwt && session.accessJwt.length > 10);
  },
);

run("sandbox: createSession rejects bad credentials with 401", async () => {
  const client = createAtprotoClient({
    url: pdsUrl!,
    publicOrigin: pdsUrl!,
  });
  await assert.rejects(
    client.rpc("com.atproto.server.createSession", {
      identifier: fixtureHandle,
      password: "wrong-password",
    }),
    { status: 401 },
  );
});

run(
  "sandbox: getSession returns the same account as createSession",
  async () => {
    const client = createAtprotoClient({
      url: pdsUrl!,
      publicOrigin: pdsUrl!,
    });
    const session = await newSession(client);
    const current = await client.rpc(
      "com.atproto.server.getSession",
      {},
      session,
    );
    assert.equal(current.did, session.did);
    assert.equal(current.handle, fixtureHandle);
  },
);

run("sandbox: getSession without a session fails with 401", async () => {
  const client = createAtprotoClient({
    url: pdsUrl!,
    publicOrigin: pdsUrl!,
  });
  await assert.rejects(client.rpc("com.atproto.server.getSession", {}), {
    status: 401,
  });
});

run(
  "sandbox: standard repo round-trip — createRecord, getRecord, deleteRecord",
  async () => {
    const client = createAtprotoClient({
      url: pdsUrl!,
      publicOrigin: pdsUrl!,
    });
    const session = await newSession(client);
    const collection = "org.example.standard.note";
    const rkey = "welcome";
    try {
      const created = await client.rpc(
        "com.atproto.repo.createRecord",
        {
          repo: session.did,
          collection,
          rkey,
          record: { $type: collection, text: "Hello from standard CRUD" },
        },
        session,
      );
      assert.ok(created.uri.startsWith(`at://${session.did}/${collection}/`));
      const got = await client.rpc(
        "com.atproto.repo.getRecord",
        { repo: session.did, collection, rkey },
        session,
      );
      assert.equal(
        (got.value as { text: string }).text,
        "Hello from standard CRUD",
      );
    } finally {
      await client
        .rpc(
          "com.atproto.repo.deleteRecord",
          { repo: session.did, collection, rkey },
          session,
        )
        .catch(() => {});
    }
  },
);

run(
  "sandbox: session lifecycle — refreshSession and deleteSession",
  async () => {
    const client = createAtprotoClient({
      url: pdsUrl!,
      publicOrigin: pdsUrl!,
    });
    // createSession returns both accessJwt and refreshJwt.
    const created = await client.rpc("com.atproto.server.createSession", {
      identifier: fixtureHandle,
      password: fixturePassword,
    });
    assert.ok(created.refreshJwt);
    // refreshSession must be called with the refresh JWT, not the access JWT.
    const refreshed = await client.rpc(
      "com.atproto.server.refreshSession",
      {},
      { did: created.did, accessJwt: created.refreshJwt! },
    );
    assert.equal(refreshed.did, created.did);
    assert.ok(refreshed.accessJwt);
    // deleteSession also takes the refresh JWT and clears the session server-side.
    await client.rpc(
      "com.atproto.server.deleteSession",
      {},
      { did: refreshed.did, accessJwt: refreshed.refreshJwt! },
    );
  },
);

run("sandbox: repo.listRecords works on a known collection", async () => {
  const client = createAtprotoClient({
    url: pdsUrl!,
    publicOrigin: pdsUrl!,
  });
  const session = await newSession(client);
  // listRecords against the caller's own repo; even an empty collection
  // returns a valid shape (records: []).
  const page = await client.rpc(
    "com.atproto.repo.listRecords",
    { repo: session.did, collection: "app.bsky.feed.post" },
    session,
  );
  assert.ok(Array.isArray(page.records));
});

run(
  "sandbox: Spaces round-trip — create, add member, write record, read via credential",
  async () => {
    const spaceType = "org.example.integration";
    const client = createAtprotoClient({
      url: pdsUrl!,
      publicOrigin: pdsUrl!,
      spaceType,
    });
    const organiser = await newSession(client);
    const issuer = await client.rpc("com.atproto.server.createSession", {
      identifier: "issuer.test",
      password: fixturePassword,
    });
    const { space } = await client.rpc(
      "com.atproto.space.createSpace",
      {
        spaceType,
        policy: {
          $type: "com.atproto.memberspace.policy",
          publicRead: false,
          publicWrite: false,
          publishPolicy: false,
          publishMembers: false,
        },
      },
      organiser,
    );
    try {
      assert.ok(space.startsWith(`at:space/${organiser.did}/${spaceType}/`));
      await client.rpc(
        "com.atproto.memberspace.putMembers",
        {
          space,
          members: [{ did: issuer.did, read: true, write: true }],
        },
        organiser,
      );
      const members = await client.rpc(
        "com.atproto.memberspace.listMembers",
        { space },
        organiser,
      );
      assert.ok(
        members.members.some((m) => m.did === issuer.did && m.read && m.write),
      );
      await client.rpc(
        "com.atproto.space.putRecord",
        {
          space,
          repo: organiser.did,
          collection: "org.example.integration.note",
          rkey: "welcome",
          record: {
            $type: "org.example.integration.note",
            text: "Hello from integration test",
          },
        },
        organiser,
      );
      const read = await client.credential(organiser, space);
      const page = await read("com.atproto.space.listRecords", {
        repo: organiser.did,
      });
      assert.ok(
        page.records.some(
          (r) =>
            r.rkey === "welcome" &&
            r.collection === "org.example.integration.note",
        ),
      );
    } finally {
      await client
        .rpc("com.atproto.space.deleteSpace", { space }, organiser)
        .catch(() => {});
    }
  },
);
