/**
 * PDS health-check helper. Wraps `com.atproto.server.describeServer` with a
 * timeout and error swallowing, returning a plain boolean + metadata the app
 * can render directly.
 *
 * App typically shows this on a status page or in an admin panel. The
 * availability signal is intentionally coarse: `available: false` covers DNS
 * failure, timeout, non-2xx response and malformed JSON — the consumer does
 * not need to distinguish. When details matter for incident response, read
 * the PDS logs.
 */
import { createAtprotoClient } from "./client.ts";

export interface PdsStatus {
  /** True when describeServer returned a valid response within the timeout. */
  available: boolean;
  /**
   * True when the PDS requires an invite code for new account creation.
   * `undefined` when unavailable or the server did not report the flag.
   */
  inviteRequired?: boolean;
}

/**
 * Query a PDS for its status. Never throws — the point is to render a UI
 * state, not surface errors to the caller.
 *
 * Call this against a fixed operator-controlled URL; do not pass a URL from
 * a request without bounding the origin. The URL validation inside
 * createAtprotoClient rejects malformed input but does not SSRF-check.
 */
export async function pdsStatus(url: string): Promise<PdsStatus> {
  try {
    const client = createAtprotoClient({ url });
    const info = await client.rpc("com.atproto.server.describeServer");
    return {
      available: true,
      inviteRequired: info.inviteCodeRequired === true,
    };
  } catch {
    return { available: false };
  }
}
