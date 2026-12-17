/**
 * @file samlAnswer.ts
 * @description The answer an identity provider posts to a SAML callback, signed here with node's own
 *   crypto, so that no library under test signs what it then verifies. The XML is written in the form
 *   exclusive canonicalization gives it, which is what makes the digest of a string the digest of
 *   its element (https://www.w3.org/TR/xml-exc-c14n/).
 * @layer infrastructure
 */
import { createHash, createSign, generateKeyPairSync, type KeyObject } from "node:crypto";

const EXCLUSIVE_C14N = "http://www.w3.org/2001/10/xml-exc-c14n#";
const ENVELOPED = "http://www.w3.org/2000/09/xmldsig#enveloped-signature";
const RSA_SHA256 = "http://www.w3.org/2001/04/xmldsig-more#rsa-sha256";
const SHA256 = "http://www.w3.org/2001/04/xmlenc#sha256";

/** What an answer states; each field is a check the callback makes. */
export interface SamlAnswer {
  /** The identity provider, as the response names it. */
  readonly issuer: string;
  /** The identity provider, as the assertion names it; `issuer` when left out. */
  readonly assertionIssuer?: string;
  /** The service provider the assertion is meant for. */
  readonly audience: string;
  /** The callback the assertion is delivered to. */
  readonly recipient: string;
  readonly email: string;
  readonly issuedAt: Date;
  /** The end of the assertion's conditions. */
  readonly conditionsEnd: Date;
  /** The end of the time the assertion may be delivered in. */
  readonly deliveryEnd: Date;
  readonly signedWith: KeyObject;
  /** The key of the assertion's own signature; `signedWith` when left out. */
  readonly assertionSignedWith?: KeyObject;
}

/** A key pair of an identity provider that exists for one suite. */
export interface IdentityProviderKey {
  readonly privateKey: KeyObject;
  /** The public key as the configuration stores it; the library reads the key of any PEM. */
  readonly publicPem: string;
}

/**
 * @function makeIdentityProviderKey
 * @description A throwaway RSA key pair.
 * @returns The private key, and the public one in PEM.
 */
export function makeIdentityProviderKey(): IdentityProviderKey {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return { privateKey, publicPem: publicKey.export({ type: "spki", format: "pem" }).toString() };
}

/** `element` with its enveloped signature after its issuer, where the schema puts it. */
function signed(element: string, id: string, key: KeyObject): string {
  const digest = createHash("sha256").update(element).digest("base64");
  const signedInfo = (namespace: string): string =>
    `<ds:SignedInfo${namespace}>` +
    `<ds:CanonicalizationMethod Algorithm="${EXCLUSIVE_C14N}"></ds:CanonicalizationMethod>` +
    `<ds:SignatureMethod Algorithm="${RSA_SHA256}"></ds:SignatureMethod>` +
    `<ds:Reference URI="#${id}"><ds:Transforms>` +
    `<ds:Transform Algorithm="${ENVELOPED}"></ds:Transform>` +
    `<ds:Transform Algorithm="${EXCLUSIVE_C14N}"></ds:Transform></ds:Transforms>` +
    `<ds:DigestMethod Algorithm="${SHA256}"></ds:DigestMethod>` +
    `<ds:DigestValue>${digest}</ds:DigestValue></ds:Reference></ds:SignedInfo>`;
  const dsNamespace = ' xmlns:ds="http://www.w3.org/2000/09/xmldsig#"';
  const value = createSign("RSA-SHA256").update(signedInfo(dsNamespace)).sign(key, "base64");
  const afterIssuer = element.indexOf("</saml:Issuer>") + "</saml:Issuer>".length;
  return (
    element.slice(0, afterIssuer) +
    `<ds:Signature${dsNamespace}>${signedInfo("")}` +
    `<ds:SignatureValue>${value}</ds:SignatureValue></ds:Signature>` +
    element.slice(afterIssuer)
  );
}

/**
 * @function encodeSamlAnswer
 * @description The response with one assertion, each with a signature of its own.
 * @param answer - What the answer states.
 * @returns The `SAMLResponse` field of the form the browser posts.
 */
export function encodeSamlAnswer(answer: SamlAnswer): string {
  const issuedAt = answer.issuedAt.toISOString();
  const samlNamespace = ' xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion"';
  const assertion =
    `<saml:Assertion${samlNamespace} ID="_assertion-1" IssueInstant="${issuedAt}" Version="2.0">` +
    `<saml:Issuer>${answer.assertionIssuer ?? answer.issuer}</saml:Issuer>` +
    `<saml:Subject><saml:NameID>${answer.email}</saml:NameID>` +
    `<saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer">` +
    `<saml:SubjectConfirmationData NotOnOrAfter="${answer.deliveryEnd.toISOString()}" Recipient="${answer.recipient}"></saml:SubjectConfirmationData>` +
    `</saml:SubjectConfirmation></saml:Subject>` +
    `<saml:Conditions NotBefore="${issuedAt}" NotOnOrAfter="${answer.conditionsEnd.toISOString()}">` +
    `<saml:AudienceRestriction><saml:Audience>${answer.audience}</saml:Audience></saml:AudienceRestriction>` +
    `</saml:Conditions>` +
    `<saml:AttributeStatement><saml:Attribute Name="email"><saml:AttributeValue>${answer.email}</saml:AttributeValue></saml:Attribute></saml:AttributeStatement>` +
    `</saml:Assertion>`;
  const response =
    `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" Destination="${answer.recipient}" ID="_response-1" IssueInstant="${issuedAt}" Version="2.0">` +
    `<saml:Issuer${samlNamespace}>${answer.issuer}</saml:Issuer>` +
    `<samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"></samlp:StatusCode></samlp:Status>` +
    `${signed(assertion, "_assertion-1", answer.assertionSignedWith ?? answer.signedWith)}</samlp:Response>`;
  return Buffer.from(signed(response, "_response-1", answer.signedWith)).toString("base64");
}
