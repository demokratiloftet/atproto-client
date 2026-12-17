import { z } from "zod";
const text = z.string().min(1);
const did = z.string().regex(/^did:/);
// Public records use `at://<did>/<collection>/<rkey>`; Space records use
// `at:space/<spaceDid>/<spaceType>/<skey>/<authorDid>/<collection>/<rkey>`.
const atUri = z.string().regex(/^at:(?:\/\/|space\/)/);
/** @internal */
export const sessionSchema = z.object({
  did: text,
  handle: text.optional(),
  accessJwt: text,
  refreshJwt: text.optional(),
});
const spaceRecord = z.object({
  collection: text,
  rkey: text,
  cid: text,
  value: z.record(z.string(), z.unknown()).optional(),
});
const repoRecord = z.object({
  uri: atUri,
  cid: text,
  value: z.record(z.string(), z.unknown()),
});
const member = z.object({
  did,
  read: z.boolean(),
  write: z.boolean(),
});
const blobRef = z.object({
  $type: z.literal("blob"),
  ref: z.object({ $link: text }),
  mimeType: text,
  size: z.number().int().nonnegative(),
});
/** AT Protocol blob reference, as returned by `com.atproto.repo.uploadBlob`
 *  and as stored in records that attach a blob. Embed as-is in a record
 *  field that expects a blob. */
export type BlobRef = z.infer<typeof blobRef>;
/** @internal */
export const uploadBlobResult = z.object({ blob: blobRef });
const empty = z.object({}).passthrough();
const policyUnion = z.discriminatedUnion("$type", [
  z.object({ $type: z.literal("com.atproto.personalspace.policy") }),
  z.object({
    $type: z.literal("com.atproto.memberspace.policy"),
    publicRead: z.boolean().optional(),
    publicWrite: z.boolean().optional(),
    allowedApps: z.array(text).optional(),
    publishPolicy: z.boolean().optional(),
    publishMembers: z.boolean().optional(),
  }),
  z.object({
    $type: z.literal("com.atproto.managedspace.policy"),
    managingApp: text,
    publishPolicy: z.boolean().optional(),
  }),
]);
const spaceView = z.object({
  space: text,
  policy: policyUnion.optional(),
});
/** @internal */
export const rpcSchemas = {
  // --- Standard AT Protocol: server metadata ---
  "com.atproto.server.describeServer": z.object({
    did: text,
    availableUserDomains: z.array(text),
    inviteCodeRequired: z.boolean().optional(),
    phoneVerificationRequired: z.boolean().optional(),
  }),
  // --- Standard AT Protocol: session lifecycle ---
  "com.atproto.server.createSession": sessionSchema,
  "com.atproto.server.createAccount": sessionSchema,
  "com.atproto.server.getSession": z.object({ did: text, handle: text }),
  "com.atproto.server.refreshSession": sessionSchema,
  "com.atproto.server.deleteSession": empty,
  // --- Standard AT Protocol: repo records ---
  "com.atproto.repo.createRecord": z.object({
    uri: atUri,
    cid: text,
    validationStatus: z.enum(["valid", "unknown"]).optional(),
  }),
  "com.atproto.repo.putRecord": z.object({
    uri: atUri,
    cid: text,
    validationStatus: z.enum(["valid", "unknown"]).optional(),
  }),
  "com.atproto.repo.deleteRecord": empty,
  "com.atproto.repo.getRecord": z.object({
    uri: atUri,
    cid: text.optional(),
    value: z.record(z.string(), z.unknown()),
  }),
  "com.atproto.repo.listRecords": z.object({
    records: z.array(repoRecord),
    cursor: text.optional(),
  }),
  // --- Space management (mainline Spaces, @atproto/pds >= 0.6.1) ---
  "com.atproto.space.createSpace": z.object({ space: text }),
  "com.atproto.space.getSpace": z.object({
    space: text,
    policy: policyUnion,
  }),
  "com.atproto.space.updateSpace": empty,
  "com.atproto.space.deleteSpace": empty,
  "com.atproto.space.listSpaces": z.object({
    spaces: z.array(spaceView),
    cursor: text.optional(),
  }),
  // --- Space records ---
  "com.atproto.space.createRecord": z.object({
    uri: atUri,
    cid: text,
    validationStatus: z.enum(["valid", "unknown"]).optional(),
  }),
  "com.atproto.space.putRecord": z.object({
    uri: atUri,
    cid: text,
    validationStatus: z.enum(["valid", "unknown"]).optional(),
  }),
  "com.atproto.space.deleteRecord": empty,
  "com.atproto.space.getRecord": z.object({
    uri: atUri,
    cid: text,
    value: z.record(z.string(), z.unknown()),
  }),
  "com.atproto.space.listRecords": z.object({
    records: z.array(spaceRecord),
    cursor: text.optional(),
  }),
  // --- Space credentials ---
  "com.atproto.space.getDelegationToken": z.object({ token: text }),
  "com.atproto.space.authorizeSpaceSync": z.object({
    credential: text,
    spaceRev: text.optional(),
  }),
  // --- Memberspace policy management ---
  "com.atproto.memberspace.putMembers": empty,
  "com.atproto.memberspace.removeMembers": empty,
  "com.atproto.memberspace.listMembers": z.object({
    members: z.array(member),
    cursor: text.optional(),
  }),
} as const;
export type RpcMethod = keyof typeof rpcSchemas;
export type RpcResults = { [M in RpcMethod]: z.infer<(typeof rpcSchemas)[M]> };
/** Methods the AT Protocol treats as procedures (POST + JSON body). Everything
 *  else is a query (GET + query string). Keep in sync with `rpcSchemas`.
 *  @internal */
export const procedures = new Set<RpcMethod>([
  "com.atproto.server.createSession",
  "com.atproto.server.createAccount",
  "com.atproto.server.refreshSession",
  "com.atproto.server.deleteSession",
  "com.atproto.repo.createRecord",
  "com.atproto.repo.putRecord",
  "com.atproto.repo.deleteRecord",
  "com.atproto.space.createSpace",
  "com.atproto.space.updateSpace",
  "com.atproto.space.deleteSpace",
  "com.atproto.space.createRecord",
  "com.atproto.space.putRecord",
  "com.atproto.space.deleteRecord",
  "com.atproto.space.authorizeSpaceSync",
  "com.atproto.memberspace.putMembers",
  "com.atproto.memberspace.removeMembers",
]);
/** Provide either `accessJwt` or `fetchHandler`. If both, `fetchHandler` wins. */
export type Session = {
  did: string;
  accessJwt?: string;
  /** Authenticated fetch from the identity component, bound to this user's PDS. */
  fetchHandler?: (path: string, init?: RequestInit) => Promise<Response>;
};
/** Space read methods that can be called with a space credential. */
export type SpaceReadMethod =
  "com.atproto.space.listRecords" | "com.atproto.space.getRecord";
export type Read = <M extends SpaceReadMethod>(
  method: M,
  data?: Record<string, unknown>,
) => Promise<RpcResults[M]>;
