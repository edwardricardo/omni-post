/**
 * @file ClientTemplateEngine.ts
 * @description Client-side template engine extending BaseTemplateEngine with API-based template
 *              loading, browser-only preview and documentation generation.
 *              All API calls route through the canonical proxy `request<T>` helper so the
 *              `/api/backend` prefix and httpOnly session cookie are applied consistently.
 * @layer infrastructure
 */

import {
  BaseTemplateEngine,
  Template,
  TemplateVariable,
  TemplateContext,
  TemplateCompilationResult,
} from "@shared/types";
import { request, PROXY_BASE } from "@/lib/api/clients/request";
import { ApiError } from "@packages/api-errors";

export class ClientTemplateEngine extends BaseTemplateEngine {
  private apiBaseUrl: string;

  constructor(apiBaseUrl: string = PROXY_BASE) {
    super();
    this.apiBaseUrl = apiBaseUrl;
  }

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

  // ===== Abstract Method Implementations (API-based) =====
  // These methods satisfy the BaseTemplateEngine abstract contract. Production
  // template list/CRUD is performed via the `useTemplates` hook (TanStack
  // Query); these direct fetch paths exist only for non-React consumers.

  /**
   * @method loadTemplates
   * @description Lists the templates through the proxy, filtered by category and tags.
   * @param filter - The optional category and tags
   * @returns The templates; an empty list when the body carries none
   */
  async loadTemplates(filter?: { category?: string; tags?: string[] }): Promise<Template[]> {
    const params = new URLSearchParams();
    if (filter?.category) {
      params.append("category", filter.category);
    }
    if (filter?.tags && filter.tags.length > 0) {
      filter.tags.forEach((tag) => params.append("tags", tag));
    }
    const qs = params.toString();
    const path = qs ? `/templates?${qs}` : "/templates";
    const data = await request<{ templates?: Template[] }>(this.apiBaseUrl, path);
    return data.templates ?? [];
  }

  /**
   * @method loadTemplate
   * @description Reads one template through the proxy.
   * @param id - The template's id
   * @returns The template, or null when the API answers 404 or the body carries none
   */
  async loadTemplate(id: string): Promise<Template | null> {
    try {
      const data = await request<{ template?: Template }>(this.apiBaseUrl, `/templates/${id}`);
      return data.template ?? null;
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        return null;
      }
      throw error;
    }
  }

  /**
   * @method saveTemplate
   * @description Saves a template through the proxy: updates it when it has an id, creates it
   *   otherwise.
   * @param template - The template to save
   * @returns The saved template
   */
  async saveTemplate(template: Template): Promise<Template> {
    const method = template.id ? "PUT" : "POST";
    const path = template.id ? `/templates/${template.id}` : "/templates";
    const data = await request<{ template: Template }>(this.apiBaseUrl, path, {
      method,
      body: JSON.stringify(template),
    });
    return data.template;
  }

  /**
   * @method deleteTemplate
   * @description Deletes a template through the proxy; a failed request throws.
   * @param id - The template's id
   * @returns True once the API accepts the deletion
   */
  async deleteTemplate(id: string): Promise<boolean> {
    await request<void>(this.apiBaseUrl, `/templates/${id}`, { method: "DELETE" });
    return true;
  }
}

// Export singleton instance with default API base URL
export const clientTemplateEngine = new ClientTemplateEngine();
