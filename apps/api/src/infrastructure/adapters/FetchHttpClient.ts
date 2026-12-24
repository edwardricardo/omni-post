/**
 * @file FetchHttpClient.ts
 * @description `HttpClientPort` adapter over the guarded `fetch`, which reaches the public internet
 *              alone. Uses `AbortSignal.timeout(ms)` for the timeout guarantee and maps native
 *              errors to the port's discrete error union (`TIMEOUT` / `NETWORK` / `BAD_RESPONSE`).
 *              A redirection is not followed: a webhook goes to the address its owner gave.
 *
 *              Implements the port's one verb, `post`, through the private
 *              `request()` helper that holds the timeout, the error mapping and the record of a
 *              failure. Content-Type defaults to JSON; the caller's headers win.
 * @layer infrastructure
 */

import { guardedFetch } from "@packages/egress";
import { HTTP_ERRORS, RegisteredError, ok, err, type Result } from "@shared/types";
import type {
  HttpClientPort,
  HttpResponse,
  HttpError,
  HttpRequestOptions,
} from "@core/domain/repositories/HttpClientPort.js";
import { createLogger } from "../../lib/logger.js";

const DEFAULT_TIMEOUT_MS = 10_000;

const logger = createLogger("http-client");

/** Whether no request was sent because the address is not of the public internet. */
function isRefused(error: unknown): boolean {
  return (
    error instanceof RegisteredError && error.code === HTTP_ERRORS.EGRESS_DESTINATION_REFUSED.code
  );
}

/** The port's name for what the platform raised. */
function failureOf(error: unknown): HttpError {
  if (!(error instanceof Error)) return "BAD_RESPONSE";
  if (error.name === "TimeoutError" || error.name === "AbortError") return "TIMEOUT";
  const message = error.message.toLowerCase();
  return isRefused(error) || message.includes("network") || message.includes("fetch failed")
    ? "NETWORK"
    : "BAD_RESPONSE";
}

export class FetchHttpClient implements HttpClientPort {
  private async request(
    method: string,
    url: string,
    body: string,
    options?: HttpRequestOptions
  ): Promise<Result<HttpResponse, HttpError>> {
    const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...(options?.headers ?? {}),
    };

    try {
      const response = await guardedFetch(url, {
        method,
        headers,
        body,
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
      const responseBody = await response.text().catch(() => undefined);
      const responseHeaders: Record<string, string> = {};
      response.headers.forEach((value, key) => {
        responseHeaders[key] = value;
      });
      return ok({
        status: response.status,
        ...(responseBody !== undefined && { body: responseBody }),
        headers: responseHeaders,
      });
    } catch (e: unknown) {
      const failure = failureOf(e);
      // The error itself stays out: its text carries the address the name resolved to. The path
      // stays out too, because a webhook's path is its credential.
      logger.warn(
        {
          operation: `http.${method.toLowerCase()}`,
          ...(URL.canParse(url) && { host: new URL(url).host }),
          failure,
          ...(isRefused(e) && { code: HTTP_ERRORS.EGRESS_DESTINATION_REFUSED.code }),
        },
        "Outgoing request failed"
      );
      return err(failure);
    }
  }

  /**
   * @method post
   * @description Sends the body to the URL with the POST method, within the timeout.
   * @param url - The address the request goes to
   * @param body - The request body, sent as JSON unless the caller's headers say otherwise
   * @param options - The caller's headers and timeout
   * @returns The response's status, body and headers for any status, or TIMEOUT, NETWORK or
   *   BAD_RESPONSE when no response arrives
   */
  async post(
    url: string,
    body: string,
    options?: HttpRequestOptions
  ): Promise<Result<HttpResponse, HttpError>> {
    return this.request("POST", url, body, options);
  }
}
