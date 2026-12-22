import "../../../test/storeAgent";
import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { act, fakeTimers, render, stubGlobal } from "../../../test/render";
import { TooltipProvider } from "../ui/tooltip";
import { LauncherHome } from "./LauncherHome";
import { acquireById, activeEditor, closeEditor } from "./library";

const { source } = vi.hoisted(() => ({ source: vi.fn() }));
vi.mock("./sourceClient", () => ({
  subscribeToT3Update: vi.fn(),
  hasT3: true,
  hasSource: true,
  source,
}));
vi.mock("~/confirmDialog", () => ({ requestConfirmDialog: vi.fn() }));
vi.mock(import("./useSourceChat"), async (original) => ({
  ...(await original()),
  useSourceChat: () => vi.fn(),
}));

const actions = () => source.mock.calls.map(([call]) => call.action);

function serve() {
  source.mockReset();
  source.mockImplementation(async ({ action }: { action: string }) =>
    action === "appflowyStatus"
      ? { appflowy: { supported: true, installed: false, source: null, version: null } }
      : { apps: [] },
  );
}

async function openStore() {
  return render(
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        <LauncherHome entries={[]} initialPage="store" onOpenApp={vi.fn()} onOpenMods={vi.fn()} />
      </TooltipProvider>
    </GTProvider>,
  );
}

it("offers Get on the card and the detail page, and says it is built here", async () => {
  serve();
  await using screen = await openStore();
  await screen.getByRole("searchbox", { name: "Search" }).fill("AppFlowy");
  await expect.element(screen.getByRole("button", { name: "Get AppFlowy" }).first()).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Set up AppFlowy" }))
    .not.toBeInTheDocument();
  await screen
    .getByRole("button", { name: /^AppFlowy / })
    .first()
    .click();
  await expect.element(screen.getByRole("button", { name: "Get AppFlowy" })).toBeVisible();
  await expect.element(screen.getByText("Built on this device · 0.15.3")).toBeVisible();
  await expect
    .element(screen.getByText(/AppFlowy is built on this Mac, then opens separately/))
    .toBeVisible();
  await expect.element(screen.getByText(/highlighted text in AppFlowy chat/)).toBeVisible();
  await screen.getByRole("button", { name: "Recommended mods" }).click();
  await expect
    .element(screen.getByRole("tab", { name: "Mods" }))
    .toHaveAttribute("aria-selected", "true");
  await expect
    .element(screen.getByRole("button", { name: "Get Ask an assistant about selected text" }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("switch", { name: /Ask an assistant/ }))
    .not.toBeInTheDocument();
  await screen
    .getByRole("button", { name: "Ask an assistant about selected text", exact: true })
    .click();
  await expect.element(screen.getByRole("button", { name: "Back to mods" })).toBeVisible();
  await screen.getByRole("button", { name: "Back to mods" }).click();
  await screen.getByRole("button", { name: "Agent mentions", exact: true }).click();
  await expect.element(screen.getByRole("button", { name: "Get Agent mentions" })).toBeVisible();
  await expect.element(screen.getByText(/Tag @Claude or @ChatGPT in a note/).first()).toBeVisible();
  expect(actions()).not.toContain("appflowySetMentions");
  await screen.getByRole("button", { name: "Back to mods" }).click();
  await screen.getByRole("button", { name: "Export Markdown", exact: true }).click();
  await expect.element(screen.getByRole("button", { name: "Get Export Markdown" })).toBeVisible();
  expect(actions()).not.toContain("appflowySetMarkdown");
  expect(actions()).not.toContain("appflowySourcePrepare");
  expect(actions()).not.toContain("open");
  expect(actions()).not.toContain("appflowyLaunch");
  expect(actions()).not.toContain("appflowySetAssistant");
});

it("names each setup stage on the AppFlowy banner and keeps Cancel working", async () => {
  serve();
  const startedAt = Date.UTC(2026, 2, 18, 9);
  using _clock = fakeTimers({ now: startedAt });
  let push: ((app: string, stage: string | null, startedAt: number) => void) | undefined;
  using _bridge = stubGlobal("launcherPackages", {
    onGetStage: (listener: typeof push) => {
      push = listener;
      return () => {
        push = undefined;
      };
    },
  });
  const pending = Promise.withResolvers<{ setupIssue: string }>();
  let id: string | undefined;
  source.mockImplementation(
    async ({ action, requestId }: { action: string; requestId?: string }) => {
      if (action === "open") {
        id = requestId;
        return pending.promise;
      }
      if (action === "cancelOpen" && requestId === id) pending.resolve({ setupIssue: "cancelled" });
      return { apps: [] };
    },
  );
  await using screen = await openStore();
  await screen.getByRole("searchbox", { name: "Search" }).fill("AppFlowy");
  const get = screen.getByRole("button", { name: "Get AppFlowy" }).first();
  await get.click();
  const banner = screen.getByRole("status").filter({ hasText: "AppFlowy" });
  await expect.poll(() => banner.element().textContent).toContain("Preparing AppFlowy…");
  for (const [stage, text] of [
    ["downloading", "Downloading AppFlowy…"],
    ["installing", "Installing dependencies for AppFlowy…"],
    ["building", "Building AppFlowy…"],
  ] as const) {
    await act(async () => push?.("appflowy", stage, startedAt));
    await expect.poll(() => banner.element().textContent).toContain(text);
  }
  // Nothing about the stage hides the one control that stops the work.
  await screen.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect.element(get).toBeEnabled();
  expect(actions()).toContain("cancelOpen");
  await expect.element(screen.getByText(/AppFlowy…/)).not.toBeInTheDocument();
});

it("keeps the Xcode instruction in chat without a duplicate Store error or build output", async () => {
  serve();
  const messages = [
    "Open Xcode and finish its setup before getting AppFlowy.",
    "AppFlowy needs full Xcode with the macOS SDK. Open Xcode and finish its setup, then retry.",
  ];
  let attempts = 0;
  source.mockImplementation(async ({ action }) => {
    if (action !== "open") return { apps: [] };
    const message = messages[attempts++];
    if (!message) return { setupIssue: "cancelled" };
    throw new Error(
      `Error invoking remote method 'desktop:launcher-source': Error: ${message} /private/build.log`,
    );
  });
  const chat = await acquireById("appflowy", "get");
  expect(chat).toMatchObject({ status: "failed", detail: expect.stringContaining("Open Xcode") });
  expect(JSON.stringify(chat)).not.toContain("/private");
  await using screen = await openStore();
  await screen.getByRole("searchbox", { name: "Search" }).fill("AppFlowy");
  const get = screen.getByRole("button", { name: "Get AppFlowy" }).first();
  await get.click();
  await expect.element(get).toBeEnabled();
  expect(screen.container.textContent).not.toContain("/private");
  expect(screen.getByRole("button", { name: "Retry", exact: true }).query()).toBeNull();
  expect(attempts).toBe(2);
  expect(actions()).not.toContain("appflowyLaunch");
});

it("cancels a pending Get and starts the edition on one retry without enabling a mod", async () => {
  serve();
  const stage = Promise.withResolvers<{ setupIssue: string }>();
  const edition = { supported: true, installed: true, source: "edition", version: "0.15.3" };
  let id: string | undefined;
  let installed = false;
  source.mockImplementation(
    async ({ action, requestId }: { action: string; requestId?: string }) => {
      if (action === "open") {
        if (!id) {
          id = requestId;
          return stage.promise;
        }
        installed = true;
        return { version: edition.version };
      }
      if (action === "cancelOpen" && requestId === id) stage.resolve({ setupIssue: "cancelled" });
      return installed ? { appflowy: edition } : { apps: [] };
    },
  );
  await using screen = await openStore();
  await screen.getByRole("searchbox", { name: "Search" }).fill("AppFlowy");
  const get = screen.getByRole("button", { name: "Get AppFlowy" }).first();
  try {
    await get.click();
    await screen.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect.element(get).toBeEnabled();
    expect(id).toBeTruthy();
    expect(actions()).not.toContain("appflowyLaunch");
    expect(activeEditor()).not.toBe("appflowy");
    await get.click();
    await vi.waitFor(() => expect(activeEditor()).toBe("appflowy"));
    expect(actions().filter((action) => action === "appflowyLaunch")).toHaveLength(1);
    expect(actions()).not.toContain("appflowySetAssistant");
    expect(actions()).not.toContain("appflowySourcePrepare");
  } finally {
    closeEditor("appflowy");
  }
});
