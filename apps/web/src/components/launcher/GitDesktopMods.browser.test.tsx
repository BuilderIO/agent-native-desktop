import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { GitDesktopDetailMods } from "./GitDesktopMods";

const source = vi.hoisted(() => vi.fn());

const pendingAppSetup = vi.hoisted(() => vi.fn());
const rememberNativeInstall = vi.hoisted(() => vi.fn());

vi.mock("./sourceClient", () => ({ hasT3: true, hasSource: true, source }));
vi.mock("./library", () => ({ rememberNativeInstall, pendingAppSetup }));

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

async function showMods() {
  return render(
    <GTProvider translations={{ en: {} }} locale="en">
      <GitDesktopDetailMods />
    </GTProvider>,
  );
}

it("shows the catalog and opens details without changing the app", async () => {
  source.mockReset().mockResolvedValue({ gitSource: unprepared });
  await using screen = await showMods();
  await expect
    .element(screen.getByRole("heading", { name: "Review progress" }))
    .not.toBeInTheDocument();
  await expect.element(screen.getByRole("switch")).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: "Set up source editing" }))
    .not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Review progress", exact: true }).click();
  await expect.element(screen.getByRole("heading", { name: "Review progress" })).toBeVisible();
  await screen.getByRole("button", { name: "Back to mods" }).click();
  expect(source.mock.calls.map(([req]) => req.action)).toEqual(["gitSourceStatus"]);
});

it("keeps Get available when the user cancels the app download", async () => {
  source
    .mockReset()
    .mockResolvedValueOnce({ gitSource: unprepared })
    .mockImplementation(async (req) =>
      req.action === "gitSourceStatus" ? { gitSource: unprepared } : { setupIssue: "cancelled" },
    );
  await using screen = await showMods();
  const get = screen.getByRole("button", { name: "Get Review progress" });
  await get.click();
  await expect.element(get).toBeEnabled();
  expect(source.mock.calls.map(([req]) => req.action)).toEqual([
    "gitSourceStatus",
    "gitSourceStatus",
    "gitSourcePrepare",
    "gitSourceStatus",
  ]);
});

type Req = { action: string; gitMod?: string; enabled?: boolean; reviewedPatch?: string };

function serve(prepared: boolean, changed = false, failAt?: string) {
  const calls: string[] = [];
  let applied = false;
  const status = () => ({
    ...unprepared,
    prepared,
    changed,
    mods: [{ ...unprepared.mods[0]!, applied }],
  });
  source.mockReset().mockImplementation(async (req: Req) => {
    calls.push(req.action);
    if (req.action === failAt) throw new Error("The build failed.");
    if (req.action === "gitSourcePrepare") {
      prepared = true;
      return { gitSource: status() };
    }
    if (req.action === "gitSourceMod") {
      applied = req.enabled === true;
      changed = true;
      return { gitSource: status() };
    }
    if (req.action === "gitSourceSave") changed = false;
    if (req.action === "gitSourceReview")
      return { patch: "diff --git a/app/src/ui/x b/app/src/ui/x" };
    return { gitSource: status() };
  });
  return calls;
}

it("gets a mod in one step: set up, add, review, build and keep, then offers Remove", async () => {
  rememberNativeInstall.mockReset();
  const calls = serve(false);
  await using screen = await showMods();
  await screen.getByRole("button", { name: "Get Review progress" }).click();
  await expect
    .element(screen.getByRole("button", { name: "Manage Review progress" }))
    .toBeEnabled();
  expect(calls).toEqual([
    "gitSourceStatus",
    "gitSourceStatus",
    "gitSourcePrepare",
    "gitSourceMod",
    "gitSourceReview",
    "gitSourcePreview",
    "gitSourceSave",
    "gitSourceStatus",
  ]);
  expect(source).toHaveBeenCalledWith({
    action: "gitSourcePreview",
    reviewedPatch: "diff --git a/app/src/ui/x b/app/src/ui/x",
  });
  expect(rememberNativeInstall).toHaveBeenCalledWith("agent-native-git", "4.0.0");
  await expect.element(screen.getByRole("switch")).not.toBeInTheDocument();
});

it("removes the mod by rebuilding without it", async () => {
  const calls = serve(true);
  await using screen = await showMods();
  await screen.getByRole("button", { name: "Get Review progress" }).click();
  await expect
    .element(screen.getByRole("button", { name: "Manage Review progress" }))
    .toBeEnabled();
  calls.length = 0;
  await screen.getByRole("button", { name: "Manage Review progress" }).click();
  await page.getByRole("menuitem", { name: "Uninstall mod", exact: true }).click();
  await expect.element(screen.getByRole("button", { name: "Get Review progress" })).toBeEnabled();
  expect(calls).toEqual([
    "gitSourceStatus",
    "gitSourceMod",
    "gitSourceReview",
    "gitSourcePreview",
    "gitSourceSave",
    "gitSourceStatus",
  ]);
});

it("never builds or keeps the person's own unsaved edits", async () => {
  const calls = serve(true, true);
  await using screen = await showMods();
  await screen.getByRole("button", { name: "Get Review progress" }).click();
  await expect.element(screen.getByText(/unsaved changes are safe/)).toBeVisible();
  expect(calls).toEqual(["gitSourceStatus", "gitSourceStatus", "gitSourceStatus"]);
  await expect.element(screen.getByRole("button", { name: "Get Review progress" })).toBeEnabled();
});

it("puts the change back and says so when the build fails", async () => {
  const calls = serve(true, false, "gitSourcePreview");
  await using screen = await showMods();
  await screen.getByRole("button", { name: "Get Review progress" }).click();
  await expect.element(screen.getByRole("alert")).toHaveTextContent("The build failed.");
  expect(calls.slice(1)).toEqual([
    "gitSourceStatus",
    "gitSourceMod",
    "gitSourceReview",
    "gitSourcePreview",
    "gitSourceStatus",
    "gitSourceMod",
    "gitSourceStatus",
  ]);
  expect(source).toHaveBeenCalledWith({
    action: "gitSourceMod",
    gitMod: "review-progress",
    enabled: false,
  });
  await expect.element(screen.getByRole("button", { name: "Get Review progress" })).toBeEnabled();
});

it("queues distinct mods through sheet dismissal and cancels a waiting selection before retry", async () => {
  const opening = Promise.withResolvers<boolean>();
  pendingAppSetup.mockReturnValue(opening.promise);
  const ids = ["review-progress", "review-since", "ask-agent"];
  const installed = new Set<string>();
  let prepared = false;
  const calls: string[] = [];
  source.mockReset().mockImplementation(async (req: Req) => {
    calls.push(req.action);
    if (req.action === "gitSourcePrepare") prepared = true;
    if (req.action === "gitSourceMod") installed.add(req.gitMod!);
    return {
      gitSource: {
        ...unprepared,
        prepared,
        mods: ids.map((id) => ({ id, title: id, description: id, applied: installed.has(id) })),
      },
      patch: "test patch",
    };
  });
  {
    await using screen = await showMods();
    const progress = screen.getByRole("button", { name: "Review progress", exact: true });
    await progress.click();
    await expect
      .element(screen.getByRole("button", { name: "Get Ask Agent" }))
      .not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Back to mods" }).click();
    await expect.element(progress).toHaveFocus();
    for (const name of ["Review progress", "Review since last pass", "Ask Agent"]) {
      await screen.getByRole("button", { name: "Get " + name }).click();
    }
    await expect
      .element(screen.getByRole("button", { name: "Get Review progress" }))
      .not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Cancel Review since last pass" }).click();
    await screen.getByRole("button", { name: "Get Review since last pass" }).click();
    expect(calls).toEqual(["gitSourceStatus"]);
  }
  opening.resolve(true);
  await vi.waitFor(() => expect(calls.filter((c) => c === "gitSourceSave")).toHaveLength(3));
  expect(calls.filter((c) => c === "gitSourcePrepare")).toHaveLength(1);
  expect(source.mock.calls.flatMap(([req]) => (req.gitMod ? [req.gitMod] : []))).toEqual([
    ids[0],
    ids[2],
    ids[1],
  ]);
  pendingAppSetup.mockReset();
  await using reopened = await showMods();
  await expect.element(reopened.getByRole("button", { name: "Manage Ask Agent" })).toBeVisible();
});
