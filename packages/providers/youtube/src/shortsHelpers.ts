/**
 * @file shortsHelpers.ts
 * @description Private helper functions for YouTubeShortsService — title, description and tag
 *              optimization, and the custom thumbnail upload.
 * @layer infrastructure
 */

import { Readable } from "stream";
import { youtube_v3 } from "@googleapis/youtube";
import { createLogger } from "@observability/logger";

const logger = createLogger("provider:youtube:shorts");

// ─── Title / Description / Tag Optimization ──────────────────────────────────

/**
 * @description Adds `#shorts` to a title under 50 characters that contains neither `short` nor `viral`.
 * @param title - The title as the caller wrote it
 * @returns The title, with the hashtag appended when it applies
 */
export function optimizeTitleForShorts(title: string): string {
  const shortsKeywords = ["#shorts", "#short", "#viral"];
  const hasShortKeyword = shortsKeywords.some((keyword) =>
    title.toLowerCase().includes(keyword.substring(1))
  );

  if (!hasShortKeyword && title.length < 50) {
    return `${title} #shorts`;
  }

  return title;
}

/**
 * @description Appends the Shorts hashtags, a call to like and follow, and a call to comment, each
 *   only when the description does not carry its own.
 * @param description - The description as the caller wrote it
 * @returns The description with the missing parts appended
 */
export function optimizeDescriptionForShorts(description: string): string {
  const shortsOptimizations = [
    "\n\n#shorts #viral #trending",
    "\n\nLike and follow for more!",
    "\n\nComment below ⬇️",
  ];

  let optimized = description;

  if (!description.includes("#shorts")) {
    optimized += shortsOptimizations[0];
  }

  if (
    !description.toLowerCase().includes("like") &&
    !description.toLowerCase().includes("follow")
  ) {
    optimized += shortsOptimizations[1];
  }

  if (!description.toLowerCase().includes("comment")) {
    optimized += shortsOptimizations[2];
  }

  return optimized;
}

/**
 * @description Adds the Shorts tags no given tag already contains, then keeps the first 15.
 * @param tags - The tags as the caller wrote them
 * @returns At most 15 tags, the given ones first
 */
export function optimizeTagsForShorts(tags: string[]): string[] {
  const shortsSpecificTags = ["shorts", "short", "viral", "trending", "fyp"];
  const optimizedTags = [...tags];

  for (const tag of shortsSpecificTags) {
    if (!optimizedTags.some((t) => t.toLowerCase().includes(tag))) {
      optimizedTags.push(tag);
    }
  }

  return optimizedTags.slice(0, 15); // Limit to 15 tags
}

// ─── Thumbnail Upload ─────────────────────────────────────────────────────────

/**
 * @description Downloads an image and sets it as a video's thumbnail. A failed download is ignored
 *   and a raised failure is logged as a warning, so neither fails the upload it follows.
 * @param youtube - The authenticated YouTube Data API client
 * @param videoId - The video the thumbnail is for
 * @param thumbnailUrl - Where the image is downloaded from
 */
export async function uploadCustomThumbnail(
  youtube: youtube_v3.Youtube,
  videoId: string,
  thumbnailUrl: string
): Promise<void> {
  try {
    const thumbnailResponse = await fetch(thumbnailUrl);
    if (!thumbnailResponse.ok) return;

    const thumbnailBuffer = await thumbnailResponse.arrayBuffer();
    const thumbnailStream = Readable.from(Buffer.from(thumbnailBuffer));

    await youtube.thumbnails.set({
      videoId,
      media: {
        body: thumbnailStream,
      },
    });
  } catch (error) {
    logger.warn({ err: error }, "Failed to upload custom thumbnail");
  }
}
