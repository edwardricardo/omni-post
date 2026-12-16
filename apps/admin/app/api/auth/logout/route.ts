/**
 * @file route.ts
 * @description Sign-out route of the admin app: ends the session in the API with the refresh
 *              cookie, clears the auth cookies and sends the browser to the sign-in. It lives
 *              under `/api`, outside the session gate (`proxy.ts`), because the gate redirects any
 *              request without the 15-minute session cookie, and an administrator signs out of a
 *              page left open longer than that too. The refresh cookie lives as long as the
 *              session, so it is the one this route needs.
 * @layer infrastructure
 */

import { cookies } from "next/headers";
import type { NextRequest } from "next/server";

import { routing } from "@/i18n/routing";
import { logoutFromBackend } from "@/lib/auth/backend-client";
import { REFRESH_COOKIE_NAME, clearAuthCookies } from "@/lib/auth/sessionCookie";

/**
 * @description Whether the request was sent by a page of this app. A browser names the page's
 *   origin on every POST, and its host must be the one the request was addressed to, the rule
 *   Next applies to its Server Actions.
 * @param headers - The headers of the request
 * @returns `false` for another site's page, and when the origin is missing or is not a URL
 */
function isSameOrigin(headers: Headers): boolean {
  const origin = headers.get("origin");
  // Behind more than one proxy the header is a list, and the first entry is the browser's.
  const forwarded = headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  const host = forwarded ?? headers.get("host");
  return origin !== null && URL.canParse(origin) && new URL(origin).host === host;
}

/**
 * @description Signs the administrator out. The cookies are cleared whatever the API answers, so
 *   the browser never stays signed in; a failure of the API is logged by the backend client.
 * @param req - The submission of the sign-out form, whose `locale` field picks the sign-in page
 * @returns A 303 to the sign-in of that locale, or of the default one when it is not a locale of
 *   the app; 403, with nothing ended or cleared, when another site sent the request
 */
export async function POST(req: NextRequest): Promise<Response> {
  if (!isSameOrigin(req.headers)) {
    return new Response(null, { status: 403 });
  }

  const form = await req.formData().catch(() => undefined);
  const locale =
    routing.locales.find((candidate) => candidate === form?.get("locale")) ?? routing.defaultLocale;

  const refresh = (await cookies()).get(REFRESH_COOKIE_NAME);
  if (refresh) {
    await logoutFromBackend(refresh.value);
  }
  await clearAuthCookies();

  return new Response(null, { status: 303, headers: { Location: `/${locale}/login` } });
}
