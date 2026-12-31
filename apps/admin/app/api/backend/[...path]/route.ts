/**
 * @file route.ts
 * @description Universal backend proxy route handler that forwards admin client-side API
 * calls to the Fastify backend, injecting the httpOnly "admin-session" JWT so the browser
 * never directly handles the token. Automatically refreshes expired access tokens using
 * the stored refresh token cookie. A request that changes state is forwarded only when a page of
 * this portal sent it, since the credentials the proxy attaches, the CSRF token among them, prove
 * nothing of who asked.
 * @layer infrastructure
 */

import { cookies } from "next/headers";
import { NextRequest, NextResponse } from "next/server";
import { backendTargetUrl, isForeignWrite } from "@shared/types";
import { env } from "../../../../lib/env";
import { forwardedForHeaders } from "../../../../lib/http/forwardedFor";

const API_URL = env.API_URL ?? env.NEXT_PUBLIC_API_URL ?? "http://localhost:3000";

// ---------------------------------------------------------------------------
// Token Refresh
// ---------------------------------------------------------------------------

async function attemptTokenRefresh(inbound: Headers): Promise<string | null> {
  const cookieStore = await cookies();
  const refreshToken = cookieStore.get("admin-refresh")?.value;
  const csrfToken = cookieStore.get("admin-csrf")?.value;

  if (!refreshToken || !csrfToken) return null;

  try {
    const res = await fetch(`${API_URL}/admin/auth/refresh`, {
      method: "POST",
      // Relay the real client IP so the backend AUTH limiter keys the caller,
      // not this portal's socket.
      headers: { "Content-Type": "application/json", ...forwardedForHeaders(inbound) },
      body: JSON.stringify({ refreshToken, csrfToken }),
      cache: "no-store",
    });

    if (!res.ok) return null;

    const json: { ok?: boolean; data?: { tokens?: { accessToken?: string } } } = await res.json();
    const newAccessToken = json.data?.tokens?.accessToken;

    if (!newAccessToken) return null;

    // Update the session cookie with the fresh access token
    cookieStore.set("admin-session", newAccessToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      maxAge: 24 * 60 * 60,
    });

    return newAccessToken;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Proxy
// ---------------------------------------------------------------------------

/**
 * The backend's address for the request, or null when its path names no route of it. The path
 * cannot name another server.
 */
function buildTargetUrl(req: NextRequest, segments: string[]): string | null {
  const targetUrl = backendTargetUrl(segments, API_URL);
  if (targetUrl === null) return null;
  req.nextUrl.searchParams.forEach((value, key) => {
    targetUrl.searchParams.set(key, value);
  });
  return targetUrl.toString();
}

async function buildHeaders(req: NextRequest, token: string | undefined): Promise<Headers> {
  const headers = new Headers();
  const contentType = req.headers.get("Content-Type");
  if (contentType) headers.set("Content-Type", contentType);
  if (token) headers.set("Authorization", `Bearer ${token}`);

  // Forward CSRF token from httpOnly cookie as header for backend validation
  const cookieStore = await cookies();
  const csrfCookie = cookieStore.get("admin-csrf");
  if (csrfCookie?.value) {
    headers.set("X-CSRF-Token", csrfCookie.value);
  }

  // Relay the real client IP verbatim so the backend resolver hop-counts the
  // caller instead of collapsing every user to this portal's socket.
  for (const [key, value] of Object.entries(forwardedForHeaders(req.headers))) {
    headers.set(key, value);
  }

  return headers;
}

function sendUpstream(
  method: string,
  url: string,
  headers: Headers,
  body: string | null
): Promise<Response> {
  return fetch(url, {
    method,
    headers,
    ...(body !== null && { body }),
    cache: "no-store",
    // A redirection is the browser's to follow: from here it would carry the session's token and
    // reach the portal's own network.
    redirect: "manual",
  });
}

async function proxy(req: NextRequest, segments: string[]): Promise<NextResponse> {
  if (isForeignWrite(req)) {
    return NextResponse.json({ ok: false, error: "Forbidden" }, { status: 403 });
  }

  const hasBody = !["GET", "HEAD"].includes(req.method);
  const [cookieStore, bodyText] = await Promise.all([
    cookies(),
    hasBody ? req.text() : Promise.resolve(null),
  ]);
  const session = cookieStore.get("admin-session");
  const url = buildTargetUrl(req, segments);
  if (url === null) {
    return NextResponse.json({ ok: false, error: "Not found" }, { status: 404 });
  }

  let upstream: Response;
  try {
    upstream = await sendUpstream(
      req.method,
      url,
      await buildHeaders(req, session?.value),
      bodyText
    );
  } catch {
    return NextResponse.json({ ok: false, error: "Backend unavailable" }, { status: 503 });
  }

  // If 401 with TOKEN_EXPIRED, attempt refresh and retry once
  if (upstream.status === 401) {
    const errorBody = await upstream.text();
    let isTokenExpired = false;
    try {
      const parsed = JSON.parse(errorBody);
      isTokenExpired = parsed?.error?.code === "TOKEN_EXPIRED";
    } catch {
      // Not JSON — pass through
    }

    if (isTokenExpired) {
      const newToken = await attemptTokenRefresh(req.headers);
      if (newToken) {
        // Retry the original request with the fresh token (body was saved earlier)
        try {
          upstream = await sendUpstream(
            req.method,
            url,
            await buildHeaders(req, newToken),
            bodyText
          );
        } catch {
          return NextResponse.json({ ok: false, error: "Backend unavailable" }, { status: 503 });
        }

        // Return the retried response
        const retryText = await upstream.text();
        return new NextResponse(retryText, {
          status: upstream.status,
          headers: {
            "Content-Type": upstream.headers.get("Content-Type") ?? "application/json",
          },
        });
      }
    }

    // Refresh failed or different 401 — pass through original error
    return new NextResponse(errorBody, {
      status: 401,
      headers: {
        "Content-Type": upstream.headers.get("Content-Type") ?? "application/json",
      },
    });
  }

  const text = await upstream.text();
  const location = upstream.headers.get("Location");
  return new NextResponse(text, {
    status: upstream.status,
    headers: {
      "Content-Type": upstream.headers.get("Content-Type") ?? "application/json",
      ...(location !== null && { Location: location }),
    },
  });
}

type RouteContext = { params: Promise<{ path: string[] }> };

const handler = (req: NextRequest, ctx: RouteContext): Promise<NextResponse> =>
  ctx.params.then(({ path }) => proxy(req, path));

export const GET = handler;
export const POST = handler;
export const PUT = handler;
export const PATCH = handler;
export const DELETE = handler;
