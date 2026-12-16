import { editorSourceById } from "@agent-native/shell/editorSources";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { T3Editor } from "./T3Editor";
import { act, render } from "../../../test/render";
import "~/index.css";
import { EditorModStore } from "./EditorModStore";
import { EditorSourceMod } from "./EditorSourceMod";
import { editors } from "./library";
import type { ReviewedMod } from "./useReviewedMods";
const source = vi.hoisted(() => vi.fn());
// Isolate card behavior from app acquisition. AppGet covers the real readiness handshake.
vi.mock("./library", async (load) => ({
  ...(await load<typeof import("./library")>()),
  acquireForMod: async () => true,
}));
vi.mock("./sourceClient", () => ({
  hasSource: true,
  hasT3: true,
  hasT3Shortcut: true,
  subscribeToT3Window: vi.fn(),
  subscribeToT3Update: vi.fn(),
  source,
}));
vi.mock("./useSourceChat", () => ({ useSourceChat: () => vi.fn() }));
vi.mock("./modJobGateway", () => ({
  resumeModJobs: vi.fn(),
  modJobGateway: { createThread: async () => null },
}));

function Drawer({ id }: { id: string }) {
  const app = editors.find((entry) => entry.id === id)!;
  const version = app.web?.version ?? "1";
  return (
    <GTProvider translations={{ en: {} }} locale="en">
      <div className="relative flex h-screen justify-end bg-background text-foreground [--launcher-pane:clamp(300px,25vw,360px)]">
        <EditorSourceMod
          appId={app.id}
          name={app.name}
          version={version}
          visible
          onEditionChange={vi.fn()}
        />
        <EditorModStore
          tab={{ app, version, url: window.location.protocol + "//" + id + ".artcraft.invalid/" }}
        />
      </div>
    </GTProvider>
  );
}
const button = (name: string) => page.getByRole("button", { name, exact: true });
function patch(id: string): ReviewedMod {
  return {
    appId: id,
    id: id + ":" + editorSourceById(id)!.reviewedPatchSha256,
    name: "Sample",
    description: "Example",
    phase: "idle",
    installed: false,
    canUndo: false,
  };
}
it("keeps a prepared workspace separate while searching, installing and undoing a reviewed mod", async () => {
  const item = patch("figcraft");
  source.mockReset().mockImplementation(async ({ action }) => {
    if (action === "editorStatus") return { prepared: true, hasReviewedPatch: true };
    if (action === "reviewedInstall")
      Object.assign(item, { phase: "installed", installed: true, canUndo: true });
    if (action === "reviewedUndo") Object.assign(item, patch("figcraft"));
    return {
      reviewedStatus: { items: [{ ...item }, patch("photocraft")], busy: false, canRetry: false },
    };
  });
  await using screen = await render(<Drawer id="figcraft" />);
  await expect.element(button("Get Classic tools")).toBeVisible();
  for (const label of [
    "Load patch for review",
    "Team mods",
    "Import mod file",
    "Build preview",
    "Discard",
    "Get History wipe",
  ])
    expect(button(label).query()).toBeNull();
  const input = screen.getByRole("searchbox");
  await input.fill("no such mod");
  await expect.element(screen.getByText("No results found.")).toBeVisible();
  await input.fill("labeled");
  await button("Classic tools").click();
  await expect.element(button("Enlarge Classic tools")).toBeVisible();
  await button("Get Classic tools").click();
  expect(source).toHaveBeenCalledWith({ action: "reviewedInstall", ids: [item.id] });
  await button("Back to mods").click();
  await expect.element(input).toHaveValue("labeled");
  await button("Undo").click();
  expect(source).toHaveBeenCalledWith({ action: "reviewedUndo", ids: ["figcraft"] });
  await expect.element(button("Get Classic tools")).toBeVisible();
  await button("Custom mods").click();
  await expect.element(button("Review changes")).toBeVisible();
  expect(
    source.mock.calls
      .map(([request]) => request.action)
      .filter(
        (action) =>
          !["editorStatus", "reviewedList", "reviewedInstall", "reviewedUndo"].includes(action),
      ),
  ).toEqual([]);
});

it("queues another T3 Get while the first is building and retries only the failed item", async () => {
  const items = ["Clean tabs", "Short titles"].map((name, index): ReviewedMod => ({
    id: "t3:" + String(index).repeat(64),
    appId: "t3",
    name,
    description: "Keep the current chat visible.",
    installed: false,
    canUndo: false,
    phase: "idle",
  }));
  const first = items[0]!;
  const second = items[1]!;
  source.mockReset().mockImplementation(async ({ action, ids }) => {
    if (action === "reviewedInstall") {
      if (ids[0] === first.id) first.phase = "building";
      else if (second.phase !== "failed")
        Object.assign(second, { phase: "failed", error: "Free space and retry." });
      else
        Object.assign(second, {
          phase: "installed",
          installed: true,
          canUndo: true,
          error: undefined,
        });
    }
    return {
      reviewedStatus: {
        items: structuredClone(items),
        busy: first.phase === "building",
        canRetry: second.phase === "failed",
      },
    };
  });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <T3Editor visible drawer />
    </GTProvider>,
  );
  await button("Clean tabs").click();
  expect(button("Build preview").query()).toBeNull();
  await button("Get Clean tabs").click();
  await button("Back to mods").click();
  await expect.element(button("Cancel Clean tabs")).toBeVisible();
  await button("Get Short titles").click();
  await expect.element(screen.getByText("Queued")).toBeVisible();
  expect(source.mock.calls.filter(([request]) => request.action === "reviewedInstall")).toEqual([
    [{ action: "reviewedInstall", ids: [first.id] }],
  ]);
  Object.assign(first, { phase: "installed", installed: true, canUndo: true });
  await act(() => {
    window.dispatchEvent(new Event("launcher-mods-changed"));
  });
  await expect.element(screen.getByRole("alert")).toHaveTextContent("Free space and retry.");
  await button("Retry Short titles").click();
  await vi.waitFor(() =>
    expect(
      source.mock.calls
        .filter(([request]) => request.action === "reviewedInstall")
        .map(([request]) => request.ids),
    ).toEqual([[first.id], [second.id], [second.id]]),
  );
  await screen.getByRole("searchbox").fill("short");
  await expect.element(button("Undo last change")).toBeVisible();
  await expect.element(screen.getByText("Clean tabs, Short titles")).toBeVisible();
  expect(
    source.mock.calls.some(([request]) =>
      ["apply", "prepare", "preview", "teamList"].includes(request.action),
    ),
  ).toBe(false);
});
