import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { publishAppSelection, publishHighlightedText, readAppSelection } from "@agent-native/shell";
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
import { ComposerBanner } from "./ComposerBanner";
import { ComposerBannerStack } from "./ComposerBannerStack";
import { composerMainSurfaceClassName, ComposerSurface } from "./ComposerSurface";
import { AppSelectionChip } from "./AppSelectionChip";

vi.mock("../launcher/sourceClient", () => ({
  hasT3: true,
  hasT3Shortcut: false,
  supportsProductionBuild: () => false,
  productionBuild: vi.fn(),
  subscribeToT3Window: () => () => {},
  hasSource: true,
  source: async () => ({ dbeaver: { version: "26.3.0" } }),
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

it("limits the selected DBeaver object to its open chat pane", async () => {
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
  const app = editors.find((editor) => editor.id === "dbeaver")!;
  const openChat = vi.fn();
  const unregister = registerMenuAction("chat.new", openChat);
  try {
    await act(() => acquire(app, "open"));
    await screen.getByRole("button", { name: "Chat", exact: true }).click();
    expect(openChat).toHaveBeenCalledOnce();
    await act(() => {
      publishAppSelection("editor:dbeaver", "dbeaver", "DBeaver", {
        documentId: "scene-1",
        id: "cube-1",
        title: "Hero cube",
        kind: "object",
        metadata: { count: 1 },
      });
    });
    await expect.element(screen.getByText("Hero cube")).toBeVisible();
    expect(selectedItemForSend("object-draft")?.appId).toBe("dbeaver");
    await act(() =>
      publishAppSelection("editor:dbeaver", "dbeaver", "DBeaver", {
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
      publishAppSelection("editor:dbeaver", "dbeaver", "DBeaver", null);
    });
  }
});

it("attaches a bounded Docs highlight only while its chip is visible", async () => {
  const highlight = (text: string) =>
    act(() => publishHighlightedText("doc-view", "content-2", "Docs", text));
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <TooltipProvider>
        <AppSelectionChip scope="docs-chat" workspaceKey="doc-view" launcher={false} />
      </TooltipProvider>
    </GTProvider>,
  );
  expect(screen.container.querySelector("[data-app-selection]")).toBeNull();
  const text = "Follow up on the design\nreview";
  try {
    await highlight(text);
    await expect.element(screen.getByText("Selected text")).toBeVisible();
    expect(screen.getByText("Follow up on the design review").query()).toBeNull();
    expect(selectedItemForSend("docs-chat")).toMatchObject({
      kind: "text",
      appName: "Docs",
      metadata: { text },
    });
    expect(selectedItemForSend("another-chat")).toBeNull();
    await screen.getByText("Selected text").hover();
    await expect.element(page.getByText("Docs · Selected text")).toBeVisible();
    await screen.getByRole("button", { name: "Remove Selected text from context" }).click();
    await highlight(text);
    expect(selectedItemForSend("docs-chat")).toBeNull();
    await highlight("");
    await highlight(text);
    expect(selectedItemForSend("docs-chat")?.metadata.text).toBe(text);
    await highlight("a".repeat(3000));
    await expect.element(screen.getByText("Selected text")).toBeVisible();
    expect(selectedItemForSend("docs-chat")?.metadata.text).toHaveLength(2000);
    expect(selectedItemForSend("docs-chat")?.title).toHaveLength(60);
    await act(() => publishAppSelection("doc-view", "content-2", "Docs", layer));
    expect(selectedItemForSend("docs-chat")?.kind).toBe("text");
    await highlight("");
    expect(selectedItemForSend("docs-chat")?.kind).toBe("layer");
    await expect.element(screen.getByText("Cover")).toBeVisible();
  } finally {
    await highlight("");
    await act(() => publishAppSelection("doc-view", "content-2", "Docs", null));
  }
});

it("stays inside the composer surface below attached permission banners without overlapping", async () => {
  const publish = (value: unknown) =>
    act(() => publishAppSelection("banner-test", "design", "Design", value));
  try {
    await using screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <TooltipProvider>
          <div className="w-[420px] p-4">
            <ComposerSurface.Shell>
              <ComposerSurface.Host>
                <div className="relative z-10">
                  <ComposerBanner.Dock>
                    <ComposerBanner.Column>
                      <ComposerBannerStack
                        items={[
                          {
                            id: "computer-use-approval",
                            variant: "warning",
                            icon: null,
                            title: "Allow computer use in this thread",
                          },
                        ]}
                      />
                    </ComposerBanner.Column>
                  </ComposerBanner.Dock>
                  <div
                    data-chat-composer-main-surface="true"
                    className={composerMainSurfaceClassName()}
                  >
                    <div data-chat-composer-surface="true" className="rounded-2xl">
                      <div data-chat-composer-body="true" className="relative px-4 pt-4 pb-2">
                        <AppSelectionChip
                          scope="banner-scope"
                          workspaceKey="banner-test"
                          launcher={false}
                        />
                        <div data-testid="composer-prompt">Prompt</div>
                      </div>
                    </div>
                  </div>
                </div>
              </ComposerSurface.Host>
            </ComposerSurface.Shell>
          </div>
        </TooltipProvider>
      </GTProvider>,
    );
    await publish(layer);
    await expect.element(screen.getByText("Cover")).toBeVisible();
    const banner = screen.container.querySelector<HTMLElement>(
      '[data-composer-banner-surface="attached"]',
    );
    const main = screen.container.querySelector<HTMLElement>(
      '[data-chat-composer-main-surface="true"]',
    );
    const chip = screen.container.querySelector<HTMLElement>("[data-app-selection]");
    const prompt = screen.container.querySelector<HTMLElement>('[data-testid="composer-prompt"]');
    expect(banner).not.toBeNull();
    expect(main).not.toBeNull();
    expect(chip).not.toBeNull();
    expect(prompt).not.toBeNull();
    expect(main!.contains(chip!)).toBe(true);
    const mainRect = main!.getBoundingClientRect();
    const chipRect = chip!.getBoundingClientRect();
    const promptRect = prompt!.getBoundingClientRect();
    expect(chipRect.top).toBeGreaterThanOrEqual(mainRect.top);
    expect(chipRect.bottom).toBeLessThanOrEqual(promptRect.top + 1);
    expect(Math.abs(chipRect.left - promptRect.left)).toBeLessThanOrEqual(1);
  } finally {
    await publish(null);
  }
});
