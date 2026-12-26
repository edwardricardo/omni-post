/**
 * @file ClientTemplateEngine.ts
 * @description Client-side template engine extending BaseTemplateEngine with the editor's
 *              preview, variable extraction, validation and documentation generation.
 * @layer infrastructure
 */

import {
  BaseTemplateEngine,
  Template,
  TemplateVariable,
  TemplateContext,
  TemplateCompilationResult,
} from "@shared/types";

export class ClientTemplateEngine extends BaseTemplateEngine {
  /**
   * @method preview
   * @description Renders a template with sample data in the browser; the given values override
   *   the samples.
   * @param template - The template to render
   * @param sampleData - Values that replace the default samples
   * @returns The render's result
   */
  preview(template: Template, sampleData?: Partial<TemplateContext>): TemplateCompilationResult {
    const defaultSampleData: TemplateContext = {
      username: "johndoe",
      date: new Date(),
      hashtags: ["productivity", "innovation", "growth"],
      platforms: ["twitter", "linkedin"],
      premium: true,
      productName: "Amazing Product",
      companyName: "Tech Innovations Inc.",
      price: "$99",
      discount: "20%",
      ...sampleData,
    };

    return this.render(template.content, defaultSampleData);
  }

  /**
   * @method extractVariables
   * @description Lists the variables a template's content uses, each as a required string.
   * @param templateContent - The template's content
   * @returns Each root variable once, in the order of its first use
   */
  extractVariables(templateContent: string): TemplateVariable[] {
    const usedVariables = this.extractUsedVariables(templateContent);

    return usedVariables.map((name) => ({
      name,
      type: "string", // Default type
      required: true,
    }));
  }

  /**
   * @method generateDocumentation
   * @description Documents a template: its variables, the helpers the engine registers, and an
   *   example value per variable.
   * @param template - The template to document
   * @returns The variables, the helpers and the examples
   */
  generateDocumentation(template: Template): {
    variables: TemplateVariable[];
    helpers: string[];
    examples: { variable: string; example: string }[];
  } {
    const variables = this.extractVariables(template.content);
    const helpers = this.getRegisteredHelpers();

    const examples: { variable: string; example: string }[] = variables.map((variable) => ({
      variable: variable.name,
      example: this.generateExampleValue(variable),
    }));

    return {
      variables,
      helpers,
      examples,
    };
  }

  /**
   * 🌐 Client-only: Generate example value for variable
   */
  private generateExampleValue(variable: TemplateVariable): string {
    switch (variable.type) {
      case "string":
        return `"Example ${variable.name}"`;
      case "number":
        return "42";
      case "boolean":
        return "true";
      case "date":
        return new Date().toISOString();
      case "array":
        return '["item1", "item2", "item3"]';
      case "object":
        return '{"key": "value"}';
      default:
        return `"${variable.name}"`;
    }
  }

  /**
   * @method validateTemplate
   * @description Validates a template, given as a `Template` or as its content.
   * @param template - The template or its content
   * @returns The validation's result
   */
  validateTemplate(template: Template | string) {
    const content = typeof template === "string" ? template : template.content;
    return this.validate(content);
  }
}

/** The engine instance the template screens share. */
export const clientTemplateEngine = new ClientTemplateEngine();
