/**
 * @file templateEngine.test.ts
 * @description Tests the behaviour the API's email engine inherits from BaseTemplateEngine:
 *              Handlebars compile and render, syntax validation and the registered helpers.
 * @layer infrastructure
 */

import { describe, it, expect, beforeEach } from "vitest";
import { EmailTemplateEngine } from "../../src/infrastructure/email/EmailTemplateEngine.js";

describe("EmailTemplateEngine — Handlebars behaviour", () => {
  let engine: EmailTemplateEngine;
  beforeEach(() => {
    engine = new EmailTemplateEngine([], "");
  });

  it("compiles a template into a render function", () => {
    const template = engine.compile("Hello {{name}}!");
    expect(template({ name: "World" })).toBe("Hello World!");
  });

  it("renders a template with context", () => {
    const result = engine.render("Hello {{name}}!", { name: "Test" });
    expect(result.success).toBeTruthy();
    expect(result.content).toBe("Hello Test!");
  });

  it("validates template syntax", () => {
    expect(engine.validate("Hello {{name}}!").valid).toBe(true);
    expect(engine.validate("Hello {{unclosed").valid).toBe(false);
  });

  it("lists registered Handlebars helpers", () => {
    const helpers = engine.getRegisteredHelpers();
    expect(Array.isArray(helpers)).toBeTruthy();
    expect(helpers).toEqual(expect.arrayContaining(["formatDate", "uppercase", "lowercase"]));
  });

  it("applies string, platform and combined helpers", () => {
    expect(engine.render("{{uppercase text}}", { text: "hello" }).content).toBe("HELLO");
    expect(engine.render("{{hashtag tag}}", { tag: "test" }).content).toBe("#test");
    expect(engine.render("{{uppercase (hashtag tag)}}", { tag: "test" }).content).toBe("#TEST");
  });
});
