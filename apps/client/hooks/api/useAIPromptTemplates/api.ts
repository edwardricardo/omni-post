/**
 * @file api.ts
 * @description Internal fetch helpers for AI prompt template endpoints.
 * @layer infrastructure
 */

import type { AIPromptTemplateDto, CreateTemplateInput, UpdateTemplateInput } from "./types";

const BASE = "/api/backend/ai-templates";

/**
 * @description Reads the AI prompt templates of the signed-in Member's Organization.
 * @returns The templates; raises when the backend refuses
 */
export async function fetchTemplates(): Promise<AIPromptTemplateDto[]> {
  const res = await fetch(BASE, { credentials: "include" });
  if (!res.ok) throw new Error("Failed to fetch templates");
  const json = (await res.json()) as { ok: boolean; data?: AIPromptTemplateDto[] };
  return json.data ?? [];
}

/**
 * @description Creates an AI prompt template.
 * @param input - The template's fields
 * @returns The new template's id; raises with the backend's message when it refuses
 */
export async function createTemplate(input: CreateTemplateInput): Promise<{ id: string }> {
  const res = await fetch(BASE, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    const err = (await res.json()) as { message?: string };
    throw new Error(err.message ?? "Failed to create template");
  }
  const json = (await res.json()) as { ok: boolean; data?: { id: string } };
  return json.data ?? { id: "" };
}

/**
 * @description Changes the given fields of an AI prompt template.
 * @param input - The template's id and the fields to change
 * @returns The template as it is now; raises with the backend's message when it refuses
 */
export async function updateTemplate(input: UpdateTemplateInput): Promise<AIPromptTemplateDto> {
  const { templateId, ...body } = input;
  const res = await fetch(`${BASE}/${templateId}`, {
    method: "PATCH",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const err = (await res.json()) as { message?: string };
    throw new Error(err.message ?? "Failed to update template");
  }
  const json = (await res.json()) as { ok: boolean; data?: AIPromptTemplateDto };
  if (!json.data) throw new Error("No data returned");
  return json.data;
}

/**
 * @description Deletes an AI prompt template; raises with the backend's message when it refuses.
 * @param templateId - The template
 */
export async function deleteTemplate(templateId: string): Promise<void> {
  const res = await fetch(`${BASE}/${templateId}`, {
    method: "DELETE",
    credentials: "include",
  });
  if (!res.ok) {
    const err = (await res.json()) as { message?: string };
    throw new Error(err.message ?? "Failed to delete template");
  }
}
