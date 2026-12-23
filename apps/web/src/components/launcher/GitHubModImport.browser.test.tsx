import "../../../test/storeAgent";
import { editorSourceById } from "@agent-native/shell/editorSources";
import { t3Guest } from "@agent-native/shell/t3Guest";
import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { ModChatStatus } from "./ModActivity";
import { GitHubModImport } from "./GitHubModImport";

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
  acquireForMod: async () => true,
  isAppInstalled: () => true,
  syncInstalledSourceApp: async () => {},
  selectSourceMod,
}));

const link = "https://github.com/example/compact";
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
  openEditorMods.mockClear();
  selectSourceMod.mockClear();
}

it("previews a GitHub mod, then stages exactly what was previewed", async () => {
  reset();
  source.mockImplementation(async ({ action }) =>
    action === "modUrlPreview"
      ? { modUrl: preview() }
      : action === "editorPreview"
        ? { previewing: true }
        : action === "editorSave"
          ? { saved: true, previewing: false }
          : { patch: "-a\n+b\n" },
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
  await screen.getByRole("button", { name: "Install" }).click();
  await vi.waitFor(() =>
    expect(source).toHaveBeenLastCalledWith({
      action: "editorStageUrl",
      id: "squoosh",
      modUrl: link,
      reviewedDigest: "d".repeat(64),
    }),
  );
  expect(openEditorMods).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Build preview" }).click();
  expect(source).toHaveBeenLastCalledWith({
    action: "editorPreview",
    id: "squoosh",
    reviewedPatch: "-a\n+b\n",
  });
  await screen.getByRole("button", { name: "Keep" }).click();
  await vi.waitFor(() =>
    expect(source).toHaveBeenLastCalledWith({ action: "editorSave", id: "squoosh" }),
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

it("refuses to install a mod written for another version of its app", async () => {
  reset();
  source.mockResolvedValue({ modUrl: preview("f".repeat(40)) });
  await using screen = await mount();
  await screen.getByRole("button", { name: "Import mod" }).click();
  await screen.getByRole("textbox", { name: "GitHub mod URL" }).fill(link);
  await screen.getByRole("button", { name: "Preview" }).click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent(
      "This mod was made for a different version of Squoosh, so it can’t be installed yet.",
    );
  await expect.element(screen.getByText(/Not listed in Apps & Mods/)).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Install" })).toBeDisabled();
  await screen.getByRole("button", { name: "Back" }).click();
  await expect.element(screen.getByRole("textbox", { name: "GitHub mod URL" })).toBeEnabled();
});

it("uses the selected T3 bytes and never builds them without consent", async () => {
  reset();
  const item = preview(t3Guest.revision, "t3");
  source.mockResolvedValueOnce({ modUrl: item }).mockResolvedValue({ patch: item.mod.patch });
  await using screen = await mount();
  await screen.getByRole("button", { name: "Import mod" }).click();
  await screen.getByRole("textbox", { name: "GitHub mod URL" }).fill(link);
  await screen.getByRole("button", { name: "Preview" }).click();
  await screen.getByRole("button", { name: "Install" }).click();
  await vi.waitFor(() => expect(source).toHaveBeenCalledWith({ action: "apply", mod: item.mod }));
  await screen.getByRole("button", { name: "Cancel" }).click();
  expect(openEditorMods).not.toHaveBeenCalled();
  expect(selectSourceMod).not.toHaveBeenCalled();
  expect(source).toHaveBeenCalledTimes(2);
});

it("names the app by its display name and never shows a raw app id", async () => {
  reset();
  source.mockResolvedValue({ modUrl: preview("f".repeat(40), "madeupapp") });
  await using screen = await mount();
  await screen.getByRole("button", { name: "Import mod" }).click();
  await screen.getByRole("textbox", { name: "GitHub mod URL" }).fill(link);
  await screen.getByRole("button", { name: "Preview" }).click();
  await expect.element(screen.getByText(/isn’t available on this computer/)).toBeVisible();
  expect(document.body.textContent).not.toContain("madeupapp");
  expect(document.body.textContent).toContain("by Example");
  await screen.getByRole("button", { name: "Back" }).click();
  source.mockResolvedValue({ modUrl: preview() });
  await screen.getByRole("button", { name: "Preview" }).click();
  await expect.element(screen.getByText("for Squoosh", { exact: false })).toBeVisible();
  expect(document.body.textContent).not.toContain("squoosh");
});
