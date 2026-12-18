import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useLocation } from "@tanstack/react-router";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { act, render } from "../../../test/render";
import { TooltipProvider } from "../ui/tooltip";
import { showThreadTab, useLauncherThreads } from "~/launcherThreadTabs";
import { LauncherLanding } from "./LauncherLanding";
import { resolveAppInstallThread } from "./installSession";
import { appThread } from "./appThread";
import { closeEditor, rememberNativeInstall, selectLauncherPage } from "./library";

vi.mock("./installSession", async (load) => ({
  ...(await load<typeof import("./installSession")>()),
  resolveAppInstallThread: vi.fn(),
}));
vi.mock("./appThread", async (load) => ({
  ...(await load<typeof import("./appThread")>()),
  appThread: vi.fn(),
}));
const launch = vi.hoisted(() => vi.fn());
vi.mock("./sourceClient", async (load) => ({
  ...(await load<typeof import("./sourceClient")>()),
  hasSource: true,
  hasT3: true,
  source: async ({ action, id }: { action: string; id: string }) => {
    if (action === "nativeExternalLaunch") launch(id);
    return {
      apps: [],
      listings: [],
      mods: [],
      reviewedStatus: { items: [], busy: false, canRetry: false },
      nativeExternal: {
        id,
        installed: id === "zed",
        verified: true,
        source: "managed",
        supported: true,
        version: "1",
        mods: [],
      },
    };
  },
}));
vi.mock("~/state/environments", async (load) => ({
  ...(await load<typeof import("~/state/environments")>()),
  readPrimaryEnvironmentId: () => "local",
  usePrimaryEnvironmentId: () => "local",
}));
vi.mock("~/state/entities", async (load) => ({
  ...(await load<typeof import("~/state/entities")>()),
  readThreadShell: () => undefined,
  useAllEnvironmentShellsBootstrapped: () => true,
}));
vi.mock("~/hooks/useScratchProject", () => ({
  useScratchProject: () => ({
    openScratchProject: async () => ({ environmentId: EnvironmentId.make("local") }),
  }),
}));
vi.mock("~/lib/appLauncher", async (load) => ({
  ...(await load<typeof import("~/lib/appLauncher")>()),
  useLauncherPreview: () => true,
}));

function Shopping() {
  const path = useLocation({ select: (location) => location.pathname });
  return path === "/" ? <LauncherLanding /> : <span>{path}</span>;
}

it.each(["pending", "finished", "left", "another environment"])(
  "Open follows the active Zed install only while still on the same page and environment (%s)",
  async (phase) => {
    const ref = {
      environmentId: EnvironmentId.make(phase === "another environment" ? "remote" : "local"),
      threadId: ThreadId.make("zed-" + phase),
    };
    const pending = Promise.withResolvers<typeof ref>();
    vi.mocked(appThread).mockClear().mockResolvedValue(ref);
    vi.mocked(resolveAppInstallThread)
      .mockClear()
      .mockReturnValue(phase === "finished" ? Promise.resolve(null) : pending.promise);
    launch.mockClear();
    if (phase === "pending") showThreadTab(scopedThreadKey(ref), "editor:excalidraw", true);
    rememberNativeInstall("zed", "1");
    selectLauncherPage("store");
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <TooltipProvider>
          <Shopping />
        </TooltipProvider>
      </GTProvider>,
    );
    try {
      await screen.getByRole("tab", { name: "Apps", exact: true }).click();
      await screen.getByRole("searchbox", { name: "Search" }).fill("Zed");
      await screen.getByRole("button", { name: "Open Zed", exact: true }).first().click();
      await vi.waitFor(() => expect(launch).toHaveBeenCalledExactlyOnceWith("zed"));
      await vi.waitFor(() => expect(resolveAppInstallThread).toHaveBeenCalledWith("zed"));
      if (phase === "left")
        await act(async () => {
          await screen.router!.navigate({
            to: "/$environmentId/$threadId",
            params: { environmentId: ref.environmentId, threadId: ThreadId.make("elsewhere") },
          });
        });
      await act(async () => {
        pending.resolve(ref);
        await pending.promise;
      });
      if (phase === "left" || phase === "another environment") {
        expect(screen.router!.state.location.pathname).toBe(
          phase === "left" ? "/local/elsewhere" : "/",
        );
        expect(useLauncherThreads.getState().has(scopedThreadKey(ref))).toBe(false);
      } else {
        await vi.waitFor(() =>
          expect(screen.router!.state.location.pathname).toBe("/local/" + ref.threadId),
        );
        expect(useLauncherThreads.getState().get(scopedThreadKey(ref))).toMatchObject({
          active: "editor:zed",
          chat: true,
          tabs: phase === "pending" ? ["editor:excalidraw", "editor:zed"] : ["editor:zed"],
        });
      }
      expect(appThread).toHaveBeenCalledTimes(phase === "finished" ? 1 : 0);
    } finally {
      pending.resolve(ref);
      closeEditor("zed");
      useLauncherThreads.setState(new Map(), true);
    }
  },
);
