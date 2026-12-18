// Public API. Any symbol not re-exported here is implementation detail and may
// change without notice. The package exports field in package.json also hides
// `./dist/client.js` and `./dist/protocol.js` from consumers.
export { createAtprotoClient, parseSpace } from "./client.ts";
export type { AtprotoClient, PdsError, UploadBlobOptions } from "./client.ts";
export { pdsStatus } from "./status.ts";
export type { PdsStatus } from "./status.ts";
export type {
  BlobRef,
  Session,
  Read,
  RpcMethod,
  RpcResults,
  SpaceReadMethod,
} from "./protocol.ts";
