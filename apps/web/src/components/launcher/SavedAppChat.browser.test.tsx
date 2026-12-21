import { NodeId, ProviderSessionId, RuntimeRequestId } from "@t3tools/contracts";
import { renderLocalApp } from "./localAppLauncher.testkit";
import type * as Context from "effect/Context";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { expect, it, vi } from "vite-plus/test";
import {
  ENVIRONMENT_ID,
  launchFakeThread,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { act } from "../../../test/render";
import { useComposerDraftStore } from "~/composerDraftStore";
import { removeLocalStorageItem } from "~/hooks/useLocalStorage";
import { page } from "vite-plus/test/browser";
import { rememberThreadLayout } from "~/appChatStore";
import { waitForThreadShell } from "~/state/entities";

vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);
vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));
vi.mock(import("~/env"), async (original) => ({ ...(await original()), isElectron: true }));
vi.mock("./sourceClient", async (original) => ({
  ...(await original<typeof import("./sourceClient")>()),
  hasSource: true,
  hasT3: false,
  source: async ({ action }: { action: string }) => {
    if (action === "localOpen") return { url: "data:text/html,<h1>Saved reading list</h1>" };
    if (action === "localList")
      return { apps: [{ id: "reading", name: "Reading list", canRollback: false }] };
    if (action === "localWorkspace") return { workspace: "/projects/new-app" };
    return {};
  },
}));
const startChat = vi.hoisted(() =>
  vi.fn(async () => {
    throw new Error("Expected the saved conversation to reopen");
  }),
);
vi.mock(import("./useSourceChat"), async (original) => ({
  ...(await original()),
  useSourceChat: () => startChat,
}));

it("restores a saved app's chat and unsent attachment from Recent with the sidebar open or closed", async () => {
  // Recent needs the main sidebar open, independently of the app chat sidebar.
  removeLocalStorageItem("chat_thread_sidebar_open");
  const savedThread = threadWithHistory("saved-reading-list", 3);
  const ref = { environmentId: ENVIRONMENT_ID, threadId: savedThread.id };
  const repair = threadWithHistory("reading-repair", 2);
  const repairRef = { environmentId: ENVIRONMENT_ID, threadId: repair.id };
  const locator =
    "agent-native:action:" +
    JSON.stringify([ENVIRONMENT_ID, "local:reading", "restore", "local-edit"]);
  localStorage.setItem(locator, JSON.stringify({ threadId: repair.id, status: "failed" }));
  using _cleanup = {
    [Symbol.dispose]() {
      removeLocalStorageItem(locator);
    },
  };
  rememberThreadLayout(scopedThreadKey(repairRef), {
    tabs: ["editor:local:reading"],
    active: "editor:local:reading",
    chat: false,
  });
  // A cold return has only the persisted layout, without a mounted editor or build draft.
  rememberThreadLayout(scopedThreadKey(ref), {
    tabs: ["editor:local:reading"],
    active: "editor:local:reading",
    chat: true,
  });
  await using launcher = await renderLocalApp(savedThread);
  const { app, router, button, editor, options, item, checkStrip } = launcher;
  const store = useComposerDraftStore.getState();
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#a5d8ff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob>((resolve) => canvas.toBlob((value) => resolve(value!)));
  const file = new File([blob], "tile.png", { type: blob.type });
  await act(() => {
    launchFakeThread(savedThread);
    launchFakeThread(repair);
    store.setPrompt(ref, "Keep my book open");
    store.addImage(ref, {
      type: "image",
      id: "tile",
      name: file.name,
      mimeType: file.type,
      sizeBytes: file.size,
      previewUrl: canvas.toDataURL(),
      file,
    });
  });
  expect(await waitForThreadShell(ref)).toBe(true);
  const path = `/${ref.environmentId}/${ref.threadId}`;
  const recent = page.getByRole("button", { name: /^Thread saved-reading-list\b/ });
  await recent.click();
  const expectChat = async () => {
    expect(startChat).not.toHaveBeenCalled();
    await expect.element(editor).toBeVisible();
    expect(router.state.location.pathname).toBe(path);
    await expect.element(editor).toHaveTextContent("Keep my book open");
    await expect.element(page.getByRole("img", { name: file.name })).toBeVisible();
  };
  await expectChat();
  await checkStrip();
  const saved = app.container.querySelector("[data-style-tab] iframe");
  expect(saved).not.toBeNull();
  await button("Close chat sidebar").click();
  await expect.element(editor).not.toBeVisible();
  await button("Chat").click();
  await expectChat();
  expect(app.container.querySelector("[data-style-tab] iframe")).toBe(saved);
  await options.click();
  await item("Hide chat").click();
  await expect.element(editor).not.toBeVisible();
  expect(router.state.location.pathname).toBe(path);
  await button("My Apps").first().click();
  await vi.waitFor(() => expect(router.state.location.pathname).toBe("/"));
  await recent.click();
  await checkStrip();
  await expect.element(editor).not.toBeVisible();
  await options.click();
  await item("Edit with agent").click();
  await expectChat();
  expect(app.container.querySelector("[data-style-tab] iframe")).toBe(saved);
  await options.click();
  await item("Open repair chat").click();
  await expect.element(page.getByText("reading-repair: question 1")).toBeVisible();
  expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${repair.id}`);
  await checkStrip();
  expect(app.container.querySelector("[data-style-tab] iframe")).toBe(saved);

  // The same collapsed layout must expose a pending approval on an explicit sidebar click.
  const install = threadWithHistory("install-reading", 1);
  const installRef = { environmentId: ENVIRONMENT_ID, threadId: install.id };
  rememberThreadLayout(scopedThreadKey(installRef), {
    tabs: ["editor:local:reading"],
    active: "editor:local:reading",
    chat: false,
  });
  await button("Store").first().click();
  await page.getByRole("tab", { name: "Mods", exact: true }).click();
  await act(() => {
    launchFakeThread({
      ...install,
      runtimeRequests: [
        {
          id: RuntimeRequestId.make("install-mod"),
          nodeId: NodeId.make("install"),
          providerTurnId: null,
          nativeRequestRef: null,
          kind: "permission",
          status: "pending",
          responseCapability: {
            type: "live",
            providerSessionId: ProviderSessionId.make("session"),
          },
          createdAt: install.runs[0]!.requestedAt,
          resolvedAt: null,
        },
      ],
    });
  });
  const approval = page.getByRole("group", { name: "App permission approval" });
  await page.getByTestId("sidebar-needs-you-row").click();
  await expect
    .element(approval.getByRole("button", { name: "Approve", exact: true }))
    .toBeVisible();
  expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${install.id}`);
  await button("Close chat sidebar").click();
  await expect.element(button("Chat")).toBeVisible();
  await page.getByRole("button", { name: /^Thread install-reading\b/ }).click();
  await expect.element(approval.getByRole("button", { name: "Decline" })).toBeVisible();
  expect(app.container.querySelector("[data-style-tab] iframe")).toBe(saved);
  await recent.click();
  await expectChat();
});
