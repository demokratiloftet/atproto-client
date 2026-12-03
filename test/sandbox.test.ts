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
