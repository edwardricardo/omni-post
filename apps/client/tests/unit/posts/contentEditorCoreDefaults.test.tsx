/**
 * @file contentEditorCoreDefaults.test.tsx
 * @description Pins what the post composer shows through ContentEditorCore, rendered with the
 *   props `ClientContentEditor` passes it: the default network selector, the emoji row above the
 *   text, the character count against the smallest limit of the selected networks, the text handed
 *   back to the composer for its draft, and the preview of an image dropped on the editor, the one
 *   way the composer takes media.
 * @layer infrastructure
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import {
  ContentEditorCore,
  type ContentEditorCoreProps,
  type ProviderConstraints,
} from "@packages/ui";

const PLACEHOLDER = "Write your post";
const PREVIEW_URL = "blob:http://localhost/preview-1";

function makeProvider(overrides: Partial<ProviderConstraints> = {}): ProviderConstraints {
  return {
    id: "bluesky",
    name: "bluesky",
    displayName: "Bluesky",
    maxChars: 300,
    maxMediaFiles: 4,
    allowedMediaTypes: ["image/*", "video/*"],
    supportsThreading: true,
    supportsScheduling: true,
    supportsHashtags: true,
    isConnected: true,
    ...overrides,
  };
}

/** The props `ClientContentEditor` passes before the user has selected a network. */
function makeComposerProps(
  overrides: Partial<ContentEditorCoreProps> = {}
): ContentEditorCoreProps {
  return {
    providers: [
      makeProvider(),
      makeProvider({
        id: "linkedin",
        name: "linkedin",
        displayName: "LinkedIn",
        maxChars: 3000,
        maxMediaFiles: 9,
      }),
    ],
    selectedProviders: [],
    onProviderSelectionChange: vi.fn(),
    initialContent: "",
    initialTitle: "",
    initialTags: [],
    onContentChange: vi.fn(),
    onMediaAdd: vi.fn(),
    features: {
      media: true,
      autoSave: true,
      characterCount: true,
      providerSelection: true,
      dragAndDrop: true,
    },
    placeholder: PLACEHOLDER,
    ...overrides,
  };
}

function makeImageFile(overrides: { name?: string; type?: string } = {}): File {
  const { name, type } = { name: "photo.png", type: "image/png", ...overrides };
  return new File(["png-bytes"], name, { type });
}

function renderComposerEditor(overrides: Partial<ContentEditorCoreProps> = {}) {
  return render(<ContentEditorCore {...makeComposerProps(overrides)} />);
}

function characterCount(): string | null {
  return screen.getByText(/^\d+ \/ \d+$/).textContent;
}

describe("ContentEditorCore as the post composer renders it", () => {
  const originalCreateObjectURL = URL.createObjectURL;

  beforeEach(() => {
    URL.createObjectURL = vi.fn(() => PREVIEW_URL);
  });

  afterEach(() => {
    URL.createObjectURL = originalCreateObjectURL;
  });

  it("lists every network in the default selector and hands the selection to the composer", () => {
    const onProviderSelectionChange = vi.fn();
    renderComposerEditor({ onProviderSelectionChange });

    fireEvent.click(screen.getByRole("button", { name: "LinkedIn" }));

    const selector = screen.getByRole("heading", { name: "Select Platforms" }).nextElementSibling;
    expect(Array.from(selector?.children ?? [], (button) => button.textContent)).toEqual([
      "Bluesky",
      "LinkedIn",
    ]);
    expect(onProviderSelectionChange).toHaveBeenCalledWith(["linkedin"]);
  });

  it("offers the emoji picker above the text, closed until the user opens it", () => {
    renderComposerEditor();

    const emojiButton = screen.getByRole("button", { name: "Insert emoji" });

    expect(emojiButton.getAttribute("aria-expanded")).toBe("false");
  });

  it("counts the characters against the smallest limit of the selected networks", () => {
    renderComposerEditor();
    fireEvent.change(screen.getByPlaceholderText(PLACEHOLDER), { target: { value: "Hello" } });

    fireEvent.click(screen.getByRole("button", { name: "LinkedIn" }));
    const linkedInOnly = characterCount();
    fireEvent.click(screen.getByRole("button", { name: "Bluesky" }));

    expect(linkedInOnly).toBe("5 / 3000");
    expect(characterCount()).toBe("5 / 300");
  });

  it("hands the typed text to the composer, which saves it as the draft", () => {
    const onContentChange = vi.fn();
    renderComposerEditor({ onContentChange });

    fireEvent.change(screen.getByPlaceholderText(PLACEHOLDER), { target: { value: "Hello" } });

    expect(onContentChange).toHaveBeenLastCalledWith({ text: "Hello" });
  });

  it("shows the preview of an image dropped on the editor and hands the file to the composer", () => {
    const onMediaAdd = vi.fn();
    const image = makeImageFile();
    renderComposerEditor({ onMediaAdd });

    fireEvent.drop(screen.getByPlaceholderText(PLACEHOLDER), { dataTransfer: { files: [image] } });

    expect(screen.getByRole("img", { name: "photo.png" }).getAttribute("src")).toBe(PREVIEW_URL);
    expect(onMediaAdd).toHaveBeenCalledWith([image]);
  });

  it("counts past the smallest limit and shows no per-network verdict when the text is too long", () => {
    renderComposerEditor();
    fireEvent.click(screen.getByRole("button", { name: "Bluesky" }));

    fireEvent.change(screen.getByPlaceholderText(PLACEHOLDER), {
      target: { value: "x".repeat(301) },
    });

    expect(characterCount()).toBe("301 / 300");
    expect(screen.queryByText(/Compatible|Needs Adaptation|Platform Compatibility/)).toBeNull();
  });
});
