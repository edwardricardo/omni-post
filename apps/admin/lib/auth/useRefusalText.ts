/**
 * @file useRefusalText.ts
 * @description What a page of the portal shows for an error of the API. An address the
 *              administration does not accept is no missing permission: the administrator can do
 *              the same from another network, so it has its own message, the sign-in's, wherever it
 *              is met.
 * @layer infrastructure
 */

import { useMemo } from "react";
import { useTranslations } from "next-intl";
import { ApiError, getErrorMessage as messageOf } from "@packages/api-errors";
import { ADMIN_AUTH_ERROR } from "./types";

/**
 * @hook useRefusalText
 * @description Words an error of the API, telling a refused address apart from any other refusal.
 * @returns `getErrorMessage`, the text for an error; and `deniedProps`, the props `AccessDenied`
 *   takes for a 403: the message of a refused address, or none for a missing permission, which is
 *   what that screen says by itself. Both keep their identity between renders of one locale
 */
export function useRefusalText() {
  const t = useTranslations("adminAuthErrors");

  return useMemo(() => {
    const isAddressRefused = (error: unknown): boolean =>
      error instanceof ApiError && error.code === ADMIN_AUTH_ERROR.IP_NOT_ALLOWED;
    return {
      getErrorMessage: (error: unknown): string =>
        isAddressRefused(error) ? t("ipNotAllowed") : messageOf(error),
      deniedProps: (error: unknown): { message?: string } =>
        isAddressRefused(error) ? { message: t("ipNotAllowed") } : {},
    };
  }, [t]);
}
