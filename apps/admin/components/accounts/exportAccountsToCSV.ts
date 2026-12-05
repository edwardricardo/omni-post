/**
 * @file exportAccountsToCSV.ts
 * @description Triggers a CSV download of selected accounts via the backend
 *   `/admin/accounts/export` endpoint. The server renders the CSV using the
 *   canonical `exportToCSV` utility (RFC 4180 + CSV-injection prevention),
 *   as the portal's billing and audit-log exports do.
 * @layer infrastructure
 */

/**
 * @description Asks the backend for the accounts' CSV and hands it to the browser as a dated
 *   download.
 * @param selectedIds - The accounts to export; when empty, the backend sends its most recent ones
 * @returns Resolves once the download has been started
 * @throws Error naming the HTTP status when the backend refuses the export
 */
export async function exportAccountsToCSV(selectedIds: Set<string>): Promise<void> {
  const ids = Array.from(selectedIds).join(",");
  const params = new URLSearchParams({ format: "csv" });
  if (ids.length > 0) params.set("ids", ids);

  const res = await fetch(`/api/backend/admin/accounts/export?${params.toString()}`, {
    credentials: "include",
  });

  if (!res.ok) {
    throw new Error(`Failed to export accounts: HTTP ${res.status}`);
  }

  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `accounts-export-${new Date().toISOString().split("T")[0]}.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
