/**
 * @file ApprovalCard.tsx
 * @description Single pending approval card in the approval queue.
 *              Shows: the submitter's comment (first 100 chars), relative submission time,
 *              and a "Review" button.
 * @layer infrastructure
 */

"use client";

import { formatDistanceToNow } from "date-fns";
import { useTranslations } from "next-intl";
import type { ApprovalRequest } from "@/hooks/api/useApprovals";

interface ApprovalCardProps {
  approval: ApprovalRequest;
  onReview: (approval: ApprovalRequest) => void;
}

/**
 * @component ApprovalCard
 * @description Renders a single pending approval card displaying the submitter's comment, when
 *              it was submitted, and a review action button.
 * @param props.approval - The approval request data to display
 * @param props.onReview - Callback invoked when the user clicks the Review button
 */
export function ApprovalCard({ approval, onReview }: ApprovalCardProps) {
  const t = useTranslations("approvals.components");
  const comment = approval.comment ?? "";
  const preview = comment.length > 100 ? `${comment.slice(0, 100)}…` : comment;
  const timeAgo = formatDistanceToNow(new Date(approval.createdAt), { addSuffix: true });

  return (
    <div className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm flex flex-col gap-4 hover:shadow-md transition-shadow">
      {preview && <p className="text-sm text-gray-700 leading-relaxed line-clamp-3">{preview}</p>}

      {/* Footer */}
      <div className="flex items-center justify-between">
        <p className="text-xs text-gray-400">{timeAgo}</p>
        <button
          onClick={() => onReview(approval)}
          className="rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-700 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2"
        >
          {t("review")}
        </button>
      </div>
    </div>
  );
}
