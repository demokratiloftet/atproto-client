/** Error thrown by the client. `status` is a sanitised HTTP code; `code` is
 *  either an upstream error name (matching `/^[A-Za-z][A-Za-z0-9]{0,79}$/`)
 *  or `"UpstreamError"` for anything that did not. */
export type PdsError = Error & { status: number; code?: string };

/** @internal */
export const failure = (status: number, message: string): PdsError =>
  Object.assign(new Error(message), { status });

const FORBIDDEN_ERRORS = new Set([
  "AccountNotAuthorized",
  "AppNotAuthorized",
  "NotAuthorized",
  "SpaceDeleted",
  "SpaceNotFound",
]);

const UNAUTHORIZED_ERRORS = new Set(["ExpiredToken", "InvalidToken"]);

function statusFor(
  response: Response,
  error: string | undefined,
): 400 | 401 | 403 | 429 {
  if (error && FORBIDDEN_ERRORS.has(error)) return 403;
  if (response.status === 401 || (error && UNAUTHORIZED_ERRORS.has(error)))
    return 401;
  if (response.status === 403) return 403;
  if (response.status === 429) return 429;
  return 400;
}

/** Maps an upstream PDS error into a thrown, sanitised Error whose `.status`
 *  and `.code` are safe to surface to a browser-facing caller.
 *  @internal */
export function mapUpstreamError(
  response: Response,
  result: Record<string, unknown>,
): PdsError {
  const error = typeof result.error === "string" ? result.error : undefined;
  const status = statusFor(response, error);
  return Object.assign(
    failure(
      status,
      status === 401 ? "Sign in again" : "PDS refused the request",
    ),
    {
      code:
        error && /^[A-Za-z][A-Za-z0-9]{0,79}$/.test(error)
          ? error
          : "UpstreamError",
    },
  );
}
