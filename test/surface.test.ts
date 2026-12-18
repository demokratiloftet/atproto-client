// Snapshots the public API surface. If this fails because you added or
// removed an export, decide whether the change is intentional, update the
// expected set, and mention the change in the next release notes.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as api from "../src/index.ts";
import { procedures, rpcSchemas } from "../src/protocol.ts";

test("public API exposes exactly the documented surface", () => {
  const actual = new Set(Object.keys(api));
  const expected = new Set(["createAtprotoClient", "parseSpace", "pdsStatus"]);
  assert.deepEqual(actual, expected);
});

test("every entry in procedures has a matching schema in rpcSchemas", () => {
  // Forgetting to add a method to rpcSchemas while adding it to procedures
  // would cause rpc() to send POST with no body validation; the symmetric
  // mistake would send GET for a method the PDS expects as POST.
  for (const method of procedures) {
    assert.ok(
      Object.hasOwn(rpcSchemas, method),
      `procedure ${method} has no schema in rpcSchemas`,
    );
  }
});
