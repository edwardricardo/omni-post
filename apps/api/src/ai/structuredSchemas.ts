/**
 * @file structuredSchemas.ts
 * @description Single source of truth for the schema-validated AI response
 *              contracts (inbox triage, trend discovery and scoring, localized
 *              content). Every `StructuredOutputSpec` is built from these
 *              zod schemas instead of parsing free-form model text, so a
 *              malformed model response fails validation rather than
 *              silently corrupting callers.
 * @layer infrastructure
 */

import { z } from "zod";
import type { StructuredOutputSpec } from "./types.js";
import type {
  TriageClassification,
  TrendScoresClassification,
  LocalizedContentClassification,
} from "@core/domain/ai/AiStructuredOutputs.js";

const triageSchema = z.object({
  priority: z.enum(["URGENT", "HIGH", "NORMAL", "LOW"]),
  sentimentScore: z.number().min(-1).max(1),
  suggestedReplies: z.array(z.string()).length(3),
});

/** Structured-output spec for AI-powered inbox-message triage. */
export const triageSpec: StructuredOutputSpec<TriageClassification> = {
  name: "inbox_triage",
  description:
    "Classify an inbound social-inbox message: priority bucket, sentiment score, and three ready-to-send reply suggestions.",
  jsonSchema: z.toJSONSchema(triageSchema) as Record<string, unknown>,
  parse: (raw: unknown): TriageClassification => triageSchema.parse(raw),
};

// ---------------------------------------------------------------------------
// Trend Radar specs
// ---------------------------------------------------------------------------

const trendingTopicSchema = z.object({
  topic: z.string(),
  platform: z.string().nullable(),
  sourceUrl: z.string().nullable(),
  volume: z.number().nullable(),
  trend: z.enum(["rising", "stable", "declining"]).nullable(),
});

const trendingTopicsSchema = z.object({
  topics: z.array(trendingTopicSchema).max(20),
});

/**
 * Structured trending-topics discovery payload. `platform` and `sourceUrl`
 * are optional because not every source surfaces them (e.g. own analytics
 * has a platform but no URL; perplexity web search has a URL but the
 * platform may be unknown).
 */
export type TrendingTopicsClassification = z.infer<typeof trendingTopicsSchema>;

/** Spec for the Perplexity (web-grounded) trending-topics discovery call. */
export const trendDiscoverySpec: StructuredOutputSpec<TrendingTopicsClassification> = {
  name: "trending_topics",
  description:
    "Discover up to 20 trending topics relevant to the brand from real-time web search. Cite the source URL when available.",
  jsonSchema: z.toJSONSchema(trendingTopicsSchema) as Record<string, unknown>,
  parse: (raw: unknown): TrendingTopicsClassification => trendingTopicsSchema.parse(raw),
};

const trendScoreSchema = z.object({
  index: z.number().int().min(1),
  score: z.number().int().min(1).max(10),
  postIdea: z.string().nullable(),
  bestPlatform: z.string().nullable(),
  urgency: z.enum(["NOW", "TODAY", "THIS_WEEK"]),
});

const trendScoresSchema = z.object({
  scores: z.array(trendScoreSchema).max(20),
});

/** Spec for AI-powered trend relevance scoring against brand voice + insights. */
export const trendScoringSpec: StructuredOutputSpec<TrendScoresClassification> = {
  name: "trend_scoring",
  description:
    "Score each trending topic 1-10 for brand relevance. For topics scoring 6+, propose a post idea, best target platform, and urgency bucket.",
  jsonSchema: z.toJSONSchema(trendScoresSchema) as Record<string, unknown>,
  parse: (raw: unknown): TrendScoresClassification => trendScoresSchema.parse(raw),
};

// ---------------------------------------------------------------------------
// Localized content generation
// ---------------------------------------------------------------------------

const localizedContentSchema = z.object({
  content: z.string().min(1),
  rationale: z.string().nullable(),
});

/** Spec for locale-native content generation grounded by glossary + style-guide. */
export const localizedContentSpec: StructuredOutputSpec<LocalizedContentClassification> = {
  name: "localized_content",
  description:
    "Generate a single piece of content written natively in the target locale, grounded by the supplied glossary terms and style-guide rules. Never translate from another language.",
  jsonSchema: z.toJSONSchema(localizedContentSchema) as Record<string, unknown>,
  parse: (raw: unknown): LocalizedContentClassification => localizedContentSchema.parse(raw),
};
