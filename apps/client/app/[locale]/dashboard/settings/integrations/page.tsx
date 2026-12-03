/**
 * @file page.tsx
 * @component IntegrationsPage
 * @description Settings - Integrations page at /dashboard/settings/integrations.
 *              Manages the external notification webhooks (Slack, Teams) of the
 *              active project, which the dashboard layout's `ProjectProvider`
 *              resolves. Auth is enforced by the dashboard layout — no
 *              server-side check needed.
 * @layer infrastructure
 */
"use client";

import { useTranslations } from "next-intl";
import { useProject } from "@/providers/ProjectProvider";
import { ExternalNotificationConfigs } from "@/components/settings/ExternalNotificationConfigs";

/**
 * @component IntegrationsPage
 * @description Shows the integrations heading and the webhook configurations of the active
 *              project. The configurations mount only once a project is active: the provider
 *              holds an empty id while it resolves one and when the account has none, and a
 *              webhook is read and created for a project.
 */
export default function IntegrationsPage() {
  const t = useTranslations("settings");
  const { projectId } = useProject();

  return (
    <div className="max-w-2xl">
      <div className="mb-6">
        <h1 className="text-2xl font-semibold text-gray-900">{t("integrations.title")}</h1>
        <p className="mt-1 text-sm text-gray-600">{t("integrations.subtitle")}</p>
      </div>
      {projectId.length > 0 && <ExternalNotificationConfigs projectId={projectId} />}
    </div>
  );
}
