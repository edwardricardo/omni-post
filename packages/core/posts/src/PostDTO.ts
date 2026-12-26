/**
 * @file PostDTO.ts
 * @description The shape in which the post use cases return a post.
 * @layer application
 */

import { type PostReadModel } from "@core/domain/index.js";

/**
 * Output DTO for post details.
 * Aliased to PostReadModel — the query repo returns the read model directly,
 * so no manual aggregate-to-DTO mapping is required.
 */
export type PostDTO = PostReadModel;
