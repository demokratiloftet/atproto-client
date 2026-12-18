import test from "node:test";
import assert from "node:assert/strict";
import { createAtprotoClient, parseSpace } from "../src/index.ts";
import type { RpcMethod, Session } from "../src/index.ts";

const owner = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const spaceType = "org.example.community";
const space = `at:space/${owner}/${spaceType}/volunteers`;
const session: Session = { did: owner, accessJwt: "synthetic-session" };
const options = {
  url: "https://pds.internal",
  spaceType,
};

test("createAtprotoClient throws PdsError (not TypeError) on malformed url", () => {
  assert.throws(() => createAtprotoClient({ url: "not-a-url" }), {
    status: 400,
    message: /Invalid PDS URL/,
  });
  assert.throws(() => createAtprotoClient({ url: "" }), {
    status: 400,
    message: /Invalid PDS URL/,
  });
});

test("createAtprotoClient accepts http and https origins; rejects credentials, path, query and fragment", () => {
  // http is accepted so sandbox / local dev work without ceremony. Deployment
  // infrastructure enforces TLS in production.
  createAtprotoClient({ url: "http://127.0.0.1:2583" });
  createAtprotoClient({ url: "https://pds.example" });
  assert.throws(
    () => createAtprotoClient({ url: "https://user:pw@pds.example" }),
    { status: 400 },
  );
  assert.throws(
    () => createAtprotoClient({ url: "https://pds.example/base" }),
    { status: 400 },
  );
  assert.throws(() => createAtprotoClient({ url: "https://pds.example?k=v" }), {
    status: 400,
  });
  assert.throws(() => createAtprotoClient({ url: "ftp://pds.example" }), {
    status: 400,
  });
});

test("parseSpace distinguishes malformed URI from namespace mismatch", () => {
  assert.throws(() => parseSpace("https://untrusted.example", spaceType), {
    message: /Malformed space URI/,
  });
  assert.throws(() => parseSpace(space, "other.example.community"), {
    message: /namespace does not match/,
  });
});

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

test("fetchHandler takes precedence over accessJwt; Bearer is not forwarded", async () => {
  // A caller that passes BOTH accessJwt and fetchHandler should not get a
  // Bearer header stapled on top of the fetchHandler's own auth — otherwise
  // two auth layers would conflict.
  const client = createAtprotoClient({
    ...options,
    fetchImpl: async () => {
      throw Error("Unexpected raw request");
    },
  });
  const hybrid: Session = {
    did: owner,
    accessJwt: "should-not-be-forwarded",
    fetchHandler: async (_path, init) => {
      assert.equal(new Headers(init?.headers).get("authorization"), null);
      return Response.json({ did: owner, handle: "demo.example" });
    },
  };
  await client.rpc("com.atproto.server.getSession", {}, hybrid);
});

test("undefined and null query params are skipped, not coerced to strings", async () => {
  let seen: URL | undefined;
  const client = createAtprotoClient({
    ...options,
    fetchImpl: async (input) => {
      seen = new URL(String(input));
      return Response.json({ records: [], cursor: undefined });
    },
  });
  await client.rpc(
    "com.atproto.repo.listRecords",
    {
      repo: owner,
      collection: "org.example.notice",
      cursor: undefined,
      limit: null,
    },
    session,
  );
  assert.equal(seen!.searchParams.get("cursor"), null);
  assert.equal(seen!.searchParams.get("limit"), null);
  assert.equal(seen!.searchParams.get("repo"), owner);
});

test("procedure body larger than 1 MiB is rejected before send", async () => {
  const client = createAtprotoClient({
    ...options,
    fetchImpl: async () => {
      throw Error("Should not reach network");
    },
  });
  // 1 MiB of text; the JSON wrapping pushes it just over the cap.
  const big = "x".repeat(1024 * 1024);
  await assert.rejects(
    client.rpc(
      "com.atproto.repo.createRecord",
      {
        repo: owner,
        collection: "org.example.note",
        record: { $type: "org.example.note", text: big },
      },
      session,
    ),
    { status: 400, message: /Request body too large/ },
  );
});

test("non-serialisable procedure body (cycle) is rejected before send", async () => {
  const client = createAtprotoClient({
    ...options,
    fetchImpl: async () => {
      throw Error("Should not reach network");
    },
  });
  const cyclic: Record<string, unknown> = { $type: "org.example.note" };
  cyclic.self = cyclic;
  await assert.rejects(
    client.rpc(
      "com.atproto.repo.createRecord",
      {
        repo: owner,
        collection: "org.example.note",
        record: cyclic,
      },
      session,
    ),
    { status: 400, message: /not serialisable/ },
  );
});

test("standard flow: refreshSession, repo CRUD, and deleteSession pick correct methods and bodies", async () => {
  const calls: Array<{ url: string; method: string; body: string | null }> = [];
  const client = createAtprotoClient({
    ...options,
    fetchImpl: async (input, init) => {
      const url = new URL(String(input));
      calls.push({
        url: url.pathname + url.search,
        method: init?.method ?? "GET",
        body: init?.body ? String(init.body) : null,
      });
      if (url.pathname.endsWith("refreshSession"))
        return Response.json({
          did: owner,
          handle: "member.test",
          accessJwt: "fresh-access",
          refreshJwt: "fresh-refresh",
        });
      if (url.pathname.endsWith("createRecord"))
        return Response.json({ uri: "at://" + owner + "/x/y", cid: "cid-1" });
      if (url.pathname.endsWith("getRecord"))
        return Response.json({
          uri: "at://" + owner + "/x/y",
          cid: "cid-1",
          value: { text: "hello" },
        });
      if (url.pathname.endsWith("deleteRecord")) return Response.json({});
      if (url.pathname.endsWith("deleteSession")) return Response.json({});
      throw new Error("Unexpected URL: " + url.pathname);
    },
  });
  const refreshed = await client.rpc(
    "com.atproto.server.refreshSession",
    {},
    { did: owner, accessJwt: "old-refresh" },
  );
  assert.equal(refreshed.accessJwt, "fresh-access");
  const created = await client.rpc(
    "com.atproto.repo.createRecord",
    {
      repo: owner,
      collection: "org.example.note",
      record: { text: "hello" },
    },
    { did: owner, accessJwt: "fresh-access" },
  );
  assert.ok(created.uri.startsWith("at://"));
  const fetched = await client.rpc(
    "com.atproto.repo.getRecord",
    { repo: owner, collection: "org.example.note", rkey: "y" },
    { did: owner, accessJwt: "fresh-access" },
  );
  assert.equal(fetched.value.text, "hello");
  await client.rpc(
    "com.atproto.repo.deleteRecord",
    { repo: owner, collection: "org.example.note", rkey: "y" },
    { did: owner, accessJwt: "fresh-access" },
  );
  await client.rpc(
    "com.atproto.server.deleteSession",
    {},
    { did: owner, accessJwt: "fresh-refresh" },
  );
  // Assertions on request shape.
  assert.equal(calls[0]!.method, "POST"); // refreshSession
  assert.equal(calls[1]!.method, "POST"); // createRecord
  assert.equal(calls[2]!.method, "GET"); // getRecord
  assert.match(calls[2]!.url, /collection=org\.example\.note/);
  assert.equal(calls[3]!.method, "POST"); // deleteRecord
  assert.equal(calls[4]!.method, "POST"); // deleteSession
  // Procedures with empty data send no request body — some PDS reject `{}`.
  assert.equal(calls[4]!.body, null);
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

test("describeServer returns public server metadata without auth", async () => {
  const client = createAtprotoClient({
    ...options,
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      assert.ok(url.pathname.endsWith("describeServer"));
      return Response.json({
        did: "did:plc:service",
        availableUserDomains: [".test"],
        inviteCodeRequired: true,
      });
    },
  });
  const info = await client.rpc("com.atproto.server.describeServer");
  assert.equal(info.did, "did:plc:service");
  assert.equal(info.inviteCodeRequired, true);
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
    ["com.atproto.server.refreshSession", { did: "x" }],
    ["com.atproto.repo.createRecord", { cid: "cid" }],
    ["com.atproto.repo.putRecord", { uri: "not-an-at-uri", cid: "cid" }],
    ["com.atproto.repo.getRecord", { uri: "at://x", value: null }],
    ["com.atproto.server.describeServer", { did: null }],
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

test("uploadBlob posts raw bytes with the caller-provided mime and returns the blob ref", async () => {
  const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]); // JPEG magic
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const client = createAtprotoClient({
    ...options,
    fetchImpl: async (input, init) => {
      calls.push({ url: String(input), init: init! });
      return Response.json({
        blob: {
          $type: "blob",
          ref: { $link: "bafy-synthetic" },
          mimeType: "image/jpeg",
          size: bytes.length,
        },
      });
    },
  });
  const blob = await client.uploadBlob(bytes, "image/jpeg", session);
  assert.equal(calls.length, 1);
  assert.ok(calls[0]!.url.endsWith("/xrpc/com.atproto.repo.uploadBlob"));
  assert.equal(calls[0]!.init.method, "POST");
  assert.equal(
    new Headers(calls[0]!.init.headers).get("content-type"),
    "image/jpeg",
  );
  assert.equal(
    new Headers(calls[0]!.init.headers).get("authorization"),
    "Bearer synthetic-session",
  );
  assert.equal(calls[0]!.init.redirect, "error");
  assert.equal(blob.$type, "blob");
  assert.equal(blob.ref.$link, "bafy-synthetic");
  assert.equal(blob.mimeType, "image/jpeg");
  assert.equal(blob.size, bytes.length);
});

test("uploadBlob routes through fetchHandler and omits Bearer when one is supplied", async () => {
  const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]); // PNG magic
  const handlerCalls: Array<{ path: string; init: RequestInit }> = [];
  const client = createAtprotoClient({
    ...options,
    fetchImpl: async () => {
      throw Error("Unexpected raw request");
    },
  });
  const fetchHandler = async (path: string, init?: RequestInit) => {
    handlerCalls.push({ path, init: init! });
    return Response.json({
      blob: {
        $type: "blob",
        ref: { $link: "bafy-handler" },
        mimeType: "image/png",
        size: bytes.length,
      },
    });
  };
  await client.uploadBlob(bytes, "image/png", {
    did: owner,
    accessJwt: "ignored",
    fetchHandler,
  });
  assert.equal(handlerCalls.length, 1);
  assert.ok(
    handlerCalls[0]!.path.endsWith("/xrpc/com.atproto.repo.uploadBlob"),
  );
  assert.equal(
    new Headers(handlerCalls[0]!.init.headers).get("authorization"),
    null,
  );
});

test("uploadBlob rejects empty bytes, malformed mime, and sessions without credentials", async () => {
  const client = createAtprotoClient({
    ...options,
    fetchImpl: async () => {
      throw Error("Should not reach network");
    },
  });
  await assert.rejects(
    client.uploadBlob(new Uint8Array(0), "image/jpeg", session),
    { status: 400, message: /empty/ },
  );
  await assert.rejects(
    client.uploadBlob(new Uint8Array([1]), "not a mime", session),
    { status: 400, message: /mime/ },
  );
  await assert.rejects(
    client.uploadBlob(new Uint8Array([1]), "image/jpeg", { did: owner }),
    { status: 400, message: /Session/ },
  );
});

test("uploadBlob maps PDS 4xx to a sanitised error and rejects malformed responses as 502", async () => {
  const bytes = new Uint8Array([1, 2, 3]);
  const unauthorized = createAtprotoClient({
    ...options,
    fetchImpl: async () =>
      Response.json({ error: "ExpiredToken" }, { status: 401 }),
  });
  await assert.rejects(unauthorized.uploadBlob(bytes, "image/jpeg", session), {
    status: 401,
    message: "Sign in again",
  });
  const malformed = createAtprotoClient({
    ...options,
    fetchImpl: async () => Response.json({ blob: { $type: "not-blob" } }),
  });
  await assert.rejects(malformed.uploadBlob(bytes, "image/jpeg", session), {
    status: 502,
  });
});

test("uploadBlob rejects a mime outside allowedMimeTypes with status 415, before network", async () => {
  let called = 0;
  const client = createAtprotoClient({
    ...options,
    fetchImpl: async () => {
      called++;
      throw Error("should not reach network");
    },
  });
  await assert.rejects(
    client.uploadBlob(new Uint8Array([1, 2, 3]), "image/gif", session, {
      allowedMimeTypes: ["image/jpeg", "image/png", "image/webp"],
    }),
    { status: 415, message: /mime/ },
  );
  assert.equal(called, 0);
});

test("uploadBlob accepts a mime in the allowedMimeTypes list", async () => {
  const bytes = new Uint8Array([0xff, 0xd8, 0xff]);
  const client = createAtprotoClient({
    ...options,
    fetchImpl: async () =>
      Response.json({
        blob: {
          $type: "blob",
          ref: { $link: "ok" },
          mimeType: "image/jpeg",
          size: bytes.length,
        },
      }),
  });
  const blob = await client.uploadBlob(bytes, "image/jpeg", session, {
    allowedMimeTypes: ["image/jpeg", "image/png"],
  });
  assert.equal(blob.mimeType, "image/jpeg");
});

test("uploadBlob rejects bytes larger than maxBytes with status 413, before network", async () => {
  let called = 0;
  const client = createAtprotoClient({
    ...options,
    fetchImpl: async () => {
      called++;
      throw Error("should not reach network");
    },
  });
  await assert.rejects(
    client.uploadBlob(new Uint8Array(1001), "image/jpeg", session, {
      maxBytes: 1000,
    }),
    { status: 413, message: /too large/ },
  );
  assert.equal(called, 0);
});

test("uploadBlob accepts bytes exactly at maxBytes", async () => {
  const bytes = new Uint8Array(1000);
  const client = createAtprotoClient({
    ...options,
    fetchImpl: async () =>
      Response.json({
        blob: {
          $type: "blob",
          ref: { $link: "ok" },
          mimeType: "image/jpeg",
          size: bytes.length,
        },
      }),
  });
  const blob = await client.uploadBlob(bytes, "image/jpeg", session, {
    maxBytes: 1000,
  });
  assert.equal(blob.size, 1000);
});

test("uploadBlob applies maxBytes check before mime check for consistent 413", async () => {
  // Order matters: an oversized payload with a bad mime should still return
  // 413 (the more actionable error for the caller — fix the size, not the
  // mime). Without a stable order, clients may see flaky status codes.
  const client = createAtprotoClient({
    ...options,
    fetchImpl: async () => {
      throw Error("should not reach network");
    },
  });
  await assert.rejects(
    client.uploadBlob(new Uint8Array(1001), "invalid mime", session, {
      maxBytes: 1000,
      allowedMimeTypes: ["image/jpeg"],
    }),
    { status: 413 },
  );
});
