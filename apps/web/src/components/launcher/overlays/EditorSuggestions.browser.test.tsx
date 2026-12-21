import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { modContext } from "~/lib/appViewContext";
import { act, render } from "../../../../test/render";
import { editorForSend } from "../editorBridge";
import { acquire, activeSourceChat, closeEditor, removeEditor, setEditor, t3App } from "../library";
import { EditorSuggestions } from "./EditorSuggestions";
import "~/index.css";

vi.mock("../sourceClient", () => ({
  hasT3: true,
  hasSource: false,
  source: async () => ({ version: "test" }),
}));

it("offers T3 prompts in its source checkout and keeps the draft through a canvas switch", async () => {
  const target = DraftId.make("t3-suggestion-draft");
  const root = "/test/checkout";
  const canvas = {
    id: "style-suggestions",
    name: "Draw",
    category: "Drawing",
    summary: "",
    source: "",
    url: "about:blank",
  };
  const store = useComposerDraftStore.getState();
  const pick = vi.fn((text: string) => store.setPrompt(target, text));
  const surface = (workspaceRoot: string | null) => (
    <GTProvider translations={{ en: {} }} locale="en">
      <EditorSuggestions
        workspaceRoot={workspaceRoot}
        target={target}
        last={undefined}
        onPick={pick}
      />
    </GTProvider>
  );
  await acquire(canvas, "open");
  await acquire(t3App, "open");
  try {
    setEditor("t3", true, { source: root });
    await using screen = await render(surface(root));
    const t3Heading = screen.getByText("What would you change in T3 Code?");
    expect(t3Heading.element()).toBeVisible();
    expect(screen.getByText("Make a mod for Draw").query()).toBeNull();
    expect(activeSourceChat(root)).toBe("t3");
    expect(editorForSend(undefined, "local")).toMatchObject({ id: "t3", modWorkspace: true });
    await screen.getByRole("button", { name: "Make thread rows slimmer" }).click();
    expect(pick).toHaveBeenCalledExactlyOnceWith("Make thread rows slimmer");
    expect(screen.getByRole("group").query()).toBeNull();
    await act(() => setEditor(canvas.id, true, root));
    expect(store.getComposerDraft(target)?.prompt).toBe("Make thread rows slimmer");
    expect(screen.getByRole("group").query()).toBeNull();
    await act(() => store.setPrompt(target, ""));
    await expect.element(screen.getByText("Make a mod for Draw")).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Show Draw in grayscale" }))
      .toBeVisible();
    await screen.getByRole("button", { name: "Increase canvas contrast" }).click();
    expect(pick).toHaveBeenLastCalledWith("Increase canvas contrast");
    await act(() => {
      setEditor("t3", true, root);
      store.setPrompt(target, "");
    });
    await expect.element(t3Heading).toBeVisible();
    await screen.rerender(surface("/test/other"));
    await expect.element(t3Heading).toBeVisible();
    expect(activeSourceChat(root)).toBeNull();
    await act(() => setEditor(canvas.id, true, { source: root }));
    expect(screen.getByRole("group").query()).toBeNull();
    await screen.rerender(surface(root));
    await expect.element(screen.getByText("What would you change in Draw?")).toBeVisible();
    await act(() => store.setAppViewContexts(target, [modContext("Mods", "Customize this app")]));
    await expect.element(screen.getByText("What would you change in Draw?")).toBeVisible();
    expect(screen.getByRole("group").query()).toBeNull();
    await act(() => store.setPrompt(target, "Keep my text"));
    expect(screen.getByText("What would you change in Draw?").query()).toBeNull();
    await act(() => {
      store.setAppViewContexts(target, []);
      store.setPrompt(target, "");
    });
    await screen.getByRole("button", { name: "Make the layout more compact" }).click();
    expect(store.getComposerDraft(target)?.prompt).toBe("Make the layout more compact");
    await act(() => {
      setEditor("t3", true);
      store.setPrompt(target, "");
    });
    await screen.rerender(surface(null));
    await expect
      .element(screen.getByRole("button", { name: "Pin favorite projects" }))
      .toBeVisible();
    const unread = screen.getByRole("button", { name: "Highlight unread chats" });
    await expect.element(unread).toBeVisible();
    // The user can start typing between render and the click.
    const button = unread.element() as HTMLButtonElement;
    await act(() => {
      store.setPrompt(target, "Keep this draft");
      button.click();
    });
    expect(store.getComposerDraft(target)?.prompt).toBe("Keep this draft");
    expect(pick).toHaveBeenCalledTimes(3);
  } finally {
    store.setPrompt(target, "");
    closeEditor(t3App.id);
    closeEditor(canvas.id);
    await removeEditor(t3App);
    await removeEditor(canvas);
  }
});
