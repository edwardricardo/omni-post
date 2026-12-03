#!/usr/bin/env tsx
/**
 * Comprehensive Unit Tests for AppError
 * Target Coverage: 95%+
 *
 * Testing:
 * - AppError class construction
 * - Error code enumeration
 * - Factory methods
 * - Predefined error classes
 * - JSON serialization
 *
 * Runs under vitest
 *
 * @file AppError.test.ts
 * @description Tests for AppError - Construction
 * @layer infrastructure
 */

import { describe, it, beforeAll, afterAll, expect } from "vitest";
import { ErrorCode } from "@shared/types";
import { AppError, ConflictError } from "../../src/lib/errors/AppError.js";

describe("AppError - Construction", () => {
  it("should create error with all properties", () => {
    const error = new AppError(ErrorCode.VALIDATION_ERROR, 400, "Validation failed", true, {
      field: "email",
    });

    expect(error.code).toBe(ErrorCode.VALIDATION_ERROR);
    expect(error.statusCode).toBe(400);
    expect(error.message).toBe("Validation failed");
    expect(error.isOperational).toBe(true);
    expect(error.details).toStrictEqual({ field: "email" });
    expect(error.timestamp instanceof Date).toBeTruthy();
  });

  it("should create error without optional details", () => {
    const error = new AppError(ErrorCode.BAD_REQUEST, 400, "Bad request", true);

    expect(error.code).toBe(ErrorCode.BAD_REQUEST);
    expect(error.details).toBe(undefined);
  });

  it("should default isOperational to true", () => {
    const error = new AppError(ErrorCode.BAD_REQUEST, 400, "Bad request");
    expect(error.isOperational).toBe(true);
  });

  it("should capture stack trace", () => {
    const error = new AppError(ErrorCode.INTERNAL_SERVER_ERROR, 500, "Error");
    expect(error.stack).toBeTruthy();
    expect(error.stack.includes("AppError")).toBeTruthy();
  });
});

describe("AppError - Factory Methods", () => {
  it("should create bad request error", () => {
    const error = AppError.badRequest("Invalid input");
    expect(error.code).toBe(ErrorCode.BAD_REQUEST);
    expect(error.statusCode).toBe(400);
    expect(error.message).toBe("Invalid input");
    expect(error.isOperational).toBe(true);
  });

  it("should create bad request with default message", () => {
    const error = AppError.badRequest();
    expect(error.message).toBe("Bad request");
  });

  it("should create unauthorized error", () => {
    const error = AppError.unauthorized("Invalid credentials");
    expect(error.code).toBe(ErrorCode.AUTH_INVALID_CREDENTIALS);
    expect(error.statusCode).toBe(401);
    expect(error.message).toBe("Invalid credentials");
  });

  it("should create not found error", () => {
    const error = AppError.notFound("User");
    expect(error.code).toBe(ErrorCode.RESOURCE_NOT_FOUND);
    expect(error.statusCode).toBe(404);
    expect(error.message).toBe("User not found");
  });

  it("should create not found with default resource", () => {
    const error = AppError.notFound();
    expect(error.message).toBe("Resource not found");
  });

  it("should create conflict error", () => {
    const error = AppError.conflict("Email already exists");
    expect(error.code).toBe(ErrorCode.RESOURCE_CONFLICT);
    expect(error.statusCode).toBe(409);
    expect(error.message).toBe("Email already exists");
  });

  it("should create internal server error", () => {
    const error = AppError.internal("Database connection failed");
    expect(error.code).toBe(ErrorCode.INTERNAL_SERVER_ERROR);
    expect(error.statusCode).toBe(500);
    expect(error.message).toBe("Database connection failed");
    expect(error.isOperational).toBe(false);
  });

  it("should create validation error", () => {
    const error = AppError.validationFailed("Required fields missing", {
      fields: ["email", "password"],
    });
    expect(error.code).toBe(ErrorCode.VALIDATION_ERROR);
    expect(error.statusCode).toBe(400);
    expect(error.details).toStrictEqual({ fields: ["email", "password"] });
  });

  it("should create rate limit error with retryAfter", () => {
    const error = AppError.tooManyRequests("Rate limit exceeded", 60);
    expect(error.code).toBe(ErrorCode.RATE_LIMIT_EXCEEDED);
    expect(error.statusCode).toBe(429);
    expect(error.details).toStrictEqual({ retryAfter: 60 });
  });

  it("should create rate limit error without retryAfter", () => {
    const error = AppError.tooManyRequests();
    expect(error.message).toBe("Too many requests");
    expect(error.details).toBe(undefined);
  });

  it("should create external service error", () => {
    const error = AppError.externalService("Twitter API", "Rate limited");
    expect(error.code).toBe(ErrorCode.EXTERNAL_SERVICE_ERROR);
    expect(error.statusCode).toBe(502);
    expect(error.message).toBe("Rate limited");
  });

  it("should create external service error with default message", () => {
    const error = AppError.externalService("Twitter API");
    expect(error.message).toBe("External service 'Twitter API' unavailable");
  });
});

describe("AppError - Predefined Error Classes", () => {
  it("should create ConflictError", () => {
    const error = new ConflictError("Duplicate entry");
    expect(error instanceof AppError).toBeTruthy();
    expect(error.code).toBe(ErrorCode.RESOURCE_CONFLICT);
    expect(error.statusCode).toBe(409);
  });
});

describe("AppError - JSON Serialization", () => {
  const originalNodeEnv = process.env.NODE_ENV;

  beforeAll(() => {
    process.env.NODE_ENV = "production";
  });

  afterAll(() => {
    process.env.NODE_ENV = originalNodeEnv ?? "test";
  });

  it("should serialize to JSON without details in production", () => {
    const error = new AppError(ErrorCode.VALIDATION_ERROR, 400, "Validation failed", true, {
      field: "email",
    });

    const json = error.toJSON();

    expect(json.error.code).toBe(ErrorCode.VALIDATION_ERROR);
    expect(json.error.message).toBe("Validation failed");
    expect(json.error.timestamp).toBeTruthy();
    expect(json.error.details).toBe(undefined);
  });

  it("should include details in development", () => {
    process.env.NODE_ENV = "development";

    const error = new AppError(ErrorCode.VALIDATION_ERROR, 400, "Validation failed", true, {
      field: "email",
    });

    const json = error.toJSON();

    expect(json.error.details).toStrictEqual({ field: "email" });

    process.env.NODE_ENV = "production";
  });

  it("should format timestamp as ISO string", () => {
    const error = new AppError(ErrorCode.BAD_REQUEST, 400, "Error");
    const json = error.toJSON();

    expect(json.error.timestamp.match(/^\d{4}-\d{2}-\d{2}T/)).toBeTruthy();
  });
});

describe("AppError - ErrorCode Enum", () => {
  it("should have authentication error codes", () => {
    expect(ErrorCode.AUTH_INVALID_CREDENTIALS).toBe("AUTH_INVALID_CREDENTIALS");
  });

  it("should have validation error codes", () => {
    expect(ErrorCode.VALIDATION_ERROR).toBe("VALIDATION_ERROR");
  });

  it("should have resource error codes", () => {
    expect(ErrorCode.RESOURCE_NOT_FOUND).toBe("RESOURCE_NOT_FOUND");
    expect(ErrorCode.RESOURCE_CONFLICT).toBe("RESOURCE_CONFLICT");
  });

  it("should have rate limiting error code", () => {
    expect(ErrorCode.RATE_LIMIT_EXCEEDED).toBe("RATE_LIMIT_EXCEEDED");
  });

  it("should have external service error codes", () => {
    expect(ErrorCode.EXTERNAL_SERVICE_ERROR).toBe("EXTERNAL_SERVICE_ERROR");
  });

  it("should have generic error codes", () => {
    expect(ErrorCode.INTERNAL_SERVER_ERROR).toBe("INTERNAL_SERVER_ERROR");
    expect(ErrorCode.BAD_REQUEST).toBe("BAD_REQUEST");
  });
});
