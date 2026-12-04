/**
 * @file usePredictiveData.ts
 * @description TanStack Query hook fetching predictive analytics data
 *              (ROI, audience, competitive) from the three backend endpoints.
 *              ROI and competitive are wired to real use cases; audience
 *              (`/ai/predict-audience`) responds with 501 — this hook surfaces
 *              non-2xx / `ok:false` as an explicit `error` so that tab renders a
 *              clear "feature in development" banner instead of silently showing
 *              empty arrays. Mappers + API types live under `./usePredictiveData/`.
 * @hook usePredictiveData
 * @layer infrastructure
 */

import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import type { AudienceInsight, CompetitorAnalysis, ROIForecast, Timeframe } from "../types";
import type {
  ApiEnvelope,
  CrossPlatformApiValue,
  PredictAudienceApiValue,
  ROIApiValue,
} from "./usePredictiveData/apiTypes";
import { mapToAudienceInsights } from "./usePredictiveData/mapAudienceInsights";
import { mapToCompetitorAnalysis } from "./usePredictiveData/mapCompetitorAnalysis";
import { mapToROIForecasts } from "./usePredictiveData/mapROIForecasts";
import { toMLProvider } from "./usePredictiveData/providerMap";

const STALE_TIME_MS = 5 * 60 * 1000;

/**
 * Throws an explicit error when a predictive-analytics endpoint comes
 * back non-2xx or with `ok: false`, so the hook's `error` field
 * accurately reflects the unavailability of the feature instead of
 * silently degrading to empty data.
 */
async function fetchEnvelope<T>(input: RequestInfo, init?: RequestInit): Promise<T> {
  const res = await fetch(input, init);
  if (!res.ok) {
    let detail = "";
    try {
      const body = (await res.json()) as { error?: string; message?: string };
      detail = body.error ?? body.message ?? "";
    } catch {
      // body wasn't JSON; surface status only
    }
    throw new Error(
      detail
        ? `${input.toString()} → ${res.status} ${detail}`
        : `${input.toString()} → ${res.status}`
    );
  }
  const body = (await res.json()) as ApiEnvelope<T>;
  if (!body.ok || body.data === undefined) {
    throw new Error(body.error ?? body.message ?? `${input.toString()} returned ok=false`);
  }
  return body.data;
}

interface UsePredictiveDataOptions {
  accountId: string;
  platforms: string[];
  timeframe: Timeframe;
}

interface UsePredictiveDataResult {
  roiForecasts: ROIForecast[];
  audienceInsights: AudienceInsight[];
  competitorData: CompetitorAnalysis[];
  isLoading: boolean;
  /** True when at least one of the three queries failed. */
  isError: boolean;
  /** First non-null error from the three queries; useful for banners. */
  error: Error | null;
}

/**
 * @hook usePredictiveData
 * @description Fetches the ROI forecast, the audience prediction and the cross-platform
 *   competitive summary of an account, and maps each into the shapes the dashboard's cards render.
 * @param options - The account, the platforms and the timeframe to analyse
 * @returns The mapped ROI forecasts, audience insights and competitor data, with the combined
 *   loading and error state of the three queries
 */
export const usePredictiveData = ({
  accountId,
  platforms,
  timeframe,
}: UsePredictiveDataOptions): UsePredictiveDataResult => {
  const firstProvider = toMLProvider(platforms[0] ?? "twitter");

  const roiQuery = useQuery<ROIApiValue>({
    queryKey: ["roi-forecast", accountId, timeframe],
    staleTime: STALE_TIME_MS,
    queryFn: () =>
      fetchEnvelope<ROIApiValue>(
        `/api/backend/analytics/roi?accountId=${accountId}&timeRange=${timeframe}`,
        { credentials: "include" }
      ),
  });

  const audienceQuery = useQuery<PredictAudienceApiValue>({
    queryKey: ["audience-prediction", accountId, firstProvider],
    enabled: platforms.length > 0,
    staleTime: STALE_TIME_MS,
    queryFn: () =>
      fetchEnvelope<PredictAudienceApiValue>("/api/backend/ai/predict-audience", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          accountId,
          contentDescription: {
            type: "mixed",
            topic: "general",
            tone: "professional",
            provider: firstProvider,
          },
          includeOptimizationSuggestions: true,
        }),
      }),
  });

  const competitiveQuery = useQuery<CrossPlatformApiValue>({
    queryKey: ["competitive-analysis", accountId],
    staleTime: STALE_TIME_MS,
    queryFn: () =>
      fetchEnvelope<CrossPlatformApiValue>(
        `/api/backend/analytics/cross-platform?accountId=${accountId}&includeCompetitive=true`,
        { credentials: "include" }
      ),
  });

  const roiForecasts = useMemo(
    () => mapToROIForecasts(roiQuery.data, timeframe),
    [roiQuery.data, timeframe]
  );
  const audienceInsights = useMemo(
    () => mapToAudienceInsights(audienceQuery.data),
    [audienceQuery.data]
  );
  const competitorData = useMemo(
    () => mapToCompetitorAnalysis(competitiveQuery.data),
    [competitiveQuery.data]
  );

  const isLoading =
    roiQuery.isLoading ||
    (audienceQuery.isLoading && platforms.length > 0) ||
    competitiveQuery.isLoading;

  const isError = roiQuery.isError || audienceQuery.isError || competitiveQuery.isError;

  const error =
    (roiQuery.error as Error | null) ??
    (audienceQuery.error as Error | null) ??
    (competitiveQuery.error as Error | null) ??
    null;

  return {
    roiForecasts,
    audienceInsights,
    competitorData,
    isLoading,
    isError,
    error,
  };
};
