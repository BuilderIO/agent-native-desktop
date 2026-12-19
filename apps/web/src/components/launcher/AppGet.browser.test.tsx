import "../../../test/storeAgent";
import "~/index.css";
import { editorSourceById } from "@agent-native/shell/editorSources";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import { TooltipProvider } from "../ui/tooltip";
import { setGetStage } from "./getProgress";
import { LauncherHome } from "./LauncherHome";
import {
  activeEditor,
  closeEditor,
  editors,
  isAppInstalled,
  removeEditor,
  requestStoreDetail,
  t3App,
  useLibrary,
} from "./library";

const { source, remove } = vi.hoisted(() => {
  localStorage.removeItem("agent-native:launcher-library:v1");
  const remove = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("launcherPackages", { remove });
  return { source: vi.fn(), remove };
});
vi.mock("./sourceClient", () => ({
  source,
  hasT3: true,
  hasSource: true,
  subscribeToT3Update: vi.fn(),
}));
vi.mock("./useSourceChat", () => ({ useSourceChat: () => vi.fn() }));
vi.mock("./modJobGateway", () => ({
  modJobGateway: { createThread: async () => null },
  resumeModJobs: vi.fn(),
}));
vi.mock("./modJobChat", () => ({ attachModJobChat: vi.fn(), askModJobAgent: vi.fn() }));

vi.unstubAllGlobals();

const suggestions = [
  ["878d7507a9f958ad1d98c7b4e3b11baba91004f1d6bf306e889c6f1b3c44d60e", "Simple Sidebar"],
  ["52c4b73d3565dcaef85e105329a6a46bc45c6e3c1e2cbfdfc958f9514a2eb168", "Browser Element Picker"],
  ["dc35d30fe5ef2fc18b3c6039b8ca224edc5ae21f58c09d5cc1add6c3829aba2b", "Inbox"],
] as const;
function Probe() {
  const { tabs } = useLibrary();
  return <output data-testid="open-tabs">{tabs.map((t) => t.app.id).join(",")}</output>;
}
function Store() {
  return (
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        <div className="h-screen bg-background text-foreground">
          <LauncherHome entries={[]} initialPage="store" onOpenApp={vi.fn()} onOpenMods={vi.fn()} />
          <Probe />
        </div>
      </TooltipProvider>
    </GTProvider>
  );
}
function fixture() {
  const opening = Promise.withResolvers<{ version: string }>();
  const added = new Set<string>();
  const actions: string[] = [];
  let finished = false;
  let failed: string | undefined;
  source.mockReset().mockImplementation(async ({ action, ids, retryStartup }) => {
    actions.push(action);
    if (action === "open")
      return retryStartup || actions.filter((a) => a === "open").length > 1
        ? { version: "1" }
        : opening.promise;
    if (action === "reviewedInstall") {
      added.add(ids[0]);
      if (failed === ids[0]) failed = undefined;
    }
    if (action.startsWith("reviewed")) {
      const active = [...added].filter((id) => id !== failed);
      const items = suggestions.map(([digest, name]) => {
        const id = "t3:" + digest;
        const installed = finished && added.has(id) && id !== failed;
        return {
          id,
          appId: "t3",
          name,
          description: "Optional change",
          phase: installed
            ? "installed"
            : added.has(id)
              ? active[0] === id
                ? "building"
                : "waiting"
              : "idle",
          ...(failed === id && {
            phase: "failed",
            operation: "install",
            error: "git fetch failed (503) in /fixture/private/source",
          }),
          installed,
          canUndo: false,
          setupGB: 6,
        };
      });
      return {
        reviewedStatus: {
          items,
          busy: !finished && active.length > 0,
          canRetry: !!failed,
        },
      };
    }
    return { apps: [] };
  });
  return {
    actions,
    opening,
    added,
    fail(id: string) {
      failed = id;
      window.dispatchEvent(new Event("launcher-mods-changed"));
    },
    finish() {
      finished = true;
      window.dispatchEvent(new Event("launcher-mods-changed"));
    },
    async [Symbol.asyncDispose]() {
      opening.resolve({ version: "1" });
      await opening.promise.catch(() => {});
      finished = true;
      window.dispatchEvent(new Event("launcher-mods-changed"));
      closeEditor("t3");
      await removeEditor(t3App);
    },
  };
}
const dialog = () => page.getByRole("dialog");
const noOverlayLock = (root: HTMLElement) => {
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(root.closest("[aria-hidden='true']")).toBeNull();
  expect(root.querySelector("[aria-hidden='true'] button")).toBeNull();
};

it("opens T3 Code on first use without an extensions sheet or a locked Store", async () => {
  await page.viewport(1180, 780);
  await using job = fixture();
  requestStoreDetail({ tab: "apps", app: "t3" });
  await using screen = await render(<Store />);
  const root = document.querySelector<HTMLElement>(".h-screen")!;
  expect(screen.getByRole("button", { name: "Open T3 Code" }).query()).toBeNull();
  await screen.getByRole("button", { name: "Get T3 Code", exact: true }).first().click();
  await expect.element(screen.getByText("Preparing T3 Code…").first()).toBeVisible();
  noOverlayLock(root);
  await act(async () => {
    job.opening.resolve({ version: "1" });
    await job.opening.promise;
  });
  await vi.waitFor(() => expect(activeEditor()).toBe("t3"));
  expect(screen.getByTestId("open-tabs").element().textContent).toBe("t3");
  await expect.element(dialog()).not.toBeInTheDocument();
  noOverlayLock(root);
  expect(job.actions.filter((a) => a === "open")).toHaveLength(1);
  expect(job.actions).not.toContain("reviewedInstall");
  expect(job.added.size).toBe(0);
});

it("recovers a failed download through the same tool without a second Get", async () => {
  await using job = fixture();
  requestStoreDetail("t3");
  await using screen = await render(<Store />);
  await screen.getByRole("button", { name: "Get T3 Code", exact: true }).first().click();
  await act(() => job.opening.reject(new Error("T3 download failed (503).")));
  const alert = screen.getByRole("alert");
  expect(screen.container.textContent).not.toMatch(/T3 download failed|503/);
  expect(screen.getByRole("button", { name: "Retry", exact: true }).query()).toBeNull();
  await vi.waitFor(() => expect(activeEditor()).toBe("t3"));
  await expect.element(alert).not.toBeInTheDocument();
  await expect.element(dialog()).not.toBeInTheDocument();
  expect(job.actions.filter((a) => a === "open")).toHaveLength(2);
  expect(job.added.size).toBe(0);
});

it("opens an installed app from the Store without any extension step", async () => {
  await using job = fixture();
  requestStoreDetail("t3");
  await using screen = await render(<Store />);
  await screen.getByRole("button", { name: "Get T3 Code", exact: true }).first().click();
  await act(async () => {
    job.opening.resolve({ version: "1" });
    await job.opening.promise;
  });
  await vi.waitFor(() => expect(activeEditor()).toBe("t3"));
  await act(() => closeEditor("t3"));
  await screen.getByRole("button", { name: "Open T3 Code", exact: true }).first().click();
  await vi.waitFor(() => expect(activeEditor()).toBe("t3"));
  await expect.element(dialog()).not.toBeInTheDocument();
  expect(job.actions.filter((a) => a === "open")).toHaveLength(2);
});

async function removeExcalidraw(app: (typeof editors)[number]) {
  closeEditor(app.id);
  remove.mockClear();
  expect(await removeEditor(app)).toBe(true);
  expect(remove).toHaveBeenCalledExactlyOnceWith(app.id);
  expect(isAppInstalled(app.id)).toBe(false);
}

it("lets a new web editor open immediately without an extension sheet or a source checkout", async () => {
  const app = editors.find((editor) => editor.id === "excalidraw")!;
  const item = {
    id: "excalidraw:" + editorSourceById("excalidraw")!.reviewedPatchSha256,
    appId: app.id,
    name: "Code window",
    description: "Format snippets",
    installed: false,
    phase: "idle",
    canUndo: false,
  };
  source.mockReset().mockImplementation(async ({ action }) =>
    action === "editorStock" || action === "editorStatus"
      ? {
          prepared: false,
          saved: false,
          version: "9.9.9",
          editionUrl: "t3code://excalidraw.artcraft.invalid/",
        }
      : action === "reviewedList"
        ? {
            reviewedStatus: {
              items: [
                {
                  ...item,
                  name: "Fixed Dark Mode",
                  id: "excalidraw:cf3d62a9ebd63572aa89f46911ba4369303957108a446e9b73776e65179ecd86",
                },
                item,
              ],
              busy: false,
              canRetry: false,
            },
          }
        : { apps: [] },
  );
  try {
    await using screen = await render(<Store />);
    const root = document.querySelector<HTMLElement>(".h-screen")!;
    await screen.getByRole("button", { name: "Get Excalidraw", exact: true }).first().click();
    await vi.waitFor(() => expect(activeEditor()).toBe(app.id));
    await expect.element(dialog()).not.toBeInTheDocument();
    noOverlayLock(root);
    expect(source.mock.calls.map(([request]) => request.action)).not.toContain("editorPrepare");
    expect(source.mock.calls.map(([request]) => request.action)).not.toContain("reviewedInstall");
    expect(screen.getByTestId("open-tabs").element().textContent).toBe(app.id);
    expect(localStorage.getItem("agent-native:launcher-library:v1")).toContain(app.id);
  } finally {
    await removeExcalidraw(app);
  }
});

it("cancels ordinary Excalidraw setup from the reopened Store and retries after draining", async () => {
  const app = editors.find((entry) => entry.id === "excalidraw")!;
  const pending = Promise.withResolvers<{ setupIssue: "cancelled" }>();
  const requests: string[] = [];
  source.mockReset().mockImplementation(async ({ action, requestId }) => {
    if (action === "editorInstall") {
      requests.push(requestId);
      return requests.length === 1
        ? pending.promise
        : { editionUrl: "t3code://excalidraw.artcraft.invalid/" };
    }
    if (action === "cancelOpen") return { cancelled: true };
    return { apps: [] };
  });
  try {
    {
      await using screen = await render(<Store />);
      await screen.getByRole("button", { name: "Get Excalidraw", exact: true }).first().click();
      await vi.waitFor(() => expect(requests).toHaveLength(1));
      expect(
        screen.getByRole("button", { name: "Cancel Excalidraw" }).first().query(),
      ).toBeTruthy();
    }
    requestStoreDetail(app.id);
    await using screen = await render(<Store />);
    await act(() => setGetStage(app.id, "installing"));
    await expect.element(screen.getByText(/Installing dependencies for Excalidraw…/)).toBeVisible();
    await screen.getByRole("button", { name: "Cancel", exact: true }).click();
    expect(requests[0]).toEqual(expect.any(String));
    expect(source).toHaveBeenCalledWith({ action: "cancelOpen", requestId: requests[0] });
    const get = screen.getByRole("button", { name: "Get Excalidraw", exact: true }).first();
    expect(get.query()).toBeNull();
    await act(() => pending.resolve({ setupIssue: "cancelled" }));
    await expect.element(get).toBeVisible();
    expect(activeEditor()).toBeNull();
    expect(
      JSON.parse(localStorage.getItem("agent-native:launcher-library:v1") ?? "{}").installed
        ?.excalidraw,
    ).toBeUndefined();
    await get.click();
    await vi.waitFor(() => expect(activeEditor()).toBe(app.id));
    expect(new Set(requests).size).toBe(2);
  } finally {
    pending.resolve({ setupIssue: "cancelled" });
    await removeExcalidraw(app);
  }
});
