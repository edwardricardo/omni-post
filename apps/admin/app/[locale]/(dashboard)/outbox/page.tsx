/**
 * @file page.tsx
 * @description Outbox page: the outbox events that exhausted their retries, listed page by page
 *   in the dead-letter panel, where an administrator retries or resolves each one. A refused list
 *   request shows the access-denied screen, and any other failure its error with a retry.
 * @layer infrastructure
 */
"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";

import { isPermissionDenied } from "@packages/api-errors";
import { AccessDenied } from "@/components/shared/AccessDenied";
import { OutboxDeadLetterPanel } from "@/components/outbox/OutboxDeadLetterPanel";
import { PageHeader } from "@/components/ui/PageHeader";
import { ActionButton } from "@/components/ui/ActionButton";
import {
  useOutboxDeadLetter,
  useResolveOutboxDlq,
  useRetryOutboxDlq,
} from "@/hooks/api/useOutboxDeadLetter";
import { useRefusalText } from "@/lib/auth/useRefusalText";

function OutboxContent() {
  const { deniedProps, getErrorMessage } = useRefusalText();
  const t = useTranslations("nav");
  const to = useTranslations("outbox");
  const tc = useTranslations("common");
  const [page, setPage] = useState(1);

  const { data, isLoading, error, refetch } = useOutboxDeadLetter(page);
  const retryMutation = useRetryOutboxDlq();
  const resolveMutation = useResolveOutboxDlq();

  if (error) {
    if (isPermissionDenied(error)) {
      return (
        <div>
          <PageHeader title={t("outbox")} />
          <AccessDenied {...deniedProps(error)} />
        </div>
      );
    }
    return (
      <div>
        <PageHeader title={t("outbox")} />
        <div
          className="bg-[var(--error-subtle)] border border-[var(--error)] rounded-md p-3"
          role="alert"
        >
          <p className="text-[var(--error)] text-sm">{getErrorMessage(error)}</p>
          <ActionButton variant="danger" size="sm" onClick={() => void refetch()} className="mt-2">
            {tc("retry")}
          </ActionButton>
        </div>
      </div>
    );
  }

  return (
    <div>
      <PageHeader title={t("outbox")} description={to("description")} />
      <OutboxDeadLetterPanel
        data={data}
        isLoading={isLoading}
        page={page}
        onPageChange={setPage}
        onRetry={(id) => retryMutation.mutate(id)}
        onResolve={(id) => resolveMutation.mutate(id)}
        isRetrying={retryMutation.isPending}
        isResolving={resolveMutation.isPending}
      />
    </div>
  );
}

/**
 * @component OutboxPage
 * @description Displays the outbox dead-letter entries, with the actions that retry or resolve
 *   each one.
 */
export default function OutboxPage() {
  return <OutboxContent />;
}
