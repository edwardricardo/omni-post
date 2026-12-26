/**
 * @file ClientTemplateEngine.test.ts
 * @description Mutation-killing tests for ClientTemplateEngine: preview, extractVariables
 *              and generateDocumentation.
 * @layer infrastructure
 */

import { describe, it, expect, beforeEach } from "vitest";
import { ClientTemplateEngine } from "../ClientTemplateEngine";

// ============================================================================
// Helpers
// ============================================================================

function makeTemplate(content: string, id = "tpl-1") {
  return {
    id,
    name: "Test Template",
    content,
    category: "announcement" as const,
    tags: ["test"],
    variables: [],
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

// ============================================================================
// preview
// ============================================================================

describe("ClientTemplateEngine.preview", () => {
  let engine: ClientTemplateEngine;

  beforeEach(() => {
    engine = new ClientTemplateEngine();
  });

  it("renders template with default sample data", () => {
    const template = makeTemplate("Hello {{username}}!");
    const result = engine.preview(template);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.content).toContain("johndoe");
    }
  });

  it("uses provided sample data overrides", () => {
    const template = makeTemplate("Product: {{productName}}");
    const result = engine.preview(template, { productName: "Custom Product" });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.content).toContain("Custom Product");
    }
  });

  it("includes default companyName in sample data", () => {
    const template = makeTemplate("Company: {{companyName}}");
    const result = engine.preview(template);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.content).toContain("Tech Innovations Inc.");
    }
  });

  it("includes default price in sample data", () => {
    const template = makeTemplate("Price: {{price}}");
    const result = engine.preview(template);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.content).toContain("$99");
    }
  });

  it("includes default discount in sample data", () => {
    const template = makeTemplate("Discount: {{discount}}");
    const result = engine.preview(template);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.content).toContain("20%");
    }
  });
});

// ============================================================================
// extractVariables
// ============================================================================

describe("ClientTemplateEngine.extractVariables", () => {
  let engine: ClientTemplateEngine;

  beforeEach(() => {
    engine = new ClientTemplateEngine();
  });

  it("extracts variable names from template", () => {
    const vars = engine.extractVariables("Hello {{name}}, you are {{age}} years old");
    const names = vars.map((v) => v.name);
    expect(names).toContain("name");
    expect(names).toContain("age");
  });

  it("returns empty array for template without variables", () => {
    const vars = engine.extractVariables("No variables here");
    expect(vars).toEqual([]);
  });

  it("sets type to string by default", () => {
    const vars = engine.extractVariables("{{test}}");
    expect(vars[0]?.type).toBe("string");
  });

  it("sets required to true by default", () => {
    const vars = engine.extractVariables("{{test}}");
    expect(vars[0]?.required).toBe(true);
  });
});

// ============================================================================
// generateDocumentation
// ============================================================================

describe("ClientTemplateEngine.generateDocumentation", () => {
  let engine: ClientTemplateEngine;

  beforeEach(() => {
    engine = new ClientTemplateEngine();
  });

  it("generates example for each variable", () => {
    const template = makeTemplate("{{a}} and {{b}}");
    const doc = engine.generateDocumentation(template);
    expect(doc.examples.length).toBe(2);
  });

  it("example contains variable name", () => {
    const template = makeTemplate("{{myVar}}");
    const doc = engine.generateDocumentation(template);
    expect(doc.examples[0]?.variable).toBe("myVar");
  });

  it("string type example contains Example prefix", () => {
    const template = makeTemplate("{{testVar}}");
    const doc = engine.generateDocumentation(template);
    expect(doc.examples[0]?.example).toContain("Example");
  });
});
