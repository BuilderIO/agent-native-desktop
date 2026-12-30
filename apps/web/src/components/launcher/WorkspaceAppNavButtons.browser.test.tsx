import "~/index.css";
import {
  DESKTOP_ORIGIN_ALLOWLIST,
  DESKTOP_WORKSPACES,
  hideWorkspaceApp,
  navigateWorkspaceAppHistory,
  openWorkspaceApp,
  resolveWorkspaceApps,
  shellAppKey,
} from "@agent-native/shell";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { TooltipProvider } from "../ui/tooltip";
import { navigateAppHistory } from "../../navigationHistory";
import { LauncherTabs } from "./LauncherTabs";

vi.mock("../mods/useStarterModInstaller", () => ({
  useStarterModInstaller: () => ({
    state: { enabledStarterMods: [], pausedStarterMods: [] },
    ready: true,
    resolved: true,
    available: [],
    change: vi.fn(),
  }),
}));
vi.mock("./sourceClient", () => ({
  subscribeToT3Update: vi.fn(),
  hasT3: false,
  hasT3Shortcut: false,
  subscribeToT3Window: vi.fn(),
  hasSource: false,
  supportsProductionBuild: () => false,
  productionBuild: vi.fn(),
  source: vi.fn(),
}));
vi.mock("./useSourceChat", () => ({ useSourceChat: () => vi.fn() }));

const mail = resolveWorkspaceApps(DESKTOP_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST).entries.find(
  (app) => app.catalogId === "mail-2",
)!;

function mountGuest() {
  const pane = document.createElement("div");
  pane.dataset.workspaceApp = shellAppKey(mail);
  const guest = document.createElement("webview");
  const history = { back: false, forward: false };
  const goBack = vi.fn();
  const goForward = vi.fn();
  Object.assign(guest, {
    canGoBack: () => history.back,
    canGoForward: () => history.forward,
    goBack,
    goForward,
  });
  pane.append(guest);
  document.body.append(pane);
  return { pane, guest, history, goBack, goForward };
}

it("leads the pane header with Back and Forward, follows webview history, and drives the shortcuts", async () => {
  const { pane, guest, history, goBack, goForward } = mountGuest();
  await openWorkspaceApp(mail, "fullPage", { persist: false });
  try {
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <TooltipProvider>
          <LauncherTabs />
        </TooltipProvider>
      </GTProvider>,
    );
    const back = screen.getByRole("button", { name: "Back", exact: true });
    const forward = screen.getByRole("button", { name: "Forward", exact: true });
    const labels = Array.from(document.querySelectorAll("nav button"))
      .map((button) => button.getAttribute("aria-label"))
      .filter((label) => ["Back", "Forward", "Mods", "More", "Hide app pane"].includes(label!));
    expect(labels.slice(0, 3)).toEqual(["Back", "Forward", "Mods"]);
    expect(labels.at(-1)).toBe("Hide app pane");

    await expect.element(back).toBeDisabled();
    await expect.element(forward).toBeDisabled();
    history.back = true;
    guest.dispatchEvent(new Event("did-navigate-in-page"));
    await expect.element(back).toBeEnabled();
    await expect.element(forward).toBeDisabled();
    await back.click();
    expect(goBack).toHaveBeenCalledOnce();

    history.forward = true;
    guest.dispatchEvent(new Event("did-navigate"));
    await expect.element(forward).toBeEnabled();
    await forward.click();
    expect(goForward).toHaveBeenCalledOnce();

    // The Cmd+[ and Cmd+] commands go through the same function.
    goBack.mockClear();
    goForward.mockClear();
    expect(navigateWorkspaceAppHistory("back")).toBe(true);
    expect(navigateWorkspaceAppHistory("forward")).toBe(true);
    expect(goBack).toHaveBeenCalledOnce();
    expect(goForward).toHaveBeenCalledOnce();

    history.back = false;
    history.forward = false;
    goBack.mockClear();
    expect(navigateWorkspaceAppHistory("back")).toBe(true);
    expect(goBack).not.toHaveBeenCalled();
  } finally {
    hideWorkspaceApp();
    pane.remove();
  }
});

it("leaves Back and Forward to the shell when no app page is open", () => {
  expect(navigateWorkspaceAppHistory("back")).toBe(false);
  expect(navigateWorkspaceAppHistory("forward")).toBe(false);
});

it("routes native navigation to the guest first and to shell history after it closes", async () => {
  const { pane, history, goBack, goForward } = mountGuest();
  const back = vi.fn(() => ({ committed: Promise.resolve(null) }));
  const forward = vi.fn(() => ({ committed: Promise.resolve(null) }));
  await openWorkspaceApp(mail, "fullPage", { persist: false });
  try {
    vi.stubGlobal("navigation", {
      currentEntry: { index: 1 },
      canGoBack: true,
      canGoForward: true,
      back,
      forward,
    });
    navigateAppHistory("back");
    expect(back).not.toHaveBeenCalled();
    history.back = history.forward = true;
    navigateAppHistory("back");
    navigateAppHistory("forward");
    expect(goBack).toHaveBeenCalledOnce();
    expect(goForward).toHaveBeenCalledOnce();
    expect(back).not.toHaveBeenCalled();
    expect(forward).not.toHaveBeenCalled();
    hideWorkspaceApp();
    pane.remove();
    navigateAppHistory("back");
    await Promise.resolve();
    navigateAppHistory("forward");
    await Promise.resolve();
    expect(back).toHaveBeenCalledOnce();
    expect(forward).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
    hideWorkspaceApp();
    pane.remove();
  }
});
