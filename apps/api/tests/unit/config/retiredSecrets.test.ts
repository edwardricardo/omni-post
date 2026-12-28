/**
 * @file retiredSecrets.test.ts
 * @description `OAUTH_ENCRYPTION_KEY` and `JWT_SECRET` are retired names of the API's environment: the
 *   schema gives no such variable, and refuses either while it is set, the refusal naming the
 *   variable and its constraint and never its value, and nothing being written to a stream. A value
 *   that is empty or only blanks counts as unset. Driven through the real `parseApiEnv`, each case
 *   with an environment of its own.
 * @layer infrastructure
 */
import { beforeAll, beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";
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

/** A value the refusal may never carry: long enough for any secret rule the schema ever held. */
const PLANTED = "planted-Retired-Secret-Value-w5r2-k9";

/** The retired secrets, each with the constraint its refusal states. */
const RETIRED_SECRETS = [
  {
    variable: "OAUTH_ENCRYPTION_KEY",
    constraint:
      "OAUTH_ENCRYPTION_KEY was removed. Nothing in the API reads it and nothing replaced it: " +
      "the table it was meant to encrypt no longer exists, so its value protects nothing. " +
      "Delete it from the environment.",
  },
  {
    variable: "JWT_SECRET",
    constraint:
      "JWT_SECRET was removed. Nothing in the API reads it and nothing replaced it, so its value " +
      "configures nothing. Delete it from the environment.",
  },
] as const;

describe("the API's environment refuses a retired secret while it is set", () => {
  let parseApiEnv: ParseApiEnv;

  beforeAll(async () => {
    parseApiEnv = await loadParseApiEnv();
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("accepts an environment without OAUTH_ENCRYPTION_KEY, and gives no such variable", () => {
    const environment = makeApiEnv({ OAUTH_ENCRYPTION_KEY: undefined });

    const parsed = parseApiEnv(environment);

    expect(parsed.DATABASE_URL).toBe(environment.DATABASE_URL);
    expectTypeOf(parsed).not.toHaveProperty("OAUTH_ENCRYPTION_KEY");
    expectTypeOf(parsed).not.toHaveProperty("JWT_SECRET");
  });

  it.each(RETIRED_SECRETS)(
    "refuses $variable set alone, naming it and its constraint and never its value",
    ({ variable, constraint }) => {
      const refusal = refusalUnder(parseApiEnv, makeApiEnv({ [variable]: PLANTED }));

      expect(refusal).toMatchObject({
        code: "ENV_VARIABLES_REFUSED",
        params: { variables: [variable] },
        message: refusedMessage([variable]),
      });
      expect(causeText(refusal)).toContain(`\n  - ${variable}: ${constraint}\n`);
      expect(refusal?.message).not.toContain(PLANTED);
      expect(JSON.stringify(refusal?.params)).not.toContain(PLANTED);
      expect(causeText(refusal)).not.toContain(PLANTED);
    }
  );

  it.each(RETIRED_SECRETS)(
    "writes nothing to standard output or standard error while it refuses $variable",
    ({ variable }) => {
      const { result: refusal, written } = writtenDuring(() =>
        refusalUnder(parseApiEnv, makeApiEnv({ [variable]: PLANTED }))
      );

      expect(refusal).toMatchObject({
        code: "ENV_VARIABLES_REFUSED",
        params: { variables: [variable] },
      });
      expect(written).toEqual([]);
    }
  );

  it.each(
    RETIRED_SECRETS.flatMap(({ variable }) => ["", "   "].map((value) => ({ variable, value })))
  )(
    "takes $variable set to $value as unset, as for every other retired name",
    ({ variable, value }) => {
      const refusal = refusalUnder(parseApiEnv, makeApiEnv({ [variable]: value }));

      expect(refusal).toBeUndefined();
    }
  );
});
