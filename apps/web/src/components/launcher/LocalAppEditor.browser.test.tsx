import { GTProvider } from "gt-react";
import { use } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import { enableLauncherPreview, LauncherSideChatContext } from "~/lib/appLauncher";
import { TooltipProvider } from "../ui/tooltip";
import { LauncherHome } from "./LauncherHome";
import { LauncherSurface } from "./LauncherSurface";
import { closeEditor } from "./library";
import "~/index.css";

const mocks = vi.hoisted(() => ({
  source: vi.fn(
    async (_request: { action: string; id?: string }) => ({}) as Record<string, unknown>,
  ),
  chat: vi.fn(async (_workspace: string, _prompt: string) => {}),
  confirm: vi.fn(async (_message: string) => true),
}));
vi.mock("./sourceClient", async (original) => ({
  ...(await original<typeof import("./sourceClient")>()),
  source: mocks.source,
  hasSource: true,
  hasT3: false,
}));
vi.mock("./useSourceChat", () => ({ useSourceChat: () => mocks.chat }));
vi.mock("~/confirmDialog", () => ({ requestConfirmDialog: mocks.confirm }));

function Content() {
  return use(LauncherSideChatContext) ? (
    <output>Compact chat</output>
  ) : (
    <LauncherHome entries={[]} onOpenApp={() => {}} onOpenMods={() => {}} />
  );
}

function setup() {
  vi.clearAllMocks();
  const key = "agent-native:launcher-preview";
  const previous = localStorage.getItem(key);
  enableLauncherPreview();
  const state = { ready: false, saved: 0, changed: false, broken: false };
  mocks.source.mockImplementation(async ({ action, id }) => {
    if (action === "create") return { workspace: "/projects/reading", id: "reading" };
    if (action === "localList") {
      return {
        apps:
          state.saved || state.ready
            ? [
                {
                  id: "reading",
                  name: "Reading list",
                  updatedAt: state.saved,
                  draft: !state.saved,
                  canRollback: state.saved > 1,
                },
              ]
            : [],
      };
    }
    if (id !== "reading") throw new Error("Wrong workspace");
    switch (action) {
      case "localWorkspace":
        return { workspace: "/projects/reading" };
      case "localPreview":
        if (!state.ready) throw new Error("Missing /private/project/public/index.html");
        return { url: "about:blank#preview" };
      case "localOpen":
        if (state.broken || !state.saved) throw new Error("App was never kept");
        return { url: "about:blank#saved" };
      case "localSave":
        if (state.changed) throw new Error("Stale preview");
        state.saved++;
        break;
      case "localRollback":
        state.saved--;
        break;
      case "localDiscard":
        break;
      case "localRemove":
        state.saved = 0;
        state.ready = false;
        break;
      default:
        throw new Error("Unexpected action");
    }
    return {};
  });
  return {
    state,
    [Symbol.dispose]() {
      closeEditor("local:reading");
      if (previous === null) localStorage.removeItem(key);
      else localStorage.setItem(key, previous);
    },
  };
}

it("keeps an isolated preview, reopens it from the desktop list and edits the same app", async () => {
  using fixture = setup();
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <TooltipProvider>
        <div className="h-screen">
          <LauncherSurface>
            <Content />
          </LauncherSurface>
        </div>
      </TooltipProvider>
    </GTProvider>,
  );
  const button = (name: string) => screen.getByRole("button", { name, exact: true });
  const option = async (name: string) => {
    await button("App options").click();
    await page.getByRole("menuitem", { name, exact: true }).click();
  };
  const frame = () => screen.container.querySelector("iframe");
  await button("Create new app").click();
  await expect.element(screen.getByText("Compact chat")).toBeVisible();
  await button("Preview").click();
  await expect.element(screen.getByRole("alert")).toBeVisible();
  expect(screen.container.textContent).not.toContain("/private/project");
  expect(frame()).toBeNull();
  fixture.state.ready = true;
  await button("Preview").click();
  await expect.element(button("Keep in My Apps")).toBeVisible();
  expect(frame()?.getAttribute("sandbox")).toBe("allow-scripts allow-same-origin allow-forms");
  expect(frame()?.getAttribute("src")).toBe("about:blank#preview");
  // Read the actual submit event, which the iframe can block even when scripts run.
  await vi.waitFor(() => expect(frame()?.contentDocument?.body).toBeTruthy());
  const doc = frame()!.contentDocument!;
  const form = doc.createElement("form");
  const submitted = vi.fn((event: SubmitEvent) => event.preventDefault());
  form.addEventListener("submit", submitted);
  doc.body.append(form);
  form.requestSubmit();
  expect(submitted).toHaveBeenCalledOnce();
  const input = doc.createElement("input");
  form.append(input);
  input.value = "unsaved";
  const refresh = Promise.withResolvers<Record<string, unknown>>();
  mocks.source.mockReturnValueOnce(refresh.promise);
  await button("Refresh preview").click();
  await expect.element(button("Keep in My Apps")).toBeDisabled();
  refresh.reject(new Error("Invalid metadata"));
  await expect.element(screen.getByRole("alert")).toBeVisible();
  expect(frame()?.contentDocument?.querySelector("input")?.value).toBe("unsaved");
  await expect.element(button("Keep in My Apps")).toBeDisabled();
  await button("Refresh preview").click();
  await expect.element(button("Keep in My Apps")).toBeEnabled();
  fixture.state.changed = true;
  await button("Keep in My Apps").click();
  await expect.element(screen.getByRole("alert")).toBeVisible();
  expect(mocks.source).toHaveBeenCalledWith({
    action: "localSave",
    id: "reading",
    reviewedUrl: "about:blank#preview",
  });
  expect(fixture.state.saved).toBe(0);
  await expect.element(button("Keep in My Apps")).toBeDisabled();
  await act(() => closeEditor("local:reading"));
  await button("Reading list").click();
  expect(mocks.source).not.toHaveBeenCalledWith({ action: "localOpen", id: "reading" });
  fixture.state.changed = false;
  await button("Preview").click();
  await button("Keep in My Apps").click();
  await vi.waitFor(() => expect(frame()?.getAttribute("src")).toBe("about:blank#saved"));
  await act(() => closeEditor("local:reading"));
  fixture.state.broken = true;
  await button("Reading list").click();
  await expect.element(button("Preview")).toBeVisible();
  expect(frame()).toBeNull();
  fixture.state.broken = false;
  await act(() => closeEditor("local:reading"));
  await button("Reading list").click();
  await expect.element(button("Edit with agent")).toBeVisible();
  expect(frame()?.getAttribute("src")).toBe("about:blank#saved");
  await button("Edit with agent").click();
  await expect.element(screen.getByText("Compact chat")).toBeVisible();
  expect(mocks.chat.mock.calls).toEqual([
    ["/projects/reading", ""],
    ["/projects/reading", ""],
  ]);
  await button("Preview").click();
  await expect.element(button("Save changes")).toBeVisible();
  await option("Discard changes");
  await vi.waitFor(() => expect(frame()?.getAttribute("src")).toBe("about:blank#saved"));
  await button("Preview").click();
  await button("Save changes").click();
  await vi.waitFor(() => expect(frame()?.getAttribute("src")).toBe("about:blank#saved"));
  const beforeUndo = frame();
  await option("Undo last save");
  await vi.waitFor(() => expect(frame()).not.toBe(beforeUndo));
  expect(fixture.state.saved).toBe(1);
  mocks.confirm.mockResolvedValueOnce(false);
  await option("Remove from My Apps");
  await expect.element(button("Preview")).toBeEnabled();
  expect(fixture.state.saved).toBe(1);
  await option("Remove from My Apps");
  await expect.element(button("Create new app")).toBeVisible();
  expect(fixture.state.saved).toBe(0);
  expect(frame()).toBeNull();
});
