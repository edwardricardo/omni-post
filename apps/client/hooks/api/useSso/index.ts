/**
 * @file index.ts
 * @description Barrel export for the SSO hook module — preserves the public
 *              import path `@/hooks/api/useSso` after the file split.
 * @layer infrastructure
 */

export type { ConfigureOidcInput, OidcConfig } from "./types";

export { useOidcConfig } from "./queries";

export { useConfigureOidc, useDisableSso, useEnableOidc } from "./mutations";
