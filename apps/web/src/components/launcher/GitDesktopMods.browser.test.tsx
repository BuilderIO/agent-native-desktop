import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { GitDesktopDetailMods } from "./GitDesktopMods";

const source = vi.hoisted(() => vi.fn());

vi.mock("./sourceClient", () => ({ hasT3: true, hasSource: true, source }));

const unprepared = {
  prepared: false,
  workspace: "/work/source/src",
  version: "4.0.0",
  commit: "0f104a1856ec3006c763802ce5cc4fb24d7628a0",
  changed: false,
  hasSaved: false,
  previewReady: false,
  canRollback: false,
  editableRoots: ["app/src/ui/", "app/styles/"],
  mods: [
    {
      id: "review-progress",
      title: "Review progress",
      description: "Fixture",
      applied: false,
    },
  ],
};

it("sets up the source, then adds the reviewed mod as a diff to review before any build", async () => {
  source.mockReset();
  const prepared = { ...unprepared, prepared: true };
  const applied = {
    ...prepared,
    changed: true,
    mods: [{ ...unprepared.mods[0]!, applied: true }],
  };
  const calls: string[] = [];
  source.mockImplementation(async (req: { action: string; gitMod?: string; enabled?: boolean }) => {
    calls.push(req.action);
    if (req.action === "gitSourceStatus") return { gitSource: unprepared };
    if (req.action === "gitSourcePrepare") return { gitSource: prepared };
    if (req.action === "gitSourceMod") {
      expect(req).toMatchObject({ gitMod: "review-progress", enabled: true });
      return { gitSource: applied };
    }
    if (req.action === "gitSourceReview")
      return { patch: "diff --git a/app/src/ui/x b/app/src/ui/x" };
    throw new Error(`unexpected ${req.action}`);
  });

  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <GitDesktopDetailMods />
    </GTProvider>,
  );

  await expect.element(screen.getByRole("button", { name: "Set up source editing" })).toBeVisible();
  await screen.getByRole("switch", { name: "Review progress" }).click();

  await expect
    .element(screen.getByText("diff --git a/app/src/ui/x", { exact: false }))
    .toBeVisible();
  await expect
    .element(screen.getByText("Added to your source. Build a preview to try it."))
    .toBeVisible();
  await expect.element(screen.getByRole("switch", { name: "Review progress" })).toBeChecked();
  expect(calls).toEqual(["gitSourceStatus", "gitSourcePrepare", "gitSourceMod", "gitSourceReview"]);
  // Nothing builds until the person has seen the diff and presses Build preview.
  await expect.element(screen.getByRole("button", { name: "Build preview" })).toBeEnabled();
  await expect.element(screen.getByRole("button", { name: "Try preview" })).toBeDisabled();
  await expect.element(screen.getByRole("button", { name: "Keep" })).toBeDisabled();
});

it("stays put when the person declines the setup prompt", async () => {
  source.mockReset();
  source.mockImplementation(async (req: { action: string }) =>
    req.action === "gitSourceStatus"
      ? { gitSource: unprepared }
      : { setupIssue: "cancelled" as const },
  );
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <GitDesktopDetailMods />
    </GTProvider>,
  );
  await screen.getByRole("switch", { name: "Review progress" }).click();
  await expect.element(screen.getByRole("button", { name: "Set up source editing" })).toBeVisible();
  await expect.element(screen.getByRole("switch", { name: "Review progress" })).not.toBeChecked();
  expect(source.mock.calls.map(([req]) => req.action)).toEqual([
    "gitSourceStatus",
    "gitSourcePrepare",
  ]);
});

it.each([
  ["Ask Agent", "ask-agent"],
  ["Review since last pass", "review-since"],
])("only opts in to %s when requested", async (title, id) => {
  source.mockReset();
  let enabled = false;
  source.mockImplementation(async (req: { action: string; gitMod?: string; enabled?: boolean }) => {
    if (req.action === "gitSourceMod") {
      expect(req.gitMod).toBe(id);
      enabled = !!req.enabled;
    } else if (req.action === "gitSourceReview") return { patch: enabled ? "new diff" : "" };
    else expect(req.action).toBe("gitSourceStatus");
    return {
      gitSource: {
        ...unprepared,
        prepared: true,
        changed: enabled,
        mods: [{ id, title, applied: enabled }],
      },
    };
  });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <GitDesktopDetailMods />
    </GTProvider>,
  );
  const toggle = screen.getByRole("switch", { name: title });
  await expect.element(toggle).toBeEnabled();
  for (const name of ["Ask Agent", "Review since last pass", "Review progress"])
    await expect.element(screen.getByRole("switch", { name })).not.toBeChecked();
  await toggle.click();
  await expect.element(toggle).toBeChecked();
  await toggle.click();
  await expect.element(toggle).not.toBeChecked();
});
