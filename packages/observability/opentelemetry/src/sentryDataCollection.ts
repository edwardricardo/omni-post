/**
 * @file sentryDataCollection.ts
 * @description What an event may carry to Sentry, for the API and both portals: the one list each
 *              `Sentry.init` passes as `dataCollection`. Sentry's own default collects a request's
 *              cookies, headers and body, and a Member's password travels in a body, so every
 *              category is decided here and none is left to the library
 *              (https://docs.sentry.io/platforms/javascript/configuration/options/#dataCollection).
 *              It also holds the names of the query parameters no telemetry channel exports. It
 *              imports nothing: a portal's browser bundle takes the lists alone, and the bundler of
 *              `next dev`, which reads this source and resolves no `.js` specifier to a `.ts` file,
 *              can load it.
 * @layer infrastructure
 */
/**
 * The query parameter names whose values telemetry never exports. A name matches exactly, as a
 * whole name, after the percent and `+` decoding a query parser applies. To add a name, add it here
 * with the place in this product that receives or sends it in a query string, or hands it out in a
 * link; every channel reads this list, so nothing else needs to change.
 */
export const SENSITIVE_QUERY_PARAMETERS = [
  // An OAuth authorization code: the provider and OIDC callbacks receive it
  // (`apps/api/src/auth/providerOAuthFlow.ts`, `apps/api/src/auth/oidcRoutes.ts`), and the Facebook
  // token exchange of `apps/api/src/auth/providerOAuthConfigs.ts` sends it.
  "code",
  // The OAuth state that binds a callback to the flow that started it; the same callbacks receive it.
  "state",
  // A provider access token: the Graph API clients send it in the query
  // (`packages/providers/{facebook,instagram,threads}`, `apps/api/src/auth/providerOAuthConfigs.ts`).
  "access_token",
  // The seven names `@opentelemetry/instrumentation-http` redacts by default, kept so that handing it
  // this list as its own option replaces none of them: signed cloud storage and AWS request URLs.
  "sig",
  "Signature",
  "AWSAccessKeyId",
  "X-Goog-Signature",
  "X-Amz-Signature",
  "X-Amz-Credential",
  "X-Amz-Security-Token",
  // The Facebook app secret: the token exchanges of `packages/providers/facebook/src/apiClient.ts`
  // and `apps/api/src/auth/providerOAuthConfigs.ts` send it in the query.
  "client_secret",
  // A short-lived Facebook user token, exchanged for a long-lived one in
  // `packages/providers/facebook/src/apiClient.ts`.
  "fb_exchange_token",
  // The page access token sent to Facebook's `debug_token` in `packages/providers/facebook/src/apiClient.ts`.
  "input_token",
  // The GA4 Measurement Protocol secret, sent by `apps/api/src/infrastructure/adapters/GA4TrackingAdapter.ts`.
  "api_secret",
  // A Google API key: the Gemini connection test of `packages/core/settings/src/SettingsService.ts`
  // sends it through `fetch`.
  "key",
  // Handed out in a link, not a request this product traces today: a password-reset token
  // (`apps/api/src/admin/adminUserRoutes.ts`, `apps/api/src/admin/auth/adminAuthRoutes.ts`,
  // `packages/core/customer-auth/src/RequestPasswordResetUseCase.ts`), a team invitation token
  // (`packages/core/team/src/InviteTeamMemberUseCase.ts`) and a Paddle customer-portal token
  // (`apps/api/src/infrastructure/billing/PaddlePaymentAdapter.ts`).
  "token",
  // Handed out in a link, not a request this product traces today: the Paddle checkout token
  // (`apps/api/src/infrastructure/billing/PaddlePaymentAdapter.ts`).
  "customer_token",
] as const;

/**
 * The categories of data Sentry may collect. A header travels only when it is named here: a list of
 * the forbidden ones would let through the next header that carries a token. A query parameter
 * travels with its value unless it is one of `SENSITIVE_QUERY_PARAMETERS`, the rule of every
 * telemetry channel.
 */
export const SENTRY_DATA_COLLECTION = {
  userInfo: false,
  cookies: false,
  httpHeaders: {
    request: { allow: ["accept-language", "content-length", "content-type", "user-agent"] },
    response: { allow: ["content-length", "content-type"] },
  },
  httpBodies: [],
  urlQueryParams: { deny: [...SENSITIVE_QUERY_PARAMETERS] },
  graphQL: { document: false, variables: false },
  genAI: { inputs: false, outputs: false },
  mcp: { inputs: false, outputs: false },
  databaseQueryData: false,
  queues: false,
  stackFrameVariables: false,
  frameContextLines: 7,
};
