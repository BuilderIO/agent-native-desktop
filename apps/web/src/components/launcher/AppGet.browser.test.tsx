import "~/index.css";
import { editorSourceById } from "@agent-native/shell/editorSources";
import {
  readAppearanceModePreference,
  readThemePreference,
  setAppearanceMode,
  setTheme,
} from "~/hooks/useTheme";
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
    if (action === "open") return retryStartup ? { version: "1" } : opening.promise;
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
const dialog = () => page.getByRole("dialog", { name: "Want to install any extensions as well?" });
const action = (name: string) => dialog().getByRole("button", { name, exact: true });

async function captureChoices(id: string, count: number) {
  const panel = dialog().element().querySelector<HTMLElement>('[data-slot="sheet-panel"]')!;
  const cards = Array.from(panel.querySelectorAll<HTMLElement>("[data-mod-card]"));
  expect(cards).toHaveLength(count);
  expect(panel.textContent).not.toMatch(/\d+ GB|Allow .* free space/);
  const icons = cards.map((card) => card.querySelector<HTMLImageElement>("img[width='64']")!);
  expect(new Set(icons.map((icon) => icon.src)).size).toBe(count);
  for (const card of cards) {
    const images = [...card.querySelectorAll("img")];
    expect(images).toHaveLength(2);
    await Promise.all(images.map((image) => image.decode()));
  }
  const theme = readThemePreference();
  const appearance = readAppearanceModePreference(theme);
  const original = [window.innerWidth, window.innerHeight] as const;
  try {
    for (const width of [320, 1180]) {
      await page.viewport(width, 800);
      expect(panel.scrollWidth).toBeLessThanOrEqual(panel.clientWidth);
      for (const card of cards) {
        const get = card.querySelector<HTMLButtonElement>("button[aria-label^='Get ']")!;
        expect(get.scrollWidth).toBeLessThanOrEqual(get.clientWidth);
        const summary = card.querySelector<HTMLElement>("[data-mod-summary]")!;
        expect(summary.scrollWidth).toBeLessThanOrEqual(summary.clientWidth);
        expect(get.getBoundingClientRect().right).toBeLessThanOrEqual(
          panel.getBoundingClientRect().right,
        );
      }
      const palettes = new Set<string>();
      for (const mode of ["light", "dark"] as const) {
        await act(() => {
          setAppearanceMode(mode);
          setTheme(mode);
        });
        palettes.add(getComputedStyle(dialog().element()).backgroundColor);
        await page.screenshot({
          path: "test-results/choice-" + id + "-" + width + "-" + mode + ".png",
        });
      }
      expect(palettes.size).toBe(2);
    }
  } finally {
    await act(() => {
      setAppearanceMode(appearance);
      setTheme(theme);
    });
    await page.viewport(...original);
  }
}

it("queues three choices before setup and opens once on immediate dismissal", async () => {
  await page.viewport(1180, 780);
  await using job = fixture();
  await using screen = await render(<Store />);
  const get = screen.getByRole("button", { name: "Get T3 Code", exact: true }).first();
  await get.click();
  await expect.element(dialog(), { timeout: 3000 }).toBeVisible();
  await expect.element(action("Skip for now")).toBeEnabled();
  expect(job.added.size).toBe(0);
  await expect.element(action("Simple Sidebar")).toBeVisible();
  await captureChoices("t3", 3);
  await action("Get Simple Sidebar").click();
  const panel = dialog().element().querySelector<HTMLElement>('[data-slot="sheet-panel"]')!;
  panel.scrollTop = panel.scrollHeight;
  const top = panel.scrollTop;
  await action("Inbox").click();
  await expect.element(action("Back to mods")).toBeVisible();
  await expect.element(action("Simple Sidebar")).not.toBeInTheDocument();
  await expect.element(dialog().getByRole("group", { name: "Screenshots" })).toBeVisible();
  await action("Get Inbox").click();
  await expect.element(dialog().getByRole("progressbar", { name: "Queued Inbox" })).toBeVisible();
  await action("Back to mods").click();
  await expect.element(action("Inbox")).toHaveFocus();
  expect(panel.scrollTop).toBe(top);
  await action("Get Browser Element Picker").click();
  expect(job.added.size).toBe(0);
  await expect.element(dialog().getByRole("progressbar", { name: /Simple Sidebar/ })).toBeVisible();
  await expect.element(dialog().getByRole("progressbar", { name: "Queued Inbox" })).toBeVisible();
  await expect
    .element(dialog().getByRole("progressbar", { name: "Queued Browser Element Picker" }))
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
      [suggestions[0], suggestions[2], suggestions[1]].map(([digest]) => "t3:" + digest),
    ),
  );
  expect(job.actions.filter((a) => a === "reviewedInstall")).toHaveLength(3);
});

it("retries the app download after Skip without adding a mod or repeating onboarding", async () => {
  await using job = fixture();
  await using screen = await render(<Store />);
  await screen.getByRole("button", { name: "Get T3 Code", exact: true }).first().click();
  await action("Skip for now").click();
  await act(() => job.opening.reject(new Error("T3 download failed (503).")));
  await expect.element(screen.getByText("Could not download T3 Code")).toBeVisible();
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
  await screen.getByRole("button", { name: "Get T3 Code", exact: true }).first().click();
  await expect.element(dialog().getByText("Preparing T3 Code…")).toBeVisible();
  await act(async () => {
    job.opening.resolve({ version: "1" });
    await job.opening.promise;
  });
  await action("Get Inbox").click();
  const inbox = "t3:" + suggestions[2][0];
  await vi.waitFor(() => expect(job.added.has(inbox)).toBe(true));
  await act(() => job.fail(inbox));
  await expect
    .element(dialog().getByRole("alert"))
    .toHaveTextContent("Check your connection and try again.");
  expect(dialog().element().textContent).not.toMatch(/git fetch|private|downloads tools|builds T3/);
  await action("Get Browser Element Picker").click();
  await expect
    .element(dialog().getByRole("progressbar", { name: /Browser Element Picker/ }))
    .toBeVisible();
  await action("Retry Inbox").click();
  expect(job.actions.filter((a) => a === "reviewedInstall")).toHaveLength(2);
  await expect.element(dialog().getByRole("alert")).not.toBeInTheDocument();
  await expect.element(dialog().getByText("Queued")).toBeVisible();
  await action("Open T3 Code").click();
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
  await screen.getByRole("button", { name: "Get T3 Code", exact: true }).first().click();
  await action("Get Inbox").click();
  await act(async () => {
    job.opening.resolve({ version: "1" });
    await job.opening.promise;
    job.finish();
  });
  await expect.element(dialog().getByText("Installed", { exact: true })).toBeVisible();
  expect(activeEditor()).toBeNull();
  await action("Open T3 Code").click();
  await vi.waitFor(() => expect(activeEditor()).toBe("t3"));
  await act(() => closeEditor("t3"));
  await screen.getByRole("button", { name: "Open T3 Code", exact: true }).first().click();
  await vi.waitFor(() => expect(activeEditor()).toBe("t3"));
  await expect.element(dialog()).not.toBeInTheDocument();
  expect(job.actions.filter((action) => action === "open")).toHaveLength(2);
});

it.each(["skip", "escape"])(
  "allows immediate %s without starting setup or adding mods",
  async (method) => {
    await using job = fixture();
    await using screen = await render(<Store />);
    await screen.getByRole("button", { name: "Get T3 Code", exact: true }).first().click();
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

it("shows no busy indicator while the ready choice waits, and still blocks a second Get", async () => {
  await page.viewport(1180, 780);
  await using job = fixture();
  await using screen = await render(<Store />);
  const busyText = () =>
    [...document.body.querySelectorAll("[role='status'], [role='progressbar']")]
      .map((node) => node.textContent ?? "")
      .filter((text) => /Preparing/.test(text));
  const get = screen.getByRole("button", { name: "Get T3 Code", exact: true }).first();
  await get.click();
  await expect.element(dialog(), { timeout: 3000 }).toBeVisible();
  // The app is still preparing: real work shows its progress.
  await expect.poll(busyText).not.toEqual([]);
  await act(async () => {
    job.opening.resolve({ version: "1" });
    await job.opening.promise;
  });
  await expect.element(action("Open T3 Code")).toBeVisible();
  // Nothing runs now; only the user's choice is pending.
  await vi.waitFor(() => expect(busyText()).toEqual([]));
  expect(document.body.textContent).not.toMatch(/Preparing/);
  const button = document.querySelector<HTMLButtonElement>('button[aria-label="Get T3 Code"]')!;
  expect(button.disabled).toBe(true);
  act(() => button.click());
  expect(job.actions.filter((name) => name === "open")).toHaveLength(1);
  await action("Open T3 Code").click();
  await vi.waitFor(() => expect(activeEditor()).toBe("t3"));
});

it("lets a new web editor open immediately without preparing a source checkout", async () => {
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
    action === "reviewedList"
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
    await screen.getByRole("button", { name: "Get Excalidraw", exact: true }).first().click();
    await expect.element(action("Get Code window")).toBeEnabled();
    await captureChoices("excalidraw", 2);
    await action("Code window").click();
    await expect.element(action("Back to mods")).toBeVisible();
    await expect.element(action("Get Code window")).toBeEnabled();
    await expect.element(dialog().getByRole("group", { name: "Screenshots" })).toBeVisible();
    await page.screenshot({ path: "test-results/choice-code-detail.png" });
    await action("Back to mods").click();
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
