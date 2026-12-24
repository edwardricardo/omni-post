/**
 * @file providerMap.ts
 * @description Helpers + tunable constants used by the predictive-analytics
 *              mappers: provider name → API provider name, and the heuristic
 *              factors applied to backend scores when shaping UI values (kept
 *              here so callers can audit every magic number in one place).
 * @layer infrastructure
 */

const PROVIDER_MAP: Record<string, string> = {
  twitter: "X",
  x: "X",
  instagram: "INSTAGRAM",
  facebook: "FACEBOOK",
  tiktok: "TIKTOK",
  youtube: "YOUTUBE",
  linkedin: "LINKEDIN",
};

/**
 * @description Maps a client platform name to the provider name the ML endpoints take.
 * @param platform - The platform name, in any letter case
 * @returns The provider name, or the platform in upper case when it is not mapped
 */
export function toMLProvider(platform: string): string {
  return PROVIDER_MAP[platform.toLowerCase()] ?? platform.toUpperCase();
}

/** ROI confidence is clamped to [50, 95] when derived from roiPercentage. */
export const ROI_CONFIDENCE_FLOOR = 50;
export const ROI_CONFIDENCE_CEILING = 95;

/**
 * Engagement is reported per 0–100 score by the backend; the UI displays
 * a 0–10 scale, so segment scores are divided by this factor before
 * rendering.
 */
export const SCORE_TO_TEN_DIVISOR = 10;

/** Cap for `topContentTypes` and `recommendations` rendered in cards. */
export const TOP_LIST_CAP = 3;
/** Cap for `channelBreakdown` factor entries in the ROI card. */
export const ROI_FACTORS_CAP = 4;
