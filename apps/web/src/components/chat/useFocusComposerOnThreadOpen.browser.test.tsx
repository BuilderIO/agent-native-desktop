import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useRef, useState } from "react";
import { expect, it, vi } from "vite-plus/test";

import { act, fakeTimers, render } from "../../../test/render";
import { useFocusComposerOnThreadOpen } from "./useFocusComposerOnThreadOpen";

function ThreadProbe(props: { threadId: string }) {
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  useFocusComposerOnThreadOpen(
    scopeThreadRef(EnvironmentId.make("rename"), ThreadId.make(props.threadId)),
    root,
    true,
    false,
    () => {
      const editor = composerRef.current;
      if (!editor) return;
      editor.focus();
      editor.setSelectionRange(editor.value.length, editor.value.length);
    },
  );
  return (
    <div ref={setRoot}>
      <div data-sidebar-row="thread:beta">
        <input aria-label="Thread title" />
      </div>
      <section data-testid="app-pane-picker" aria-keyshortcuts="Escape">
        <button type="button">Docs</button>
      </section>
      <textarea data-testid="composer-editor" aria-label="Message" ref={composerRef} />
    </div>
  );
}

// regression: #27195 double-clicking another thread's row lost its rename field to the composer
it("keeps the sidebar rename input when a double-click opens another thread", async () => {
  // Focus lands immediately on mount and must not steal a rename input on the next frame either.
  using _frames = fakeTimers();
  await using screen = await render(<ThreadProbe threadId="alpha" />, {
    // A bare hook probe; nothing here navigates.
    router: false,
  });
  expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Message" }).element());

  const renameInput = screen.getByRole("textbox", { name: "Thread title" });
  renameInput.element().focus();
  await screen.rerender(<ThreadProbe threadId="beta" />);
  await act(() => vi.advanceTimersToNextFrame());
  await expect.element(renameInput).toHaveFocus();
});

it("leaves focus on a New tab choice opened before the entry frame", async () => {
  using _frames = fakeTimers();
  await using screen = await render(<ThreadProbe threadId="alpha" />, { router: false });
  const tile = screen.getByRole("button", { name: "Docs" });
  tile.element().focus();
  await act(() => vi.advanceTimersToNextFrame());
  await expect.element(tile).toHaveFocus();

  tile.element().blur();
  await screen.rerender(<ThreadProbe threadId="beta" />);
  await act(() => vi.advanceTimersToNextFrame());
  await expect.element(screen.getByRole("textbox", { name: "Message" })).toHaveFocus();
});

it("preserves the insertion point when typing starts before the entry frame", async () => {
  using _frames = fakeTimers();
  await using screen = await render(<ThreadProbe threadId="alpha" />, { router: false });
  const editor = screen.getByRole("textbox", { name: "Message" }).element() as HTMLTextAreaElement;
  editor.value = "draft";
  editor.focus();
  editor.setRangeText("my", 0, 0, "end");
  await act(() => vi.advanceTimersToNextFrame());
  editor.setRangeText(" ", editor.selectionStart, editor.selectionEnd, "end");
  expect(editor.value).toBe("my draft");
});

it("leaves keyboard focus in the launcher editor selected alongside chat", async () => {
  using _frames = fakeTimers();
  await using screen = await render(
    <>
      <ThreadProbe threadId="alpha" />
      <iframe sandbox="" data-launcher-app-frame="" title="Excalidraw" />
    </>,
    { router: false },
  );
  const frame = screen.getByTitle("Excalidraw");
  frame.element().focus();
  await act(() => vi.advanceTimersToNextFrame());
  await expect.element(frame).toHaveFocus();
});
