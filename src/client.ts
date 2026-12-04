import { z } from "zod";
import { procedures, rpcSchemas } from "./protocol.ts";
import type {
  Session,
  RpcMethod,
  RpcResults,
  Read,
  SpaceReadMethod,
} from "./protocol.ts";
import { P256Keypair } from "@atproto/crypto";
import { createSpaceSigHeaders } from "@atproto/space";

/** @internal */
export const failure = (status: number, message: string) =>
  Object.assign(new Error(message), { status });
/** Mainline Space URIs are `at:space/<did>/<nsid>/<skey>`. Only `did:plc:`
 *  space authorities are supported. */
export function parseSpace(space: string, spaceType: string) {
  const match =
    /^at:space\/(did:plc:[a-z2-7]{24})\/([^/]+)\/([a-z0-9][a-z0-9-]{0,47})$/.exec(
      space,
    );
  if (!match || match[2] !== spaceType)
    throw failure(400, "Invalid space URI or namespace");
  return { did: match[1]!, name: match[3]! };
}

/** Thrown errors carry `.status` (400/401/403/429/502) and a sanitised `.code`. */
export function createAtprotoClient({
  url,
  publicOrigin,
  spaceType,
  fetchImpl = fetch,
}: {
  url: string;
  publicOrigin: string;
  spaceType?: string;
  fetchImpl?: typeof fetch;
}) {
  if (
    spaceType !== undefined &&
    !/^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*){2,}$/i.test(spaceType)
  )
    throw failure(400, "Invalid space namespace");
  const base = new URL(url);
  const canonical = new URL(publicOrigin);
  for (const endpoint of [base, canonical]) {
    if (
      !["http:", "https:"].includes(endpoint.protocol) ||
      endpoint.username ||
      endpoint.password ||
      endpoint.search ||
      endpoint.hash ||
      endpoint.pathname !== "/"
    )
      throw failure(
        400,
        "PDS URLs must be HTTP(S) origins without credentials",
      );
  }
  // `publicOrigin` is retained for API compatibility; mainline Spaces uses
  // HTTP message signatures that do not bind the request URL.
  void canonical;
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
    const target = new URL("/xrpc/" + method, base);
    if (!write)
      target.search = new URLSearchParams(
        Object.entries(data).map(([name, value]) => [name, String(value)]),
      ).toString();
    // Procedures with no fields in `data` have no request body; some PDS
    // implementations reject an unsolicited `{}` body as InvalidRequest.
    const hasBody = write && Object.keys(data).length > 0;
    const options: RequestInit = {
      method: write ? "POST" : "GET",
      redirect: "error",
      signal: AbortSignal.timeout(10000),
      headers: {
        ...(session?.accessJwt && {
          authorization: "Bearer " + session.accessJwt,
        }),
        ...(hasBody && { "content-type": "application/json" }),
        ...headers,
      },
      ...(hasBody && { body: JSON.stringify(data) }),
    };
    const response = session?.fetchHandler
      ? await session.fetchHandler(target.pathname + target.search, options)
      : await fetchImpl(target, options);
    let size = 0;
    const chunks: Uint8Array[] = [];
    if (response.body)
      for await (const part of response.body) {
        size += part.length;
        if (size > 1024 * 1024) throw failure(502, "PDS response too large");
        chunks.push(part);
      }
    let result: Record<string, unknown>;
    try {
      result = z
        .record(z.string(), z.unknown())
        .parse(size ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {});
    } catch {
      throw failure(502, "Invalid PDS response");
    }
    if (!response.ok) {
      // Do not echo upstream request details or credentials into browser errors.
      const status = [
        "AccountNotAuthorized",
        "AppNotAuthorized",
        "NotAuthorized",
        "SpaceDeleted",
        "SpaceNotFound",
      ].includes(String(result.error))
        ? 403
        : response.status === 401 ||
            ["ExpiredToken", "InvalidToken"].includes(String(result.error))
          ? 401
          : response.status === 403
            ? 403
            : response.status === 429
              ? 429
              : 400;
      throw Object.assign(
        failure(
          status,
          status === 401 ? "Sign in again" : "PDS refused the request",
        ),
        {
          code:
            typeof result.error === "string" &&
            /^[A-Za-z][A-Za-z0-9]{0,79}$/.test(result.error)
              ? result.error
              : "UpstreamError",
        },
      );
    }
    // The indexed schema checks the external response before it gains a type.
    const parsed = rpcSchemas[method].safeParse(result);
    if (!parsed.success) throw failure(502, "Invalid PDS response");
    return parsed.data as RpcResults[M];
  }
  async function credential(session: Session, space: string): Promise<Read> {
    if (spaceType === undefined)
      throw failure(400, "spaceType is required for Spaces calls");
    const { did: spaceDid } = parseSpace(space, spaceType);
    // 1. Ask the account's PDS for a delegation token addressed to the space host.
    const { token } = await rpc(
      "com.atproto.space.getDelegationToken",
      { space },
      session,
    );
    // 2. Generate a fresh P-256 keypair; its did:key binds the credential.
    const keypair = await P256Keypair.create({ exportable: false });
    // 3. Exchange the delegation token for a space credential.
    const { credential: cred } = await rpc(
      "com.atproto.space.authorizeSpaceSync",
      {
        space,
        credentialKey: keypair.did(),
        delegationToken: token,
      },
      session,
    );
    // 4. Build the signed read headers once; the signature covers only the
    //    authorization and audience, so it is reusable for every call made
    //    with this credential before it expires.
    const { headers: signedHeaders } = await createSpaceSigHeaders({
      authorization: "Atproto-Space-Credential " + cred,
      audience: spaceDid as `did:${string}:${string}`,
      keypair,
    });
    return async <M extends SpaceReadMethod>(
      method: M,
      data: Record<string, unknown> = {},
    ) => {
      if (
        method !== "com.atproto.space.listRecords" &&
        method !== "com.atproto.space.getRecord"
      )
        throw failure(400, "Unsupported space read method");
      if (data.space !== undefined && data.space !== space)
        throw failure(400, "Credential belongs to a different space");
      return rpc(method, { ...data, space }, null, signedHeaders);
    };
  }
  return { rpc, credential };
}

export type AtprotoClient = ReturnType<typeof createAtprotoClient>;
