import { procedures, rpcSchemas } from "./protocol.ts";
import type { Session, RpcMethod, RpcResults, Read } from "./protocol.ts";
import { failure, mapUpstreamError } from "./errors.ts";
import { buildRequest, readBoundedJson } from "./http.ts";
import { openSpaceCredential, parseSpace } from "./credential.ts";

export { failure } from "./errors.ts";
export type { PdsError } from "./errors.ts";
export { parseSpace } from "./credential.ts";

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
  return { rpc, credential };
}

export type AtprotoClient = ReturnType<typeof createAtprotoClient>;
