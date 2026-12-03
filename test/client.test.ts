import test from "node:test";
import assert from "node:assert/strict";
import { createAtprotoClient, parseSpace } from "../src/index.ts";
import type { RpcMethod, Session } from "../src/index.ts";

const owner = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const spaceType = "org.example.community";
const space = `at://${owner}/space/${spaceType}/volunteers`;
const session: Session = { did: owner, accessJwt: "synthetic-session" };
const options = {
  url: "http://pds.internal",
  publicOrigin: "https://pds.example",
  spaceType,
};

test("namespace is configurable but rejects foreign and malformed spaces before network access", async () => {
  assert.equal(parseSpace(space, spaceType).name, "volunteers");
  assert.throws(() => parseSpace(space, "other.example.community"));
  assert.throws(() => parseSpace("https://untrusted.example", spaceType));
  let calls = 0;
  const client = createAtprotoClient({
    ...options,
    fetchImpl: async () => {
      calls++;
      return Response.json({});
    },
  });
  await assert.rejects(
    client.credential(
      session,
      space.replace(spaceType, "other.example.community"),
    ),
    { status: 400 },
  );
  await assert.rejects(
    client.rpc("com.atproto.space.putRecord", { space: "bad" }, session),
    { status: 400 },
  );
  assert.equal(calls, 0);
});

test("spaceType is optional; omitting it allows standard calls but blocks Spaces calls", async () => {
  const client = createAtprotoClient({
    url: options.url,
    publicOrigin: options.publicOrigin,
    fetchImpl: async () =>
      Response.json({ records: [], cursor: undefined }, { status: 200 }),
  });
  await client.rpc(
    "com.atproto.repo.listRecords",
    { repo: owner, collection: "org.example.notice" },
    session,
  );
  await assert.rejects(
    client.rpc("com.atproto.space.putRecord", { space }, session),
    { status: 400, message: /spaceType is required/ },
  );
  await assert.rejects(client.credential(session, space), {
    status: 400,
    message: /spaceType is required/,
  });
});

test("write and delete use the caller's session and retain caller-defined record types", async () => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const client = createAtprotoClient({
    ...options,
    fetchImpl: async (input, init) => {
      calls.push({ url: String(input), init: init! });
      return Response.json(
        String(input).endsWith("putRecord")
          ? { cid: "test-cid", uri: "at://test/record" }
          : {},
      );
    },
  });
  const data = {
    space,
    repo: owner,
    collection: "org.example.notice",
    rkey: "welcome",
    record: { $type: "org.example.notice", text: "Hello" },
  };
  await client.rpc("com.atproto.space.putRecord", data, session);
  await client.rpc(
    "com.atproto.space.putRecord",
    { ...data, record: { ...data.record, text: "Updated" } },
    session,
  );
  await client.rpc(
    "com.atproto.space.deleteRecord",
    { space, repo: owner, collection: data.collection, rkey: data.rkey },
    session,
  );
  assert.equal(calls.length, 3);
  assert.equal(calls[0]!.init.method, "POST");
  assert.equal(
    new Headers(calls[0]!.init.headers).get("authorization"),
    "Bearer synthetic-session",
  );
  assert.deepEqual(JSON.parse(String(calls[0]!.init.body)), data);
  assert.equal(calls[0]!.init.redirect, "error");
});

test("identity fetch handler is used without forwarding an app's bearer token", async () => {
  const client = createAtprotoClient({
    ...options,
    fetchImpl: async () => {
      throw Error("Unexpected raw request");
    },
  });
  const oauth: Session = {
    did: owner,
    fetchHandler: async (path, init) => {
      assert.equal(path, "/xrpc/com.atproto.server.getSession");
      assert.equal(new Headers(init?.headers).get("authorization"), null);
      return Response.json({ did: owner, handle: "demo.example" });
    },
  };
  assert.equal(
    (await client.rpc("com.atproto.server.getSession", {}, oauth)).did,
    owner,
  );
});

test("credential exchange: delegation token, authorizeSpaceSync, and signed reads; revoked access is denied", async () => {
  let revoked = false;
  let delegations = 0;
  let lastReadHeaders: Headers | undefined;
  const client = createAtprotoClient({
    ...options,
    fetchImpl: async (input, init) => {
      const url = new URL(String(input));
      const headers = new Headers(init?.headers);
      if (url.pathname.endsWith("getDelegationToken")) {
        delegations++;
        return revoked
          ? Response.json(
              { error: "AccountNotAuthorized", message: "private details" },
              { status: 403 },
            )
          : Response.json({ token: "delegation" });
      }
      if (url.pathname.endsWith("authorizeSpaceSync")) {
        assert.equal(headers.get("authorization"), "Bearer synthetic-session");
        const body = JSON.parse(String(init?.body));
        assert.equal(body.space, space);
        assert.equal(body.delegationToken, "delegation");
        assert.match(body.credentialKey, /^did:key:z/);
        return Response.json({
          credential: "space-credential-jwt",
          spaceRev: "rev-1",
        });
      }
      // Space read
      lastReadHeaders = headers;
      assert.equal(url.searchParams.get("space"), space);
      return Response.json({
        records: [
          {
            collection: "org.example.notice",
            rkey: "welcome",
            cid: "cid",
            value: { text: "Hello" },
          },
        ],
      });
    },
  });
  const read = await client.credential(session, space);
  const page = await read("com.atproto.space.listRecords", {
    repo: owner,
    collection: "org.example.notice",
  });
  assert.equal(page.records.length, 1);
  // Verify signed-read headers conform to the Atproto-Space-Credential scheme
  // and the RFC 9421 HTTP message signature bindings.
  assert.equal(
    lastReadHeaders!.get("authorization"),
    "Atproto-Space-Credential space-credential-jwt",
  );
  assert.equal(lastReadHeaders!.get("atproto-space-audience"), owner);
  assert.match(lastReadHeaders!.get("signature-input")!, /^sig=/);
  assert.match(lastReadHeaders!.get("signature")!, /^sig=:/);
  // Credential belongs to this space only.
  await assert.rejects(
    read("com.atproto.space.listRecords", {
      space: space.replace("volunteers", "elsewhere"),
    }),
    { status: 400 },
  );
  revoked = true;
  await assert.rejects(client.credential(session, space), {
    status: 403,
    message: "PDS refused the request",
  });
  assert.equal(delegations, 2);
});

test("an outsider denied during credential exchange cannot read data", async () => {
  let calls = 0;
  const client = createAtprotoClient({
    ...options,
    fetchImpl: async () => {
      calls++;
      return calls === 1
        ? Response.json({ token: "delegation" })
        : Response.json({ error: "NotAuthorized" }, { status: 403 });
    },
  });
  await assert.rejects(
    client.credential(
      { did: "outsider", accessJwt: "synthetic-outsider" },
      space,
    ),
    { status: 403 },
  );
  assert.equal(calls, 2);
});

test("malformed, oversized, failed and offline responses are rejected", async () => {
  const cases: [RpcMethod, unknown][] = [
    ["com.atproto.server.createSession", { did: "reader" }],
    ["com.atproto.space.getDelegationToken", { token: null }],
    ["com.atproto.space.authorizeSpaceSync", { credential: 123 }],
    [
      "com.atproto.space.listRecords",
      { records: [{ collection: "x", rkey: "x", value: {}, cid: null }] },
    ],
    ["com.atproto.space.getSpace", { space: "at://x", policy: {} }],
    ["com.atproto.memberspace.listMembers", { members: [{ did: "x" }] }],
    ["com.atproto.space.putRecord", { cid: "cid" }],
  ];
  for (const [method, value] of cases) {
    const client = createAtprotoClient({
      ...options,
      fetchImpl: async () => Response.json(value),
    });
    await assert.rejects(client.rpc(method), { status: 502 });
  }
  for (const response of [
    new Response("not JSON"),
    new Response("x".repeat(1024 * 1024 + 1)),
  ]) {
    const client = createAtprotoClient({
      ...options,
      fetchImpl: async () => response,
    });
    await assert.rejects(client.rpc("com.atproto.server.getSession"), {
      status: 502,
    });
  }
  const expired = createAtprotoClient({
    ...options,
    fetchImpl: async () =>
      Response.json(
        { error: "ExpiredToken", message: "private detail" },
        { status: 401 },
      ),
  });
  await assert.rejects(expired.rpc("com.atproto.server.getSession"), {
    status: 401,
    message: "Sign in again",
  });
  const offline = createAtprotoClient({
    ...options,
    fetchImpl: async () => {
      throw new TypeError("Network unavailable");
    },
  });
  await assert.rejects(
    offline.credential(session, space),
    /Network unavailable/,
  );
});
