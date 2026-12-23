/**
 * @file FetchHttpClient.ts
 * @description `HttpClientPort` adapter implemented on top of the global
 *              `fetch` API. Uses `AbortSignal.timeout(ms)` for the timeout
 *              guarantee and maps native errors to the port's discrete
 *              error union (`TIMEOUT` / `NETWORK` / `BAD_RESPONSE`).
 *
 *              Implements the port's one verb, `post`, through the private
 *              `request()` helper that holds the timeout and the error
 *              mapping. Content-Type defaults to JSON; the caller's headers win.
 * @layer infrastructure
 */

import { ok, err, type Result } from "@shared/types";
import type {
  HttpClientPort,
  HttpResponse,
  HttpError,
  HttpRequestOptions,
} from "@core/domain/repositories/HttpClientPort.js";

const DEFAULT_TIMEOUT_MS = 10_000;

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
      const response = await fetch(url, {
        method,
        headers,
        body,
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
      if (e instanceof Error) {
        if (e.name === "TimeoutError" || e.name === "AbortError") {
          return err("TIMEOUT");
        }
        if (
          e.message.toLowerCase().includes("network") ||
          e.message.toLowerCase().includes("fetch failed")
        ) {
          return err("NETWORK");
        }
      }
      return err("BAD_RESPONSE");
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
