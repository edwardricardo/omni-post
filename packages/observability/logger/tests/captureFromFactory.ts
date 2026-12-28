/**
 * @file captureFromFactory.ts
 * @description A logger of the public factory whose written lines a suite reads back.
 * @layer infrastructure
 */
import { vi } from "vitest";
import pino from "pino";
import { createLogger } from "../src/index.js";

/** A logger of the factory, and what its destination received. */
export interface Capture {
  readonly log: pino.Logger;
  /** Every line written so far, parsed. */
  readonly lines: () => Record<string, unknown>[];
}

/**
 * @description Builds a logger through the public factory and captures the serialized lines its
 *   destination receives, so the assertions read what an operator would read. The level is pinned
 *   to `info` so the result does not depend on `LOG_LEVEL`. The capture is a spy, which the suite
 *   restores.
 * @param name - The logger's name
 * @returns The logger and its written lines
 */
export function captureFromFactory(name: string): Capture {
  const log = createLogger(name);
  log.level = "info";
  const destination = Reflect.get(log, pino.symbols.streamSym) as
    { write(line: string): boolean } | undefined;
  // `pino.symbols` is pino's exported extension surface; a pino that stops exposing the
  // destination there must fail here, by name, and not as an empty capture.
  if (typeof destination?.write !== "function") {
    throw new Error(
      "pino.symbols.streamSym no longer resolves the logger's destination: update this capture before trusting the assertions"
    );
  }
  const write = vi.spyOn(destination, "write").mockImplementation(() => true);
  return {
    log,
    lines: () => write.mock.calls.map(([line]) => JSON.parse(line) as Record<string, unknown>),
  };
}
