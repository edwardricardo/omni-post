/**
 * Type Utilities - Comprehensive Test Suite
 *
 * Tests validate TypeScript strict mode utility functions including:
 * 1. removeUndefinedProperties - exactOptionalPropertyTypes compliance
 *
 * Key Business Rules:
 * - undefined values must be removed for exactOptionalPropertyTypes
 * - null, 0, false, "" are preserved (not treated as "empty")
 *
 * No database dependencies - pure logic functions
 *
 * @file typeUtils.test.ts
 * @description Tests for typeUtils
 * @layer infrastructure
 */

import { describe, it, expect } from "vitest";
import { removeUndefinedProperties } from "../../src/utils/typeUtils.js";

describe("typeUtils", () => {
  describe("removeUndefinedProperties", () => {
    describe("Basic Functionality", () => {
      it("should remove undefined values", () => {
        const obj = {
          name: "John",
          age: undefined,
          email: "john@example.com",
          phone: undefined,
        };

        const result = removeUndefinedProperties(obj);

        expect(result.name).toBe("John");
        expect(result.email).toBe("john@example.com");
        expect("age" in result).toBeFalsy();
        expect("phone" in result).toBeFalsy();
      });

      it("should keep null values", () => {
        const obj = {
          name: "John",
          age: null,
          email: "john@example.com",
        };

        const result = removeUndefinedProperties(obj);

        expect(result.age).toBe(null);
        expect("age" in result).toBeTruthy();
      });

      it("should keep zero values", () => {
        const obj = {
          count: 0,
          value: undefined,
          enabled: false,
        };

        const result = removeUndefinedProperties(obj);

        expect(result.count).toBe(0);
        expect(result.enabled).toBe(false);
        expect("value" in result).toBeFalsy();
      });

      it("should handle empty object", () => {
        const obj = {};

        const result = removeUndefinedProperties(obj);

        expect(Object.keys(result).length).toBe(0);
      });

      it("should handle all undefined properties", () => {
        const obj = {
          a: undefined,
          b: undefined,
          c: undefined,
        };

        const result = removeUndefinedProperties(obj);

        expect(Object.keys(result).length).toBe(0);
      });

      it("should handle no undefined properties", () => {
        const obj = {
          name: "Alice",
          age: 30,
          active: true,
        };

        const result = removeUndefinedProperties(obj);

        expect(Object.keys(result).length).toBe(3);
        expect(result.name).toBe("Alice");
        expect(result.age).toBe(30);
        expect(result.active).toBe(true);
      });
    });

    describe("Edge Cases", () => {
      it("should handle empty string", () => {
        const obj = {
          name: "",
          age: undefined,
        };

        const result = removeUndefinedProperties(obj);

        expect(result.name).toBe("");
        expect("name" in result).toBeTruthy();
        expect("age" in result).toBeFalsy();
      });

      it("should handle nested objects", () => {
        const obj = {
          user: { name: "John", age: undefined },
          settings: undefined,
        };

        const result = removeUndefinedProperties(obj);

        expect(result.user !== undefined).toBeTruthy();
        expect("settings" in result).toBeFalsy();
      });

      it("should handle arrays", () => {
        const obj = {
          items: [1, 2, 3],
          tags: undefined,
        };

        const result = removeUndefinedProperties(obj);

        expect(Array.isArray(result.items)).toBeTruthy();
        expect(result.items?.length).toBe(3);
        expect("tags" in result).toBeFalsy();
      });
    });
  });

  describe("Integration Tests", () => {
    it("should combine removeUndefinedProperties with spread", () => {
      const updates = {
        name: "Updated Name",
        age: undefined,
        email: "new@example.com",
      };

      const cleaned = removeUndefinedProperties(updates);
      const result = { id: 1, ...cleaned };

      expect(result.id).toBe(1);
      expect(result.name).toBe("Updated Name");
      expect(result.email).toBe("new@example.com");
      expect("age" in result).toBeFalsy();
    });
  });

  describe("Performance and Edge Cases", () => {
    it("should handle large object with mixed values", () => {
      const source: Record<string, any> = {};
      for (let i = 0; i < 100; i++) {
        source[`key${i}`] = i % 2 === 0 ? i : undefined;
      }

      const result = removeUndefinedProperties(source);

      expect(Object.keys(result).length).toBe(50);
      expect(result.key0).toBe(0);
      expect("key1" in result).toBeFalsy();
    });
  });
});
