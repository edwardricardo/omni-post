/**
 * @file AnalyticsWriteRepository.ts
 * @description Port interface for persisting analytics data from provider ingestion.
 *              Supports the batch upsert of daily summaries.
 * @layer domain
 */

import type { Result } from "@shared/types";

export interface AnalyticsDailySummaryInput {
  postId: string | null;
  channelId: string;
  provider: string;
  date: Date;
  views: number;
  likes: number;
  comments: number;
  shares: number;
}

export interface AnalyticsWriteRepository {
  /**
   * Batch upsert of daily summaries for ingestion workers that pull many days in
   * one call. Implementations SHOULD wrap the batch in a transaction so a partial
   * provider response never leaves the summary table half-updated.
   */
  upsertDailySummaries(inputs: AnalyticsDailySummaryInput[]): Promise<Result<void, Error>>;
}
