/**
 * @file value-objects.scheduled-time.test.ts
 * @description Mutation-killing tests for ScheduledTime value object.
 * @layer infrastructure
 */

import { describe, it, vi, beforeEach } from "vitest";
import assert from "node:assert/strict";
import { ScheduledTime } from "@core/domain/value-objects/ScheduledTime.js";

const TEN_MIN = 10 * 60 * 1000;
const ONE_HOUR = 60 * 60 * 1000;
const ONE_DAY = 24 * ONE_HOUR;

function futureDate(ms: number): Date {
  return new Date(Date.now() + ms);
}

describe("ScheduledTime", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("create", () => {
    it("rejects past date", () => {
      const r = ScheduledTime.create({ dateTime: new Date(Date.now() - ONE_HOUR) });
      assert.ok(!r.ok);
    });

    it("rejects date less than 5 min in future", () => {
      const r = ScheduledTime.create({ dateTime: futureDate(2 * 60 * 1000) }); // 2 min
      assert.ok(!r.ok);
    });

    it("rejects date > 1 year in future", () => {
      const r = ScheduledTime.create({ dateTime: futureDate(366 * ONE_DAY) });
      assert.ok(!r.ok);
    });

    it("defaults timezone to UTC", () => {
      const r = ScheduledTime.create({ dateTime: futureDate(TEN_MIN) });
      assert.ok(r.ok);
      assert.equal(r.value.timezone, "UTC");
    });

    it("accepts valid timezone", () => {
      const r = ScheduledTime.create({
        dateTime: futureDate(TEN_MIN),
        timezone: "America/New_York",
      });
      assert.ok(r.ok);
      assert.equal(r.value.timezone, "America/New_York");
    });

    it("rejects invalid timezone", () => {
      const r = ScheduledTime.create({ dateTime: futureDate(TEN_MIN), timezone: "Invalid/Zone" });
      assert.ok(!r.ok);
    });

    it("rejects invalid date object", () => {
      const r = ScheduledTime.create({ dateTime: new Date("not-a-date") });
      assert.ok(!r.ok);
    });
  });

  describe("getters", () => {
    it("dateTime returns a copy", () => {
      const r = ScheduledTime.create({ dateTime: futureDate(TEN_MIN) });
      assert.ok(r.ok);
      const dt1 = r.value.dateTime;
      const dt2 = r.value.dateTime;
      assert.notStrictEqual(dt1, dt2); // Different objects
      assert.equal(dt1.getTime(), dt2.getTime()); // Same time
    });
  });

  describe("equality and comparison", () => {
    it("equals returns true for same time and timezone", () => {
      const dt = futureDate(ONE_HOUR);
      const a = ScheduledTime.reconstitute(dt, "UTC");
      const b = ScheduledTime.reconstitute(new Date(dt.getTime()), "UTC");
      assert.equal(a.equals(b), true);
    });

    it("equals returns false for different timezone", () => {
      const dt = futureDate(ONE_HOUR);
      const a = ScheduledTime.reconstitute(dt, "UTC");
      const b = ScheduledTime.reconstitute(dt, "America/New_York");
      assert.equal(a.equals(b), false);
    });
  });

  describe("toJSON", () => {
    it("includes dateTime, timezone, and timestamp", () => {
      const r = ScheduledTime.create({ dateTime: futureDate(TEN_MIN), timezone: "Europe/London" });
      assert.ok(r.ok);
      const json = r.value.toJSON();
      assert.ok(json.dateTime);
      assert.equal(json.timezone, "Europe/London");
      assert.ok(typeof json.timestamp === "number");
    });
  });
});
