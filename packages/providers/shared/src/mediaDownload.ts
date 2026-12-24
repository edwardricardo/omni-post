/**
 * @file mediaDownload.ts
 * @description The download of a media file by the address a Member gave, for the providers that
 *   hand its bytes to their Platform.
 * @layer infrastructure
 */
import { guardedFetch } from "@packages/egress";
import { err, ok, type Result } from "@shared/types";

/** A downloaded media file, held in memory. */
export interface DownloadedMedia {
  readonly data: ArrayBuffer;
  /** The content type the server declared, or null when it declared none. */
  readonly contentType: string | null;
}

/** The answer of a server that did not give the media. */
export interface MediaDownloadFailure {
  readonly status: number;
  readonly statusText: string;
}

/**
 * @function downloadMedia
 * @description Downloads a media file. Like `fetch` it raises when no answer comes, a refused
 *   address included, so each provider keeps its own answer to a status and to a lost request.
 * @param url - The address of the media
 * @returns The media, or the status of an answer that is not a success
 */
export async function downloadMedia(
  url: string
): Promise<Result<DownloadedMedia, MediaDownloadFailure>> {
  const response = await guardedFetch(url);
  if (!response.ok) {
    return err({ status: response.status, statusText: response.statusText });
  }
  return ok({
    data: await response.arrayBuffer(),
    contentType: response.headers.get("content-type"),
  });
}
