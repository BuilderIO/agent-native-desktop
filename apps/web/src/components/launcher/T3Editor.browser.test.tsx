import { page } from "vite-plus/test/browser";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { setEditor, toggleDrawer, useLibrary } from "./library";
import { T3Editor } from "./T3Editor";
import type { SourceMod } from "./sourceClient";

const mocks = vi.hoisted(() => ({
  chat: vi.fn(async (_path: string, _prompt: string) => {}),
  confirm: vi.fn(async (_message: string) => true),
  call: vi.fn(
    async (_request: { action: string; reviewedPatch?: string; mod?: SourceMod }) =>
      ({}) as Record<string, unknown>,
  ),
}));
vi.mock("./sourceClient", () => ({ hasSource: true, source: mocks.call }));
vi.mock("./useSourceChat", () => ({ useSourceChat: () => mocks.chat }));
vi.mock("~/confirmDialog", () => ({ requestConfirmDialog: mocks.confirm }));

const starter: SourceMod = {
  version: 1,
  base: "a".repeat(40),
  app: "t3",
  name: "Compact rows",
  instructions: "Show each sidebar thread card on a single line.",
  patch: "index 1234567..abc1234 100644\n+compact",
};
const applied = "index 123456789..abc123456 100644\n+compact";
const button = (name: string) => page.getByRole("button", { name, exact: true });

function Surface() {
  const { drawer, sideChat } = useLibrary();
  return (
    <GTProvider translations={{ en: {} }} locale="en">
      <T3Editor visible drawer={drawer} />
      {sideChat && !drawer ? (
        <button type="button" onClick={toggleDrawer}>
          Reopen mods
        </button>
      ) : null}
    </GTProvider>
  );
}

function edition() {
  const state = {
    prepared: false,
    previewing: false,
    patch: "",
    savedPatch: "",
    afterApply: applied,
    location: "",
  };
  mocks.call.mockImplementation(async ({ action }) => {
    switch (action) {
      case "prepare":
        state.prepared = true;
        return { workspace: "/managed/app" };
      case "catalog":
        return { mods: [starter], location: "/private/local-mods" };
      case "import":
        return { item: { ...starter, name: "Imported mod" } };
      case "review":
        return { patch: state.patch, savedPatch: state.savedPatch };
      case "apply":
        state.prepared = true;
        state.patch = state.afterApply;
        return { patch: state.patch };
      case "preview":
        state.previewing = true;
        break;
      case "save":
        state.savedPatch = state.patch;
        state.patch = "";
        state.previewing = false;
        break;
      case "discard":
        state.patch = "";
        state.previewing = false;
        break;
      case "rollback":
        state.savedPatch = "";
        break;
      case "submit":
        return { location: state.location };
    }
    return {
      prepared: state.prepared,
      saved: !!state.savedPatch,
      canRollback: !!state.savedPatch,
      previewing: state.previewing,
    };
  });
  return state;
}

function setupDrawer() {
  vi.clearAllMocks();
  setEditor("t3");
  toggleDrawer();
  return {
    [Symbol.dispose]() {
      setEditor(null);
    },
  };
}

it("browses without preparing source and only builds on explicit confirmation", async () => {
  const state = edition();
  using _drawer = setupDrawer();
  await using screen = await render(<Surface />);
  await expect.element(button("Get Compact rows")).toBeVisible();
  expect(screen.container.querySelector("textarea")).toBeNull();
  expect(screen.container.textContent).not.toContain("/private/local-mods");
  expect(mocks.call).not.toHaveBeenCalledWith({ action: "prepare" });
  await button("Get Compact rows").click();
  await expect.element(screen.getByText("View code")).toBeVisible();
  expect(screen.container.querySelector("details")?.open).toBe(false);
  expect(mocks.call).not.toHaveBeenCalledWith(expect.objectContaining({ action: "apply" }));
  await screen.getByText("View code").click();
  await expect.element(screen.getByText(/\+compact/)).toBeVisible();
  await button("Build preview").click();
  await expect.element(button("Keep")).toBeVisible();
  expect(mocks.call).toHaveBeenCalledWith({ action: "apply", mod: starter });
  expect(mocks.call).toHaveBeenCalledWith({ action: "preview", reviewedPatch: applied });
  expect(state.savedPatch).toBe("");
  await button("Keep").click();
  await expect.element(button("Share mod")).toBeVisible();
  expect(state.savedPatch).toBe(applied);
  await button("Roll back").click();
  expect(mocks.confirm).toHaveBeenCalledOnce();
  await expect.element(button("Share mod")).not.toBeInTheDocument();
});

it("keeps prior edits intact and requires another review if the patch changed", async () => {
  const state = edition();
  state.patch = "existing work";
  using _drawer = setupDrawer();
  await using screen = await render(<Surface />);
  await button("Compact rows").click();
  await button("Build preview").click();
  await expect.element(screen.getByText(/You have unsaved changes/)).toBeVisible();
  expect(mocks.call).not.toHaveBeenCalledWith(expect.objectContaining({ action: "apply" }));
  expect(state.patch).toBe("existing work");
  mocks.confirm.mockResolvedValueOnce(false);
  await button("Discard").click();
  expect(mocks.call).not.toHaveBeenCalledWith({ action: "discard" });
  expect(state.patch).toBe("existing work");
  await button("Discard").click();
  state.afterApply = "an unexpected change";
  await button("Compact rows").click();
  await button("Build preview").click();
  await expect.element(screen.getByText(/The changes differ/)).toBeVisible();
  expect(mocks.call).not.toHaveBeenCalledWith(expect.objectContaining({ action: "preview" }));
  await button("Build preview").click();
  expect(mocks.call).toHaveBeenCalledWith({ action: "preview", reviewedPatch: state.afterApply });
  await button("Discard").click();
  await expect.element(button("Make your own mod")).toBeVisible();
  expect(state.patch).toBe("");
});

it("opens a blank managed chat and can return to preview agent changes", async () => {
  const state = edition();
  using _drawer = setupDrawer();
  await using screen = await render(<Surface />);
  await button("Make your own mod").click();
  await expect.element(button("Reopen mods")).toBeVisible();
  expect(mocks.chat).toHaveBeenCalledExactlyOnceWith("/managed/app", "");
  expect(screen.container.querySelector("aside")).toBeNull();
  state.patch = "my reviewed diff";
  await button("Reopen mods").click();
  await button("Review changes").click();
  expect(mocks.call).not.toHaveBeenCalledWith(expect.objectContaining({ action: "preview" }));
  await button("Build preview").click();
  await expect.element(button("Keep")).toBeVisible();
  expect(mocks.call).toHaveBeenCalledWith({ action: "preview", reviewedPatch: state.patch });
});

it("imports into review and passes a selected mod to the agent without applying it", async () => {
  edition();
  using _drawer = setupDrawer();
  await using screen = await render(<Surface />);
  await screen.getByText("Advanced").click();
  await button("Import file").click();
  await expect.element(screen.getByText("Imported mod")).toBeVisible();
  await button("Adapt with agent").click();
  await expect.element(button("Reopen mods")).toBeVisible();
  expect(mocks.chat).toHaveBeenCalledExactlyOnceWith("/managed/app", starter.instructions);
  expect(mocks.call).not.toHaveBeenCalledWith(expect.objectContaining({ action: "apply" }));
});

it("shares saved changes for review only after receiving a review location", async () => {
  const state = edition();
  state.savedPatch = "saved diff";
  state.patch = "private unsaved edits";
  using _drawer = setupDrawer();
  await using screen = await render(<Surface />);
  await button("Share mod").click();
  await expect.element(button("Submit for review")).toBeDisabled();
  expect(screen.container.querySelector("details")?.open).toBe(false);
  await page.getByRole("textbox", { name: "Name" }).fill("Tidy threads");
  await page.getByRole("textbox", { name: "Description" }).fill("Fit more threads.");
  await screen.getByText("Advanced").click();
  await screen.getByText("View code").click();
  await expect.element(screen.getByText("saved diff")).toBeVisible();
  expect(screen.container.textContent).not.toContain(state.patch);
  await button("Export file").click();
  const mod = expect.objectContaining({
    name: "Tidy threads",
    instructions: "Fit more threads.",
    patch: "saved diff",
  });
  expect(mocks.call).toHaveBeenCalledWith({ action: "export", mod });
  await button("Submit for review").click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("Could not submit. Check your GitHub connection and team access.");
  state.location = "https://review.example/1";
  await button("Submit for review").click();
  await expect.element(screen.getByText("Submitted for review")).toBeVisible();
  expect(mocks.call).toHaveBeenCalledWith({ action: "submit", mod });
  expect(screen.container.textContent).not.toContain(state.location);
  expect(state.patch).toBe("private unsaved edits");
});
