/**
 * @file useSettingsSave.test.tsx
 * @description The save of a settings form: what it stores, what its toast says of a save that was
 *   stored and of one that was not, and that only a stored one leaves no change unsaved.
 * @layer infrastructure
 */
import type { ReactNode } from "react";
import { act, renderHook } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useSettingsSave } from "@/hooks/useSettingsSave";
import enMessages from "@/messages/en.json";

const { toast } = vi.hoisted(() => ({ toast: vi.fn() }));
vi.mock("@packages/ui", () => ({ toast }));

const SETTINGS = { dpoEmail: "dpo@example.test" };
const SAVED = "Settings saved";

function Wrapper({ children }: { children: ReactNode }) {
  return (
    <NextIntlClientProvider locale="en" messages={enMessages}>
      {children}
    </NextIntlClientProvider>
  );
}

describe("useSettingsSave", () => {
  const save = vi.fn<(settings: typeof SETTINGS) => Promise<unknown>>();

  beforeEach(() => {
    vi.resetAllMocks();
  });

  /** Changes a form, saves it once and answers whether a change is still unsaved. */
  async function saveOnce(): Promise<boolean> {
    const { result } = renderHook(() => useSettingsSave(save, SAVED), { wrapper: Wrapper });
    act(() => result.current.setDirty(true));
    await act(() => result.current.save(SETTINGS));
    return result.current.dirty;
  }

  it("stores the settings, says so and leaves no change unsaved", async () => {
    save.mockResolvedValue(undefined);

    const unsaved = await saveOnce();

    expect(save.mock.calls).toEqual([[SETTINGS]]);
    expect(toast.mock.calls).toEqual([[{ title: enMessages.common.success, description: SAVED }]]);
    expect(unsaved).toBe(false);
  });

  it("says that it failed, and keeps the change as unsaved, when the settings were not stored", async () => {
    save.mockRejectedValue(new Error("refused"));

    const unsaved = await saveOnce();

    expect(toast.mock.calls).toEqual([
      [{ title: enMessages.common.error, variant: "destructive" }],
    ]);
    expect(unsaved).toBe(true);
  });
});
