/**
 * @file backendTarget.ts
 * @description Where a portal's proxy sends a request: always the backend, whatever the request's
 *              path says. The path arrives decoded, so a segment may hold any character; each one is
 *              encoded again, and none can end the path or name another server (CWE-918).
 * @layer domain
 */

/** A segment that would change the path instead of naming a step of it. */
const NOT_A_STEP: ReadonlySet<string> = new Set(["", ".", ".."]);

/**
 * @function backendTargetUrl
 * @description Builds the backend's address for the path segments a portal's proxy received.
 * @param segments - The segments of the request's path after the proxy's own, decoded
 * @param backend - The backend's base address, from the portal's configuration
 * @returns The address, on the backend's own origin; null for a path that names no route of it: no
 *   segment, an empty one, or a relative one such as `..`
 */
export function backendTargetUrl(segments: readonly string[], backend: string): URL | null {
  if (segments.length === 0 || segments.some((segment) => NOT_A_STEP.has(segment))) {
    return null;
  }
  const { origin } = new URL(backend);
  const target = new URL(`${origin}/${segments.map(encodeURIComponent).join("/")}`);
  return target.origin === origin ? target : null;
}
