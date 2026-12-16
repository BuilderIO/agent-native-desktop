import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { TooltipProvider } from "../ui/tooltip";
import { LauncherHome } from "./LauncherHome";
import { acquire, activeEditor, closeEditor, editors } from "./library";

const { source } = vi.hoisted(() => ({ source: vi.fn().mockResolvedValue({ apps: [] }) }));
vi.mock("./sourceClient", () => ({
  subscribeToT3Update: vi.fn(),
  hasT3: true,
  hasSource: true,
  source,
}));
vi.mock("~/confirmDialog", () => ({ requestConfirmDialog: vi.fn() }));
vi.mock("./useSourceChat", () => ({ useSourceChat: () => vi.fn() }));

const posthog = () => editors.find((editor) => editor.id === "posthog")!;

async function openStore() {
  return render(
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        <LauncherHome entries={[]} initialPage="store" onOpenApp={vi.fn()} onOpenMods={vi.fn()} />
      </TooltipProvider>
    </GTProvider>,
  );
}

it("says a PostHog account is required on the card and on the detail page", async () => {
  await using screen = await openStore();
  await screen.getByRole("searchbox", { name: "Search" }).fill("PostHog");
  const row = screen.getByRole("button", { name: /^PostHog / }).first();
  await expect.element(row).toBeVisible();
  await expect
    .element(row.getByTestId("requires-account"))
    .toHaveTextContent("Requires PostHog account");
  await row.click();
  const detail = screen.getByRole("region", { name: "PostHog", exact: true });
  const requirement = detail.getByTestId("requires-account");
  await expect.element(requirement).toBeVisible();
  await expect.element(requirement).toHaveTextContent("Requires PostHog account");
  expect(
    screen
      .getByTestId("requires-account")
      .elements()
      .filter((node) => node.checkVisibility()),
  ).toHaveLength(1);
  await expect.element(screen.getByText("Built on this device")).toBeVisible();
  await expect.element(screen.getByRole("tab", { name: "Mods" })).toBeVisible();
  await expect.element(screen.getByRole("tab", { name: "Agents" })).not.toBeInTheDocument();
  expect(screen.container.textContent).not.toMatch(/never your sign-in or other data/);
});

it("does not mark other apps as needing a PostHog account", async () => {
  await using screen = await openStore();
  await screen.getByRole("searchbox", { name: "Search" }).fill("FigCraft");
  await expect.element(screen.getByTestId("requires-account")).not.toBeInTheDocument();
});

it("gets PostHog by building its pinned source, then opens its local edition", async () => {
  source.mockClear();
  source.mockImplementation(async ({ action }) =>
    action === "editorInstall"
      ? { editionUrl: "t3code://posthog.artcraft.invalid/", activeVersion: "2026-12-15" }
      : action === "editorStatus"
        ? {
            editionUrl: "t3code://posthog.artcraft.invalid/",
            activeVersion: "2026-12-15",
            version: "2026-12-15",
          }
        : { apps: [] },
  );
  try {
    await acquire(posthog(), "get");
    expect(source.mock.calls.map(([call]) => call.action)).toContain("editorInstall");
    expect(source.mock.calls.map(([call]) => call.action)).not.toContain("editorPrepare");
    await vi.waitFor(() => expect(activeEditor()).toBe("posthog"));
  } finally {
    closeEditor("posthog");
  }
});

it("stays closed when the setup prompt is declined", async () => {
  source.mockClear();
  source.mockResolvedValue({ setupIssue: "cancelled" });
  await acquire(posthog(), "get");
  expect(activeEditor()).toBeNull();
  await expect
    .element(page.getByText("Could not set up this app. Try again."))
    .not.toBeInTheDocument();
});
