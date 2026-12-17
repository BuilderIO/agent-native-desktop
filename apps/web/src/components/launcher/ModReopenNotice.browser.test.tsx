import "~/index.css";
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
