// Tests pdsStatus — the health-check helper. Never throws; returns a plain
// boolean + metadata the app can render. A regression here would mean the
// status UI shows "available" during an outage or crashes the handler.

import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { pdsStatus } from "../src/status.ts";

async function withServer(
  handler: (
    req: unknown,
    res: {
      writeHead: (status: number, headers?: Record<string, string>) => void;
      end: (body?: string) => void;
    },
  ) => void,
  run: (url: string) => Promise<void>,
): Promise<void> {
  const server = createServer(handler);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  try {
    const { port } = server.address() as AddressInfo;
    await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
}

test("pdsStatus returns available:true with inviteRequired when describeServer responds", async () => {
  await withServer(
    (_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          did: "did:web:test",
          availableUserDomains: [".test"],
          inviteCodeRequired: true,
        }),
      );
    },
    async (url) => {
      const status = await pdsStatus(url);
      assert.deepEqual(status, { available: true, inviteRequired: true });
    },
  );
});

test("pdsStatus returns inviteRequired:false when the PDS does not require an invite", async () => {
  await withServer(
    (_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          did: "did:web:test",
          availableUserDomains: [".test"],
        }),
      );
    },
    async (url) => {
      const status = await pdsStatus(url);
      assert.deepEqual(status, { available: true, inviteRequired: false });
    },
  );
});

test("pdsStatus returns available:false for non-2xx responses", async () => {
  await withServer(
    (_req, res) => {
      res.writeHead(500);
      res.end();
    },
    async (url) => {
      const status = await pdsStatus(url);
      assert.deepEqual(status, { available: false });
    },
  );
});

test("pdsStatus returns available:false for malformed JSON", async () => {
  await withServer(
    (_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end("not json");
    },
    async (url) => {
      const status = await pdsStatus(url);
      assert.deepEqual(status, { available: false });
    },
  );
});

test("pdsStatus returns available:false for an unreachable URL", async () => {
  // Port 1 is reserved and nothing listens there; connect will refuse.
  const status = await pdsStatus("http://127.0.0.1:1");
  assert.deepEqual(status, { available: false });
});

test("pdsStatus returns available:false for a malformed URL without throwing", async () => {
  const status = await pdsStatus("not a url");
  assert.deepEqual(status, { available: false });
});
