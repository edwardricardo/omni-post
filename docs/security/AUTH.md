# Authentication Architecture

## Overview

The OmniPost application uses a two-tier authentication system with separate Next.js frontend applications (client and admin) both authenticating against a single Fastify REST API backend.

Both the **client app** (`apps/client`) and **admin app** (`apps/admin`) use the same cookie-based authentication pattern:

- **Server Actions** handle the login logic
- **httpOnly cookies** store JWT access tokens (never visible to browser JavaScript)
- **API proxy routes** inject Bearer tokens from cookies before forwarding requests to the backend

This architecture ensures that authentication tokens are never exposed to client-side JavaScript, protecting against XSS attacks and token theft.

## Cookie Configuration

Both applications keep their tokens in httpOnly cookies, defined in each app's `lib/auth/sessionCookie.ts`.

The cookie names differ per app, so one app's token is never sent to the other.

There are five cookies: two in the client app and three in the admin app.

All five carry the same attributes: `httpOnly: true`, `sameSite: "lax"`, `path: "/"`, and `secure` only when `NODE_ENV` is `production`.

| Cookie        | Name (app)                  | maxAge                                       | Writer (`lib/auth/sessionCookie.ts`)        |
| ------------- | --------------------------- | -------------------------------------------- | ------------------------------------------- |
| Access token  | `customer-session` (client) | 15 minutes                                   | `setSessionCookie()`                        |
| Refresh token | `customer-refresh` (client) | 7 days; 30 days when "Remember me" is ticked | `setRefreshCookie()`                        |
| Access token  | `admin-session` (admin)     | 15 minutes (see the exception below)         | `setSessionCookie()`                        |
| Refresh token | `admin-refresh` (admin)     | 7 days                                       | `setRefreshCookie()`, via `setAuthTokens()` |
| CSRF token    | `admin-csrf` (admin)        | 7 days                                       | `setCsrfCookie()`, via `setAuthTokens()`    |

Exception: after a `TOKEN_EXPIRED` retry, the admin backend proxy (`apps/admin/app/api/backend/[...path]/route.ts`) rewrites `admin-session` itself, with the same attributes and a 24-hour `maxAge`, so that cookie can outlive the 15-minute token it holds.

Browser code never reads `admin-csrf`: the admin backend proxy copies it server-side into the `X-CSRF-Token` request header, on a request a page of the portal sent ([What an administrator's request must carry](#what-an-administrators-request-must-carry)).

The access-token cookie lives as long as the backend access token: 15 minutes in both apps. The customer token expires after `CUSTOMER_JWT_EXPIRY` (`15 * 60` seconds, `apps/api/src/auth/customerJwt.ts`) and the admin token after `accessTokenExpiration` (`"15m"`, `apps/api/src/admin/auth/adminAuthConfig.ts`). The admin app has no "Remember me" option.

## Authentication Flow

Both applications follow the same login flow:

### Client App (apps/client)

1. User fills the login form at `/{locale}/login` (`app/[locale]/login/page.tsx`): email, password, optional "Remember me" checkbox
2. The form submits through React 19 `useActionState` to the Server Action `loginAction()` in `app/actions/auth.ts`
3. `loginAction()` sends `POST /customer/auth/login` with `{ email, password, rememberMe }`
4. The backend validates the credentials and answers `{ ok: true, data }`, where `data` is either a session (`user`, `account`, `accessToken`, `refreshToken`) or an MFA challenge (`mfaRequired: true`, `challengeToken`, `expiresInSeconds`)
5. On a challenge, the page shows `MfaChallengeForm`, which submits the code to `completeMfaLoginAction()`; that action sends `POST /customer/auth/login/mfa` with `{ challengeToken, code, rememberMe }` and receives the session
6. `readAuthTokens()` (`lib/auth/sessionCookie.ts`) takes the tokens from `data`, and `setSessionCookie()` and `setRefreshCookie()` set `customer-session` and `customer-refresh`
7. The Server Action calls `redirect("/{locale}/dashboard")`, outside its `try/catch` because `redirect()` throws `NEXT_REDIRECT`
8. `proxy.ts` sees the `customer-session` cookie on the dashboard route and lets the request through

### Admin App (apps/admin)

1. User fills the login form (`components/auth/login-form.tsx`) at `/{locale}/login`: email, password
2. The form submits through React 19 `useActionState` to the Server Action `loginAction()` in `app/actions/auth.ts`; `state` holds the last `AdminAuthState` the action returned and `isPending` drives the loading UI
3. `loginAction()` calls `authenticateAdmin()` (`lib/auth/backend-client.ts`), which sends `POST /admin/auth/login` and maps the response to a discriminated union, `AuthenticateAdminResult`:
   - `{ status: "success", user, tokens }`
   - `{ status: "mfa_required", mfaSessionToken }` — the form switches to an OTP input
   - `{ status: "error", error }` — the message is shown on the form
4. On success, `setAuthTokens()` (`lib/auth/sessionCookie.ts`) sets the `admin-session`, `admin-refresh` and `admin-csrf` cookies
5. Server Action calls `redirect("/{locale}")`, outside its `try/catch` because `redirect()` throws `NEXT_REDIRECT`
6. `proxy.ts` sees the cookie; the dashboard layout then verifies the token (see [Server Components and Token Verification](#server-components-and-token-verification))

## MFA Flow (Admin App)

The admin app supports multi-factor authentication (MFA) as a second layer of security. The client app's two-step MFA login is steps 4 and 5 of the client flow above.

### Step 1: Initial Login Attempt

```typescript
loginAction(prevState, formData)
  └─ authenticateAdmin({ email, password })
     └─ POST /admin/auth/login
```

If credentials are valid and MFA is enabled, the backend returns:

```json
{
  "ok": true,
  "data": {
    "requiresMfa": true,
    "mfaSessionToken": "session_token_xyz"
  }
}
```

`loginAction()` returns `{ requiresMfa: true, mfaSessionToken }`; the login form keeps `email` and `password` in React state and displays an OTP input field.

### Step 2: OTP Submission

```typescript
loginAction(prevState, formData)  // form includes mfaToken + mfaSessionToken hidden fields
  └─ authenticateAdmin({
       email,
       password,
       mfaToken: "123456",
       deviceId: mfaSessionToken
     })
     └─ POST /admin/auth/login
        └─ Backend: validates OTP against MFA session
```

On successful MFA validation, the backend returns:

```json
{
  "ok": true,
  "data": {
    "user": { "id": "...", "email": "..." },
    "tokens": { "accessToken": "...", "refreshToken": "...", "expiresIn": 900, "csrfToken": "..." }
  }
}
```

### Step 3: Session Creation

The Server Action stores the token bundle and redirects:

```typescript
await setAuthTokens({ accessToken, refreshToken, csrfToken });
redirect(`/${await getLocale()}`);
```

### Token Refresh

The admin access token lasts 15 minutes; two places renew it with the `admin-refresh` and `admin-csrf` cookies through `POST /admin/auth/refresh` (`{ refreshToken, csrfToken }`) and rewrite `admin-session`:

- **Page loads**: when the dashboard layout cannot verify the token it redirects to `GET /api/auth/refresh` (`app/api/auth/refresh/route.ts`), which refreshes and redirects to the admin root, or clears every auth cookie and redirects to login. It takes no return target, so no link can send a signed-in admin to another origin (CWE-601).
- **API calls**: the backend proxy retries a request once after a refresh when the backend answers 401 with error code `TOKEN_EXPIRED`; any other 401, or a failed refresh, is passed through.

The renewal answers the same refresh token, not a new one. It is refused with 401 when the session is closed or has expired, and with 403 when the CSRF token is not the session's, the administrator is inactive or the address is outside the IP allowlist.

A Member's session is renewed by a timer in the auth context every twelve minutes, through `POST /customer/auth/refresh`. The renewal issues a new token pair in the same session, and an earlier refresh token keeps renewing until the session closes or that token expires. The client proxy renews on no answer of its own.

## Session State on Every Request

Each access token names its session in the claim `sid`, and one without it is refused. Once the signature verifies, and before the request has a principal, every guard reads the state of that session (`admitAdministrator` and `admitMember`, `apps/api/src/auth/sessionStateGuard.ts`):

| State of the session                          | An administrator is answered | A Member is answered                      |
| --------------------------------------------- | ---------------------------- | ----------------------------------------- |
| Open, the subject active and in the same role | the route's answer           | the route's answer                        |
| Closed                                        | 401 `SESSION_REVOKED`        | 401, the one answer to each refused token |
| Its subject is inactive                       | 401 `ACCOUNT_INACTIVE`       | the same 401                              |
| Its subject no longer exists                  | 401 `INVALID_TOKEN`          | the same 401                              |
| Its subject's role changed                    | 401 `TOKEN_EXPIRED`          | the same 401                              |
| The store does not answer                     | 503                          | 503                                       |

- **An administrator's session** is its `AdminSession` row, read with the administrator's active flag and role in one query (`PrismaAdminSessionStateAdapter`). `TOKEN_EXPIRED` makes the admin proxy renew, and the renewal reads the new role.
- **A Member's session** has no row. Its end is a marker in Redis, kept for seven days and an hour, which the guard reads before the Member's row (`PrismaCustomerSessionStateAdapter`). The marker's port tells "no marker" from "no answer" (`SessionRevocationPort`), and the renewal and the sign-out answer 503 too when Redis does not answer.
- No cached value takes part in the decision.

## What an administrator's request must carry

A live session is not enough for an administrator. `admitAdministrator` (`apps/api/src/auth/sessionStateGuard.ts`), which every guard that accepts an administrator's token calls, checks in this order, and a request it refuses reaches no handler:

| Order | Check                                                                                                                         | Refused with                                                                     |
| ----- | ----------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| 1     | The access token's signature and expiry                                                                                       | 401                                                                              |
| 2     | The session it names is live                                                                                                  | 401, or 503 when the store does not answer                                       |
| 3     | The client's address, while the IP allowlist of the security settings is on                                                   | 403 `IP_NOT_ALLOWED`, or 503 when the settings cannot be read                    |
| 4     | On a request that changes state, `X-CSRF-Token` equals the CSRF token of the session the access token names, in constant time | 403 `CSRF_MISSING` or 403 `CSRF_INVALID`, or 503 when the session cannot be read |

The checks are decided at the admission and not by the path, so a route takes part in them by having a guard. A Member's request, on a route that serves both kinds included, is asked for neither the address nor the token.

### The IP allowlist

While the list is on, everything of an administrator is refused from an address outside it. The routes an administrator calls with no session have no guard, so each checks the address itself, before its rate limit spends an attempt (`requireAdministratorAddress`, `apps/api/src/admin/auth/adminAuthMiddleware.ts`): the sign-in, the renewal, the required password change, and the request and the confirmation of a reset. The sign-out alone stays open, since it only ends a session. `administratorRouteCoverage.integration.test.ts` walks the routes the application registers and fails on one that is neither checked, nor another principal's, nor listed there as public with a reason.

- **The address** is the one `resolveClientIp` gives ([SECURITY_CANON.md §Rate Limiting](SECURITY_CANON.md#rate-limiting--client-ip-derivation-behind-proxies)). Behind a portal that is each administrator's own address only with `TRUSTED_PROXY_MODE=trusted-ranges`.
- **An entry** is an IP address or a CIDR range. An IPv4 address and its IPv4-mapped IPv6 spelling are the same address. A list that is on has at least one: the database refuses any other row (the constraint `SecuritySettings_ipAllowlist_entry_while_on_check`).
- **Saving it** (`PUT /admin/compliance/settings/security`, `UpdateSecuritySettingsUseCase`) asks for the permission `system:configure`; reading it asks for `audit:read`. A list that is turned on, or changed while it is on, must cover the address the save comes from, or it is refused with 422 `IP_ALLOWLIST_EXCLUDES_CALLER` and that address. Of two saves at once that decided on the same version of the settings, one is stored and the other is refused with 409 `SECURITY_SETTINGS_CHANGED_SINCE_READ`.
- **When a change applies.** The stored list is read on each of these requests, as the session's state is, and nothing is kept between two of them, so a change applies in every process of the API on its next request (`AdministratorAddressPolicy`, `packages/core/compliance/src/AdministratorAddressPolicy.ts`).
- **Turning it off from the server**, when no administrator is at an address it covers: the command `turn-off-ip-allowlist` ([support page](../support/ip-allowlist-lockout.md)).

## Proxy Pattern

All client-side API calls route through a Next.js API proxy route. This allows the server to read httpOnly cookies and inject authentication headers before forwarding requests to the backend.

### Client App Proxy

**File:** `apps/client/app/api/backend/[...path]/route.ts`

**Pattern:**

```
Browser: fetch("/api/backend/posts")
   ↓
Next.js Proxy: reads "customer-session" cookie
   ↓
Fastify Backend: GET http://localhost:3000/posts
   with Authorization: Bearer <accessToken>
```

**Example Usage in React Components:**

```typescript
// In a client component
const response = await fetch("/api/backend/posts", {
  method: "GET",
  // Token is injected by proxy — no manual header injection needed
});

const body = await response.json();
// body.data contains the post list when body.ok is true
```

The client proxy also handles the customer auth paths itself:

- **`customer/auth/login`, `customer/auth/login/mfa`, `customer/auth/register` and `customer/auth/refresh`:** it moves the tokens from the response body into the two cookies (`persistTokensFromAuthResponse()`) and strips them from the body the browser receives.
- **`customer/auth/refresh` and `customer/auth/logout`:** it adds the refresh token from `customer-refresh` to the request body when the body carries none.
- **`customer/auth/logout`:** it clears both cookies.
- **`customer/auth/refresh` answering 401:** it clears both cookies.

### Admin App Proxy

**File:** `apps/admin/app/api/backend/[...path]/route.ts`

Same pattern as the client app, but uses the `admin-session` cookie instead:

```
Browser: fetch("/api/backend/admin/users")
   ↓
Next.js Proxy: reads "admin-session" cookie
   ↓
Fastify Backend: GET http://localhost:3000/admin/users
   with Authorization: Bearer <accessToken>
```

### Key Proxy Behaviors

1. **Token Injection:** The proxy reads the httpOnly cookie and injects `Authorization: Bearer <token>` header
2. **Query Parameters:** Search params are forwarded as-is to the backend
3. **Request Methods:** All HTTP methods (GET, POST, PUT, PATCH, DELETE) are supported
4. **Cache Control:** Backend responses are marked `cache: "no-store"` to ensure fresh data
5. **Error Handling:** If the backend is unavailable, the proxy returns a 503 with error message
6. **Response Forwarding:** Status code and Content-Type headers are forwarded to the client

## Route Protection

Both applications gate routes on cookie presence before anything renders; the admin dashboard layout then verifies the token itself.

### Client App Proxy Gate

**File:** `apps/client/proxy.ts` (Next.js 16 `proxy`, composed with next-intl locale routing)

- **Public paths:** `/{locale}/login`, `/{locale}/register` and `/{locale}` (compared after stripping the locale prefix, the first path segment when `routing.locales` declares it)
- **Redirect rule:** If the `customer-session` cookie is missing on any other route → redirect to `/{locale}/login?redirect=<original-path>`
- **Reverse rule:** If the cookie is present on the login or register page → redirect to `/{locale}/dashboard`; the gate reads no return target, so no query parameter can send the browser to another origin (CWE-601)
- **Matcher:** every path except `/api`, `/_next`, `/_vercel` and files with an extension, so the backend proxy is not gated here

The gate checks only that the cookie exists; it never validates the token.

### Admin App Proxy Gate

**File:** `apps/admin/proxy.ts` (Next.js 16 `proxy`, composed with next-intl locale routing)

- **Public path:** `/{locale}/login` (compared after stripping the locale prefix, the first path segment when `routing.locales` declares it)
- **Redirect rule:** If the `admin-session` cookie is missing on any other route → redirect to `/{locale}/login`
- **Reverse rule:** If the cookie is present on the login page → redirect to `/{locale}`
- **Matcher:** every path except `/api`, `/_next`, `/_vercel` and files with an extension, so the backend proxy and the refresh route are not gated here

The gate checks only that the cookie exists; it never validates the token.

## Server Components and Token Verification

Dashboard layouts and other Server Components can verify token validity by reading the httpOnly cookie and validating it against the backend.

### Admin App Example

**File:** `apps/admin/lib/auth/backend-client.ts`

`verifyAccessToken()` calls `GET /admin/auth/me` with the token and returns the `AdminUserProfile`, or `null` on any non-OK or malformed response. It is wrapped in React `cache()`, so one render verifies once.

**Usage in the Dashboard Layout** (`app/[locale]/(dashboard)/layout.tsx`):

```typescript
const cookieStore = await cookies();
const token = cookieStore.get("admin-session")?.value;
if (!token) redirect(`/${await getLocale()}/login`);

const user = await verifyAccessToken(token);
if (!user) {
  // Token is invalid or expired: try a refresh before sending the user to login
  redirect("/api/auth/refresh");
}
```

## Key Files

### Client App (`apps/client`)

| File                                   | Purpose                                                                                                                       |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `app/actions/auth.ts`                  | `loginAction()`, `completeMfaLoginAction()`, `registerAction()` — Server Actions for auth                                     |
| `app/api/backend/[...path]/route.ts`   | API proxy that reads `customer-session`, injects the Bearer token and manages the auth cookies                                |
| `proxy.ts`                             | Route gate on cookie presence, composed with locale routing                                                                   |
| `components/auth/MfaChallengeForm.tsx` | Client component: the MFA step-2 form, submitted to `completeMfaLoginAction()`                                                |
| `lib/auth/sessionCookie.ts`            | Cookie names and lifetimes, the setters and clearers, and token extraction from auth responses                                |
| `lib/auth/authApi.ts`                  | Browser calls to `/api/backend/customer/auth/*` (`me`, MFA login step 2, logout, refresh, password reset, email verification) |
| `lib/auth/authContext.tsx`             | Client-side auth context (user state, MFA completion and logout triggers, session renewal)                                    |
| `lib/api/client.ts`                    | Centralized API client using `/api/backend` proxy                                                                             |

`useAuth()` (`lib/auth/authContext.tsx`) exposes `user`, `isLoading`, `isAuthenticated` and `error`, and two actions, `completeMfaLogin` and `logout`. The provider reads the session on mount, renews it every twelve minutes while a user is signed in and signs out when a renewal fails. It holds no token: the tokens live only in the httpOnly cookies.

### Admin App (`apps/admin`)

| File                                  | Purpose                                                                                   |
| ------------------------------------- | ----------------------------------------------------------------------------------------- |
| `app/actions/auth.ts`                 | `loginAction()` and `changeRequiredPasswordAction()` — Server Actions, with MFA support   |
| `app/api/backend/[...path]/route.ts`  | API proxy that reads `admin-session`, injects the Bearer token and retries once on expiry |
| `app/api/auth/refresh/route.ts`       | Page-load token refresh from the `admin-refresh` and `admin-csrf` cookies                 |
| `app/[locale]/(dashboard)/layout.tsx` | Server Component guard: verifies the token, or redirects to refresh or login              |
| `components/auth/login-form.tsx`      | Client component: `useActionState` login form with the two-step MFA input                 |
| `components/shared/SidebarNav.tsx`    | Posts the sign-out form to `app/api/auth/logout/route.ts`                                 |
| `proxy.ts`                            | Route gate on cookie presence, composed with locale routing                               |
| `lib/auth/backend-client.ts`          | `authenticateAdmin()`, `verifyAccessToken()`, `logoutFromBackend()`                       |
| `lib/auth/sessionCookie.ts`           | The only module that sets or clears the three admin auth cookies                          |
| `lib/auth/types.ts`                   | `AdminAuthState`, `AuthenticateAdminResult`, `AdminUserProfile`, `TokenPair`              |
| `lib/apiClient.ts`                    | Centralized API client using `/api/backend` proxy                                         |

E2E tests (`tests/e2e/`) drive the real login flow; `tests/e2e/helpers.ts` reads the `admin-session` cookie through `page.context().cookies()`, because an httpOnly cookie is invisible to `document.cookie`.

## Backend Endpoints (Fastify API)

### Client Auth Endpoints

All routes are in `apps/api/src/auth/customerAuthRoutes.ts`; the client app reaches them through its backend proxy.

| Endpoint                                | Method | Purpose                       | Request                                                                       | Response                                                                                                                                      |
| --------------------------------------- | ------ | ----------------------------- | ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `/customer/auth/register`               | POST   | Register account + user       | `{ accountName, accountEmail?, firstName, lastName, email, password, plan? }` | `{ ok: true, data: { account, user, accessToken, refreshToken } }` (201)                                                                      |
| `/customer/auth/login`                  | POST   | Authenticate (step 1)         | `{ email, password, accountSlug? }`                                           | `{ ok: true, data: { user, account, accessToken, refreshToken } }` or `{ ok: true, data: { mfaRequired, challengeToken, expiresInSeconds } }` |
| `/customer/auth/login/mfa`              | POST   | Complete MFA login (step 2)   | `{ challengeToken, code }`                                                    | `{ ok: true, data: { user, account, accessToken, refreshToken } }`                                                                            |
| `/customer/auth/me`                     | GET    | Get current user              | `Authorization: Bearer <token>`                                               | `{ ok: true, data: { user } }`                                                                                                                |
| `/customer/auth/logout`                 | POST   | Revoke the session            | `{ refreshToken? }`                                                           | `{ ok: true, data: { message } }`                                                                                                             |
| `/customer/auth/refresh`                | POST   | Refresh tokens                | `{ refreshToken }`                                                            | `{ ok: true, data: { accessToken, refreshToken } }`                                                                                           |
| `/customer/auth/request-password-reset` | POST   | Send a password-reset message | `{ email }`                                                                   | `{ ok: true, data: { message } }`                                                                                                             |
| `/customer/auth/reset-password`         | POST   | Set a new password            | `{ token, newPassword }`                                                      | `{ ok: true, data: { message } }`                                                                                                             |

> **Note:** the public `POST /auth/register` admin-creation endpoint was removed for CWE-269 (privilege escalation via a client-supplied `role`; PR #126). Client-app user registration uses `POST /customer/auth/register`; the first administrator is created by the command `create-first-admin` (`CreateFirstAdministratorUseCase`) and every other one by an administrator who holds the permission, through `POST /admin/users` (`CreateAdministratorUseCase`), never by a public route.

### Admin Auth Endpoints

| Endpoint              | Method | Purpose                                | Request                                     | Response                                                               |
| --------------------- | ------ | -------------------------------------- | ------------------------------------------- | ---------------------------------------------------------------------- |
| `/admin/auth/login`   | POST   | Admin login (MFA support)              | `{ email, password, mfaToken?, deviceId? }` | `{ ok: true, data: { user, tokens, requiresMfa?, mfaSessionToken? } }` |
| `/admin/auth/me`      | GET    | Get admin user                         | `Authorization: Bearer <token>`             | `{ ok: true, data: { user } }`                                         |
| `/admin/auth/logout`  | POST   | Close the session of the refresh token | `{ refreshToken }`                          | `{ ok: true, data: { message } }`                                      |
| `/admin/auth/refresh` | POST   | Refresh admin tokens                   | `{ refreshToken, csrfToken }`               | `{ ok: true, data: { tokens } }`                                       |

## Security Notes

### Token Storage

- Access tokens are **never stored in localStorage or sessionStorage**
- Tokens live only in httpOnly cookies, which are not accessible to JavaScript
- The `secure` flag ensures cookies are only sent over HTTPS in production
- The `sameSite: lax` setting keeps the cookies off another site's requests that change state, while allowing top-level navigation; it is one of the layers of [CSRF Protection](#csrf-protection)

### Token Injection

- The API proxy reads tokens from httpOnly cookies on the server side
- Tokens are injected into the `Authorization: Bearer` header before sending requests to the backend
- Client-side code never directly handles or transmits tokens

### Rate Limiting

Auth endpoints are subject to rate limiting to prevent brute force attacks:

- **Client:** `/customer/auth/login` (MFA step 2 included) and `/customer/auth/refresh` get the `AUTH` preset of the global limiter, **5 requests per 15 minutes** per client IP and route (`apps/api/src/security/httpRateLimitPreHandler.ts`)
- **Admin:** `/admin/auth/login` carries its own route limit, 15 requests per minute per client IP (`apps/api/src/admin/auth/adminAuthRoutes.ts`)
- `ENABLE_RATE_LIMITING=false` turns both off, and the API starts with it only under `NODE_ENV=test`
- The global limiter sets `X-RateLimit-Remaining` (requests left in the bucket) and `X-RateLimit-Reset` (the reset time in epoch milliseconds) on every response it governs; it sends no `X-RateLimit-Limit` header
- An exceeded limit returns HTTP 429 (Too Many Requests) with `Retry-After` in seconds

Repeated login failures are throttled separately, by backoff and account lockout (`BruteForceProtectionPort`).

### MFA Protection (Admin Only)

- MFA tokens are temporary and tied to a session ID
- Each OTP is single-use and expires after a short window (typically 5 minutes)
- Failed OTP attempts are logged and contribute to account lockout after repeated failures
- Successful OTP validation requires both the OTP and the session ID from the initial login

### The seed of a second factor

A seed has 160 bits, the length RFC 4226 §4 recommends, and one shorter than 128 bits is refused: the right code of such a seed answers a server error, and the log names `SecretTooShortError`. Seeds enrolled before `otplib` 13 have 80 bits, and by the Maintainer's decision of 2026-12-16 they are enrolled again instead of accepted, because no environment in production holds one.

- **A Member** signs in with a backup code, turns the second factor off with another and enrols again.
- **An administrator** cannot do it alone, because the Admin sign-in takes six digits and no backup code: another administrator with the permission to manage users turns it off (`POST /admin/users/:userId/mfa/force-disable`), and where there is no other, it is turned off in the database.

### Accepted residuals of the single-use claims

Each single-use credential is consumed by one compare-and-swap the database serialises. Three costs of that design are accepted, and each is named at its site so a reader meets it where the code is; a change that closes one updates its site and this list.

- **Admin password reset confirm.** The `PASSWORD_RESET_COMPLETED` security event and the session revocation run after the claim, outside it: a throw in either leaves the password already changed while the caller receives a 500 (`apps/api/src/admin/auth/PasswordService.ts:489-493`).
- **Backup-code sibling claims.** Two concurrent verifications of different backup codes for the same user can collide: the refused one raises the `MFA_BACKUP_CODE_REUSE_REJECTED` audit event and the reuse alarm it did not earn, but its code stays unconsumed and a retry succeeds (`packages/ports/src/MfaUserRepositoryPort.ts:106-112`; [runbook](../runbooks/alert-mfa-backup-code-reuse.md)).
- **The used-index filter is a cost optimisation, not the control.** `MfaService` skips a backup-code index its snapshot already shows consumed only to save argon2 work; the snapshot predates the hashing window, so it is stale exactly when it would matter. The adapter claim is the single-use authority, and removing the skip changes cost and nothing else (`apps/api/src/admin/auth/MfaService.ts:251-257`).

A refresh token is not a single-use credential in either application: the admin renewal answers the same one, and a Member's earlier ones keep renewing until the session closes. Rotation with reuse detection is the plan rows DEF-164, for administrators, and `core-refresh-no-rotation-02`, for Members (`docs/product/plan/chain.md`).

### CSRF Protection

- **The portal's proxy, in both applications.** A request that changes state (any method but `GET`, `HEAD` and `OPTIONS`) is forwarded only when its `Origin` names the host it is addressed to, `X-Forwarded-Host` first when a proxy sets it. Any other, one with no origin or with `null` included, is refused with 403 before a cookie is read, anything is sent to the API or a session is renewed (`isForeignWrite`, `packages/shared/src/requestOrigin.ts`). The admin sign-out route asks the same.
- **The API, for an administrator.** The request carries the CSRF token of the session its access token names ([What an administrator's request must carry](#what-an-administrators-request-must-carry)).
- **The cookies** are `sameSite: lax`.
- **Server Actions** are held to the same origin by Next.js itself.

## Environment Variables

Both client and admin apps support these environment variables:

```bash
# API Backend URL (defaults to http://localhost:3000)
API_URL=http://localhost:3000

# Public API URL (used as fallback only)
NEXT_PUBLIC_API_URL=http://localhost:3000

# Node environment
NODE_ENV=production|development
```

In development, the default `http://localhost:3000` usually suffices. In production, set `API_URL` to your backend domain (e.g., `https://api.example.com`).

## Response Structure

Backend endpoints return a consistent response structure (`sendSuccess` in `apps/api/src/lib/route-handler/BaseRouteHandler.ts` and `sendError` in `apps/api/src/lib/route-handler/LegacyReplyHelpers.ts`):

```typescript
{
  ok: boolean;
  data?: T;          // Response data (only present if ok: true)
  error?: string;    // Error message (only present if ok: false)
  details?: unknown; // Optional error details (only present if ok: false)
}
```

Client code narrows on `ok` before reading the data:

```typescript
const data = body.ok ? body.data : undefined;
```

## Logout Flow

The two applications log out through different paths:

- **Client:** the auth context's `logout()` calls `POST /api/backend/customer/auth/logout` (`lib/auth/authApi.ts`); the backend proxy adds the refresh token from `customer-refresh`, forwards the call to `POST /customer/auth/logout`, which verifies who signed that token, asks for no access token and revokes the session, and clears both cookies whatever the backend answered.
- **Admin:** the sidebar's form posts to the portal's route `POST /api/auth/logout` (`app/api/auth/logout/route.ts`), which sends the refresh token from `admin-refresh` to `POST /admin/auth/logout`, clears the three cookies with `clearAuthCookies()` and redirects to the sign-in. The route is outside the session gate (`proxy.ts`), which redirects every request without the 15-minute `admin-session` cookie, a Server Action's included, so a sign-out closes the session from a page left open longer than that too. It refuses a request whose `Origin` is not the portal's.

Both are idempotent: even if the backend logout fails, the cookies are still deleted, so the user is logged out locally. When the backend did close the session, the guards refuse every access token already issued in it from the next request on. When it could not (a Member's sign-out answers 503 while Redis does not answer), the tokens stay valid until they expire.

## When an administrator's refresh token is suspected to have leaked

1. **Close every session of the administrator.** Each of these does it, and the guards refuse the access tokens of a closed session from the next request on ([Session State on Every Request](#session-state-on-every-request)):
   - the administrator changes its password, or resets it;
   - another administrator deactivates it (Users, in the Admin), and reactivates it once the matter is settled.
2. **Read what the session did.** The `AuditLog` rows of the administrator hold its sign-ins (`LOGIN_SUCCESS`) with their address and user agent, its sign-outs (`LOGOUT`) and its actions.
3. **Review its second factor**, and escalate to the security team: the administrators' surface is the most privileged of the system.

## Troubleshooting

### User Redirected to Login After Valid Login

**Cause:** The proxy gate found no session cookie, or a Server Component could not verify the token.

**Solution:**

1. Verify the backend API is running and returning tokens
2. Check browser DevTools → Network tab → verify the auth request returns `ok: true`
3. Ensure the cookie name matches the app (client uses `customer-session`, admin uses `admin-session`)
4. Verify `secure` flag is correct (false in development, true in production with HTTPS)

### "Authentication failed - no token received"

**Cause:** The client's `loginAction()` got a successful backend response with no access token in it.

**Solution:**

1. Check the backend response structure — should be `{ ok: true, data: { accessToken, ... } }`
2. Verify the backend auth service is configured correctly
3. Check backend logs for validation or database errors

### Token Expires Immediately

**Cause:** The backend no longer verifies the token, typically because the secret that signed it changed. Only the backend verifies tokens; the frontends store and forward them.

**Solution:**

1. Ensure the backend signing secrets are set and unchanged since the token was issued: `CUSTOMER_JWT_SECRET` for the client (access, refresh and MFA-challenge tokens, `apps/api/src/auth/customerJwt.ts`), `ADMIN_JWT_ACCESS_SECRET` and `ADMIN_JWT_REFRESH_SECRET` for the admin app (`apps/api/src/admin/auth/adminAuthConfig.ts`)
2. Restart the backend after changing any of them; every token signed with the old value stops verifying
3. Clear all cookies in browser DevTools and try again

### MFA Not Working (Admin App)

**Cause:** MFA not enabled in backend for the user account, or session token is invalid.

**Solution:**

1. Verify the user's MFA status in the database (admin panel or direct query)
2. Check backend logs for MFA validation errors
3. Ensure the `mfaSessionToken` is passed correctly on the second form submission
4. Verify the backend MFA endpoint configuration
