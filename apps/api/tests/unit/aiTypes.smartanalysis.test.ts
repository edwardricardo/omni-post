/**
 * Tests for edge-case validation behaviour of the AI route schemas.
 * Imports the Zod schema directly from routes.ts.
 *
 * @file aiTypes.smartanalysis.test.ts
 * @description Tests for AI Schemas - edge cases of GenerateOptionsSchema
 * @layer infrastructure
 */

import { describe, it, expect } from "vitest";
import { GenerateOptionsSchema } from "../../src/ai/routes.js";

describe("AI Schemas - Edge Cases", () => {
  it("should not enforce min/max on temperature in GenerateOptionsSchema", () => {
    expect(GenerateOptionsSchema.safeParse({ temperature: -1 }).success).toBe(true);
    expect(GenerateOptionsSchema.safeParse({ temperature: 0 }).success).toBe(true);
    expect(GenerateOptionsSchema.safeParse({ temperature: 2 }).success).toBe(true);
  });

  it("should not enforce min/max on maxTokens in GenerateOptionsSchema", () => {
    expect(GenerateOptionsSchema.safeParse({ maxTokens: 0 }).success).toBe(true);
    expect(GenerateOptionsSchema.safeParse({ maxTokens: -100 }).success).toBe(true);
    expect(GenerateOptionsSchema.safeParse({ maxTokens: 100000 }).success).toBe(true);
  });
});
