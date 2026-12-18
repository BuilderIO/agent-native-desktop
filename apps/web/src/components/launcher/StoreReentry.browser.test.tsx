import "../../../test/storeAgent";
import "~/index.css";
import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import { TooltipProvider } from "../ui/tooltip";
import { LauncherHome } from "./LauncherHome";

const { source, refresh } = vi.hoisted(() => {
  vi.stubGlobal("launcherPackages", { ensure: vi.fn(), remove: vi.fn() });
  return { source: vi.fn(), refresh: vi.fn() };
});
// These fixtures exercise the queue on a ready app. AppGet covers acquisition.
vi.mock("./library", async (original) => ({
  ...(await original<typeof import("./library")>()),
  acquireForMod: async () => true,
}));
vi.mock("./sourceClient", () => ({
  subscribeToT3Update: vi.fn(),
  hasT3: true,
  hasSource: true,
  source,
}));
vi.mock("./useSourceChat", () => ({ useSourceChat: () => vi.fn() }));
vi.mock("../mods/useStarterModInstaller", () => ({
  useStarterModInstaller: () => ({
    state: { enabledStarterMods: [], pausedStarterMods: [] },
    ready: true,
    resolved: false,
    error: "sign-in-required",
    refresh,
    change: vi.fn(),
  }),
}));
vi.unstubAllGlobals();

it.each(["slow", "failed"])(
  "keeps signed-out progress across apps and filters with a %s catalog",
  async (mode) => {
    await page.viewport(1200, 840);
    const base = "0".repeat(40);
    const mod = { base, name: "Inbox", instructions: "See pending requests.", patch: "inbox" };
    const id = "t3:" + bytesToHex(sha256(new TextEncoder().encode(base + mod.patch)));
    const catalog = {
      base,
      mods: [mod, { ...mod, name: "Old patch", patch: "old" }],
      editorPatches: ["squoosh"],
    };
    const held = Promise.withResolvers<typeof catalog>();
    let delay = false;
    let phase: "idle" | "building" | "installed" = "idle";
    const calls: string[] = [];
    source.mockImplementation(async ({ action }: { action: string }) => {
      calls.push(action);
      if (action === "catalog") {
        if (delay && mode === "failed") throw new Error("unavailable");
        return delay ? held.promise : catalog;
      }
      if (!action.startsWith("reviewed")) return { apps: [] };
      if (action === "reviewedInstall") phase = "building";
      const item = {
        id,
        appId: "t3",
        name: mod.name,
        description: mod.instructions,
        installed: phase === "installed",
        canUndo: false,
        phase,
      };
      return {
        reviewedStatus: {
          items: [
            item,
            {
              ...item,
              id: "squoosh:batch",
              appId: "squoosh",
              name: "Compress multiple images",
              phase: "idle",
              installed: false,
            },
          ],
          busy: phase === "building",
          canRetry: false,
        },
      };
    });
    const view = (page: "home" | "mods") => (
      <GTProvider translations={{ en: {} }} locale="en">
        <TooltipProvider>
          <LauncherHome initialPage={page} entries={[]} onOpenApp={vi.fn()} onOpenMods={vi.fn()} />
        </TooltipProvider>
      </GTProvider>
    );
    await using screen = await render(view("mods"));
    const button = (name: string) => screen.getByRole("button", { name, exact: true });
    const filter = async (name: string) => {
      await screen.getByRole("combobox", { name: "Filter by app" }).click();
      await page.getByRole("option", { name, exact: true }).click();
    };
    const login = screen.getByText(/Sign in to the app/);
    try {
      await expect.element(login).toBeVisible();
      await expect.element(button("Get Old patch")).toBeVisible();
      await button("Get Inbox").click();
      await expect
        .element(screen.getByRole("progressbar", { name: "Installing… Inbox" }))
        .toBeVisible();
      await screen.rerender(view("home"));
      delay = true;
      await screen.rerender(view("mods"));
      await expect.element(button("Refresh T3 Code mods")).toBeVisible();
      await expect
        .element(screen.getByRole("progressbar", { name: "Installing… Inbox" }))
        .toBeVisible();
      await expect.element(login).toBeVisible();
      await expect.element(button("Get Inbox")).not.toBeInTheDocument();
      await expect.element(button("Get Old patch")).not.toBeInTheDocument();
      await filter("Squoosh");
      await expect.element(button("Get Compress multiple images")).toBeEnabled();
      await expect.element(login).not.toBeInTheDocument();
      await filter("Agent-Native Mail");
      await expect.element(login).toBeVisible();
      await filter("T3 Code");
      await expect.element(login).not.toBeInTheDocument();
      await expect.element(button("Cancel Inbox")).toBeVisible();
      if (mode === "failed") {
        const failure = screen.getByText(/Could not load T3 Code mods/);
        await expect.element(failure).toBeVisible();
        delay = false;
        await button("Refresh T3 Code mods").click();
        await expect.element(failure).not.toBeInTheDocument();
        await expect.element(button("Cancel Inbox")).toBeVisible();
      }
      phase = "installed";
      delay = false;
      await act(() => {
        window.dispatchEvent(new Event("launcher-mods-changed"));
      });
      await expect.element(button("Manage Inbox")).toBeEnabled();
      await act(async () => {
        held.resolve({ ...catalog, mods: [] });
        await held.promise;
      });
      await expect.element(button("Manage Inbox")).toBeEnabled();
      expect(calls.filter((c) => c === "reviewedInstall")).toHaveLength(1);
      expect(calls).not.toContain("sync");
      expect(refresh).not.toHaveBeenCalled();
    } finally {
      phase = "installed";
      held.resolve(catalog);
    }
  },
);
