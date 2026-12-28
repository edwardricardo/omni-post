/**
 * @file shadowDatabaseUrl.test.ts
 * @description `SHADOW_DATABASE_URL`, which only `prisma migrate dev` reads, is optional in the API's
 *   environment: absent it is given as unset, set it is given as written, and a value that is not a
 *   URL is refused by name and never by value. Driven through the real `parseApiEnv`, each case with
 *   an environment of its own.
 * @layer infrastructure
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type ParseApiEnv,
  causeText,
  loadParseApiEnv,
  refusalUnder,
  refusedMessage,
} from "../helpers/apiEnvRefusal.js";
import { makeApiEnv } from "../helpers/publicAddressEnv.js";

// `env.ts` calls `process.loadEnvFile()` on import, which would add an env file's variables to the
// fixture; vi.hoisted installs the spy before any import of this file can load env.ts.
vi.hoisted(() => vi.spyOn(process, "loadEnvFile").mockImplementation(() => undefined));

/** A value the refusal may never carry: long enough for any secret rule the schema ever held. */
const PLANTED = "planted-Retired-Secret-Value-w5r2-k9";

describe("SHADOW_DATABASE_URL in the API's environment", () => {
  let parseApiEnv: ParseApiEnv;

  beforeAll(async () => {
    parseApiEnv = await loadParseApiEnv();
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("accepts an environment without SHADOW_DATABASE_URL, and gives it as unset", () => {
    const environment = makeApiEnv({ SHADOW_DATABASE_URL: undefined });

    const parsed = parseApiEnv(environment);

    expect(parsed.DATABASE_URL).toBe(environment.DATABASE_URL);
    expect(parsed.SHADOW_DATABASE_URL).toBeUndefined();
  });

  it("gives SHADOW_DATABASE_URL as the environment wrote it when it is set", () => {
    const shadow = "postgresql://omnipost:secret@127.0.0.1:5432/omnipostdb_shadow";

    const parsed = parseApiEnv(makeApiEnv({ SHADOW_DATABASE_URL: shadow }));

    expect(parsed.SHADOW_DATABASE_URL).toBe(shadow);
  });

  it("refuses a SHADOW_DATABASE_URL that is not a URL, naming it and never its value", () => {
    const refusal = refusalUnder(
      parseApiEnv,
      makeApiEnv({ SHADOW_DATABASE_URL: `not a url ${PLANTED}` })
    );

    expect(refusal).toMatchObject({
      code: "ENV_VARIABLES_REFUSED",
      params: { variables: ["SHADOW_DATABASE_URL"] },
      message: refusedMessage(["SHADOW_DATABASE_URL"]),
    });
    expect(causeText(refusal)).toContain("\n  - SHADOW_DATABASE_URL: ");
    expect(refusal?.message).not.toContain(PLANTED);
    expect(JSON.stringify(refusal?.params)).not.toContain(PLANTED);
  });
});
