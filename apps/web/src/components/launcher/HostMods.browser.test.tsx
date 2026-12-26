import "../../../test/storeAgent";
import "~/index.css";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { saveInstall, readSavedInstall, forgetSavedInstall } from "./savedInstalls";
import { GTProvider } from "gt-react";
import { describe, expect, it, vi } from "vite-plus/test";
import { act, render } from "../../../test/render";
import { TooltipProvider } from "../ui/tooltip";
import {
  acquire,
  activeEditor,
  editors,
  isAppInstalled,
  liveTab,
  removeEditor,
  setEditor,
} from "./library";
import { LocalWebDetailMods, useInstalledHostMods } from "./LocalWebMods";
import { NativeExternalDetailMods } from "./NativeExternalMods";
import { StoreMods } from "./StoreMods";
import { appControl } from "./liveAppState";

const consent = vi.hoisted(() => vi.fn());
vi.mock("~/confirmDialog", () => ({ requestConfirmDialog: consent }));
const source = vi.hoisted(() => {
  const source = vi.fn();
  vi.stubGlobal("launcherPackages", { source, t3Supported: true, macToolsSupported: true });
  return source;
});
vi.mock("./useSourceChat", () => ({ useSourceChat: () => vi.fn() }));
vi.unstubAllGlobals();

const cases = [
  { app: "memos", mod: "carry-unfinished", name: "Carry unfinished" },
  {
    app: "ghostty",
    mod: "assistant-handoff",
    name: "Assistant scrollback & screen handoff",
  },
] as const;
const context = {
  threadId: "request",
  threadKey: "local:request",
  current: () => true,
  installReviewed: vi.fn(),
};

function host({ app, mod, name }: { app: string; mod: string; name: string }) {
  let installed = false;
  let enabled = false;
  const writes: string[] = [];
  const prepare = vi.fn(async () => true);
  const save = vi.fn(async () => true);
  source.mockImplementation(async ({ action, id, enabled: on }) => {
    if (action === "catalog") return { mods: [], editorPatches: [] };
    if (action === "reviewedList") return { reviewedStatus: { items: [], busy: false } };
    if (action === "close") return { closed: true };
    if (id !== app) return {};
    if (action === "localWebRemove" || action === "nativeExternalRemove") {
      installed = false;
      enabled = false;
    }
    if (action === "open" || action === "nativeExternalInstall") {
      writes.push(action);
      installed = await prepare();
      if (action === "open") return installed ? { version: "1" } : { setupIssue: "cancelled" };
    }
    if (action === "localWebSetMod" || action === "nativeExternalSetMod") {
      writes.push(action);
      if (await save()) enabled = on;
    }
    const mods = [{ id: mod, name, description: name, summary: name, enabled }];
    return app === "memos"
      ? { localWebMods: mods }
      : {
          nativeExternal: {
            id,
            supported: true,
            installed,
            version: "1",
            pinnedVersion: "1",
            mods,
            enabledMods: enabled ? [mod] : [],
          },
        };
  });
  return {
    prepare,
    save,
    writes,
    enabled: () => enabled,
    async [Symbol.asyncDispose]() {
      if (isAppInstalled(app)) await removeEditor(editors.find((e) => e.id === app)!);
      source.mockReset();
    },
  };
}

describe.each(cases)("$app", (item) => {
  const { app, mod, name } = item;
  const prepare = app === "memos" ? "open" : "nativeExternalInstall";
  const write = app === "memos" ? "localWebSetMod" : "nativeExternalSetMod";
  const view = (store: boolean) => (
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        {store ? (
          <StoreMods query={name} onManage={vi.fn()} />
        ) : app === "memos" ? (
          <LocalWebDetailMods appId={app} />
        ) : (
          <NativeExternalDetailMods appId={app} appName="Ghostty" />
        )}
      </TooltipProvider>
    </GTProvider>
  );

  it("drops interrupted Gets only for the removed app", async () => {
    await using fixture = host(item);
    const parent = editors.find((entry) => entry.id === app)!;
    await acquire(parent, "get");
    expect(fixture.writes).toEqual([prepare]);
    expect(isAppInstalled(app)).toBe(true);
    const thread = {
      environmentId: EnvironmentId.make("local"),
      threadId: ThreadId.make("request"),
    };
    const interrupted = async (appId: string) => {
      const held = (await saveInstall({ appId, modId: mod, name }, thread))!;
      held.release();
      return held.record.id;
    };
    const id = await interrupted(app);
    const other = await interrupted("other");
    try {
      expect(await removeEditor(parent, async () => false)).toBe(false);
      expect(readSavedInstall(id)).toBeDefined();
      expect(await removeEditor(parent)).toBe(true);
      expect(readSavedInstall(id)).toBeUndefined();
      expect(readSavedInstall(other)).toBeDefined();
    } finally {
      forgetSavedInstall(id);
      forgetSavedInstall(other);
    }
  });

  it("clears Manage when the parent is removed while the Store stays open", async () => {
    await using fixture = host(item);
    await using screen = await render(view(true));
    const get = screen.getByRole("button", { name: "Get " + name, exact: true });
    await get.click();
    await expect.element(screen.getByRole("button", { name: "Manage " + name })).toBeEnabled();
    await act(async () => {
      expect(await removeEditor(editors.find((entry) => entry.id === app)!)).toBe(true);
    });
    expect(fixture.enabled()).toBe(false);
    await expect.element(get).toBeEnabled();
  });

  it.each([true, false])(
    `${app} prepares the parent before Get, retries and reopens (Store %s)`,
    async (store) => {
      await using fixture = host(item);
      fixture.prepare.mockResolvedValueOnce(false);
      await using screen = await render(view(store));
      const get = screen.getByRole("button", { name: "Get " + name, exact: true });
      await get.click();
      await expect.element(get).toBeEnabled();
      expect(fixture.writes).toEqual([prepare]);
      expect(isAppInstalled(app)).toBe(false);
      await get.click();
      const manage = screen.getByRole("button", { name: "Manage " + name, exact: true });
      await expect.element(manage).toBeEnabled();
      expect(fixture.writes).toEqual([prepare, prepare, write]);
      expect(isAppInstalled(app)).toBe(true);
      expect(activeEditor()).not.toBe(app);
      await screen.rerender(view(!store));
      await expect.element(manage).toBeEnabled();
      expect(fixture.writes).toHaveLength(3);
    },
  );

  it(`installs ${app} from chat, with no flag after failure and no launch on retry`, async () => {
    await using fixture = host(item);
    fixture.prepare.mockRejectedValueOnce(new Error("offline"));
    const get = () => appControl({ app, action: "installMod", mods: [mod] }, context);
    expect(await get()).toMatchObject({ status: "failed" });
    fixture.prepare.mockResolvedValueOnce(false);
    expect(await get()).toMatchObject({ status: "failed" });
    expect(fixture.writes).toEqual([prepare, prepare]);
    expect(await get()).toMatchObject({
      status: "ok",
      state: {
        installedMods: [
          app === "ghostty"
            ? { id: mod, configured: true, enabled: null }
            : { id: mod, enabled: true },
        ],
      },
    });
    expect(fixture.writes).toEqual([prepare, prepare, prepare, write]);
    expect(isAppInstalled(app)).toBe(true);
    await using screen = await render(view(true));
    await expect.element(screen.getByRole("button", { name: "Manage " + name })).toBeVisible();
  });

  it("refuses a missing mod receipt and finishes a retry after reopening the sheet", async () => {
    await using fixture = host(item);
    fixture.save.mockResolvedValueOnce(false);
    const install = () => appControl({ app, action: "installMod", mods: [mod] }, context);
    expect(await install()).toMatchObject({ status: "failed" });
    const pending = Promise.withResolvers<boolean>();
    fixture.save.mockReturnValueOnce(pending.promise);
    await using screen = await render(view(false));
    await screen.getByRole("button", { name: "Get " + name }).click();
    await vi.waitFor(() => expect(fixture.save).toHaveBeenCalledTimes(2));
    await screen.rerender(view(true));
    await expect.element(screen.getByRole("button", { name: /Cancel/ })).not.toBeInTheDocument();
    pending.resolve(true);
    await expect.element(screen.getByRole("button", { name: "Manage " + name })).toBeEnabled();
    expect(fixture.writes).toEqual([prepare, write, write]);
  });

  it("updates an open Installed list after chat changes a mod on an existing app", async () => {
    await using fixture = host(item);
    await acquire(
      editors.find((entry) => entry.id === app)!,
      "get",
    );
    function Installed() {
      const host = useInstalledHostMods([app]);
      return (
        <output>
          {host.loading ? "pending" : host.mods.map((entry) => entry.id).join() || "empty"}
        </output>
      );
    }
    await using screen = await render(<Installed />);
    await expect.element(screen.getByText("empty")).toBeVisible();
    await act(async () => {
      expect(await appControl({ app, action: "installMod", mods: [mod] }, context)).toMatchObject({
        status: "ok",
      });
    });
    expect(fixture.enabled()).toBe(true);
    await expect.element(screen.getByText(mod)).toBeVisible();
  });

  it.each([true, false])(
    `cancels the pending ${app} mod without switching away or enabling it on late success (Store %s)`,
    async (store) => {
      await using fixture = host(item);
      const pending = Promise.withResolvers<boolean>();
      fixture.prepare.mockReturnValueOnce(pending.promise);
      await using screen = await render(view(store));
      const get = screen.getByRole("button", { name: "Get " + name, exact: true });
      await get.click();
      await vi.waitFor(() => expect(fixture.prepare).toHaveBeenCalledOnce());
      setEditor("figcraft", true);
      await screen.getByRole("button", { name: /Cancel/ }).click();
      pending.resolve(true);
      await expect.element(get).toBeEnabled();
      expect(fixture.enabled()).toBe(false);
      expect(activeEditor()).toBe("figcraft");
      await get.click();
      await expect.element(screen.getByRole("button", { name: "Manage " + name })).toBeEnabled();
      expect(fixture.writes.filter((action) => action === write)).toHaveLength(1);
    },
  );
});

it("asks for Ghostty Accessibility consent before Store and chat can install Toggle tabs", async () => {
  await using fixture = host({ app: "ghostty", mod: "toggle-tabs", name: "Toggle tabs" });
  consent.mockResolvedValueOnce(false).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        <StoreMods query="Toggle tabs" onManage={vi.fn()} />
      </TooltipProvider>
    </GTProvider>,
  );
  const get = screen.getByRole("button", { name: "Get Toggle tabs", exact: true });
  await get.click();
  await expect.element(get).toBeEnabled();
  const install = () =>
    appControl({ app: "ghostty", action: "installMod", mods: ["toggle-tabs"] }, context);
  expect(await install()).toMatchObject({ status: "failed" });
  expect(consent).toHaveBeenCalledTimes(2);
  expect(consent).toHaveBeenCalledWith(expect.stringMatching(/Accessibility.*⌘B/));
  expect(fixture.writes).toEqual([]);
  expect(await install()).toMatchObject({ status: "ok" });
  await expect.element(screen.getByRole("button", { name: "Manage Toggle tabs" })).toBeEnabled();
  expect(fixture.writes).toEqual(["nativeExternalInstall", "nativeExternalSetMod"]);
});

it("leaves an open Memos guest and its unsaved document intact when changing a mod", async () => {
  await using fixture = host(cases[0]);
  const app = editors.find((item) => item.id === "memos")!;
  await acquire(app, "get");
  const tab = liveTab(app.id);
  expect(tab).toBeDefined();
  const change = (action: "installMod" | "removeMod") =>
    appControl({ app: app.id, action, mods: [cases[0].mod] }, context);
  expect((await change("installMod")).status).toBe("ok");
  expect(fixture.enabled()).toBe(true);
  expect((await change("removeMod")).status).toBe("ok");
  expect(fixture.enabled()).toBe(false);
  expect(liveTab(app.id)).toBe(tab);
  expect(source).not.toHaveBeenCalledWith({ action: "close", id: app.id });
});
