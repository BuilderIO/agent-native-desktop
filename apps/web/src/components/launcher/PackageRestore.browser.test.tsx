import "~/index.css";
import { applyThemeColorPreview, getDefaultThemeColors } from "~/themePalette";
import { loadStoreFont } from "./storeTestFont";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import { ConfirmDialogHost } from "../ConfirmDialogHost";
import { TooltipProvider } from "../ui/tooltip";
import { SidebarProvider } from "../ui/sidebar";
import { LauncherNavigation } from "./LauncherNavigation";
import { LauncherHome } from "./LauncherHome";
import {
  acquire,
  closeEditor,
  editors,
  preferences,
  removeEditor,
  requestPackageChange,
  toggleMod,
} from "./library";

import { manageInstalledApp } from "./backgroundAction";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { rememberThreadLayout } from "~/appChatStore";
import { useLauncherThreads } from "~/launcherThreadTabs";
import { useComposerDraftStore } from "~/composerDraftStore";

const agent = vi.hoisted(() => ({
  runs: new Map<string, { userMessageId: string; status: string }>(),
  receipts: vi.fn(),
}));
vi.mock("~/state/environments", async (original) => ({
  ...(await original<typeof import("~/state/environments")>()),
  readPrimaryEnvironmentId: () => "local",
}));
vi.mock("~/state/entities", async (original) => ({
  ...(await original<typeof import("~/state/entities")>()),
  readThreadShell: () => ({ source: {}, archivedAt: null }),
  resolveAppChatThread: async () => ({ archivedAt: null, deletedAt: null }),
}));
vi.mock("~/state/server", async (original) => {
  const { Atom } = await import("effect/reactivity");
  return {
    ...(await original<typeof import("~/state/server")>()),
    environmentServerConfigsAtom: Atom.make(new Map([["local", { settings: {} }]])),
  };
});
vi.mock("~/state/threads", async (original) => {
  const { Atom } = await import("effect/reactivity");
  const actual = await original<typeof import("~/state/threads")>();
  return {
    ...actual,
    environmentThreadDetails: {
      ...actual.environmentThreadDetails,
      quietThreadAtom: (ref: ScopedThreadRef) =>
        Atom.make({ projection: { runs: [agent.runs.get(ref.threadId)] } }),
    },
  };
});
vi.mock("./sourceAgent", async (original) => ({
  ...(await original<typeof import("./sourceAgent")>()),
  preferredAppChoice: () => ({ selection: { instanceId: "local", model: "test" } }),
}));
vi.mock("./modJobGateway", () => ({
  resumeModJobs: vi.fn(),
  modJobGateway: {
    createThread: async () => ({ environmentId: "local", threadId: "package-" + agent.runs.size }),
    sendTurn: async (
      ref: ScopedThreadRef,
      _text: string,
      context: { records: unknown[] },
      options: { messageId: string },
    ) => {
      const run = { userMessageId: options.messageId, status: "running" };
      agent.runs.set(ref.threadId, run);
      const prompt = JSON.stringify(context.records);
      const result = await manageInstalledApp(
        ref,
        {
          operation: "manageApp",
          target: "installed",
          app: "figcraft",
          action: prompt.includes("restore") ? "restore" : "update",
        },
        () => false,
      );
      agent.receipts(result);
      run.status = "completed";
    },
  },
}));
const runtime = vi.hoisted(() => {
  const api = { ensure: vi.fn(), status: vi.fn(), rollback: vi.fn(), remove: vi.fn() };
  vi.stubGlobal("launcherPackages", api);
  return api;
});
vi.mock("./useSourceChat", () => ({ useSourceChat: () => vi.fn() }));
vi.mock("./sourceClient", () => ({
  subscribeToT3Update: vi.fn(),
  hasT3: false,
  hasSource: false,
  source: vi.fn(),
}));
vi.unstubAllGlobals();

async function checkNow(screen: Awaited<ReturnType<typeof renderLauncher>>) {
  await screen.getByRole("button", { name: "Manage FigCraft" }).click();
  await page.getByRole("menuitem", { name: "Check now" }).click();
}

function renderLauncher() {
  return render(
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        <SidebarProvider>
          <LauncherNavigation onNew={vi.fn()} />
          <LauncherHome entries={[]} onOpenApp={vi.fn()} onOpenMods={vi.fn()} />
        </SidebarProvider>
        <ConfirmDialogHost />
      </TooltipProvider>
    </GTProvider>,
  );
}

it("restores a closed editor only after confirmation and keeps its mods and update cadence", async () => {
  const app = editors.find((a) => a.id === "figcraft")!;
  const url = "t3code://figcraft.artcraft.invalid/";
  const current = { url, version: "0.20.0", checkedAt: Date.UTC(2026, 11, 18, 18) };
  const previous = { ...current, version: "0.19.0" };
  runtime.ensure.mockResolvedValue(current);
  runtime.status.mockRejectedValueOnce(new Error("Offline")).mockResolvedValue({
    version: current.version,
    canRollback: true,
    previousVersion: previous.version,
  });
  runtime.rollback.mockImplementationOnce(async () => {
    runtime.status.mockResolvedValue({ version: previous.version, canRollback: false });
    return previous;
  });
  await acquire(app, "get", "alignment-grid");
  toggleMod(app.id, "agent-mentions", true);
  preferences(app.id, { schedule: "manual" });
  try {
    await using screen = await renderLauncher();
    await screen.getByRole("button", { name: "Apps & Mods", exact: true }).click();
    await screen.getByRole("tab", { name: "Installed", exact: true }).click();
    const navigate = vi.spyOn(screen.router!, "navigate").mockResolvedValue(undefined);
    const ref = {
      environmentId: EnvironmentId.make("local"),
      threadId: ThreadId.make("package-0"),
    };
    const drafts = useComposerDraftStore.getState();
    drafts.setPrompt(ref, "Unsent message");
    await screen.getByRole("button", { name: "Retry version history" }).click();
    await expect.element(screen.getByText("Close FigCraft to restore 0.19.0.")).toBeVisible();
    const restore = screen.getByRole("button", { name: "Restore 0.19.0" });
    await expect.element(restore).not.toBeInTheDocument();
    await act(() => closeEditor(app.id));
    await page.viewport(1050, 720);
    await loadStoreFont();
    await expect.element(restore).toBeVisible();
    applyThemeColorPreview(getDefaultThemeColors("light"), "light", undefined);
    const element = screen.getByRole("main").element();
    await page.screenshot({ element, path: "test-results/package-before.png" });
    await restore.click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Cancel" }).click();
    expect(runtime.rollback).not.toHaveBeenCalled();
    await restore.click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "Confirm", exact: true })
      .click();
    await expect.element(screen.getByText(previous.version, { exact: true })).toBeVisible();
    await expect.element(restore).not.toBeInTheDocument();
    expect(runtime.rollback).toHaveBeenCalledExactlyOnceWith(app.id, "0.19.0");
    expect(agent.receipts).toHaveBeenCalledWith(
      expect.objectContaining({ status: "ok", version: previous.version }),
    );
    expect(navigate).not.toHaveBeenCalled();
    for (const theme of ["light", "dark"] as const) {
      applyThemeColorPreview(getDefaultThemeColors(theme), theme, undefined);
      await page.screenshot({ element, path: "test-results/package-after-" + theme + ".png" });
    }
    await page.viewport(390, 760);
    await page.screenshot({ element, path: "test-results/package-narrow.png" });
    expect(element.scrollWidth).toBeLessThanOrEqual(element.clientWidth + 1);
    await page.viewport(1050, 720);
    const key = scopedThreadKey(ref);
    const layout = { active: "editor:figcraft", tabs: ["editor:figcraft"], chat: false } as const;
    rememberThreadLayout(key, layout);
    useLauncherThreads.setState(new Map(), true);
    await screen.getByRole("button", { name: "View restore chat" }).click();
    await vi.waitFor(() =>
      expect(navigate).toHaveBeenCalledExactlyOnceWith({
        to: "/$environmentId/$threadId",
        params: ref,
      }),
    );
    expect(useLauncherThreads.getState().get(key)).toMatchObject({ ...layout, chat: true });
    expect(drafts.getComposerDraft(ref)?.prompt).toBe("Unsent message");
    drafts.setPrompt(ref, "");
    useLauncherThreads.setState(new Map(), true);
    navigate.mockRestore();
    expect(
      JSON.parse(localStorage.getItem("agent-native:launcher-library:v1")!).installed.figcraft,
    ).toMatchObject({
      version: previous.version,
      mods: ["original-tabs", "alignment-grid", "agent-mentions"],
      schedule: "manual",
    });
  } finally {
    closeEditor(app.id);
    await removeEditor(app);
  }
});

it("explains a mismatched saved build even without a previous ZIP and clears the warning after repair", async () => {
  const app = editors.find((a) => a.id === "figcraft")!;
  const current = {
    url: "t3code://figcraft.artcraft.invalid/",
    version: app.web!.version,
    checkedAt: 300,
  };
  const sourceVersion = current.version;
  runtime.ensure
    .mockResolvedValueOnce({ ...current, version: "0.19.0", checkedAt: 200 })
    .mockResolvedValue(current);
  runtime.status.mockResolvedValue({ version: "0.19.0", sourceVersion, canRollback: false });
  await acquire(app, "check", "alignment-grid");
  // Opt into launcher tabs before repair. Check now must preserve that choice.
  toggleMod(app.id, "original-tabs", false);
  try {
    await using screen = await renderLauncher();
    await screen.getByRole("button", { name: "Apps & Mods", exact: true }).click();
    await screen.getByRole("tab", { name: "Installed", exact: true }).click();
    const mismatch = screen.getByText(
      `Package 0.19.0 and custom build ${sourceVersion} differ. Use Check now to reactivate your custom build or review your edits in Mods.`,
    );
    await expect.element(mismatch).toBeVisible();
    expect(screen.getByRole("button", { name: /^Restore / }).query()).toBeNull();
    runtime.status.mockResolvedValue({
      version: sourceVersion,
      sourceVersion,
      previousVersion: "0.19.0",
      canRollback: true,
    });
    await checkNow(screen);
    await expect.element(mismatch).not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Restore 0.19.0" }).click();
    await expect
      .element(
        page
          .getByRole("alertdialog")
          .getByText(/Restore FigCraft and your saved source build to 0\.19\.0/),
      )
      .toBeVisible();
    const reason = "Keep or discard your source preview in Mods before restoring.";
    runtime.status.mockResolvedValue({
      version: sourceVersion,
      sourceVersion,
      previousVersion: "0.19.0",
      canRollback: false,
      rollbackBlockedReason: reason,
    });
    const rollbacks = runtime.rollback.mock.calls.length;
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "Confirm", exact: true })
      .click();
    await expect.element(screen.getByText(reason)).toBeVisible();
    expect(screen.getByRole("button", { name: "Restore 0.19.0" }).query()).toBeNull();
    expect(runtime.rollback).toHaveBeenCalledTimes(rollbacks);
    expect(
      JSON.parse(localStorage.getItem("agent-native:launcher-library:v1")!).installed.figcraft,
    ).toMatchObject({ version: sourceVersion, mods: ["alignment-grid"] });
  } finally {
    await removeEditor(app);
  }
});

it("hides the recovered version until Check now installs a different release", async () => {
  const app = editors.find((editor) => editor.id === "figcraft")!;
  const url = "t3code://figcraft.artcraft.invalid/";
  const history = { version: "0.20.0", previousVersion: "0.19.0", canRollback: true };
  const pending = Promise.withResolvers<typeof history>();
  runtime.status.mockReturnValueOnce(pending.promise).mockResolvedValue(history);
  runtime.ensure
    .mockResolvedValueOnce({ url, version: "0.19.0", checkedAt: 1000 })
    .mockResolvedValueOnce({ url, version: "0.20.0", checkedAt: 2000 });
  await acquire(app, "open");
  closeEditor(app.id);
  try {
    await using screen = await renderLauncher();
    await screen.getByRole("button", { name: "Apps & Mods", exact: true }).click();
    await screen.getByRole("tab", { name: "Installed", exact: true }).click();
    await expect.element(screen.getByText("0.19.0", { exact: true })).toBeVisible();
    await act(async () => pending.resolve(history));
    const restore = screen.getByRole("button", { name: "Restore 0.19.0" });
    expect(restore.query()).toBeNull();
    await checkNow(screen);
    await expect.element(screen.getByText("0.20.0", { exact: true })).toBeVisible();
    await expect.element(restore).toBeVisible();
  } finally {
    await removeEditor(app);
  }
});

it("shows both recovered versions in Updates before either editor opens", async () => {
  const apps = editors.filter(({ id }) => id === "figcraft" || id === "photocraft");
  const releases = { figcraft: ["0.20.0", "0.19.0"], photocraft: ["0.24.6", "0.24.5"] } as const;
  runtime.ensure.mockImplementation(async (id: keyof typeof releases) => ({
    url: `t3code://${id}.artcraft.invalid/`,
    version: releases[id][0],
    checkedAt: 123,
  }));
  runtime.status.mockImplementation(async (id: keyof typeof releases) => ({
    version: releases[id][1],
    skippedSha256: "a".repeat(64),
    canRollback: false,
  }));
  for (const app of apps) {
    await acquire(app, "check");
    preferences(app.id, { schedule: "manual", mods: ["alignment-grid"] });
  }
  const calls = runtime.ensure.mock.calls.length;
  try {
    await using screen = await renderLauncher();
    await screen.getByRole("button", { name: "Apps & Mods", exact: true }).click();
    await screen.getByRole("tab", { name: "Installed", exact: true }).click();
    for (const [id, [, version]] of Object.entries(releases)) {
      await expect.element(screen.getByText(version, { exact: true })).toBeVisible();
      expect(
        JSON.parse(localStorage.getItem("agent-native:launcher-library:v1")!).installed[id],
      ).toEqual({
        version,
        checkedAt: 123,
        schedule: "manual",
        mods: ["alignment-grid"],
      });
    }
    expect(screen.getByRole("button", { name: /^Restore / }).query()).toBeNull();
    expect(runtime.ensure).toHaveBeenCalledTimes(calls);
  } finally {
    for (const app of apps) await removeEditor(app);
  }
});

it("keeps the working package on a conflict without a modal retry loop", async () => {
  const app = editors.find((editor) => editor.id === "figcraft")!;
  const url = "t3code://figcraft.artcraft.invalid/";
  runtime.ensure.mockResolvedValueOnce({ url, version: "0.19.0", checkedAt: 1000 });
  runtime.status.mockResolvedValue({ version: "0.19.0", canRollback: false });
  await acquire(app, "open");
  preferences(app.id, { schedule: "manual" });
  closeEditor(app.id);

  runtime.ensure
    .mockRejectedValueOnce(
      new Error(
        "Error invoking remote method 'desktop:launcher-ensure': LauncherPackageError: Could not merge saved FigCraft changes with the update. Check for conflicts. Your current edition is still active; update or roll back your edits in Mods, then try again.",
      ),
    )
    .mockResolvedValueOnce({ url, version: "0.20.0", checkedAt: 2000 });

  try {
    await using screen = await renderLauncher();
    await screen.getByRole("button", { name: "Apps & Mods", exact: true }).click();
    await screen.getByRole("tab", { name: "Installed", exact: true }).click();
    await checkNow(screen);
    const conflictText =
      "Could not merge saved FigCraft changes with the update. Check for conflicts. Your current edition is still active; update or roll back your edits in Mods, then try again.";
    await expect.element(screen.getByText(conflictText)).toBeVisible();
    expect(
      screen.getByText(/Error invoking remote method|LauncherPackageError/).query(),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Retry", exact: true }).query()).toBeNull();
    runtime.status.mockResolvedValue({
      version: "0.20.0",
      canRollback: true,
      previousVersion: "0.19.0",
    });
    await checkNow(screen);
    await expect.element(screen.getByText("0.20.0", { exact: true })).toBeVisible();
  } finally {
    await removeEditor(app);
  }
});

it("strips launcher IPC wrappers when Restore fails so blocked rollback advice is readable", async () => {
  const app = editors.find((editor) => editor.id === "figcraft")!;
  const url = "t3code://figcraft.artcraft.invalid/";
  runtime.ensure.mockResolvedValueOnce({ url, version: "0.20.0", checkedAt: 1000 });
  runtime.status.mockResolvedValue({
    version: "0.20.0",
    previousVersion: "0.19.0",
    canRollback: true,
  });
  runtime.rollback.mockRejectedValueOnce(
    new Error(
      "Error invoking remote method 'desktop:launcher-rollback': LauncherPackageError: Keep or discard your active source preview before restoring an earlier version.",
    ),
  );
  await acquire(app, "open");
  closeEditor(app.id);

  try {
    await using screen = await renderLauncher();
    await screen.getByRole("button", { name: "Apps & Mods", exact: true }).click();
    await screen.getByRole("tab", { name: "Installed", exact: true }).click();
    await screen.getByRole("button", { name: "Restore 0.19.0" }).click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "Confirm", exact: true })
      .click();
    await expect
      .element(
        screen.getByText(
          "Keep or discard your active source preview before restoring an earlier version.",
        ),
      )
      .toBeVisible();
    expect(
      screen.getByText(/Error invoking remote method|LauncherPackageError/).query(),
    ).toBeNull();
  } finally {
    await removeEditor(app);
  }
});

it("runs a due update after closing the last document and verifies the package before recording success", async () => {
  const app = editors.find((editor) => editor.id === "figcraft")!;
  const url = "t3code://figcraft.artcraft.invalid/";
  const previous = { url, version: "0.19.0", checkedAt: 123 };
  const current = { url, version: app.web!.version, checkedAt: Date.UTC(2026, 11, 18, 18) };
  const done = Promise.withResolvers<void>();
  agent.receipts.mockImplementationOnce(() => done.resolve());
  runtime.ensure.mockResolvedValueOnce(previous).mockImplementationOnce(async () => {
    runtime.status.mockResolvedValue({
      ...current,
      canRollback: true,
      previousVersion: previous.version,
    });
    return current;
  });
  runtime.status.mockResolvedValue({ ...previous, canRollback: false });
  await acquire(app, "open");
  try {
    preferences(app.id, { schedule: "daily" });
    const count = agent.runs.size;
    expect(await requestPackageChange(app)).toBeUndefined();
    expect(agent.runs.size).toBe(count);
    closeEditor(app.id);
    await done.promise;
    expect(agent.runs.size).toBe(count + 1);
    expect(runtime.ensure).toHaveBeenLastCalledWith(app.id, "daily", previous.version);
    expect(agent.receipts).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: "ok", version: current.version }),
    );
  } finally {
    closeEditor(app.id);
    await removeEditor(app);
  }
});

it("updates a same-version package when its pinned checksum changes, honors skipped digests, and throttles failed retries", async () => {
  const app = editors.find((editor) => editor.id === "figcraft")!;
  const url = "t3code://figcraft.artcraft.invalid/";
  const oldSha = "1".repeat(64);
  const newSha = app.web!.sha256;
  const original = { url, version: app.web!.version, checkedAt: 123 };
  const patched = { url, version: app.web!.version, checkedAt: Date.UTC(2026, 11, 24, 18) };
  let activeSha = oldSha;
  let skippedSha: string | undefined;
  let failDownload = true;

  runtime.ensure.mockImplementation(async (_id, _frequency, closedVersion) => {
    if (!closedVersion) return original;
    if (failDownload) throw new Error("Package SHA-256 mismatch");
    activeSha = newSha;
    skippedSha = undefined;
    return patched;
  });
  runtime.status.mockImplementation(async () => ({
    version: app.web!.version,
    sha256: activeSha,
    canRollback: false,
    ...(skippedSha ? { skippedSha256: skippedSha } : {}),
  }));

  let now = Date.UTC(2026, 11, 24, 12);
  using _clock = vi.spyOn(Date, "now").mockImplementation(() => now);
  await acquire(app, "open");
  try {
    preferences(app.id, { schedule: "daily" });
    const startRuns = agent.runs.size;

    // 1. A failed download / checksum mismatch does not loop on repeated closes within the interval.
    const firstAttempt = Promise.withResolvers<void>();
    agent.receipts.mockImplementationOnce(() => firstAttempt.resolve());
    closeEditor(app.id);
    await firstAttempt.promise;
    expect(agent.runs.size).toBe(startRuns + 1);
    expect(agent.receipts).toHaveBeenLastCalledWith(expect.objectContaining({ status: "failed" }));

    const statusAfterFirst = runtime.status.mock.calls.length;
    await acquire(app, "open");
    closeEditor(app.id);
    await Promise.resolve();
    expect(runtime.status).toHaveBeenCalledTimes(statusAfterFirst);
    expect(agent.runs.size).toBe(startRuns + 1);

    // 2. A skipped digest stays skipped even after the schedule interval passes.
    now += 2 * 86_400_000;
    skippedSha = newSha;
    const statusBeforeSkipped = runtime.status.mock.calls.length;
    await acquire(app, "open");
    closeEditor(app.id);
    await vi.waitFor(() => expect(runtime.status).toHaveBeenCalledTimes(statusBeforeSkipped + 1));
    expect(agent.runs.size).toBe(startRuns + 1);

    // 3. When not skipped and due, the same-version new-checksum update runs and verifies sha256.
    skippedSha = undefined;
    failDownload = false;
    const upgraded = Promise.withResolvers<void>();
    agent.receipts.mockImplementationOnce(() => upgraded.resolve());
    await acquire(app, "open");
    closeEditor(app.id);
    await upgraded.promise;
    expect(agent.runs.size).toBe(startRuns + 2);
    expect(runtime.ensure).toHaveBeenLastCalledWith(app.id, "daily", app.web!.version);
    expect(agent.receipts).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: "ok", version: app.web!.version }),
    );
    expect(activeSha).toBe(newSha);
    await vi.waitFor(() =>
      expect(
        JSON.parse(localStorage.getItem("agent-native:launcher-update-attempt:v1") ?? "{}")
          .figcraft,
      ).toBeUndefined(),
    );
  } finally {
    closeEditor(app.id);
    await removeEditor(app);
  }
});

it("offers clear wording to restore a same-version update and skips the rolled-back build on schedule", async () => {
  const app = editors.find((editor) => editor.id === "figcraft")!;
  const url = "t3code://figcraft.artcraft.invalid/";
  const ver = app.web!.version;
  const oldSha = "1".repeat(64);
  const newSha = app.web!.sha256;
  const updated = { url, version: ver, checkedAt: Date.UTC(2026, 11, 24, 10) };
  let activeSha = newSha;
  let previousSha: string | undefined = oldSha;
  let skippedSha: string | undefined;

  runtime.ensure.mockResolvedValue(updated);
  runtime.status.mockImplementation(async () => ({
    version: ver,
    sha256: activeSha,
    ...(previousSha ? { previousVersion: ver, previousSha256: previousSha } : {}),
    canRollback: Boolean(previousSha),
    ...(skippedSha ? { skippedSha256: skippedSha } : {}),
  }));
  runtime.rollback.mockImplementationOnce(async () => {
    activeSha = oldSha;
    previousSha = undefined;
    skippedSha = newSha;
    return updated;
  });

  let now = Date.UTC(2026, 11, 24, 12);
  using _clock = vi.spyOn(Date, "now").mockImplementation(() => now);
  await acquire(app, "open");
  preferences(app.id, { schedule: "daily" });
  try {
    await using screen = await renderLauncher();
    await screen.getByRole("button", { name: "Apps & Mods", exact: true }).click();
    await screen.getByRole("tab", { name: "Installed", exact: true }).click();

    await expect
      .element(screen.getByText("Close FigCraft to restore the previous version."))
      .toBeVisible();
    const restore = screen.getByRole("button", { name: "Restore previous version" });
    await expect.element(restore).not.toBeInTheDocument();

    await act(() => closeEditor(app.id));
    await expect.element(restore).toBeVisible();
    await restore.click();
    await expect
      .element(page.getByRole("alertdialog").getByText("Restore the previous version of FigCraft?"))
      .toBeVisible();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "Confirm", exact: true })
      .click();

    await expect.element(restore).not.toBeInTheDocument();
    expect(runtime.rollback).toHaveBeenCalledExactlyOnceWith(app.id, ver, oldSha);
    expect(activeSha).toBe(oldSha);
    expect(skippedSha).toBe(newSha);

    // A later due scheduled check must not reinstall the rolled-back digest.
    now += 2 * 86_400_000;
    const runsAfterRestore = agent.runs.size;
    await act(() => acquire(app, "open"));
    const statusBeforeClose = runtime.status.mock.calls.length;
    await act(() => closeEditor(app.id));
    await vi.waitFor(() =>
      expect(runtime.status.mock.calls.length).toBeGreaterThan(statusBeforeClose),
    );
    expect(agent.runs.size).toBe(runsAfterRestore);
    expect(activeSha).toBe(oldSha);
  } finally {
    closeEditor(app.id);
    await removeEditor(app);
  }
});
