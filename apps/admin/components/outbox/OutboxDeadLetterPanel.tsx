"use client";

/**
 * @file OutboxDeadLetterPanel.tsx
 * @description Page section listing the outbox events that exhausted their retries: a loading
 *   state, an empty state, a table of entries with when each first failed and reached the
 *   dead-letter table, its failure reason and, for a viewer who holds `system:configure`, a retry
 *   and a resolve action, and pagination once the entries span more than one page. Its texts come
 *   from the `outbox.deadLetter` catalog namespace and its dates are relative, in the interface's
 *   language.
 * @component OutboxDeadLetterPanel
 * @layer infrastructure
 */

import { useId } from "react";
import { useFormatter, useNow, useTranslations } from "next-intl";
import { Archive, ChevronLeft, ChevronRight, Inbox, RotateCcw } from "lucide-react";
import type { OutboxDeadLetterPage } from "@/hooks/api/useOutboxDeadLetter";
import { useCurrentUser } from "@/providers/AuthProvider";
import { LoadingSpinner } from "@/components/shared/LoadingSpinner";
import { ActionButton } from "@/components/ui/ActionButton";
import { Badge } from "@/components/ui/Badge";

interface OutboxDeadLetterPanelProps {
  /** The page of entries the list request returned; undefined until the first one arrives. */
  data: OutboxDeadLetterPage | undefined;
  /** True while the page being shown has not loaded yet. */
  isLoading: boolean;
  /** The 1-based page being shown. */
  page: number;
  /** Fired with the page to show when the administrator moves to the next or the previous one. */
  onPageChange: (page: number) => void;
  /** Fired with an entry's id when its retry action is pressed. */
  onRetry: (id: string) => void;
  /** Fired with an entry's id when its resolve action is pressed. */
  onResolve: (id: string) => void;
  /** True while a retry is in flight: every retry action is disabled. */
  isRetrying: boolean;
  /** True while a resolve is in flight: every resolve action is disabled. */
  isResolving: boolean;
}

const HEADER_CELL = "px-3 py-2 text-left font-medium text-[var(--text-secondary)]";

/** The table's columns, in order, each named by its key under `outbox.deadLetter.table`. */
const COLUMNS = [
  "firstFailed",
  "archived",
  "eventType",
  "aggregateId",
  "failureReason",
  "retries",
  "actions",
] as const;

/** What a date cell shows for a date that does not parse: the dash the admin tables use. */
const MISSING_DATE = "-";

/**
 * Renders the outbox dead-letter entries of one page as a section of its own, with the actions
 * that send an entry back to the outbox or mark it resolved, and the controls to change page.
 */
export function OutboxDeadLetterPanel({
  data,
  isLoading,
  page,
  onPageChange,
  onRetry,
  onResolve,
  isRetrying,
  isResolving,
}: OutboxDeadLetterPanelProps) {
  const t = useTranslations("outbox.deadLetter");
  const format = useFormatter();
  const now = useNow();
  const headingId = useId();
  const { hasPermission } = useCurrentUser();
  // The server answers the retry and the resolve only for this permission; the panel hides what
  // the viewer would be refused, and the server stays the authority.
  const canChangeEntries = hasPermission("system:configure");

  const relativeDate = (iso: string) => {
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? MISSING_DATE : format.relativeTime(date, now);
  };

  const emptyState = (
    <div className="py-6 text-center text-[var(--text-secondary)]">
      <Archive aria-hidden="true" className="mx-auto mb-3 h-10 w-10 text-[var(--text-tertiary)]" />
      <p className="text-sm">{t("empty")}</p>
    </div>
  );

  return (
    <section
      aria-labelledby={headingId}
      className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
    >
      <div className="flex items-center gap-2 p-4">
        <Inbox aria-hidden="true" className="h-5 w-5 text-[var(--text-secondary)]" />
        <h2 id={headingId} className="text-base font-semibold text-[var(--text-primary)]">
          {t("title")}
        </h2>
        {data && <Badge variant={data.total > 0 ? "error" : "success"}>{data.total}</Badge>}
      </div>

      <div className="p-4 pt-0">
        {isLoading ? (
          <div className="flex h-32 items-center justify-center">
            <LoadingSpinner size="md" label={t("loading")} />
          </div>
        ) : !data ? (
          emptyState
        ) : (
          <>
            {data.items.length === 0 ? (
              emptyState
            ) : (
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-[var(--border-subtle)]">
                    {COLUMNS.map((column) => (
                      <th key={column} scope="col" className={HEADER_CELL}>
                        {t(`table.${column}`)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((item) => (
                    <tr
                      key={item.id}
                      className="border-b border-[var(--border-subtle)] last:border-0"
                    >
                      <td className="px-3 py-2 text-[var(--text-secondary)]">
                        {relativeDate(item.firstFailedAt)}
                      </td>
                      <td className="px-3 py-2 text-[var(--text-secondary)]">
                        {relativeDate(item.archivedAt)}
                      </td>
                      <td className="px-3 py-2">{item.eventType}</td>
                      <td className="px-3 py-2">
                        <span
                          className="font-mono text-xs text-[var(--text-secondary)]"
                          title={item.aggregateId}
                        >
                          {item.aggregateId.slice(0, 12)}...
                        </span>
                      </td>
                      <td className="px-3 py-2">
                        <span
                          className="block max-w-xs truncate text-[var(--error)]"
                          title={item.failureReason}
                        >
                          {item.failureReason}
                        </span>
                      </td>
                      <td className="px-3 py-2">
                        <Badge variant={item.retryCount >= 5 ? "error" : "warning"}>
                          {item.retryCount}
                        </Badge>
                      </td>
                      <td className="px-3 py-2">
                        {canChangeEntries && (
                          <div className="flex items-center space-x-2">
                            <ActionButton
                              variant="secondary"
                              size="sm"
                              aria-label={t("retry")}
                              onClick={() => onRetry(item.id)}
                              disabled={isRetrying}
                            >
                              <RotateCcw aria-hidden="true" className="h-4 w-4" />
                            </ActionButton>
                            <ActionButton
                              variant="secondary"
                              size="sm"
                              onClick={() => onResolve(item.id)}
                              disabled={isResolving}
                            >
                              {t("resolve")}
                            </ActionButton>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            {/* A page beyond the first keeps its controls when it holds no entry, so the reader can go back. */}
            {(data.total > data.limit || page > 1) && (
              <div className="mt-4 flex items-center justify-end space-x-2">
                <ActionButton
                  variant="secondary"
                  size="sm"
                  aria-label={t("previousPage")}
                  onClick={() => onPageChange(Math.max(1, page - 1))}
                  disabled={page <= 1}
                >
                  <ChevronLeft aria-hidden="true" className="h-4 w-4" />
                </ActionButton>
                <span className="text-sm text-[var(--text-secondary)]">{t("page", { page })}</span>
                <ActionButton
                  variant="secondary"
                  size="sm"
                  aria-label={t("nextPage")}
                  onClick={() => onPageChange(page + 1)}
                  disabled={page * data.limit >= data.total}
                >
                  <ChevronRight aria-hidden="true" className="h-4 w-4" />
                </ActionButton>
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}
