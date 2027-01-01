/**
 * @file refusalNamesEveryCause.test.ts
 * @description One refusal of the API's environment names every cause: each retired name still set is
 *   named beside the declared variables that fail their own rule, and beside a variable a rule over
 *   the whole environment refuses, never with its value. The list of retired names this suite covers
 *   is held to the schema's own. Driven through the real `parseApiEnv`, each case with an environment
 *   of its own.
 * @layer infrastructure
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type ParseApiEnv,
  causeText,
  loadApiEnvModule,
  refusalUnder,
  refusedMessage,
} from "../helpers/apiEnvRefusal.js";
import { makeApiEnv } from "../helpers/publicAddressEnv.js";

// `env.ts` calls `process.loadEnvFile()` on import, which would add an env file's variables to the
// fixture; vi.hoisted installs the spy before any import of this file can load env.ts.
vi.hoisted(() => vi.spyOn(process, "loadEnvFile").mockImplementation(() => undefined));

/** A value the refusal may never carry: long enough for any secret rule the schema ever held. */
const PLANTED = "planted-Retired-Secret-Value-w5r2-k9";

/** Every name the schema refuses while it is set. */
const RETIRED_NAMES = [
  "TRUSTED_PROXY_HOP_COUNT",
  "CLIENT_APP_URL",
  "FRONTEND_URL",
  "ADMIN_URL",
  "OAUTH_ENCRYPTION_KEY",
  "JWT_SECRET",
  "APP_BASE_URL",
] as const;

/**
 * Declared variables that each fail their own rule: a required one missing, a URL that is not one,
 * a boolean outside its four spellings, whose rule ends in a transform, and a number that must be
 * whole and is not, after which Zod runs no check of the whole object.
 */
const INVALID_FIELDS: Record<string, string | undefined> = {
  JWT_ACCESS_SECRET: undefined,
  DATABASE_URL: "not a url",
  ENABLE_RATE_LIMITING: "maybe",
  DELETION_RECORD_RETENTION_YEARS: "2.5",
};

/** The variables `INVALID_FIELDS` refuses. */
const INVALID_VARIABLES = [
  "DATABASE_URL",
  "DELETION_RECORD_RETENTION_YEARS",
  "ENABLE_RATE_LIMITING",
  "JWT_ACCESS_SECRET",
];

describe("one refusal names every cause", () => {
  let parseApiEnv: ParseApiEnv;
  let removedVariableNames: readonly string[];

  beforeAll(async () => {
    const module = await loadApiEnvModule();
    parseApiEnv = module.parseApiEnv;
    removedVariableNames = module.REMOVED_VARIABLE_NAMES;
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("covers every name the schema retires, and no other", () => {
    expect([...RETIRED_NAMES].sort()).toEqual([...removedVariableNames].sort());
  });

  it.each(RETIRED_NAMES)(
    "names %s beside the declared variables that fail their own rule, and never its value",
    (variable) => {
      const refusal = refusalUnder(
        parseApiEnv,
        makeApiEnv({ ...INVALID_FIELDS, [variable]: PLANTED })
      );

      const named = [...INVALID_VARIABLES, variable].sort();
      expect(refusal).toMatchObject({
        code: "ENV_VARIABLES_REFUSED",
        params: { variables: named },
        message: refusedMessage(named),
      });
      expect(causeText(refusal)).toContain(`\n  - ${variable}: ${variable} was removed`);
      expect(refusal?.message).not.toContain(PLANTED);
      expect(JSON.stringify(refusal?.params)).not.toContain(PLANTED);
      expect(causeText(refusal)).not.toContain(PLANTED);
    }
  );

  it("names the limits turned off outside a test run beside every other cause", () => {
    const refusal = refusalUnder(
      parseApiEnv,
      makeApiEnv({
        NODE_ENV: "production",
        ENABLE_RATE_LIMITING: "false",
        TRUSTED_PROXY_MODE: "trusted-ranges",
        JWT_ACCESS_SECRET: undefined,
        OAUTH_ENCRYPTION_KEY: PLANTED,
      })
    );

    expect(refusal).toMatchObject({
      code: "ENV_VARIABLES_REFUSED",
      params: {
        variables: [
          "ENABLE_RATE_LIMITING",
          "JWT_ACCESS_SECRET",
          "OAUTH_ENCRYPTION_KEY",
          "TRUSTED_PROXY_RANGES",
        ],
      },
    });
  });

  it("names a retired name beside a variable that a rule over the whole environment refuses", () => {
    const refusal = refusalUnder(
      parseApiEnv,
      makeApiEnv({ TRUSTED_PROXY_MODE: "trusted-ranges", OAUTH_ENCRYPTION_KEY: PLANTED })
    );

    expect(refusal).toMatchObject({
      code: "ENV_VARIABLES_REFUSED",
      params: { variables: ["OAUTH_ENCRYPTION_KEY", "TRUSTED_PROXY_RANGES"] },
    });
    expect(causeText(refusal)).toContain("\n  - TRUSTED_PROXY_RANGES: ");
    expect(causeText(refusal)).not.toContain(PLANTED);
  });
});
