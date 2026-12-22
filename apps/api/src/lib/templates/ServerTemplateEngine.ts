/**
 * @file ServerTemplateEngine.ts
 * @description Server-side template engine extending BaseTemplateEngine with Prisma
 *              database access, DOMPurify sanitization, and platform content validation.
 * @layer infrastructure
 */

import DOMPurify from "isomorphic-dompurify";
import type { PrismaClient } from "@infra/prisma";
import {
  BaseTemplateEngine,
  Template,
  TemplateContext,
  TemplateCompilationResult,
} from "@shared/types";

interface PlatformLimits {
  maxLength: number;
  maxLines?: number;
  allowsHashtags: boolean;
  allowsMentions: boolean;
  allowsUrls: boolean;
  allowsEmojis: boolean;
  allowsMedia: boolean;
  recommendedHashtagCount?: number;
  hashtagPosition?: "anywhere" | "end" | "beginning";
  mediaTypes?: string[];
  linkShortening?: boolean;
}

interface PlatformAdapter {
  validate: (content: string) => { errors: string[] };
  adapt: (content: string) => string;
}

interface CompilationResult extends TemplateCompilationResult {
  platform: string;
  adaptations?: {
    truncated?: boolean;
    hashtagsRelocated?: boolean;
    urlsShortened?: boolean;
  };
}

const PLATFORM_CONFIGS: Record<string, PlatformLimits> = {
  TWITTER: {
    maxLength: 280,
    allowsHashtags: true,
    allowsMentions: true,
    allowsUrls: true,
    allowsEmojis: true,
    allowsMedia: true,
    recommendedHashtagCount: 2,
    hashtagPosition: "anywhere",
    mediaTypes: ["image", "video", "gif"],
    linkShortening: true,
  },
  X: {
    maxLength: 280,
    allowsHashtags: true,
    allowsMentions: true,
    allowsUrls: true,
    allowsEmojis: true,
    allowsMedia: true,
    recommendedHashtagCount: 2,
    hashtagPosition: "anywhere",
    mediaTypes: ["image", "video", "gif"],
    linkShortening: true,
  },
  INSTAGRAM: {
    maxLength: 2200,
    allowsHashtags: true,
    allowsMentions: true,
    allowsUrls: true,
    allowsEmojis: true,
    allowsMedia: true,
    recommendedHashtagCount: 30,
    hashtagPosition: "end",
    mediaTypes: ["image", "video"],
  },
  FACEBOOK: {
    maxLength: 63206,
    allowsHashtags: true,
    allowsMentions: true,
    allowsUrls: true,
    allowsEmojis: true,
    allowsMedia: true,
    mediaTypes: ["image", "video", "link"],
  },
  LINKEDIN: {
    maxLength: 3000,
    maxLines: 7,
    allowsHashtags: true,
    allowsMentions: true,
    allowsUrls: true,
    allowsEmojis: true,
    allowsMedia: true,
    mediaTypes: ["image", "video", "document"],
  },
  YOUTUBE: {
    maxLength: 5000,
    allowsHashtags: true,
    allowsMentions: false,
    allowsUrls: true,
    allowsEmojis: true,
    allowsMedia: true,
    mediaTypes: ["video"],
  },
  TIKTOK: {
    maxLength: 2200,
    allowsHashtags: true,
    allowsMentions: true,
    allowsUrls: false,
    allowsEmojis: true,
    allowsMedia: true,
    mediaTypes: ["video"],
  },
};

export class ServerTemplateEngine extends BaseTemplateEngine {
  private platformAdapters: Map<string, PlatformAdapter> = new Map();

  constructor(private readonly prisma: PrismaClient) {
    super();
    this.initializePlatformAdapters();
  }

  /**
   * 🔒 Server-only: Initialize platform adapters
   */
  private initializePlatformAdapters(): void {
    // Platform adapters handle platform-specific validation and content adaptation
    Object.keys(PLATFORM_CONFIGS).forEach((platform) => {
      this.platformAdapters.set(platform, {
        validate: (content: string) => this.validateForPlatform(content, platform),
        adapt: (content: string) => this.adaptForPlatform(content, platform),
      });
    });
  }

  /**
   * 🔒 Server-only: Validate content for specific platform
   */
  private validateForPlatform(content: string, platform: string): { errors: string[] } {
    const errors: string[] = [];
    const limits = PLATFORM_CONFIGS[platform];

    if (!limits) {
      return { errors: [`Unknown platform: ${platform}`] };
    }

    if (content.length > limits.maxLength) {
      errors.push(
        `Content exceeds ${platform} character limit (${content.length}/${limits.maxLength})`
      );
    }

    if (limits.maxLines) {
      const lineCount = content.split("\n").length;
      if (lineCount > limits.maxLines) {
        errors.push(`Content exceeds ${platform} line limit (${lineCount}/${limits.maxLines})`);
      }
    }

    return { errors };
  }

  /**
   * 🔒 Server-only: Adapt content for specific platform
   */
  private adaptForPlatform(content: string, platform: string): string {
    const limits = PLATFORM_CONFIGS[platform];
    if (!limits) return content;

    let adapted = content;

    // Truncate if needed
    if (adapted.length > limits.maxLength) {
      adapted = adapted.substring(0, limits.maxLength - 3) + "...";
    }

    return adapted;
  }

  /**
   * @method sanitize
   * @description Strips unsafe markup from content through DOMPurify with its default configuration.
   * @param content - Raw content that may contain HTML
   * @returns The sanitized content
   */
  sanitize(content: string): string {
    return DOMPurify.sanitize(content);
  }

  /**
   * @method compileForPlatform
   * @description Renders the template content with the context, then, when the render succeeded and
   *              produced content, adapts it to the platform (truncation to the platform length limit
   *              when one is configured), sanitizes it and records which adaptations changed it. A
   *              render that failed or produced no content is returned as it is, tagged with the platform.
   * @param template - Template whose content is rendered
   * @param context - Variables available to the template
   * @param platform - Platform name; matched case-insensitively against the configured platforms
   * @returns The render result with the platform and, when the content changed, the adaptations applied
   */
  async compileForPlatform(
    template: Template,
    context: TemplateContext,
    platform: string
  ): Promise<CompilationResult> {
    const baseResult = this.render(template.content, context);

    if (!baseResult.success || !baseResult.content) {
      return {
        ...baseResult,
        platform,
      } as CompilationResult;
    }

    const adapter = this.platformAdapters.get(platform.toUpperCase());
    const adaptedContent = adapter ? adapter.adapt(baseResult.content) : baseResult.content;
    const sanitizedContent = this.sanitize(adaptedContent);

    const adaptations = this.checkAdaptations(baseResult.content, sanitizedContent, platform);

    return {
      ...baseResult,
      content: sanitizedContent,
      platform,
      ...(adaptations && Object.keys(adaptations).length > 0 && { adaptations }),
    };
  }

  /**
   * 🔒 Server-only: Check what adaptations were made
   */
  private checkAdaptations(
    originalContent: string,
    adaptedContent: string,
    platform: string
  ): CompilationResult["adaptations"] {
    const adaptations: CompilationResult["adaptations"] = {};

    if (originalContent.length !== adaptedContent.length) {
      adaptations.truncated = true;
    }

    if (platform.toUpperCase() === "INSTAGRAM") {
      const originalHashtagPosition = originalContent.search(/#\w+/);
      const adaptedHashtagPosition = adaptedContent.search(/#\w+/);
      if (originalHashtagPosition !== adaptedHashtagPosition) {
        adaptations.hashtagsRelocated = true;
      }
    }

    const originalUrls = originalContent.match(/https?:\/\/[^\s]+/g) || [];
    const adaptedUrls = adaptedContent.match(/https?:\/\/[^\s]+/g) || [];
    if (originalUrls.length !== adaptedUrls.length) {
      adaptations.urlsShortened = true;
    }

    return adaptations;
  }

  /**
   * @method compileComponent
   * @description Loads a template component by id and compiles its content against the context.
   * @param componentId - Id of the stored template component
   * @param context - Variables available to the component
   * @returns The compiled component output
   * @throws Error when no component has the given id
   */
  async compileComponent(componentId: string, context: TemplateContext): Promise<string> {
    const component = await this.prisma.templateComponent.findUnique({
      where: { id: componentId },
    });

    if (!component) {
      throw new Error(`Template component ${componentId} not found`);
    }

    const compiledTemplate = this.compile(component.content as string);
    return compiledTemplate(context);
  }

  /**
   * @method compileTemplateWithComponents
   * @description Compiles every component the template uses, exposes each output in the context under
   *              `component_<name>`, then compiles the template for each of its platforms.
   * @param template - Template to compile
   * @param context - Base variables; copied, not mutated
   * @returns One compilation result per platform of the template, in platform order
   * @throws Error when a used component is missing
   */
  async compileTemplateWithComponents(
    template: Template,
    context: TemplateContext
  ): Promise<CompilationResult[]> {
    const componentUsages = await this.prisma.templateComponentUsage.findMany({
      where: { templateId: template.id },
      include: { component: true },
    });

    const componentContext = { ...context };

    for (const usage of componentUsages) {
      const compiledComponent = await this.compileComponent(usage.componentId, context);
      componentContext[`component_${usage.component.name}`] = compiledComponent;
    }

    const results: CompilationResult[] = [];
    for (const platform of template.platforms) {
      const result = await this.compileForPlatform(template, componentContext, platform);
      results.push(result);
    }

    return results;
  }

  /**
   * @method getPlatformLimits
   * @description Looks up the configured limits of a platform, case-insensitively.
   * @param platform - Platform name
   * @returns The platform limits, or null when the platform is not configured
   */
  getPlatformLimits(platform: string): PlatformLimits | null {
    return PLATFORM_CONFIGS[platform.toUpperCase()] || null;
  }

  /**
   * @method getSupportedPlatforms
   * @description Lists the platforms that have configured limits.
   * @returns The configured platform names
   */
  getSupportedPlatforms(): string[] {
    return Object.keys(PLATFORM_CONFIGS);
  }

  /**
   * @method compileTemplate
   * @description Compiles the template for each platform it targets, one after the other.
   * @param template - Template to compile
   * @param context - Variables available to the template
   * @returns One compilation result per platform of the template, in platform order
   */
  async compileTemplate(
    template: Template,
    context: TemplateContext
  ): Promise<CompilationResult[]> {
    const results: CompilationResult[] = [];
    for (const platform of template.platforms) {
      const result = await this.compileForPlatform(template, context, platform);
      results.push(result);
    }
    return results;
  }

  /**
   * @method compileWithABTest
   * @description Picks a variant of the template through the base engine's variant selection, replaces
   *              the template content with the variant content and compiles it for all platforms.
   * @param template - Template to compile
   * @param context - Variables available to the template
   * @param _abTestConfig - Accepted for the call shape; its values are not read
   * @returns One compilation result per platform of the template
   */
  async compileWithABTest(
    template: Template,
    context: TemplateContext,
    _abTestConfig: { enabled: boolean; trafficSplit?: number[] }
  ): Promise<CompilationResult[]> {
    const variant = this.selectVariant(template);
    const templateWithVariant: Template = {
      ...template,
      content: variant.content,
    };
    return this.compileTemplate(templateWithVariant, context);
  }

  // ===== Abstract Method Implementations =====
  // This engine keeps no template storage: these four methods return fixed values.

  /**
   * @method loadTemplates
   * @description Template loading of the base engine; this engine has no template storage and reads nothing.
   * @param _filter - Accepted for the call shape; not read
   * @returns An empty list
   */
  async loadTemplates(_filter?: { category?: string; tags?: string[] }): Promise<Template[]> {
    return [];
  }

  /**
   * @method loadTemplate
   * @description Single template loading of the base engine; this engine has no template storage and reads nothing.
   * @param _id - Accepted for the call shape; not read
   * @returns Always null
   */
  async loadTemplate(_id: string): Promise<Template | null> {
    return null;
  }

  /**
   * @method saveTemplate
   * @description Template saving of the base engine; this engine persists nothing.
   * @param template - Template handed in
   * @returns The same template, unchanged
   */
  async saveTemplate(template: Template): Promise<Template> {
    return template;
  }

  /**
   * @method deleteTemplate
   * @description Template deletion of the base engine; this engine deletes nothing.
   * @param _id - Accepted for the call shape; not read
   * @returns Always true
   */
  async deleteTemplate(_id: string): Promise<boolean> {
    return true;
  }
}
