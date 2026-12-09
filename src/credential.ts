import { P256Keypair } from "@atproto/crypto";
import { createSpaceSigHeaders } from "@atproto/space";
import { failure } from "./errors.ts";
import type {
  Read,
  RpcMethod,
  RpcResults,
  Session,
  SpaceReadMethod,
} from "./protocol.ts";

/** Mainline Space URIs are `at:space/<did>/<nsid>/<skey>`. Only `did:plc:`
 *  space authorities are supported. */
export function parseSpace(space: string, spaceType: string) {
  const match =
    /^at:space\/(did:plc:[a-z2-7]{24})\/([^/]+)\/([a-z0-9][a-z0-9-]{0,47})$/.exec(
      space,
    );
  if (!match) throw failure(400, "Malformed space URI");
  if (match[2] !== spaceType)
    throw failure(400, "Space namespace does not match the client's spaceType");
  return { did: match[1]!, name: match[3]! };
}

/** Internal signature of the `rpc` function `openSpaceCredential` needs. */
type Rpc = <M extends RpcMethod>(
  method: M,
  data?: Record<string, unknown>,
  session?: Session | null,
  headers?: Record<string, string>,
) => Promise<RpcResults[M]>;

/** Build a signed `read` for a specific space. Each call generates a fresh
 *  P-256 keypair, exchanges a delegation token for a space credential, and
 *  returns a reader that signs its requests with that keypair (RFC 9421 HTTP
 *  message signatures).
 *  @internal */
export async function openSpaceCredential(
  rpc: Rpc,
  session: Session,
  space: string,
  spaceType: string | undefined,
): Promise<Read> {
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
