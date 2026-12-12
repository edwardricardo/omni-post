/**
 * @file contentEditorTypes.ts
 * @description Shared interfaces, types, and pure utility functions for the ContentEditorCore
 *              component. Extracted to keep ContentEditorCore.tsx under 800 lines.
 * @layer infrastructure
 */

/**
 * Core Types - the editor's media, networks and content
 */
export interface MediaFile {
  id: string;
  type: "image" | "video" | "gif";
  url: string;
  file?: File;
  width?: number;
  height?: number;
  alt?: string;
  metadata?: {
    size?: number;
    duration?: number;
  };
}

export interface ProviderConstraints {
  id: string;
  name: string;
  displayName: string;
  color?: string;
  maxChars: number;
  maxMediaFiles: number;
  allowedMediaTypes: string[];
  supportsThreading?: boolean;
  supportsScheduling?: boolean;
  supportsHashtags?: boolean;
  isConnected?: boolean;
}

export interface ContentEditorContent {
  text: string;
  title?: string;
  tags?: string[];
  media?: MediaFile[];
}

/**
 * Feature Flags Configuration
 */
export interface ContentEditorCoreFeatures {
  richText?: boolean; // Use TipTap vs textarea (future enhancement)
  media?: boolean; // Enable media upload
  templates?: boolean; // Enable template selector (wrapper responsibility)
  scheduling?: boolean; // Enable schedule picker (wrapper responsibility)
  collaboration?: boolean; // Enable collaborative editing (wrapper responsibility)
  analytics?: boolean; // Enable analytics (admin-specific)
  autoSave?: boolean; // Enable auto-save (wrapper responsibility)
  characterCount?: boolean; // Show character count
  providerSelection?: boolean; // Show provider selector
  dragAndDrop?: boolean; // Enable drag and drop
}

export interface ContentEditorCoreProps {
  // Content
  initialContent?: string;
  initialTitle?: string;
  initialTags?: string[];
  initialMedia?: MediaFile[];

  // Provider Configuration
  providers: ProviderConstraints[];
  selectedProviders?: string[];
  onProviderSelectionChange?: (providerIds: string[]) => void;

  // Callbacks
  onContentChange?: (content: ContentEditorContent) => void;
  onMediaAdd?: (files: File[]) => void;
  onMediaRemove?: (mediaId: string) => void;
  onSave?: (content: ContentEditorContent) => Promise<void>;
  onPublish?: (content: ContentEditorContent, providers: string[]) => Promise<void>;

  // Feature Flags
  features?: ContentEditorCoreFeatures;

  // Options
  className?: string;
  placeholder?: string;
}

/**
 * @description The character limit the editor counts against: the smallest of the given
 *   networks, or 280 when no network is given.
 * @param providers - The networks the user selected
 * @returns The smallest character limit among them
 */
export const getMinCharLimit = (providers: ProviderConstraints[]): number => {
  if (providers.length === 0) return 280; // Default
  return Math.min(...providers.map((p) => p.maxChars));
};

/**
 * @description The number of media files the editor accepts: the smallest limit of the given
 *   networks, or 4 when no network is given.
 * @param providers - The networks the user selected
 * @returns The smallest media-file limit among them
 */
export const getMinMediaLimit = (providers: ProviderConstraints[]): number => {
  if (providers.length === 0) return 4; // Default
  return Math.min(...providers.map((p) => p.maxMediaFiles));
};

/**
 * @description Wraps a function so that it runs once, with the last arguments, after `wait`
 *   milliseconds pass without another call.
 * @param func - The function to delay
 * @param wait - The quiet period in milliseconds
 * @returns The wrapped function
 */
export const debounce = <T extends (...args: never[]) => void>(
  func: T,
  wait: number
): ((...args: Parameters<T>) => void) => {
  let timeout: NodeJS.Timeout;
  return function executedFunction(...args: Parameters<T>) {
    const later = () => {
      clearTimeout(timeout);
      func(...args);
    };
    clearTimeout(timeout);
    timeout = setTimeout(later, wait);
  };
};
