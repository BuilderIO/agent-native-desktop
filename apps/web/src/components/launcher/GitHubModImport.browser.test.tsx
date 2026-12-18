import { editorSourceById } from "@agent-native/shell/editorSources";
import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { GitHubModImport } from "./GitHubModImport";

const { source } = vi.hoisted(() => ({ source: vi.fn() }));
vi.mock("./sourceClient", async (original) => ({
  ...(await original<typeof import("./sourceClient")>()),
  source,
  hasSource: true,
  hasT3: true,
}));
const openEditorMods = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("./library", async (original) => ({
  ...(await original<typeof import("./library")>()),
  openEditorMods,
}));

const link = "https://github.com/example/compact";
function preview(base = editorSourceById("squoosh")!.revision) {
  return {
    digest: "d".repeat(64),
    title: "Compact label",
    summary: "Shorten the compress header label.",
    files: ["src/client/lazy-app/Compress/index.tsx"],
    author: "Example",
    source: { repo: "example/compact", url: link + "/tree/main" },
    mod: {
      version: 1,
      app: "squoosh",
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
    </GTProvider>,
  );
}

function reset() {
  source.mockReset();
  openEditorMods.mockClear();
}

it("previews a GitHub mod, then stages exactly what was previewed", async () => {
  reset();
  source.mockImplementation(async ({ action }) =>
    action === "modUrlPreview" ? { modUrl: preview() } : { patch: "-a\n+b\n" },
  );
  await using screen = await mount();
  await screen.getByRole("button", { name: "Import mod" }).click();
  const input = screen.getByRole("textbox", { name: "GitHub mod URL" });
  await input.fill(link);
  await screen.getByRole("button", { name: "Preview" }).click();
  expect(source).toHaveBeenCalledWith({ action: "modUrlPreview", modUrl: link });
  await expect.element(screen.getByText("Compact label")).toBeVisible();
  await expect.element(screen.getByText("for Squoosh", { exact: false })).toBeVisible();
  await expect.element(screen.getByText("Changes 1 file")).toBeVisible();
  await expect.element(screen.getByText(/isn’t listed in the Store/)).toBeVisible();
  await expect
    .element(screen.getByRole("link", { name: /example\/compact/ }))
    .toHaveAttribute("href", link + "/tree/main");
  await screen.getByRole("button", { name: "Install" }).click();
  expect(source).toHaveBeenLastCalledWith({
    action: "editorStageUrl",
    id: "squoosh",
    modUrl: link,
    reviewedDigest: "d".repeat(64),
  });
  expect(openEditorMods).toHaveBeenCalledTimes(1);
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
  await expect.element(screen.getByText(/different version of/)).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Install" })).toBeDisabled();
  await screen.getByRole("button", { name: "Back" }).click();
  await expect.element(screen.getByRole("textbox", { name: "GitHub mod URL" })).toBeEnabled();
});
