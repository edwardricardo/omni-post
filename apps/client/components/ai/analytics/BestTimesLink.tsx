/**
 * @file BestTimesLink.tsx
 * @description Shortcut strip of the PredictiveAnalytics dashboard that leads to the best times to
 * post, which the scheduling page shows on its optimal-times tab.
 * @component BestTimesLink
 * @layer infrastructure
 */

import { ArrowRight } from "lucide-react";
import { useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";

/**
 * The scheduling page with its optimal-times tab named. A constant, so the navigation never
 * carries a value a user typed.
 */
const BEST_TIMES_HREF = "/dashboard/scheduling?tab=optimal";

/**
 * Renders a link to the scheduling page opened on its optimal-times tab, where the best times to
 * post are computed from the project's own engagement data.
 */
export function BestTimesLink() {
  const t = useTranslations("ai.components");
  return (
    <div className="border-b border-gray-100 bg-gray-50 px-6 py-2 text-right">
      <Link
        href={BEST_TIMES_HREF}
        className="inline-flex items-center gap-1 text-sm font-medium text-purple-600 hover:text-purple-700"
      >
        {t("bestTimesLink.label")}
        <ArrowRight className="h-4 w-4" aria-hidden="true" />
      </Link>
    </div>
  );
}
