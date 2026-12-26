/**
 * Logger Factory Tests
 *
 * Tests for the unified logger factory following TDD principles.
 *
 * @file logger.test.ts
 * @description Tests for Logger Factory
 * @layer infrastructure
 */

import { describe, it, expect, vi } from "vitest";
import pino from "pino";
import { createLogger } from "../../src/lib/logger.js";

describe("Logger Factory", () => {
  describe("createLogger", () => {
    it("should include the name in log bindings", () => {
      const testLogger = createLogger("my-service");
      testLogger.level = "warn";
      // The serialized line is what an operator reads, so the assertion reads it.
      const destination = Reflect.get(testLogger, pino.symbols.streamSym) as {
        write(line: string): boolean;
      };
      const write = vi.spyOn(destination, "write").mockImplementation(() => true);

      testLogger.warn("name binding check");

      const [line] = write.mock.calls.map(
        ([chunk]) => JSON.parse(chunk) as Record<string, unknown>
      );
      expect(line?.name).toBe("my-service");
    });

    it("should default to info level when LOG_LEVEL not set", () => {
      // Logger defaults to info level when LOG_LEVEL env is not explicitly set
      const testLogger = createLogger("level-test");
      // Default level should be 'info' or what's set in env
      const expectedLevel = process.env.LOG_LEVEL || "info";
      expect(testLogger.level).toBe(expectedLevel);
    });
  });
});
