/**
 * @file types.ts
 * @description Public types for OIDC SSO configuration hooks.
 * @layer infrastructure
 */

interface AttributeMapping {
  email: string;
  firstName?: string;
  lastName?: string;
  displayName?: string;
}

export interface OidcConfig {
  id: string;
  accountId: string;
  issuerUrl: string;
  clientId: string;
  clientSecret: string;
  scopes: string[];
  attributeMapping: AttributeMapping;
  isActive: boolean;
}

export interface ConfigureOidcInput {
  issuerUrl: string;
  clientId: string;
  clientSecret: string;
  scopes?: string[];
  attributeMapping: AttributeMapping;
}
