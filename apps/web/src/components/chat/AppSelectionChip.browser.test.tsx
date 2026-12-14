import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { publishAppSelection, readAppSelection } from "@agent-native/shell";
import { selectedItemForSend } from "~/lib/selectedItem";
import { appViewContextForSend } from "~/lib/appViewContext";
import { render, act } from "../../../test/render";
import { TooltipProvider } from "../ui/tooltip";
import {
  acquire,
  closeEditor,
  editors,
  removeEditor,
  setEditor,
  toggleEditorChat,
} from "../launcher/library";
import { LauncherTabs } from "../launcher/LauncherTabs";
import { SidebarProvider } from "../ui/sidebar";
import { registerMenuAction } from "~/shortcuts/dispatcher";
import { AppSelectionChip } from "./AppSelectionChip";

vi.mock("../launcher/sourceClient", () => ({
  hasT3: true,
  hasT3Shortcut: false,
  subscribeToT3Window: () => () => {},
  hasSource: true,
  source: async () => ({ blender: { version: "5.3.1" } }),
}));

const layer = {
  documentId: "doc",
  id: "2",
  kind: "layer",
  title: "Cover",
  metadata: { opacity: 0.5 },
};
it("attaches only the visible selection and honors dismissal, reselection and clearing", async () => {
  const publish = (value: unknown) =>
    act(() => publishAppSelection("test", "design", "Design", value));
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <TooltipProvider>
        <AppSelectionChip scope="draft" workspaceKey="test" launcher={false} />
      </TooltipProvider>
    </GTProvider>,
  );
  await publish({ ...layer, appId: "other" });
  await expect.element(screen.getByText("Cover")).toBeVisible();
  const selectedItem = selectedItemForSend("draft");
  expect(selectedItem?.appId).toBe("design");
  expect(selectedItemForSend("other")).toBeNull();
  const record = appViewContextForSend("Describe", null, "draft", new Set(), {
    selectedItem,
  })?.record;
  expect(record?.payload).toMatchObject({
    appId: "design",
    selection: JSON.stringify({
      id: "2",
      documentId: "doc",
      kind: "layer",
      title: "Cover",
      metadata: { opacity: 0.5 },
    }),
  });
  await screen.getByRole("button", { name: "Remove Cover from context" }).click();
  await publish(layer);
  expect(selectedItemForSend("draft")).toBeNull();
  await publish(null);
  await publish(layer);
  expect(selectedItemForSend("draft")?.id).toBe("2");
  await publish({ ...layer, id: "3", title: "Sky" });
  expect(selectedItemForSend("draft")?.title).toBe("Sky");
  await publish(null);
  expect(selectedItemForSend("draft")).toBeNull();
});
it("rejects nested, nonfinite and oversize selection data", () => {
  for (const metadata of [{ x: {} }, { x: NaN }, { text: "a".repeat(257) }])
    expect(readAppSelection({ ...layer, metadata })).toBeNull();
  expect(readAppSelection({ ...layer, title: "a".repeat(200) })).toEqual({
    ...layer,
    title: "a".repeat(200),
  });
});

it("limits the selected Blender object to its open chat pane", async () => {
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <TooltipProvider>
        <SidebarProvider>
          <LauncherTabs />
          <AppSelectionChip scope="object-draft" workspaceKey={null} launcher />
        </SidebarProvider>
      </TooltipProvider>
    </GTProvider>,
  );
  const app = editors.find((editor) => editor.id === "blender")!;
  const openChat = vi.fn();
  const unregister = registerMenuAction("chat.new", openChat);
  try {
    await act(() => acquire(app, "open"));
    await screen.getByRole("button", { name: "Chat", exact: true }).click();
    expect(openChat).toHaveBeenCalledOnce();
    await act(() => {
      publishAppSelection("editor:blender", "blender", "Blender", {
        documentId: "scene-1",
        id: "cube-1",
        title: "Hero cube",
        kind: "object",
        metadata: { count: 1 },
      });
    });
    await expect.element(screen.getByText("Hero cube")).toBeVisible();
    expect(selectedItemForSend("object-draft")?.appId).toBe("blender");
    await act(() =>
      publishAppSelection("editor:blender", "blender", "Blender", {
        documentId: "scene-1",
        id: "light-2",
        title: "Key light",
        kind: "object",
        metadata: { count: 1 },
      }),
    );
    await expect.element(screen.getByText("Key light")).toBeVisible();
    expect(screen.getByText("Hero cube").query()).toBeNull();
    expect(selectedItemForSend("object-draft")?.id).toBe("light-2");
    // Hide chat lives in the chat header, outside this tab strip.
    await act(() => toggleEditorChat());
    await expect.element(screen.getByRole("button", { name: "Chat", exact: true })).toBeVisible();
    expect(selectedItemForSend("object-draft")).toBeNull();
    await act(() => setEditor("figcraft", true));
    expect(selectedItemForSend("object-draft")).toBeNull();
  } finally {
    unregister();
    await act(async () => {
      setEditor(null);
      closeEditor(app.id);
      await removeEditor(app);
      publishAppSelection("editor:blender", "blender", "Blender", null);
    });
  }
});
