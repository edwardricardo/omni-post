/**
 * @file retiredApiAddress.test.ts
 * @description `APP_BASE_URL` is refused by the API's environment while it is set: the refusal says the
 *   value belongs in `API_BASE_URL`, the one name of the API's public address, and carries the value
 *   nowhere. A blank value is unset, and the name is refused beside a variable a rule over the whole
 *   environment refuses. Driven through the real `parseApiEnv`, each case with an environment of its
 *   own.
 * @layer infrastructure
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type ParseApiEnv,
  causeText,
  loadParseApiEnv,
  refusalUnder,
  refusedMessage,
  writtenDuring,
} from "../helpers/apiEnvRefusal.js";
import { makeApiEnv } from "../helpers/publicAddressEnv.js";

// `env.ts` calls `process.loadEnvFile()` on import, which would add an env file's variables to the
// fixture; vi.hoisted installs the spy before any import of this file can load env.ts.
vi.hoisted(() => vi.spyOn(process, "loadEnvFile").mockImplementation(() => undefined));

/**
 * A value of `APP_BASE_URL` that the origin rule of a public address accepts, so a refusal can come
 * only from the name being set; its host is the part a refusal may never carry.
 */
const PLANTED_HOST = "planted-retired-address-w5r2.example.test";

/** The constraint the refusal of `APP_BASE_URL` states. */
const APP_BASE_URL_CONSTRAINT =
  "APP_BASE_URL was removed: API_BASE_URL names the API for the OIDC redirect_uri, as for " +
  "every other address of it, so this value is read by nothing. Its value " +
  "belongs in API_BASE_URL: set API_BASE_URL to the API's public origin, then unset " +
  "APP_BASE_URL. Where the two named different origins, the single sign-on callbacks now start " +
  "with API_BASE_URL: check that each OIDC identity provider registers " +
  "<API_BASE_URL>/customer/auth/oidc/<account>/callback as a redirect URI.";

describe("the API's environment refuses APP_BASE_URL while it is set", () => {
  let parseApiEnv: ParseApiEnv;

  beforeAll(async () => {
    parseApiEnv = await loadParseApiEnv();
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("refuses APP_BASE_URL set alone, saying its value belongs in API_BASE_URL, and carries the value nowhere", () => {
    const { result: refusal, written } = writtenDuring(() =>
      refusalUnder(parseApiEnv, makeApiEnv({ APP_BASE_URL: `https://${PLANTED_HOST}` }))
    );

    expect(refusal).toMatchObject({
      code: "ENV_VARIABLES_REFUSED",
      params: { variables: ["APP_BASE_URL"] },
      message: refusedMessage(["APP_BASE_URL"]),
    });
    expect(causeText(refusal)).toContain(`\n  - APP_BASE_URL: ${APP_BASE_URL_CONSTRAINT}\n`);
    expect(refusal?.message).not.toContain(PLANTED_HOST);
    expect(JSON.stringify(refusal?.params)).not.toContain(PLANTED_HOST);
    expect(causeText(refusal)).not.toContain(PLANTED_HOST);
    expect(written).toEqual([]);
  });

  it.each(["", "   "])(
    "takes APP_BASE_URL set to %j as unset, as for every other retired name",
    (value) => {
      const refusal = refusalUnder(parseApiEnv, makeApiEnv({ APP_BASE_URL: value }));

      expect(refusal).toBeUndefined();
    }
  );

  it("names APP_BASE_URL beside a variable that a rule over the whole environment refuses", () => {
    const refusal = refusalUnder(
      parseApiEnv,
      makeApiEnv({ TRUSTED_PROXY_MODE: "trusted-ranges", APP_BASE_URL: `https://${PLANTED_HOST}` })
    );

    expect(refusal).toMatchObject({
      code: "ENV_VARIABLES_REFUSED",
      params: { variables: ["APP_BASE_URL", "TRUSTED_PROXY_RANGES"] },
      message: refusedMessage(["APP_BASE_URL", "TRUSTED_PROXY_RANGES"]),
    });
    expect(causeText(refusal)).toContain(`\n  - APP_BASE_URL: ${APP_BASE_URL_CONSTRAINT}\n`);
    expect(causeText(refusal)).toContain("\n  - TRUSTED_PROXY_RANGES: ");
    expect(causeText(refusal)).not.toContain(PLANTED_HOST);
  });
});
