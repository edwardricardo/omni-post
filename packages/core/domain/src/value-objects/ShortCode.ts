/**
 * @file ShortCode.ts
 * @description Value object representing a short code for tracked links — immutable, validated for length and character constraints, with cryptographic random generation.
 * @layer domain
 */

import { randomInt } from "node:crypto";
import { type Result, ok, err } from "@shared/types";
import { DomainError } from "../errors/index.js";

// Valid characters for short codes: alphanumeric and hyphens
const SHORT_CODE_REGEX = /^[a-zA-Z0-9-]+$/;
const MIN_LENGTH = 3;
const MAX_LENGTH = 50;
const GENERATED_LENGTH = 8;

// Characters for random code generation (no ambiguous chars like 0/O, 1/l)
const CHARS = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789";

/**
 * Error thrown when a short code is invalid
 */
class InvalidShortCodeError extends DomainError {
  constructor(value: string, reason: string) {
    super(`Invalid short code "${value}": ${reason}`, "INVALID_SHORT_CODE");
  }
}

/**
 * ShortCode Value Object
 *
 * Represents a unique short code for URL shortening.
 * Can be auto-generated or custom (vanity slug).
 */
export class ShortCode {
  private readonly _value: string;

  private constructor(value: string) {
    this._value = value;
  }

  /**
   * Get the short code value
   */
  get value(): string {
    return this._value;
  }

  /**
   * @method generate
   * @description Generate a random short code from a cryptographic source.
   * @returns The new ShortCode
   */
  static generate(): ShortCode {
    let code = "";
    for (let i = 0; i < GENERATED_LENGTH; i++) {
      code += CHARS.charAt(randomInt(CHARS.length));
    }
    return new ShortCode(code);
  }

  /**
   * @method fromString
   * @description Create a ShortCode from an existing string (validated): trimmed, of the allowed
   *   length and characters.
   * @param value - The candidate code
   * @returns The ShortCode, or InvalidShortCodeError naming the rule it breaks
   */
  static fromString(value: string): Result<ShortCode, InvalidShortCodeError> {
    const trimmed = value.trim();

    if (trimmed.length < MIN_LENGTH) {
      return err(new InvalidShortCodeError(value, `must be at least ${MIN_LENGTH} characters`));
    }

    if (trimmed.length > MAX_LENGTH) {
      return err(new InvalidShortCodeError(value, `must be at most ${MAX_LENGTH} characters`));
    }

    if (!SHORT_CODE_REGEX.test(trimmed)) {
      return err(
        new InvalidShortCodeError(value, "can only contain letters, numbers, and hyphens")
      );
    }

    return ok(new ShortCode(trimmed));
  }

  /**
   * @method equals
   * @description Value equality of two codes.
   * @param other - The code to compare
   * @returns True when both hold the same code
   */
  equals(other: ShortCode): boolean {
    return this._value === other._value;
  }

  /**
   * @method toString
   * @description String representation
   * @returns The code
   */
  toString(): string {
    return this._value;
  }

  /**
   * @method toJSON
   * @description JSON serialization
   * @returns The code
   */
  toJSON(): string {
    return this._value;
  }
}
