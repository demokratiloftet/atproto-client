import { z } from "zod";
import { failure } from "./errors.ts";
import type { Session } from "./protocol.ts";

const MAX_RESPONSE_BYTES = 1024 * 1024;
const MAX_REQUEST_BYTES = 1024 * 1024;
const REQUEST_TIMEOUT_MS = 10_000;

/** Stream a response into memory with a 1 MiB cap, then parse as JSON. Returns
 *  the parsed object or throws a 502 if the payload is malformed or oversized.
 *  @internal */
export async function readBoundedJson(
  response: Response,
): Promise<Record<string, unknown>> {
  let size = 0;
  const chunks: Uint8Array[] = [];
  if (response.body)
    for await (const part of response.body) {
      size += part.length;
      if (size > MAX_RESPONSE_BYTES)
        throw failure(502, "PDS response too large");
      chunks.push(part);
    }
  try {
    return z
      .record(z.string(), z.unknown())
      .parse(size ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {});
  } catch {
    throw failure(502, "Invalid PDS response");
  }
}

/** Build the XRPC request URL and `RequestInit` for a call. For queries the
 *  data becomes a query string (undefined and null values are skipped so the
 *  PDS does not receive `?limit=undefined`); for procedures with fields it
 *  becomes a JSON body capped at 1 MiB. Procedures with no fields send no
 *  body at all — some PDS reject an unsolicited `{}` body as InvalidRequest.
 *
 *  When `session.fetchHandler` is provided it is assumed to handle auth
 *  itself (identity-component binds the user's OAuth session); the Bearer
 *  header is not set in that case.
 *  @internal */
export function buildRequest(
  base: URL,
  method: string,
  write: boolean,
  data: Record<string, unknown>,
  session: Session | null | undefined,
  extraHeaders: Record<string, string>,
): { target: URL; options: RequestInit } {
  const target = new URL("/xrpc/" + method, base);
  if (!write) {
    const params = new URLSearchParams();
    for (const [name, value] of Object.entries(data)) {
      if (value === undefined || value === null) continue;
      params.set(name, String(value));
    }
    target.search = params.toString();
  }
  const hasBody = write && Object.keys(data).length > 0;
  let body: string | undefined;
  if (hasBody) {
    try {
      body = JSON.stringify(data);
    } catch {
      throw failure(400, "Request body is not serialisable");
    }
    if (body.length > MAX_REQUEST_BYTES)
      throw failure(400, "Request body too large");
  }
  // fetchHandler-authenticated sessions carry auth on their own channel
  // (e.g. OAuth). Do not add Bearer; it would conflict.
  const useBearer = !!session?.accessJwt && !session.fetchHandler;
  const options: RequestInit = {
    method: write ? "POST" : "GET",
    redirect: "error",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: {
      ...(useBearer && { authorization: "Bearer " + session!.accessJwt }),
      ...(hasBody && { "content-type": "application/json" }),
      ...extraHeaders,
    },
    ...(hasBody && { body }),
  };
  return { target, options };
}
