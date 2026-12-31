/**
 * @file api.ts
 * @description Internal fetch helpers for the compliance endpoints — covers
 *              metrics, GDPR/security settings, score, DSAR workflow, and
 *              breach reports. All errors flow through `ApiError.fromResponse`
 *              so callers see structured admin error messages.
 * @layer infrastructure
 */

import { ApiError } from "@packages/api-errors";
import type { Problem } from "@shared/types";
import type {
  BackendAuditLogsResponse,
  BackendComplianceMetrics,
  BreachFilters,
  BreachReport,
  BreachResponse,
  ComplianceData,
  ComplianceScoreData,
  CreateBreachInput,
  DsarFilters,
  DsarResponse,
  GdprSettings,
  SecuritySettings,
} from "./types";

function scoreToStatus(score: number): "compliant" | "warning" | "non-compliant" {
  if (score >= 80) return "compliant";
  if (score >= 60) return "warning";
  return "non-compliant";
}

// ---------------------------------------------------------------------------
// Compliance overview
// ---------------------------------------------------------------------------

/**
 * @description Reads the metrics and the latest audit records in parallel and shapes them for the
 *   overview. It throws an `ApiError` when the API answers a failure.
 * @returns The metrics, each with its status, and the audit records
 */
export async function fetchComplianceOverview(): Promise<ComplianceData> {
  const [metricsResponse, auditLogsResponse] = await Promise.all([
    fetch("/api/backend/admin/compliance/metrics", { credentials: "include" }),
    fetch("/api/backend/admin/compliance/audit-logs", { credentials: "include" }),
  ]);

  if (!metricsResponse.ok) {
    const body = await metricsResponse.text().catch(() => "");
    throw ApiError.fromResponse(metricsResponse.status, body);
  }
  if (!auditLogsResponse.ok) {
    const body = await auditLogsResponse.text().catch(() => "");
    throw ApiError.fromResponse(auditLogsResponse.status, body);
  }

  const metricsBody = (await metricsResponse.json()) as {
    ok: boolean;
    data: BackendComplianceMetrics;
  };
  const auditLogsBody = (await auditLogsResponse.json()) as {
    ok: boolean;
    data: BackendAuditLogsResponse;
  };

  if (!metricsBody.ok || !metricsBody.data) {
    throw new Error("Failed to fetch compliance metrics");
  }
  if (!auditLogsBody.ok || !auditLogsBody.data) {
    throw new Error("Failed to fetch compliance audit logs");
  }

  const { summary, generatedAt } = metricsBody.data;
  const { successRate } = summary;

  const metrics = [
    {
      id: "compliance-score",
      category: "Overall",
      name: "Compliance Score",
      status: scoreToStatus(summary.complianceScore),
      score: summary.complianceScore,
      description: "Overall platform compliance score based on audit activity and success rates.",
      lastChecked: generatedAt,
      requirements: [],
    },
    {
      id: "success-rate",
      category: "Audit",
      name: "Action Success Rate",
      status: scoreToStatus(successRate),
      score: successRate,
      description: "Percentage of audited actions that completed successfully in the last 30 days.",
      lastChecked: generatedAt,
      requirements: [],
    },
    {
      id: "gdpr-compliance",
      category: "GDPR",
      name: "GDPR Compliance",
      status: "compliant" as const,
      score: 100,
      description: "Data subject records are tracked and auditable.",
      lastChecked: generatedAt,
      requirements: [],
    },
  ];

  const auditLogs = auditLogsBody.data.data.map((log) => ({
    id: log.id,
    timestamp: log.createdAt,
    action: log.action,
    user: log.user?.name ?? log.userId ?? "Unknown",
    resource: log.resource ?? "Unknown",
    result: log.success ? ("success" as const) : ("failure" as const),
    details: typeof log.details === "string" ? log.details : JSON.stringify(log.details ?? {}),
  }));

  return { metrics, auditLogs };
}

// ---------------------------------------------------------------------------
// GDPR settings
// ---------------------------------------------------------------------------

/**
 * @description Reads the GDPR settings. It throws an `ApiError` when the API answers a failure.
 * @returns The settings
 */
export async function fetchGdprSettings(): Promise<GdprSettings> {
  const res = await fetch("/api/backend/admin/compliance/settings/gdpr", {
    credentials: "include",
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw ApiError.fromResponse(res.status, body);
  }
  const json = (await res.json()) as { ok: boolean; data: GdprSettings };
  if (!json.ok) throw new Error("Failed to fetch GDPR settings");
  return json.data;
}

/**
 * @description Saves the GDPR settings. It throws an `ApiError` when the API answers a failure.
 * @param settings - The settings to change
 * @returns The settings as stored
 */
export async function updateGdprSettings(settings: Partial<GdprSettings>): Promise<GdprSettings> {
  const res = await fetch("/api/backend/admin/compliance/settings/gdpr", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify(settings),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw ApiError.fromResponse(res.status, body);
  }
  const json = (await res.json()) as { ok: boolean; data: GdprSettings };
  return json.data;
}

// ---------------------------------------------------------------------------
// Security settings
// ---------------------------------------------------------------------------

/**
 * @description Reads the security settings. It throws an `ApiError` when the API answers a
 *   failure.
 * @returns The settings
 */
export async function fetchSecuritySettings(): Promise<SecuritySettings> {
  const res = await fetch("/api/backend/admin/compliance/settings/security", {
    credentials: "include",
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw ApiError.fromResponse(res.status, body);
  }
  const json = (await res.json()) as { ok: boolean; data: SecuritySettings };
  if (!json.ok) throw new Error("Failed to fetch security settings");
  return json.data;
}

/**
 * @description The error of a refused save, with the parameters of the API's problem body (the
 *   address it saw, the position of an entry) as its details, for the form to word it with.
 * @param status - The answer's status
 * @param body - The answer's body, as text
 * @returns The error
 */
function saveRefusal(status: number, body: string): ApiError {
  const error = ApiError.fromResponse(status, body);
  let params: Problem["params"];
  try {
    params = (JSON.parse(body) as Partial<Problem> | null)?.params;
  } catch {
    // Not a problem body, as a proxy's error page is not: the error stands with no parameters.
  }
  return new ApiError(error.status, error.code, error.message, params);
}

/**
 * @description Saves the security settings. When the API refuses it throws an `ApiError` whose
 *   details are the parameters of the refusal.
 * @param settings - The settings to change
 * @returns The settings as stored
 */
export async function updateSecuritySettings(
  settings: Partial<SecuritySettings>
): Promise<SecuritySettings> {
  const res = await fetch("/api/backend/admin/compliance/settings/security", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify(settings),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw saveRefusal(res.status, body);
  }
  const json = (await res.json()) as { ok: boolean; data: SecuritySettings };
  return json.data;
}

// ---------------------------------------------------------------------------
// Compliance score
// ---------------------------------------------------------------------------

/**
 * @description Reads the compliance score with the result of each check. It throws an `ApiError`
 *   when the API answers a failure.
 * @returns The score
 */
export async function fetchComplianceScore(): Promise<ComplianceScoreData> {
  const res = await fetch("/api/backend/admin/compliance/score", {
    credentials: "include",
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw ApiError.fromResponse(res.status, body);
  }
  const json = (await res.json()) as { ok: boolean; data: ComplianceScoreData };
  if (!json.ok) throw new Error("Failed to fetch compliance score");
  return json.data;
}

// ---------------------------------------------------------------------------
// DSAR workflow
// ---------------------------------------------------------------------------

/**
 * @description Reads a page of the data subjects' requests. It throws an `ApiError` when the API
 *   answers a failure.
 * @param filters - The page, its size and the optional status and type
 * @returns The page of requests and how many match in all
 */
export async function fetchDsarRequests(filters: DsarFilters): Promise<DsarResponse> {
  const params = new URLSearchParams();
  if (filters.status) params.set("status", filters.status);
  if (filters.type) params.set("type", filters.type);
  if (filters.page) params.set("page", String(filters.page));
  if (filters.limit) params.set("limit", String(filters.limit));
  const res = await fetch(`/api/backend/admin/compliance/dsar?${params.toString()}`, {
    credentials: "include",
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw ApiError.fromResponse(res.status, body);
  }
  const json = (await res.json()) as { ok: boolean; data: DsarResponse };
  if (!json.ok) throw new Error("Failed to fetch DSAR requests");
  return json.data;
}

/**
 * @description Marks a data subject's request as in progress. It throws an `ApiError` when the
 *   API answers a failure.
 * @param id - The request's id
 */
export async function acknowledgeDsar(id: string): Promise<void> {
  const res = await fetch(`/api/backend/admin/compliance/dsar/${id}/acknowledge`, {
    method: "POST",
    credentials: "include",
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw ApiError.fromResponse(res.status, body);
  }
}

/**
 * @description Marks a data subject's request as completed. It throws an `ApiError` when the API
 *   answers a failure.
 * @param params - The request's id and, for an export, where its data is downloaded from
 */
export async function completeDsar(params: { id: string; exportUrl?: string }): Promise<void> {
  const res = await fetch(`/api/backend/admin/compliance/dsar/${params.id}/complete`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify({
      ...(params.exportUrl !== undefined && { exportUrl: params.exportUrl }),
    }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw ApiError.fromResponse(res.status, body);
  }
}

/**
 * @description Rejects a data subject's request. It throws an `ApiError` when the API answers a
 *   failure.
 * @param params - The request's id and the reason
 */
export async function rejectDsar(params: { id: string; reason: string }): Promise<void> {
  const res = await fetch(`/api/backend/admin/compliance/dsar/${params.id}/reject`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify({ reason: params.reason }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw ApiError.fromResponse(res.status, body);
  }
}

// ---------------------------------------------------------------------------
// Breach reports
// ---------------------------------------------------------------------------

/**
 * @description Reads a page of the breach reports. It throws an `ApiError` when the API answers a
 *   failure.
 * @param filters - The page, its size and whether the breach is resolved
 * @returns The page of reports and how many match in all
 */
export async function fetchBreachReports(filters: BreachFilters): Promise<BreachResponse> {
  const params = new URLSearchParams();
  if (filters.resolved !== undefined) params.set("resolved", String(filters.resolved));
  if (filters.page) params.set("page", String(filters.page));
  if (filters.limit) params.set("limit", String(filters.limit));
  const res = await fetch(`/api/backend/admin/compliance/breaches?${params.toString()}`, {
    credentials: "include",
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw ApiError.fromResponse(res.status, body);
  }
  const json = (await res.json()) as { ok: boolean; data: BreachResponse };
  if (!json.ok) throw new Error("Failed to fetch breach reports");
  return json.data;
}

/**
 * @description Files a breach report. It throws an `ApiError` when the API answers a failure.
 * @param input - The breach as reported
 * @returns The report as stored
 */
export async function createBreachReport(input: CreateBreachInput): Promise<BreachReport> {
  const res = await fetch("/api/backend/admin/compliance/breaches", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw ApiError.fromResponse(res.status, body);
  }
  const json = (await res.json()) as { ok: boolean; data: BreachReport };
  return json.data;
}

/**
 * @description Sends the notifications of a breach report to the people it affects. It throws an
 *   `ApiError` when the API answers a failure.
 * @param id - The report's id
 */
export async function sendBreachNotification(id: string): Promise<void> {
  const res = await fetch(`/api/backend/admin/compliance/breaches/${id}/notify`, {
    method: "POST",
    credentials: "include",
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw ApiError.fromResponse(res.status, body);
  }
}
