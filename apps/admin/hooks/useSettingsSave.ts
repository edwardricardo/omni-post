/**
 * @file useSettingsSave.ts
 * @description The save of a settings form of the portal: whether the form holds a change that is
 *   not stored, and the handler that stores it and says in a toast whether it was.
 * @layer infrastructure
 */
"use client";

import { useCallback, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "@packages/ui";

/** What a settings form uses of its save. */
export interface SettingsSave<T> {
  /** Whether the form holds a change that is not stored. */
  readonly dirty: boolean;
  /** Says that the form was changed, or that it holds what is stored. */
  readonly setDirty: (dirty: boolean) => void;
  /** Stores the settings. It never rejects. */
  readonly save: (settings: T) => Promise<void>;
}

/**
 * @hook useSettingsSave
 * @description Holds the state of a settings form's save. A failure leaves the change unsaved, and
 *   its reason stays in the mutation for the form to word.
 * @param store - Stores the settings; rejects when they were not stored
 * @param savedText - What the toast says of a save that was stored, in the reader's language
 * @returns Whether a change is unsaved, its setter, and the save
 */
export function useSettingsSave<T>(
  store: (settings: T) => Promise<unknown>,
  savedText: string
): SettingsSave<T> {
  const tc = useTranslations("common");
  const [dirty, setDirty] = useState(false);
  const save = useCallback(
    async (settings: T) => {
      try {
        await store(settings);
      } catch {
        toast({ title: tc("error"), variant: "destructive" });
        return;
      }
      toast({ title: tc("success"), description: savedText });
      setDirty(false);
    },
    [store, savedText, tc]
  );
  return { dirty, setDirty, save };
}
