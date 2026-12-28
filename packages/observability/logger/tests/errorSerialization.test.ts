/**
 * @file errorSerialization.test.ts
 * @description Holds that an error logged under `err` through the packages' base logger reaches the
 *              destination with its type, message and stack, beside the line's own fields.
 * @layer infrastructure
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { captureFromFactory } from "./captureFromFactory.js";

describe("createLogger error serialization", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("writes a failure line's error under err with its type, message and stack, beside its code and the line's own fields", () => {
    const { log, lines } = captureFromFactory("redaction-failure-line");
    const error = new Error("the provider refused the post");

    log.error({ code: "INTERNAL_ERROR", err: error, jobId: "job-1" }, "Publish job failed");

    const [entry, ...rest] = lines();
    expect(rest).toEqual([]);
    expect(entry).toMatchObject({
      code: "INTERNAL_ERROR",
      jobId: "job-1",
      msg: "Publish job failed",
      err: { type: "Error", message: "the provider refused the post", stack: error.stack },
    });
    expect(entry).not.toHaveProperty("error");
  });
});
