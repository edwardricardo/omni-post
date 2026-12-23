/**
 * @file scheduling.ts
 * @description Shared TypeScript type definition of the scheduling feature: ScheduledPost, used
 * across scheduling components and hooks.
 * @layer infrastructure
 */
// Shared scheduling types — mirrors backend API response shapes.

export interface ScheduledPost {
  id: string;
  projectId: string;
  projectName: string;
  status: string;
  scheduledAt: string | null;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
  content: {
    locale: string;
    title: string | null;
    body: string;
    tags: string[];
  } | null;
  publishLogs: Array<{
    id: string;
    provider: string;
    status: string;
    createdAt: string;
    payload?: unknown;
  }>;
}
