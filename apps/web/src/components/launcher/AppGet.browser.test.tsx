import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import { TooltipProvider } from "../ui/tooltip";
import { LauncherHome } from "./LauncherHome";
import { activeEditor, closeEditor, editors, removeEditor, t3App, useLibrary } from "./library";

const source = vi.hoisted(() => {
  localStorage.removeItem("agent-native:launcher-library:v1");
  return vi.fn();
});
vi.mock("./sourceClient", () => ({
  source,
  hasT3: true,
  hasSource: true,
  subscribeToT3Update: vi.fn(),
}));
vi.mock("./useSourceChat", () => ({ useSourceChat: () => vi.fn() }));
vi.mock("./modJobGateway", () => ({ modJobGateway: {}, resumeModJobs: vi.fn() }));
vi.mock("./modJobChat", () => ({ attachModJobChat: vi.fn(), askModJobAgent: vi.fn() }));

const suggestions = [
  ["878d7507a9f958ad1d98c7b4e3b11baba91004f1d6bf306e889c6f1b3c44d60e", "Simple Sidebar"],
  ["3adcd452d74a45e6d3a9bb069ca6b8f90212ecf4aa179420bcd1d485d41e38f6", "Browser Element Picker"],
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
    if (action === "open") return retryStartup ? { version: "1" } : opening.promise;
    if (action === "reviewedInstall") added.add(ids[0]);
    if (action === "reviewedInstall" && failed && ids[0] === failed) {
      added.delete(failed);
      added.add(failed);
      failed = undefined;
    }
    if (action.startsWith("reviewed")) {
      const active = [...added].filter((id) => id !== failed);
      const items = suggestions.map(([digest, name]) => {
        const id = "t3:" + digest;
        const installed = finished && added.has(id) && failed !== id;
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
      finished = true;
      window.dispatchEvent(new Event("launcher-mods-changed"));
      closeEditor("t3");
      await removeEditor(t3App);
    },
  };
}
const dialog = () => page.getByRole("dialog");
const action = (name: string) => dialog().getByRole("button", { name, exact: true });

it("offers real mod cards on first Get, starts two background adds and opens once without waiting", async () => {
  await page.viewport(1180, 780);
  await using job = fixture();
  await using screen = await render(<Store />);
  const get = screen.getByRole("button", { name: "Get T3", exact: true }).first();
  await get.click();
  await expect.element(dialog(), { timeout: 3000 }).toBeVisible();
  await expect.element(action("Skip for now")).toBeEnabled();
  expect(job.added.size).toBe(0);
  await action("Get Simple Sidebar").click();
  await action("Get Inbox").click();
  expect(job.added.size).toBe(0);
  await expect.element(action("Get Browser Element Picker")).toBeEnabled();
  await expect
    .element(dialog().getByRole("article", { name: "Inbox" }).getByText("Queued"))
    .toBeVisible();
  await action("Continue").click();
  await expect.element(dialog()).not.toBeInTheDocument();
  expect(activeEditor()).toBeNull();
  await act(async () => {
    job.opening.resolve({ version: "1" });
    await job.opening.promise;
  });
  await vi.waitFor(() => expect(activeEditor()).toBe("t3"));
  expect(screen.getByTestId("open-tabs").element().textContent).toBe("t3");
  expect(job.actions.filter((action) => action === "open")).toHaveLength(1);
  expect(job.actions).not.toContain("prepare");
  expect(job.actions).not.toContain("editorPrepare");
  await vi.waitFor(() => expect([...job.added]).toEqual(["t3:" + suggestions[0][0]]));
  await act(() => job.finish());
  await vi.waitFor(() =>
    expect([...job.added]).toEqual(
      [suggestions[0], suggestions[2]].map(([digest]) => "t3:" + digest),
    ),
  );
});

it("retries the app download after Skip without adding a mod or repeating onboarding", async () => {
  await using job = fixture();
  await using screen = await render(<Store />);
  await screen.getByRole("button", { name: "Get T3", exact: true }).first().click();
  await action("Skip for now").click();
  await act(() => job.opening.reject(new Error("T3 download failed (503).")));
  await expect.element(screen.getByText("Could not download T3")).toBeVisible();
  expect(screen.getByRole("alert").element().textContent).not.toContain("503");
  expect(activeEditor()).toBeNull();
  await screen.getByRole("button", { name: "Retry", exact: true }).click();
  await vi.waitFor(() => expect(activeEditor()).toBe("t3"));
  await expect.element(dialog()).not.toBeInTheDocument();
  expect(job.actions.filter((a) => a === "open")).toHaveLength(2);
  expect(job.added.size).toBe(0);
});

it("keeps a failed download recoverable while another Get is pending", async () => {
  await page.viewport(405, 760);
  await using job = fixture();
  await using screen = await render(<Store />);
  await screen.getByRole("button", { name: "Get T3", exact: true }).first().click();
  await expect.element(dialog().getByText("Preparing T3…")).toBeVisible();
  await action("Get Inbox").click();
  const inbox = "t3:" + suggestions[2][0];
  await act(async () => {
    job.opening.resolve({ version: "1" });
    await job.opening.promise;
  });
  await vi.waitFor(() => expect(job.added.has(inbox)).toBe(true));
  await act(() => job.fail(inbox));
  await expect
    .element(dialog().getByRole("alert"))
    .toHaveTextContent("Check your connection and try again.");
  expect(dialog().element().textContent).not.toMatch(/git fetch|private|downloads tools|builds T3/);
  await action("Get Browser Element Picker").click();
  await expect.element(dialog().getByText("Adding…")).toBeVisible();
  await action("Retry Inbox").click();
  expect(job.actions.filter((action) => action === "reviewedInstall")).toHaveLength(2);
  await expect.element(dialog().getByRole("alert")).not.toBeInTheDocument();
  await expect
    .element(dialog().getByRole("article", { name: "Inbox" }).getByText("Queued"))
    .toBeVisible();
  await action("Open T3").click();
  await expect.element(dialog()).not.toBeInTheDocument();
  await vi.waitFor(() => expect(activeEditor()).toBe("t3"));
  expect(job.actions.filter((a) => a === "open")).toHaveLength(1);
  expect(job.actions).not.toContain("prepare");
  expect(job.actions).not.toContain("editorPrepare");
  await act(() => job.finish());
  await vi.waitFor(() =>
    expect(job.actions.filter((a) => a === "reviewedInstall")).toHaveLength(3),
  );
  expect(source).toHaveBeenCalledWith({ action: "reviewedInstall", ids: [inbox] });
});

it("keeps the choice open if both app and mod finish first and bypasses it for an existing install", async () => {
  await page.viewport(405, 760);
  await using job = fixture();
  await using screen = await render(<Store />);
  await screen.getByRole("button", { name: "Get T3", exact: true }).first().click();
  await action("Get Inbox").click();
  await act(async () => {
    job.opening.resolve({ version: "1" });
    await job.opening.promise;
    job.finish();
  });
  await expect.element(dialog().getByText("Ready", { exact: true })).toBeVisible();
  expect(activeEditor()).toBeNull();
  await action("Open T3").click();
  await vi.waitFor(() => expect(activeEditor()).toBe("t3"));
  await act(() => closeEditor("t3"));
  await screen.getByRole("button", { name: "Open T3", exact: true }).first().click();
  await vi.waitFor(() => expect(activeEditor()).toBe("t3"));
  await expect.element(dialog()).not.toBeInTheDocument();
  expect(job.actions.filter((action) => action === "open")).toHaveLength(2);
});

it.each(["skip", "escape"])(
  "allows immediate %s without starting setup or adding mods",
  async (method) => {
    await using job = fixture();
    await using screen = await render(<Store />);
    await screen.getByRole("button", { name: "Get T3", exact: true }).first().click();
    await expect.element(action("Skip for now")).toBeVisible();
    if (method === "skip") await action("Skip for now").click();
    else await userEvent.keyboard("{Escape}");
    job.opening.resolve({ version: "1" });
    await vi.waitFor(() => expect(activeEditor()).toBe("t3"));
    expect(job.actions.filter((action) => action === "open")).toHaveLength(1);
    expect(job.actions).not.toContain("reviewedInstall");
    expect(job.added.size).toBe(0);
  },
);

it("lets a new web editor open immediately without preparing a source checkout", async () => {
  const app = editors.find((editor) => editor.id === "excalidraw")!;
  const item = {
    id: "excalidraw:sample",
    appId: app.id,
    name: "Code blocks",
    description: "Format snippets",
    installed: false,
    phase: "idle",
    canUndo: false,
  };
  source
    .mockReset()
    .mockImplementation(async ({ action }) =>
      action === "reviewedList"
        ? { reviewedStatus: { items: [item], busy: false, canRetry: false } }
        : { apps: [] },
    );
  try {
    await using screen = await render(<Store />);
    await screen.getByRole("button", { name: "Get Excalidraw", exact: true }).first().click();
    await expect.element(action("Get Code blocks")).toBeEnabled();
    await action("Open Excalidraw").click();
    await vi.waitFor(() => expect(activeEditor()).toBe(app.id));
    expect(source.mock.calls.map(([request]) => request.action)).not.toContain("editorPrepare");
    expect(source.mock.calls.map(([request]) => request.action)).not.toContain("reviewedInstall");
    expect(screen.getByTestId("open-tabs").element().textContent).toBe(app.id);
  } finally {
    closeEditor(app.id);
    await removeEditor(app);
  }
});
