import { procedures, rpcSchemas, uploadBlobResult } from "./protocol.ts";
import type {
  BlobRef,
  Session,
  RpcMethod,
  RpcResults,
  Read,
} from "./protocol.ts";
import { failure, mapUpstreamError } from "./errors.ts";
import { buildRequest, readBoundedJson } from "./http.ts";
import { openSpaceCredential, parseSpace } from "./credential.ts";

// Blob uploads carry raw bytes, not JSON; they can be meaningfully larger than
// the 10 s cap `rpc` uses for JSON calls. 30 s covers a 2 MiB upload down to
// ~0.5 Mbps throughput, which handles mobile uplinks. Callers that need
// different behaviour should externally abort.
const BLOB_UPLOAD_TIMEOUT_MS = 30_000;
// IANA-shaped type/subtype. Does not restrict which subtypes are allowed —
// that is the record-lexicon's job. Blocks obvious junk and header-injection.
const MIME_PATTERN = /^[a-z]+\/[a-z0-9.+-]+$/i;

export { failure } from "./errors.ts";
export type { PdsError } from "./errors.ts";
export { parseSpace } from "./credential.ts";

/** Optional guards for `uploadBlob`. Both are enforced before touching the
 *  network, so callers can pass user-supplied bytes/mime directly without
 *  pre-validating themselves. */
export type UploadBlobOptions = {
  /**
   * Allowed mime types. When set, rejects with status 415 if the caller's
   * `mimeType` is not in the list. Match is exact — normalise (lowercase,
   * strip whitespace) before passing. Omit to allow any syntactically valid
   * mime.
   */
  allowedMimeTypes?: readonly string[];
  /**
   * Maximum byte length. Rejects with status 413 before sending. Useful for
   * mirroring a lexicon's blob size cap on the server. The PDS enforces its
   * own hard cap regardless.
   */
  maxBytes?: number;
};

/** Thrown errors carry `.status` (400/401/403/429/502) and a sanitised `.code`. */
export function createAtprotoClient({
  url,
  spaceType,
  fetchImpl = fetch,
}: {
  url: string;
  spaceType?: string;
  fetchImpl?: typeof fetch;
}) {
  if (
    spaceType !== undefined &&
    !/^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*){2,}$/i.test(spaceType)
  )
    throw failure(400, "Invalid space namespace");
  let base: URL;
  try {
    base = new URL(url);
  } catch {
    throw failure(400, "Invalid PDS URL");
  }
  if (
    !["http:", "https:"].includes(base.protocol) ||
    base.username ||
    base.password ||
    base.search ||
    base.hash ||
    base.pathname !== "/"
  )
    throw failure(
      400,
      "PDS URL must be an http(s) origin without credentials. " +
        "Use https in production; deployment infrastructure enforces TLS.",
    );
  async function rpc<M extends RpcMethod>(
    method: M,
    data: Record<string, unknown> = {},
    session?: Session | null,
    headers: Record<string, string> = {},
  ): Promise<RpcResults[M]> {
    if (!Object.hasOwn(rpcSchemas, method))
      throw failure(400, "Unsupported RPC method");
    if (Object.hasOwn(data, "space")) {
      if (typeof data.space !== "string")
        throw failure(400, "Invalid space URI");
      if (spaceType === undefined)
        throw failure(400, "spaceType is required for Spaces calls");
      parseSpace(data.space, spaceType);
    }
    const write = procedures.has(method);
    const { target, options } = buildRequest(
      base,
      method,
      write,
      data,
      session,
      headers,
    );
    const response = session?.fetchHandler
      ? await session.fetchHandler(target.pathname + target.search, options)
      : await fetchImpl(target, options);
    const result = await readBoundedJson(response);
    if (!response.ok) throw mapUpstreamError(response, result);
    const parsed = rpcSchemas[method].safeParse(result);
    if (!parsed.success) throw failure(502, "Invalid PDS response");
    return parsed.data as RpcResults[M];
  }
  function credential(session: Session, space: string): Promise<Read> {
    return openSpaceCredential(rpc, session, space, spaceType);
  }
  async function uploadBlob(
    bytes: Uint8Array,
    mimeType: string,
    session: Session,
    options: UploadBlobOptions = {},
  ): Promise<BlobRef> {
    if (bytes.length === 0) throw failure(400, "Blob is empty");
    if (options.maxBytes !== undefined && bytes.length > options.maxBytes)
      throw failure(413, "Blob too large");
    if (!MIME_PATTERN.test(mimeType)) throw failure(400, "Invalid mime type");
    if (
      options.allowedMimeTypes !== undefined &&
      !options.allowedMimeTypes.includes(mimeType)
    )
      throw failure(415, "Unsupported mime type");
    if (!session.fetchHandler && !session.accessJwt)
      throw failure(400, "Session requires fetchHandler or accessJwt");
    const target = new URL("/xrpc/com.atproto.repo.uploadBlob", base);
    // fetchHandler-authenticated sessions carry auth on their own channel
    // (e.g. OAuth). Do not add Bearer; it would conflict.
    const useBearer = !!session.accessJwt && !session.fetchHandler;
    const init: RequestInit = {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(BLOB_UPLOAD_TIMEOUT_MS),
      headers: {
        "content-type": mimeType,
        ...(useBearer && { authorization: "Bearer " + session.accessJwt }),
      },
      // Uint8Array is a valid BodyInit at runtime; the Node fetch types
      // reject it directly, so cast through BodyInit.
      body: bytes as unknown as BodyInit,
    };
    const response = session.fetchHandler
      ? await session.fetchHandler(target.pathname + target.search, init)
      : await fetchImpl(target, init);
    const result = await readBoundedJson(response);
    if (!response.ok) throw mapUpstreamError(response, result);
    const parsed = uploadBlobResult.safeParse(result);
    if (!parsed.success) throw failure(502, "Invalid PDS response");
    return parsed.data.blob;
  }
  return { rpc, credential, uploadBlob };
}

export type AtprotoClient = ReturnType<typeof createAtprotoClient>;
