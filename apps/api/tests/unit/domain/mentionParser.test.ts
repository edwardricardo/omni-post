/**
 * @file mentionParser.test.ts
 * @description Unit tests for the MentionParser domain service.
 *   Validates parsing, validation, plain text conversion, and deduplication.
 */

import { describe, it, expect } from "vitest";
import { MentionParser } from "@core/domain/services/MentionParser.js";

describe("MentionParser", () => {
  describe("parse", () => {
    it("returns empty array when text has no mentions", () => {
      const result = MentionParser.parse("Hello, this is a regular note.");
      expect(result).toEqual([]);
    });

    it("parses a single mention", () => {
      const text = "Hey @[Alice Smith](uuid-001), can you check this?";
      const result = MentionParser.parse(text);

      expect(result).toHaveLength(1);
      expect(result[0]).toEqual({
        displayName: "Alice Smith",
        customerUserId: "uuid-001",
        raw: "@[Alice Smith](uuid-001)",
      });
    });

    it("parses multiple mentions", () => {
      const text = "@[Alice](id-1) and @[Bob](id-2) should review this.";
      const result = MentionParser.parse(text);

      expect(result).toHaveLength(2);
      expect(result[0]?.customerUserId).toBe("id-1");
      expect(result[1]?.customerUserId).toBe("id-2");
    });

    it("parses mentions with UUID-style IDs", () => {
      const text = "cc @[Jane Doe](550e8400-e29b-41d4-a716-446655440000)";
      const result = MentionParser.parse(text);

      expect(result).toHaveLength(1);
      expect(result[0]?.customerUserId).toBe("550e8400-e29b-41d4-a716-446655440000");
    });

    it("ignores malformed mentions - plain @word without brackets", () => {
      const text = "Hey @alice, can you review? Also @bob";
      const result = MentionParser.parse(text);
      expect(result).toEqual([]);
    });

    it("ignores incomplete bracket syntax", () => {
      const text = "Hey @[Alice] check this @[Bob](";
      const result = MentionParser.parse(text);
      expect(result).toEqual([]);
    });

    it("handles empty string", () => {
      const result = MentionParser.parse("");
      expect(result).toEqual([]);
    });

    it("handles mention at start and end of text", () => {
      const text = "@[Start](id-1) middle text @[End](id-2)";
      const result = MentionParser.parse(text);

      expect(result).toHaveLength(2);
      expect(result[0]?.displayName).toBe("Start");
      expect(result[1]?.displayName).toBe("End");
    });
  });

  describe("extractUniqueIds", () => {
    it("extracts unique team member IDs from text", () => {
      const text = "@[Alice](id-1) and @[Bob](id-2) need to see this.";
      const result = MentionParser.extractUniqueIds(text);

      expect(result).toEqual(["id-1", "id-2"]);
    });

    it("deduplicates repeated mentions of the same person", () => {
      const text = "@[Alice](id-1) said something. @[Alice](id-1) agreed.";
      const result = MentionParser.extractUniqueIds(text);

      expect(result).toEqual(["id-1"]);
    });

    it("returns empty array when no mentions", () => {
      expect(MentionParser.extractUniqueIds("No mentions")).toEqual([]);
    });
  });
});
