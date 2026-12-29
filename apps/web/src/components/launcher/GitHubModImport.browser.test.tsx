import "../../../test/storeAgent";
import { editorSourceById } from "@agent-native/shell/editorSources";
import { t3Guest } from "@agent-native/shell/t3Guest";
import "~/index.css";
import { getMessages, GTProvider, setLocale } from "gt-react";
import { toastManager } from "../ui/toast";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { CommunityMods } from "./CommunityMods";
import { page } from "vite-plus/test/browser";
import { ModChatStatus } from "./ModActivity";
import { GitHubModImport } from "./GitHubModImport";

const tabs = vi.hoisted(() => vi.fn(() => [{ app: { id: "squoosh" } }]));
const notifyReopen = vi.hoisted(() => vi.fn());
const reload = vi.hoisted(() => vi.fn(async () => "reopened"));
vi.mock("./appRestarts", async (original) => ({
  ...(await original<typeof import("./appRestarts")>()),
  reloadApp: reload,
}));
const { source } = vi.hoisted(() => ({ source: vi.fn() }));
vi.mock("./sourceClient", async (original) => ({
  ...(await original<typeof import("./sourceClient")>()),
  source,
  hasSource: true,
  hasT3: true,
}));
const { openEditorMods, selectSourceMod } = vi.hoisted(() => ({
  openEditorMods: vi.fn(async () => undefined),
  selectSourceMod: vi.fn(),
}));
vi.mock("./library", async (original) => ({
  ...(await original<typeof import("./library")>()),
  openEditorMods,
  noteModChanges: notifyReopen,
  editionTabs: tabs,
  acquireForMod: async () => true,
  isAppInstalled: () => true,
  syncInstalledSourceApp: async () => {},
  selectSourceMod,
}));

const checker = vi.hoisted(() => ({ enabled: false, clean: false, calls: [] as string[] }));
const confirmConsent = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => true));
vi.mock("~/confirmDialog", () => ({ requestConfirmDialog: confirmConsent }));
vi.mock("./communityCheck", async (original) => ({
  ...(await original<typeof import("./communityCheck")>()),
  modChecker: () =>
    checker.enabled ? { instanceId: "claude-test" as never, name: "Claude" } : undefined,
  askChecker: async (_checker: unknown, purpose: string) => {
    checker.calls.push(purpose);
    return purpose === "mod-fit"
      ? "```diff\ndiff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-old\n+new\n```"
      : checker.clean
        ? JSON.stringify({ verdict: "ok", summary: "Looks fine", concerns: [] })
        : JSON.stringify({ verdict: "warning", summary: "Minor note", concerns: ["One file"] });
  },
}));

const link = "https://github.com/example/compact";
// What the desktop's basic checks report for the staged patch in these tests.
const safety = {
  warnings: ["Uses eval()"],
  hosts: ["example.com"],
  files: ["src/client/lazy-app/Compress/index.tsx"],
};
function preview(base = editorSourceById("squoosh")!.revision, app = "squoosh") {
  return {
    digest: "d".repeat(64),
    title: "Compact label",
    summary: "Shorten the compress header label.",
    files: ["src/client/lazy-app/Compress/index.tsx"],
    author: "Example",
    source: { repo: "example/compact", url: link + "/tree/main" },
    mod: {
      version: 1,
      app,
      base,
      name: "Compact label",
      instructions: "x",
      patch: "x\n",
    },
  };
}
function mount() {
  return render(
    <GTProvider translations={{ en: {} }} locale="en">
      <GitHubModImport />
      <ModChatStatus environmentId="local" threadId="install" />
    </GTProvider>,
  );
}

function reset() {
  source.mockReset();
  reload.mockReset();
  tabs.mockReset();
  notifyReopen.mockClear();
  openEditorMods.mockClear();
  selectSourceMod.mockClear();
  checker.enabled = false;
  checker.clean = false;
  localStorage.removeItem("agent-native:mod-check-consent:claude-test:squoosh");
  checker.calls.length = 0;
  confirmConsent.mockClear();
}

it.each(["Keep", "Cancel"])("shows the staged mod in the open app before %s", async (choice) => {
  reset();
  source.mockImplementation(async ({ action }) =>
    action === "modUrlPreview"
      ? { modUrl: preview() }
      : action === "modCheck"
        ? { safety }
        : action === "editorStageUrl"
          ? { patch: "-a\n+b\n" }
          : action === "editorPreview"
            ? { previewing: true }
            : action === "editorReview"
              ? { patch: "-a\n+b\n" }
              : action === "editorSave"
                ? { saved: true, previewing: false }
                : {},
  );
  await using screen = await mount();
  await screen.getByRole("button", { name: "Import mod" }).click();
  const input = screen.getByRole("textbox", { name: "GitHub mod URL" });
  await input.fill(link);
  await screen.getByRole("button", { name: "Preview" }).click();
  expect(source).toHaveBeenCalledWith({ action: "modUrlPreview", modUrl: link });
  await expect.element(screen.getByText("Compact label")).toBeVisible();
  await expect.element(screen.getByText("for Squoosh", { exact: false })).toBeVisible();
  await expect.element(screen.getByText("Changes 1 file")).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Details" }).click();
  await expect.element(screen.getByText("Changes 1 file")).toBeVisible();
  await expect.element(screen.getByText("src/client/lazy-app/Compress/index.tsx")).toBeVisible();
  await expect.element(screen.getByText(/Not listed in Apps & Mods/)).toBeVisible();
  await expect
    .element(screen.getByRole("link", { name: /example\/compact/ }))
    .toHaveAttribute("href", link + "/tree/main");
  await screen.getByRole("button", { name: "Get", exact: true }).click();
  await vi.waitFor(() =>
    expect(source).toHaveBeenCalledWith({
      action: "editorStageUrl",
      id: "squoosh",
      modUrl: link,
      reviewedDigest: "d".repeat(64),
    }),
  );
  expect(openEditorMods).not.toHaveBeenCalled();
  expect(document.body.textContent).not.toMatch(/AI check|AI found/);
  // The staged stranger patch is checked in chat before anything builds.
  await expect
    .element(screen.getByText("Only continue if you trust its author.", { exact: false }))
    .toBeVisible();
  await expect.element(screen.getByText("Basic checks found things to know:")).toBeVisible();
  await expect.element(screen.getByText("Uses eval()")).toBeVisible();
  await expect.element(screen.getByText("Connects to example.com")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Try in app" })).toBeVisible();
  expect(source).toHaveBeenCalledWith({
    action: "modCheck",
    id: "squoosh",
    reviewedPatch: "-a\n+b\n",
  });
  await screen.getByRole("button", { name: "Try in app" }).click();
  await vi.waitFor(() =>
    expect(source).toHaveBeenCalledWith({
      action: "editorPreview",
      id: "squoosh",
      reviewedPatch: "-a\n+b\n",
    }),
  );
  await expect
    .element(screen.getByText("Try the change in the app, then keep or cancel it."))
    .toBeVisible();
  expect(reload).toHaveBeenCalledWith("squoosh", expect.any(Function));
  if (choice === "Cancel") {
    await screen.getByRole("button", { name: "Cancel" }).click();
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(2));
    expect(source).toHaveBeenCalledWith({
      action: "editorDiscard",
      id: "squoosh",
      reviewedPatch: "-a\n+b\n",
    });
    expect(source).not.toHaveBeenCalledWith(expect.objectContaining({ action: "editorSave" }));
    return;
  }
  await screen.getByRole("button", { name: "Keep" }).click();
  await vi.waitFor(() =>
    expect(source).toHaveBeenCalledWith({ action: "editorSave", id: "squoosh" }),
  );
  await expect.element(screen.getByRole("dialog")).not.toBeInTheDocument();
});

it("shows why a link cannot be read and lets the person fix it", async () => {
  reset();
  source.mockRejectedValueOnce(
    new Error(
      "Error invoking remote method 'desktop:launcher-source': Error: No mod found at this link.",
    ),
  );
  await using screen = await mount();
  await screen.getByRole("button", { name: "Import mod" }).click();
  await screen.getByRole("textbox", { name: "GitHub mod URL" }).fill(link);
  await screen.getByRole("button", { name: "Preview" }).click();
  await expect.element(screen.getByRole("alert")).toHaveTextContent("No mod found at this link.");
  await expect.element(screen.getByRole("textbox", { name: "GitHub mod URL" })).toBeEnabled();
});

it("tries a mod written for another version after basic checks, without building on Cancel", async () => {
  reset();
  source.mockImplementation(async ({ action }) =>
    action === "modUrlPreview"
      ? { modUrl: preview("f".repeat(40)) }
      : action === "modCheck"
        ? { safety: { warnings: [], hosts: [], files: safety.files } }
        : action === "editorStageUrl"
          ? { patch: "-a\n+b\n" }
          : {},
  );
  await using screen = await mount();
  await screen.getByRole("button", { name: "Import mod" }).click();
  await screen.getByRole("textbox", { name: "GitHub mod URL" }).fill(link);
  await screen.getByRole("button", { name: "Preview" }).click();
  await expect
    .element(
      screen.getByText("Not tested on your version of Squoosh. You check it before keeping it."),
    )
    .toBeVisible();
  await expect
    .element(
      screen.getByText(/Not listed in Apps & Mods\. Only install mods from people you trust/),
    )
    .toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Get", exact: true })).toBeEnabled();
  await screen.getByRole("button", { name: "Get", exact: true }).click();
  await vi.waitFor(() =>
    expect(source).toHaveBeenCalledWith({
      action: "editorStageUrl",
      id: "squoosh",
      modUrl: link,
      reviewedDigest: "d".repeat(64),
      fit: true,
    }),
  );
  await expect.element(screen.getByRole("button", { name: "Try in app" })).toBeVisible();
  await screen.getByRole("button", { name: "Cancel" }).click();
  await vi.waitFor(() =>
    expect(source).toHaveBeenCalledWith({
      action: "editorDiscard",
      id: "squoosh",
      reviewedPatch: "-a\n+b\n",
    }),
  );
  expect(source).not.toHaveBeenCalledWith(expect.objectContaining({ action: "editorPreview" }));
});

it("uses the selected T3 bytes and never builds them without consent", async () => {
  reset();
  const item = preview(t3Guest.revision, "t3");
  source.mockImplementation(async ({ action }) =>
    action === "modUrlPreview"
      ? { modUrl: item }
      : action === "modCheck"
        ? { safety }
        : action === "apply"
          ? { patch: item.mod.patch }
          : {},
  );
  await using screen = await mount();
  await screen.getByRole("button", { name: "Import mod" }).click();
  await screen.getByRole("textbox", { name: "GitHub mod URL" }).fill(link);
  await screen.getByRole("button", { name: "Preview" }).click();
  await screen.getByRole("button", { name: "Get", exact: true }).click();
  await vi.waitFor(() =>
    expect(source).toHaveBeenCalledWith({
      action: "apply",
      id: "t3",
      modUrl: link,
      reviewedDigest: "d".repeat(64),
    }),
  );
  await expect.element(screen.getByText("Basic checks found things to know:")).toBeVisible();
  await screen.getByRole("button", { name: "Cancel" }).click();
  expect(openEditorMods).not.toHaveBeenCalled();
  expect(selectSourceMod).not.toHaveBeenCalled();
  expect(source).not.toHaveBeenCalledWith(expect.objectContaining({ action: "preview" }));
  await vi.waitFor(() =>
    expect(source).toHaveBeenCalledWith({ action: "discard", reviewedPatch: item.mod.patch }),
  );
});

it("names the app by its display name and never shows a raw app id", async () => {
  reset();
  source.mockResolvedValue({ modUrl: preview("f".repeat(40), "madeupapp") });
  await using screen = await mount();
  await screen.getByRole("button", { name: "Import mod" }).click();
  await screen.getByRole("textbox", { name: "GitHub mod URL" }).fill(link);
  await screen.getByRole("button", { name: "Preview" }).click();
  await expect.element(screen.getByText(/isn’t available on this computer/)).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Get", exact: true })).toBeDisabled();
  expect(document.body.textContent).not.toContain("madeupapp");
  expect(document.body.textContent).toContain("by Example");
  await screen.getByRole("button", { name: "Back" }).click();
  source.mockResolvedValue({ modUrl: preview() });
  await screen.getByRole("button", { name: "Preview" }).click();
  await expect.element(screen.getByText("for Squoosh", { exact: false })).toBeVisible();
  expect(document.body.textContent).not.toContain("squoosh");
});

const conflict = () =>
  new Error(
    "Error invoking remote method 'desktop:launcher-source': Error: This mod does not apply cleanly to your copy.",
  );
async function importClicked(screen: Awaited<ReturnType<typeof mount>>) {
  await screen.getByRole("button", { name: "Import mod" }).click();
  await screen.getByRole("textbox", { name: "GitHub mod URL" }).fill(link);
  await screen.getByRole("button", { name: "Preview" }).click();
  await screen.getByRole("button", { name: "Get", exact: true }).click();
}

it("adapts a same-version mod that conflicts with edits already in the app, after trying it plain", async () => {
  reset();
  checker.enabled = true;
  let stages = 0;
  source.mockImplementation(async (request: { action: string; fitPatch?: string }) =>
    request.action === "modUrlPreview"
      ? { modUrl: preview() }
      : request.action === "editorStageUrl"
        ? ++stages === 1
          ? Promise.reject(conflict())
          : { patch: "-a\n+b\n" }
        : request.action === "modFitSource"
          ? { fitSource: { patch: "x\n", files: [{ path: "src/a.ts", content: "old" }] } }
          : request.action === "modCheck"
            ? { safety }
            : {},
  );
  await using screen = await mount();
  await importClicked(screen);
  // Plain first with no adaptation consent, then one consented retry carrying the fitted patch.
  await vi.waitFor(() =>
    expect(source).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "editorStageUrl",
        fit: true,
        fitPatch: expect.any(String),
      }),
    ),
  );
  const staged = source.mock.calls.flatMap(([request]) =>
    request.action === "editorStageUrl" ? [request] : [],
  );
  expect(staged).toHaveLength(2);
  expect(staged[0]).not.toMatchObject({ fit: true });
  expect(staged[1]).toMatchObject({ fit: true, fitPatch: expect.any(String) });
  expect(confirmConsent).toHaveBeenCalledTimes(1);
  expect(confirmConsent.mock.calls[0]?.[0]).toContain("src/a.ts");
  expect(checker.calls).toEqual(["mod-fit"]);
  await screen.getByRole("button", { name: "Cancel" }).click();
});

it("shows a translated withdrawal outside the install chat after Get closes the dialog", async () => {
  reset();
  await using _english = { [Symbol.asyncDispose]: () => setLocale("en") };
  using toast = vi.spyOn(toastManager, "add");
  source.mockImplementation(async ({ action }: { action: string }) => {
    if (action === "modUrlPreview") return { modUrl: preview() };
    if (action === "editorStageUrl") {
      await setLocale("fr");
      await getMessages();
      throw new Error(
        "Error invoking remote method 'desktop:launcher-source': LauncherPackageError: This mod was blocked and can’t be installed.",
      );
    }
    return {};
  });
  await using screen = await render(
    <>
      <GitHubModImport />
      <ModChatStatus environmentId="local" threadId="install" />
    </>,
  );
  await importClicked(screen);
  const title = "Ce mod a été bloqué et ne peut pas être installé.";
  await expect.element(screen.getByRole("alert")).toHaveTextContent(title);
  expect(toast).toHaveBeenCalledWith(expect.objectContaining({ type: "error", title }));
  expect(document.body.textContent).not.toContain("LauncherPackageError");
});

it("explains the unavailable check when a conflicting mod has no checker to adapt it", async () => {
  reset();
  source.mockImplementation(async ({ action }: { action: string }) =>
    action === "modUrlPreview"
      ? { modUrl: preview() }
      : action === "editorStageUrl"
        ? Promise.reject(conflict())
        : {},
  );
  await using screen = await mount();
  await importClicked(screen);
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent(
      "This mod conflicts with your copy. Connect Claude to help resolve the conflict.",
    );
  expect(source).not.toHaveBeenCalledWith(expect.objectContaining({ action: "modFitSource" }));
  expect(confirmConsent).not.toHaveBeenCalled();
  expect(checker.calls).toEqual([]);
});

it.each([false, true])(
  "carries the AI verdict to the built step without sending the same patch twice (clean %s)",
  async (clean) => {
    reset();
    checker.clean = clean;
    const result = clean
      ? /AI found no obvious security issues in the code/
      : /Claude checked it: Minor note/;
    checker.enabled = true;
    source.mockImplementation(async ({ action }: { action: string }) =>
      action === "modUrlPreview"
        ? { modUrl: preview() }
        : action === "editorStageUrl"
          ? { patch: "-a\n+b\n" }
          : action === "modCheck"
            ? { safety: { warnings: [], hosts: [], files: [] } }
            : action === "editorPreview"
              ? { previewing: true }
              : action === "editorReview"
                ? { patch: "-a\n+b\n" }
                : action === "editorSave"
                  ? { saved: true, previewing: false }
                  : {},
    );
    await using screen = await mount();
    await importClicked(screen);
    await expect.element(screen.getByRole("button", { name: "Try in app" })).toBeVisible();
    await screen.getByRole("button", { name: "Check with Claude" }).click();
    await expect.element(screen.getByText(result)).toBeVisible();
    await screen.getByRole("button", { name: "Try in app" }).click();
    await expect
      .element(screen.getByText("Try the change in the app, then keep or cancel it."))
      .toBeVisible();
    await expect.element(screen.getByText(result)).toBeVisible();
    expect(checker.calls).toEqual(["mod-check"]);
    await screen.getByRole("button", { name: "Keep" }).click();
    await vi.waitFor(() =>
      expect(source).toHaveBeenCalledWith({ action: "editorSave", id: "squoosh" }),
    );
    expect(checker.calls).toEqual(["mod-check"]);
  },
);

it("uses the file import title for a regular ZIP", async () => {
  reset();
  source.mockResolvedValue({ modUrl: { ...preview(), source: { repo: "", url: "" } } });
  await using screen = await mount();
  await screen.getByRole("button", { name: "Import mod" }).click();
  await screen.getByRole("button", { name: "Choose ZIP" }).click();
  await expect
    .element(screen.getByRole("heading", { name: "Import mod", exact: true }))
    .toBeVisible();
});

it("credits a ZIP author without treating the name as a GitHub account", async () => {
  reset();
  source.mockResolvedValue({
    fullSource: {
      reviewId: "f".repeat(32),
      appRevision: "a".repeat(40),
      repo: "upstream/other-editor",
      app: "other-editor",
      title: "Server change",
      summary: "Changes the server.",
      author: "Maya Chen",
      files: ["server/main.ts"],
      notes: [],
      source: { repo: "", url: "" },
    },
  });
  await using screen = await mount();
  await screen.getByRole("button", { name: "Import mod" }).click();
  await screen.getByRole("button", { name: "Choose ZIP" }).click();
  await expect.element(screen.getByText(/by Maya Chen/)).toBeVisible();
  await expect.element(screen.getByRole("link", { name: /Maya/ })).not.toBeInTheDocument();
  await expect.element(screen.getByText(/trust the person who shared/)).toBeVisible();
});

it.each([true, false])(
  "reviews a whole-app change and scopes cancellation to its transfer (cancel %s)",
  async (cancel) => {
    reset();
    const review = {
      reviewId: "f".repeat(32),
      appRevision: "a".repeat(40),
      repo: "upstream/other-editor",
      app: "other-editor",
      title: "Server change",
      summary: "Changes the server.",
      author: "example",
      files: ["server/main.ts", "package.json"],
      notes: ["package.json: changes startup, dependencies or build settings"],
      source: { repo: "someone/other-editor", url: "https://github.com/someone/other-editor" },
    };
    const transfer = Promise.withResolvers<void>();
    source.mockImplementation(async ({ action }) =>
      action === "modUrlPreview"
        ? { fullSource: review }
        : action === "modFullSourceRun"
          ? cancel
            ? transfer.promise.then(() => ({ setupIssue: "cancelled" }))
            : { fullSourceRun: { outcome: "source", folder: "/Users/me/Agent Native Source/x" } }
          : {},
    );
    await using screen = await mount();
    await screen.getByRole("button", { name: "Import mod" }).click();
    await screen.getByRole("textbox", { name: "GitHub mod URL" }).fill(link);
    await screen.getByRole("button", { name: "Preview" }).click();
    await expect.element(screen.getByText("Server change")).toBeVisible();
    await expect
      .element(screen.getByRole("link", { name: "@someone" }))
      .toHaveAttribute("href", "https://github.com/someone");
    await expect
      .element(screen.getByText(/This code hasn’t been independently reviewed/))
      .toBeVisible();
    await screen.getByRole("button", { name: "About community code" }).hover();
    await expect
      .element(screen.getByText(/Community code can change any part of the app/))
      .toBeVisible();
    const details = screen.getByRole("button", { name: "Details" });
    const heading = screen.getByText("Found in the changes:");
    const finding = screen.getByText(/changes startup, dependencies/);
    await expect.element(heading).not.toBeInTheDocument();
    await expect.element(finding).not.toBeInTheDocument();
    await details.click();
    await expect.element(screen.getByText("server/main.ts")).toBeVisible();
    await expect.element(heading).toBeVisible();
    await expect.element(finding).toBeVisible();
    await details.click();
    await expect.element(heading).not.toBeInTheDocument();
    await expect.element(finding).not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("link", { name: /upstream\/other-editor/ }))
      .toHaveAttribute(
        "href",
        "https://github.com/upstream/other-editor/tree/" + review.appRevision,
      );
    await screen.getByRole("button", { name: "Get", exact: true }).click();
    await vi.waitFor(() =>
      expect(source).toHaveBeenCalledWith({
        action: "modFullSourceRun",
        reviewedDigest: review.reviewId,
        requestId: expect.any(String),
      }),
    );
    if (cancel) {
      const request = source.mock.calls.find(([input]) => input.action === "modFullSourceRun")?.[0];
      await screen.getByRole("button", { name: "Cancel", exact: true }).click();
      expect(source).toHaveBeenCalledWith({ action: "cancelOpen", requestId: request.requestId });
      transfer.resolve();
    }
    // The editor's own install path is never used for it.
    expect(source).not.toHaveBeenCalledWith(expect.objectContaining({ action: "editorStageUrl" }));
  },
);

it.each(["blocked", "declined", "unverified", "failed"])(
  "keeps the trial on a %s reopen and flags an incomplete restore",
  async (outcome) => {
    reset();
    source.mockImplementation(async ({ action }) =>
      action === "modUrlPreview"
        ? { modUrl: preview() }
        : action === "modCheck"
          ? { safety }
          : action === "editorStageUrl"
            ? { patch: "-a\n+b\n" }
            : action === "editorPreview"
              ? { previewing: true }
              : {},
    );
    reload
      .mockResolvedValueOnce(outcome)
      .mockResolvedValueOnce("reopened")
      .mockResolvedValueOnce(outcome);
    await using screen = await mount();
    await importClicked(screen);
    await screen.getByRole("button", { name: "Try in app" }).click();
    await expect
      .element(screen.getByText(/Save your work, then close and reopen Squoosh/))
      .toBeVisible();
    expect(source).not.toHaveBeenCalledWith(expect.objectContaining({ action: "editorDiscard" }));
    await screen.getByRole("button", { name: "Try again" }).click();
    await expect.element(screen.getByRole("button", { name: "Keep" })).toBeVisible();
    await screen.getByRole("button", { name: "Cancel" }).click();
    await expect.element(screen.getByText(/The cancelled mod may still be running/)).toBeVisible();
    expect(notifyReopen).toHaveBeenCalledWith([
      { appId: "squoosh", id: "cancelled-trial", update: true },
    ]);
    await screen.getByRole("button", { name: "Close" }).click();
  },
);

it("restores an app opened by hand after Try", async () => {
  reset();
  source.mockImplementation(async ({ action }) =>
    action === "modUrlPreview"
      ? { modUrl: preview() }
      : action === "modCheck"
        ? { safety }
        : action === "editorStageUrl"
          ? { patch: "-a\n+b\n" }
          : action === "editorPreview"
            ? { previewing: true }
            : {},
  );
  await using screen = await mount();
  await importClicked(screen);
  tabs.mockReturnValueOnce([]);
  await screen.getByRole("button", { name: "Try in app" }).click();
  await expect.element(screen.getByRole("button", { name: "Keep" })).toBeVisible();
  expect(reload).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Cancel" }).click();
  await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
});

it.each(["focus", "Keep", "decline reopen"])(
  "restores a withdrawn trial on %s without a restart",
  async (route) => {
    reset();
    const patch = "-a\n+b\n";
    let blocked = false;
    source.mockImplementation(async ({ action }) => {
      switch (action) {
        case "modUrlPreview":
          return { modUrl: preview() };
        case "editorStageUrl":
        case "editorReview":
          return { patch };
        case "modCheck":
          return { safety };
        case "editorPreview":
          return { previewing: true };
        case "modTrialBlocked":
          return { blocked };
        case "editorSave":
          throw new Error("This mod was blocked and can’t be installed.");
        default:
          return {};
      }
    });
    reload
      .mockResolvedValueOnce("reopened")
      .mockResolvedValueOnce(route === "decline reopen" ? "declined" : "reopened");
    await using screen = await mount();
    await importClicked(screen);
    await screen.getByRole("button", { name: "Try in app" }).click();
    const keep = screen.getByRole("button", { name: "Keep" });
    await expect.element(keep).toBeVisible();
    blocked = true;
    if (route === "focus") window.dispatchEvent(new Event("focus"));
    else await keep.click();
    await vi.waitFor(() =>
      expect(source).toHaveBeenCalledWith({
        action: "editorDiscard",
        id: "squoosh",
        reviewedPatch: patch,
      }),
    );
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(2));
    if (route === "decline reopen") {
      expect(notifyReopen).toHaveBeenCalled();
      await expect
        .element(screen.getByText(/The cancelled mod may still be running/))
        .toBeVisible();
    }
    if (route === "focus")
      expect(source).not.toHaveBeenCalledWith(expect.objectContaining({ action: "editorSave" }));
    await expect.element(screen.getByRole("alert").filter({ hasText: /blocked/ })).toBeVisible();
    await screen.getByRole("button", { name: "Close" }).click();
    source.mockClear();
    window.dispatchEvent(new Event("focus"));
    expect(source).not.toHaveBeenCalledWith(expect.objectContaining({ action: "modTrialBlocked" }));
  },
);

it("reports the exact mod from the chat when two folders share a commit", async () => {
  reset();
  const revision = "c".repeat(40);
  const repo = "example/mods";
  const publicMods = ["First", "Second"].map((title) => ({
    id: title.toLowerCase(),
    digest: title,
    repo,
    revision,
    path: "mods/" + title.toLowerCase(),
    mod: { ...preview().mod, name: title },
    listing: {
      title,
      summary: "Shorten the label",
      screenshots: [],
      extras: { icon: title === "First" ? 123 : "🎯" },
    },
  }));
  source.mockImplementation(async ({ action }) => {
    if (action === "modDirectory") return { publicMods };
    if (action === "editorStageCommunity") return { patch: "-old\n+new" };
    if (action === "modCheck") return { safety };
    return {};
  });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <CommunityMods query="" />
      <section aria-label="Install chat">
        <ModChatStatus environmentId="local" threadId="install" />
      </section>
    </GTProvider>,
  );
  await screen.getByRole("button", { name: "Get Second" }).click();
  const chat = screen.getByRole("region", { name: "Install chat" });
  await chat.getByRole("button", { name: "Report", exact: true }).click();
  const form = page.getByRole("dialog", { name: "What is wrong with this mod?" });
  await form.getByRole("textbox").fill("Wrong files");
  await form.getByRole("button", { name: "Send report" }).click();
  await expect.element(chat.getByText("Report sent.")).toBeVisible();
  await chat.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(source).toHaveBeenCalledWith({
    action: "modReport",
    repo,
    revision,
    receiptId: "second",
    reason: "Wrong files",
  });
});
