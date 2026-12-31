/**
 * @file requestOrigin.ts
 * @description Whether a request may change state on behalf of the session its cookies carry. A
 *              portal's proxy attaches the session's credentials to what it forwards, so a request
 *              that changes state is forwarded only when a page of that same portal sent it, which
 *              the browser states in `Origin` (OWASP Cross-Site Request Forgery Prevention Cheat
 *              Sheet, §Using Standard Headers to Verify Origin,
 *              https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html).
 * @layer domain
 */

/** The methods RFC 9110, section 9.2.1, defines as safe and a browser or a client can send here. */
const SAFE_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD", "OPTIONS"]);

/** The request's headers, read by lower-case name. */
interface ReadableHeaders {
  get(name: string): string | null;
}

/**
 * @function changesState
 * @description Whether a request of the method may change state, and so has to prove where it
 *   comes from. Any method that is not known to be safe does.
 * @param method - The request's method, in upper case as HTTP writes it
 * @returns `false` for GET, HEAD and OPTIONS; `true` for every other method
 */
export function changesState(method: string): boolean {
  return !SAFE_METHODS.has(method);
}

/**
 * @function isSameOrigin
 * @description Whether the request was sent by a page of the portal it is addressed to. A browser
 *   names the page's origin on every request that changes state, and its host must be the one the
 *   request was addressed to, the rule Next applies to its Server Actions.
 * @param headers - The headers of the request
 * @returns `false` for another site's page, and when the origin is missing, is `null` or is not a
 *   URL
 */
export function isSameOrigin(headers: ReadableHeaders): boolean {
  const origin = headers.get("origin");
  // Behind more than one proxy the header is a list, and the first entry is the browser's.
  const forwarded = headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  const host = forwarded ?? headers.get("host");
  return origin !== null && URL.canParse(origin) && new URL(origin).host === host;
}

/**
 * @function isForeignWrite
 * @description Whether a request changes state and was not sent by a page of the portal it is
 *   addressed to, so the portal refuses it before it attaches any credential.
 * @param request - The request's method and headers
 * @returns `true` when the request must be refused
 */
export function isForeignWrite(request: {
  readonly method: string;
  readonly headers: ReadableHeaders;
}): boolean {
  return changesState(request.method) && !isSameOrigin(request.headers);
}
