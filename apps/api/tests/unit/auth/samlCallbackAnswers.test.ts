/**
 * @file samlCallbackAnswers.test.ts
 * @description Which answers the SAML callback accepts: one signed with the key of the configuration,
 *   from the identity provider it names, for this service provider, inside its two time limits. Each
 *   refusal changes one of those things in an answer that is otherwise accepted. The library is the
 *   real one.
 * @layer infrastructure
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  encodeSamlAnswer,
  makeIdentityProviderKey,
  type SamlAnswer,
} from "../helpers/samlAnswer.js";
import {
  makeSamlConfiguration,
  closeSsoApp,
  makeSsoApp,
  ACCOUNT_ID,
  callbackOn,
} from "../helpers/ssoApp.js";

// `env.ts` calls `process.loadEnvFile()` on import, which would add an env file's variables to the
// fixture; vi.hoisted installs the spy before any import of this file can load env.ts.
vi.hoisted(() => vi.spyOn(process, "loadEnvFile").mockImplementation(() => undefined));

const NOW = new Date("2026-01-15T12:00:00.000Z");
const IDENTITY_PROVIDER = makeIdentityProviderKey();
const CONFIGURATION = makeSamlConfiguration({ idpCertificate: IDENTITY_PROVIDER.publicPem });

/** The instant `seconds` away from the one the suite runs at. */
function secondsFromNow(seconds: number): Date {
  return new Date(NOW.getTime() + seconds * 1000);
}

/** An answer the callback accepts. */
function makeAnswer(overrides: Partial<SamlAnswer> = {}): SamlAnswer {
  return {
    issuer: CONFIGURATION.idpEntityId,
    audience: CONFIGURATION.entityId,
    recipient: callbackOn("saml"),
    email: "member@example.test",
    issuedAt: secondsFromNow(-10),
    conditionsEnd: secondsFromNow(300),
    deliveryEnd: secondsFromNow(300),
    signedWith: IDENTITY_PROVIDER.privateKey,
    ...overrides,
  };
}

/** The callback's status and body for `answer`. */
async function answerOf(answer: SamlAnswer): Promise<{ status: number; body: unknown }> {
  const { app } = await makeSsoApp({ saml: CONFIGURATION });
  const response = await app.inject({
    method: "POST",
    url: `/auth/saml/${ACCOUNT_ID}/callback`,
    payload: { SAMLResponse: encodeSamlAnswer(answer) },
  });
  return { status: response.statusCode, body: response.json() };
}

describe("the answers a SAML callback accepts", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  });

  afterEach(async () => {
    vi.useRealTimers();
    await closeSsoApp();
  });

  it("accepts the answer of the configured identity provider and reads the member's email", async () => {
    expect(await answerOf(makeAnswer())).toEqual({
      status: 200,
      body: {
        ssoAuthenticated: true,
        email: "member@example.test",
        nameID: "member@example.test",
        requiresProvisioning: true,
      },
    });
  });

  it("refuses an answer signed with another key", async () => {
    expect(
      await answerOf(makeAnswer({ signedWith: makeIdentityProviderKey().privateKey }))
    ).toEqual({ status: 401, body: { error: "Invalid document signature" } });
  });

  it("refuses an answer whose assertion is signed with another key", async () => {
    const assertionSignedWith = makeIdentityProviderKey().privateKey;

    expect(await answerOf(makeAnswer({ assertionSignedWith }))).toEqual({
      status: 401,
      body: { error: "Invalid signature" },
    });
  });

  it("refuses an answer whose assertion names another identity provider", async () => {
    const assertionIssuer = "https://elsewhere.example.test/entity";

    expect(await answerOf(makeAnswer({ assertionIssuer }))).toEqual({
      status: 401,
      body: {
        error: `Unknown SAML issuer. Expected: ${CONFIGURATION.idpEntityId} Received: ${assertionIssuer}`,
      },
    });
  });

  it("names both identifiers when the identity provider writes its own with a trailing slash", async () => {
    const issuer = `${CONFIGURATION.idpEntityId}/`;

    expect(await answerOf(makeAnswer({ issuer }))).toEqual({
      status: 401,
      body: {
        error: `Unknown SAML issuer. Expected: ${CONFIGURATION.idpEntityId} Received: ${issuer}`,
      },
    });
  });

  it("refuses an answer meant for another service provider", async () => {
    const audience = "https://sp.example.test/saml/another-account";

    expect(await answerOf(makeAnswer({ audience }))).toEqual({
      status: 401,
      body: {
        error: `SAML assertion audience mismatch. Expected: ${CONFIGURATION.entityId} Received: ${audience}`,
      },
    });
  });

  it("refuses an assertion whose conditions ended a second ago", async () => {
    expect(await answerOf(makeAnswer({ conditionsEnd: secondsFromNow(-1) }))).toEqual({
      status: 401,
      body: { error: "SAML assertion expired: clocks skewed too much" },
    });
  });

  it("refuses an assertion delivered after its time, whose conditions still hold", async () => {
    expect(await answerOf(makeAnswer({ deliveryEnd: secondsFromNow(-1) }))).toEqual({
      status: 401,
      body: {
        error: "No valid subject confirmation found among those available in the SAML assertion",
      },
    });
  });
});
