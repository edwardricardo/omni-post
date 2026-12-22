/**
 * @file ScheduledTime.ts
 * @description Value object representing a scheduled publication time — immutable, validated with minimum lead time and maximum horizon constraints.
 * @layer domain
 */

import { type Result, ok, err } from "@shared/types";
import { InvalidValueError } from "../errors/index.js";

/**
 * Minimum scheduling lead time in milliseconds (5 minutes)
 */
const MIN_LEAD_TIME_MS = 5 * 60 * 1000;

/**
 * Maximum scheduling horizon in milliseconds (1 year)
 */
const MAX_HORIZON_MS = 365 * 24 * 60 * 60 * 1000;

export type Timezone =
  | "UTC"
  | "America/New_York"
  | "America/Los_Angeles"
  | "America/Chicago"
  | "America/Denver"
  | "America/Mexico_City"
  | "America/Sao_Paulo"
  | "America/Buenos_Aires"
  | "Europe/London"
  | "Europe/Paris"
  | "Europe/Berlin"
  | "Europe/Madrid"
  | "Europe/Rome"
  | "Asia/Tokyo"
  | "Asia/Shanghai"
  | "Asia/Hong_Kong"
  | "Asia/Singapore"
  | "Asia/Dubai"
  | "Asia/Seoul"
  | "Australia/Sydney"
  | "Pacific/Auckland"
  | (string & {});

/**
 * ScheduledTime construction properties
 */
export interface ScheduledTimeProps {
  dateTime: Date;
  timezone?: Timezone;
}

/**
 * ScheduledTime - Immutable value object representing a scheduled publication time
 *
 * @example
 * const scheduledTime = ScheduledTime.create({
 *   dateTime: new Date('2025-12-01T10:00:00Z'),
 *   timezone: 'America/New_York'
 * });
 */
export class ScheduledTime {
  private readonly _dateTime: Date;
  private readonly _timezone: Timezone;

  private constructor(dateTime: Date, timezone: Timezone) {
    this._dateTime = dateTime;
    this._timezone = timezone;
  }

  /**
   * @method create
   * @description Creates a ScheduledTime after validating the date, its lead time of at least five
   *   minutes and its horizon of at most one year, both measured from `now`, and the timezone.
   * @param props - The date and time to schedule, and its timezone (UTC when omitted)
   * @param now - The instant the lead time and the horizon are measured from; the current time when omitted
   * @returns Result containing the ScheduledTime on success, InvalidValueError on failure
   */
  static create(
    props: ScheduledTimeProps,
    now: Date = new Date()
  ): Result<ScheduledTime, InvalidValueError> {
    const { dateTime, timezone = "UTC" } = props;

    // Validate dateTime is a valid Date object
    if (!(dateTime instanceof Date) || isNaN(dateTime.getTime())) {
      return err(new InvalidValueError("dateTime", dateTime, "Invalid date"));
    }

    // An invalid reference instant turns every comparison below into one against NaN, and each of
    // those is false, so any date at all would pass.
    if (!(now instanceof Date) || isNaN(now.getTime())) {
      return err(new InvalidValueError("now", now, "Invalid date"));
    }

    // Validate dateTime is in the future
    if (dateTime.getTime() <= now.getTime()) {
      return err(
        new InvalidValueError(
          "dateTime",
          dateTime.toISOString(),
          "Scheduled time must be in the future"
        )
      );
    }

    // Validate minimum lead time
    const leadTime = dateTime.getTime() - now.getTime();
    if (leadTime < MIN_LEAD_TIME_MS) {
      return err(
        new InvalidValueError(
          "dateTime",
          dateTime.toISOString(),
          `Scheduled time must be at least 5 minutes in the future`
        )
      );
    }

    // Validate maximum horizon
    if (leadTime > MAX_HORIZON_MS) {
      return err(
        new InvalidValueError(
          "dateTime",
          dateTime.toISOString(),
          `Scheduled time cannot be more than 1 year in the future`
        )
      );
    }

    // Validate timezone exists (basic check)
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: timezone });
    } catch {
      return err(new InvalidValueError("timezone", timezone, `Invalid timezone: "${timezone}"`));
    }

    return ok(new ScheduledTime(new Date(dateTime.getTime()), timezone));
  }

  /**
   * @method reconstitute
   * @description Rebuilds a ScheduledTime loaded from persistence without validation, because a
   *   stored time may already be in the past.
   * @param dateTime - The stored date and time
   * @param timezone - The stored timezone; UTC when omitted
   * @returns The ScheduledTime holding a copy of the given date
   */
  static reconstitute(dateTime: Date, timezone: Timezone = "UTC"): ScheduledTime {
    return new ScheduledTime(new Date(dateTime.getTime()), timezone);
  }

  /**
   * Getters
   */
  get dateTime(): Date {
    // Return a copy to maintain immutability
    return new Date(this._dateTime.getTime());
  }

  get timezone(): Timezone {
    return this._timezone;
  }

  /**
   * @method toFormattedString
   * @description Formats the scheduled time for the en-US locale in its own timezone.
   * @param options - Intl formatting options that override the default date, time and timezone name
   * @returns The formatted scheduled time
   */
  toFormattedString(options?: Intl.DateTimeFormatOptions): string {
    const defaultOptions: Intl.DateTimeFormatOptions = {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      timeZone: this._timezone,
      timeZoneName: "short",
    };

    return this._dateTime.toLocaleString("en-US", { ...defaultOptions, ...options });
  }

  /**
   * @method equals
   * @description Compares two scheduled times by instant and timezone.
   * @param other - The scheduled time to compare with
   * @returns True when both the instant and the timezone match
   */
  equals(other: ScheduledTime): boolean {
    return (
      this._dateTime.getTime() === other._dateTime.getTime() && this._timezone === other._timezone
    );
  }

  /**
   * @method toJSON
   * @description Serializes the scheduled time as its ISO string, timezone and timestamp.
   * @returns A plain object with `dateTime`, `timezone` and `timestamp`
   */
  toJSON(): Record<string, unknown> {
    return {
      dateTime: this._dateTime.toISOString(),
      timezone: this._timezone,
      timestamp: this._dateTime.getTime(),
    };
  }
}
