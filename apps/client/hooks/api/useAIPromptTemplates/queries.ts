/**
 * @file queries.ts
 * @description Read-only hooks for AI prompt templates.
 * @layer infrastructure
 */

"use client";

import { useQuery } from "@tanstack/react-query";
import { fetchTemplates } from "./api";

/**
 * @hook useAIPromptTemplates
 * @description Fetches the AI prompt templates of the signed-in Member's Organization.
 * @returns TanStack Query result with prompt template array
 */
export function useAIPromptTemplates() {
  return useQuery({
    queryKey: ["ai-templates"],
    queryFn: fetchTemplates,
    staleTime: 5 * 60 * 1000,
  });
}
