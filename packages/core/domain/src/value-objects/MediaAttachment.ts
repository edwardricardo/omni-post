/**
 * @file MediaAttachment.ts
 * @description Value object representing a media attachment — immutable, validated on construction for its type, URL, dimensions, duration and file size.
 * @layer domain
 */

import { type Result, ok, err } from "@shared/types";
import { InvalidValueError, EmptyValueError } from "../errors/index.js";
import { MediaId } from "./EntityId.js";

/**
 * Supported media types
 */
export const MEDIA_TYPES = ["image", "video", "gif"] as const;
export type MediaType = (typeof MEDIA_TYPES)[number];

/**
 * MediaAttachment construction properties
 */
export interface MediaAttachmentProps {
  id?: MediaId;
  type: MediaType;
  url: string;
  width?: number;
  height?: number;
  durationMs?: number;
  fileSizeBytes?: number;
  altText?: string;
  hash?: string;
}

/**
 * MediaAttachment - Immutable value object representing a media file
 *
 * @example
 * const media = MediaAttachment.create({
 *   type: 'image',
 *   url: 'https://example.com/image.jpg',
 *   width: 1200,
 *   height: 800,
 *   altText: 'A beautiful sunset'
 * });
 */
export class MediaAttachment {
  private readonly _id: MediaId;
  private readonly _type: MediaType;
  private readonly _url: string;
  private readonly _width: number | undefined;
  private readonly _height: number | undefined;
  private readonly _durationMs: number | undefined;
  private readonly _fileSizeBytes: number | undefined;
  private readonly _altText: string | undefined;
  private readonly _hash: string | undefined;

  private constructor(props: {
    id: MediaId;
    type: MediaType;
    url: string;
    width?: number;
    height?: number;
    durationMs?: number;
    fileSizeBytes?: number;
    altText?: string;
    hash?: string;
  }) {
    this._id = props.id;
    this._type = props.type;
    this._url = props.url;
    this._width = props.width;
    this._height = props.height;
    this._durationMs = props.durationMs;
    this._fileSizeBytes = props.fileSizeBytes;
    this._altText = props.altText;
    this._hash = props.hash;
  }

  /**
   * @method create
   * @description Builds an attachment after checking its type, URL, dimensions, duration and file
   *   size; the id is generated when none is given.
   * @param props - The attachment's type, URL and optional id, dimensions, duration, size and alt
   *   text
   * @returns The new MediaAttachment, or the error of the first check that fails
   */
  static create(
    props: MediaAttachmentProps
  ): Result<MediaAttachment, InvalidValueError | EmptyValueError> {
    // Validate type
    if (!MEDIA_TYPES.includes(props.type)) {
      return err(
        new InvalidValueError(
          "type",
          props.type,
          `Invalid media type: "${props.type}". Valid types: ${MEDIA_TYPES.join(", ")}`
        )
      );
    }

    // Validate URL
    if (!props.url || props.url.trim().length === 0) {
      return err(new EmptyValueError("url"));
    }

    // Validate URL format
    try {
      new URL(props.url);
    } catch {
      return err(new InvalidValueError("url", props.url, "Invalid URL format"));
    }

    // Validate dimensions if provided
    if (props.width !== undefined && props.width <= 0) {
      return err(new InvalidValueError("width", props.width, "Width must be a positive number"));
    }

    if (props.height !== undefined && props.height <= 0) {
      return err(new InvalidValueError("height", props.height, "Height must be a positive number"));
    }

    // Validate duration for video/gif
    if (props.durationMs !== undefined && props.durationMs <= 0) {
      return err(
        new InvalidValueError("durationMs", props.durationMs, "Duration must be a positive number")
      );
    }

    // Validate file size
    if (props.fileSizeBytes !== undefined && props.fileSizeBytes <= 0) {
      return err(
        new InvalidValueError(
          "fileSizeBytes",
          props.fileSizeBytes,
          "File size must be a positive number"
        )
      );
    }

    return ok(
      new MediaAttachment({
        id: props.id ?? MediaId.generate(),
        type: props.type,
        url: props.url.trim(),
        ...(props.width !== undefined && { width: props.width }),
        ...(props.height !== undefined && { height: props.height }),
        ...(props.durationMs !== undefined && { durationMs: props.durationMs }),
        ...(props.fileSizeBytes !== undefined && { fileSizeBytes: props.fileSizeBytes }),
        ...(props.altText && { altText: props.altText.trim() }),
        ...(props.hash && { hash: props.hash }),
      })
    );
  }

  /**
   * Getters
   */
  get id(): MediaId {
    return this._id;
  }

  get type(): MediaType {
    return this._type;
  }

  get url(): string {
    return this._url;
  }

  get width(): number | undefined {
    return this._width;
  }

  get height(): number | undefined {
    return this._height;
  }

  get durationMs(): number | undefined {
    return this._durationMs;
  }

  get fileSizeBytes(): number | undefined {
    return this._fileSizeBytes;
  }

  get altText(): string | undefined {
    return this._altText;
  }

  get hash(): string | undefined {
    return this._hash;
  }

  /**
   * @method isVideo
   * @description Check if this is a video
   * @returns Whether the type is video
   */
  isVideo(): boolean {
    return this._type === "video";
  }

  /**
   * @method isImage
   * @description Check if this is an image
   * @returns Whether the type is image
   */
  isImage(): boolean {
    return this._type === "image";
  }

  /**
   * @method isGif
   * @description Check if this is a GIF
   * @returns Whether the type is gif
   */
  isGif(): boolean {
    return this._type === "gif";
  }

  /**
   * @method withAltText
   * @description Create a new MediaAttachment with updated alt text (immutable update)
   * @param altText - The new alt text
   * @returns A copy of the attachment with the alt text replaced
   */
  withAltText(altText: string): MediaAttachment {
    return new MediaAttachment({
      id: this._id,
      type: this._type,
      url: this._url,
      ...(this._width !== undefined && { width: this._width }),
      ...(this._height !== undefined && { height: this._height }),
      ...(this._durationMs !== undefined && { durationMs: this._durationMs }),
      ...(this._fileSizeBytes !== undefined && { fileSizeBytes: this._fileSizeBytes }),
      altText: altText.trim(),
      ...(this._hash && { hash: this._hash }),
    });
  }

  /**
   * @method equals
   * @description Equality by the attachment id.
   * @param other - The attachment to compare
   * @returns True when both carry the same id
   */
  equals(other: MediaAttachment): boolean {
    return this._id.equals(other._id);
  }

  /**
   * @method toJSON
   * @description Serialises the attachment to primitives.
   * @returns Plain object of the attachment
   */
  toJSON(): Record<string, unknown> {
    return {
      id: this._id.toString(),
      type: this._type,
      url: this._url,
      ...(this._width !== undefined && { width: this._width }),
      ...(this._height !== undefined && { height: this._height }),
      ...(this._durationMs !== undefined && { durationMs: this._durationMs }),
      ...(this._fileSizeBytes !== undefined && { fileSizeBytes: this._fileSizeBytes }),
      ...(this._altText && { altText: this._altText }),
      ...(this._hash && { hash: this._hash }),
    };
  }
}
