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

it("only opens the pinned PostHog edition after setup succeeds on Retry", async () => {
  const edition = {
    editionUrl: "t3code://posthog.artcraft.invalid/",
    activeVersion: "2026-12-15",
    version: "2026-12-15",
  };
  const saved = () => JSON.parse(localStorage.getItem("agent-native:launcher-library:v1") ?? "{}");
  const failure = page.getByText(
    /Could not set up PostHog source. Check your connection and free space/,
  );
  const retry = page.getByRole("button", { name: "Retry", exact: true });
  let attempts = 0;
  source.mockClear();
  source.mockImplementation(async ({ action }) => {
    if (action === "editorInstall") {
      attempts++;
      if (attempts === 1) return { setupIssue: "cancelled" };
      if (attempts === 2) return { setupIssue: "failed" };
      if (attempts === 3) {
        const pipe = "/private/tmp/" + "p".repeat(118) + "/editor-source/tmp/tsx-501/42.pipe";
        throw new Error(
          `pnpm failed. Error: listen EINVAL: invalid argument ${pipe}\n    at createIpcServer`,
        );
      }
      return edition;
    }
    if (action === "editorStatus" && attempts === 4) return edition;
    return { apps: [] };
  });
  await using _screen = await openStore();
  try {
    await acquire(posthog(), "get");
    expect(attempts).toBe(1);
    expect(activeEditor()).toBeNull();
    expect(failure.query()).toBeNull();
    expect(retry.query()).toBeNull();
    expect(saved().installed?.posthog).toBeUndefined();
    expect(saved().recent ?? []).not.toContain("posthog");

    await acquire(posthog(), "get");
    await expect.element(failure).toBeVisible();
    expect(activeEditor()).toBeNull();
    expect(attempts).toBe(2);
    expect(saved().installed?.posthog).toBeUndefined();
    expect(saved().recent ?? []).not.toContain("posthog");
    await retry.click();
    await vi.waitFor(() => expect(attempts).toBe(3));
    await expect.element(retry).toBeEnabled();
    for (const width of [1460, 390]) {
      await page.viewport(width, 800);
      const rect = retry.element().getBoundingClientRect();
      expect(rect.right).toBeLessThanOrEqual(window.innerWidth);
      expect(rect.left).toBeGreaterThanOrEqual(0);
    }
    await expect
      .element(page.getByText("Could not prepare PostHog source. Try again."))
      .toBeVisible();
    expect(document.body.textContent).not.toMatch(/private\/tmp|createIpcServer|pnpm failed/);
    expect(saved().installed?.posthog).toBeUndefined();
    expect(saved().recent ?? []).not.toContain("posthog");
    await retry.click();
    await vi.waitFor(() => expect(activeEditor()).toBe("posthog"));
    expect(attempts).toBe(4);
    expect(source.mock.calls.map(([call]) => call.action)).not.toContain("editorPrepare");
    expect(saved().installed.posthog.version).toBe(edition.version);
  } finally {
    closeEditor("posthog");
  }
});
