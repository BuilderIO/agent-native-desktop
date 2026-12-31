import "~/index.css";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { ModReopenNotice } from "./ModReopenNotice";
import type { ReviewedMod } from "./useReviewedMods";

vi.mock("@tanstack/react-router", async (load) => ({
  ...(await load<typeof import("@tanstack/react-router")>()),
  useRouter: () => ({}),
}));
vi.mock("./library", () => ({
  t3App: { id: "t3" },
  didReloadT3: vi.fn(),
  useLibrary: () => ({
    tabs: [{ app: { id: "excalidraw", name: "Excalidraw" }, pendingMods: new Set(["a"]) }],
  }),
}));
vi.mock("./reopenEditor", () => ({ reopenEditor: vi.fn() }));
vi.mock("./localModRefresh", () => ({ useLocalModRefresh: () => undefined }));
vi.mock("./sourceClient", () => ({ source: vi.fn() }));

const mod = (id: string, phase: ReviewedMod["phase"]): ReviewedMod => ({
  id,
  appId: "excalidraw",
  name: id,
  description: id,
  installed: phase === "installed",
  canUndo: false,
  phase,
});
const view = (items: ReviewedMod[]) => (
  <GTProvider translations={{ en: {} }} locale="en">
    <ModReopenNotice appId="excalidraw" items={items} />
  </GTProvider>
);

it("says nothing while another mod for the app is still installing", async () => {
  await using screen = await render(view([mod("a", "installed"), mod("b", "waiting")]));
  expect(screen.container.textContent).toBe("");
  await screen.rerender(view([mod("a", "installed"), mod("b", "building")]));
  expect(screen.container.textContent).toBe("");
});

it("asks to reopen with a short line and a primary button once the batch has settled", async () => {
  await using screen = await render(view([mod("a", "installed"), mod("b", "installed")]));
  await expect
    .element(screen.getByText("Updates applied. Reopen Excalidraw to use them."))
    .toBeVisible();
  expect(screen.container.textContent).not.toContain("Save your work");
  await expect.element(screen.getByRole("button", { name: "Reopen" })).toBeVisible();
});

it("shows unified batch progress during work and mixed outcomes with an expandable list and one Reopen at rest", async () => {
  const first: ReviewedMod = {
    ...mod("a", "installed"),
    name: "Code window",
    reopenRequired: true,
  };
  const second: ReviewedMod = { ...mod("b", "building"), name: "Fixed Dark Mode" };
  const third: ReviewedMod = { ...mod("c", "waiting"), name: "Grid Snap" };
  await using screen = await render(view([first, second, third]));
  await expect.element(screen.getByText("Installing 2 of 3")).toBeVisible();
  expect(screen.getByRole("button", { name: "Reopen" }).query()).toBeNull();

  await screen.rerender(
    view([
      first,
      { ...second, installed: true, phase: "installed", reopenRequired: true },
      { ...third, phase: "failed", failure: { kind: "conflict" } },
    ]),
  );
  await expect.element(screen.getByText("2 installed · 1 needs attention")).toBeVisible();
  expect(screen.getByRole("button", { name: "Reopen" }).elements()).toHaveLength(1);
  expect(screen.getByText("Grid Snap").query()).toBeNull();
  await screen.getByRole("button", { name: "Show mods" }).click();
  await expect.element(screen.getByText("Code window")).toBeVisible();
  await expect.element(screen.getByText("Fixed Dark Mode")).toBeVisible();
  await expect.element(screen.getByText("Grid Snap")).toBeVisible();
  await expect.element(screen.getByText("Needs attention")).toBeVisible();
});

const batch = (items: ReviewedMod[], retry = vi.fn(), install = vi.fn()) => (
  <GTProvider translations={{ en: {} }} locale="en">
    <ModReopenNotice
      appId="excalidraw"
      controller={{
        items,
        busy: false,
        canRetry: true,
        retry,
        install,
        update: vi.fn(),
        remove: vi.fn(),
        undo: vi.fn(),
        refresh: vi.fn(),
        cancel: vi.fn(),
      }}
    />
  </GTProvider>
);

it("keeps an unrelated pending change out of an all-failed batch", async () => {
  const adaptationChat = {
    environmentId: EnvironmentId.make("local"),
    threadId: ThreadId.make("install"),
  };
  const failed = ["links", "backlinks"].map((id) => ({
    adaptationChat,
    ...mod(id, "failed"),
    failure: { kind: "app-update-required" as const },
    installChat: true,
  }));
  await using screen = await render(batch(failed));
  await expect.element(screen.getByText("2 need attention")).toBeVisible();
  expect(screen.getByRole("button", { name: "Reopen" }).query()).toBeNull();
  await screen.getByRole("button", { name: "Show mods" }).click();
  expect(screen.getByText("Update the app before installing mods.").elements()).toHaveLength(2);
  expect(screen.getByRole("button", { name: "Continue in chat" }).elements()).toHaveLength(2);
});

it("keeps a failed install recoverable in the expanded batch after rows change order", async () => {
  const retry = vi.fn();
  const install = vi.fn();
  const failed: ReviewedMod = {
    ...mod("grid", "failed"),
    name: "Grid Snap",
    installChat: true,
    failure: { kind: "conflict" },
  };
  const other = { ...mod("dark", "installed"), reopenRequired: true };
  await using screen = await render(batch([other, failed], retry, install));
  await screen.getByRole("button", { name: "Show mods" }).click();
  await expect.element(screen.getByText(/This mod overlaps another one/)).toBeVisible();
  await screen.rerender(batch([failed, other], retry, install));
  expect(retry).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Retry Grid Snap" }).click();
  expect(retry).toHaveBeenCalledExactlyOnceWith("grid");
  expect(install).not.toHaveBeenCalled();
});
