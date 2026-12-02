// Snapshots the public API surface. If this fails because you added or
// removed an export, decide whether the change is intentional, update the
// expected set, and mention the change in the next release notes.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as api from "../src/index.ts";

test("public API exposes exactly the documented surface", () => {
  const actual = new Set(Object.keys(api));
  const expected = new Set(["createAtprotoClient", "parseSpace"]);
  assert.deepEqual(actual, expected);
});
