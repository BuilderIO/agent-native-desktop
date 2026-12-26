import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";
import { useComposerDraftStore } from "~/composerDraftStore";
import { closeConnectAi, completeConnectAi, readConnectAi } from "~/lib/connectAi";
import { claimModTool } from "./modInstall";
import { acquireFromChat } from "./installChat";
import { render } from "../../../test/render";
import { TooltipProvider } from "../ui/tooltip";
import { AppGet } from "./AppGet";
import { EditorModStore } from "./EditorModStore";
import { sourcePackages } from "@agent-native/shell/sourcePackages";
import { StoreMods } from "./StoreMods";
import { forgetAppGets, getModBatch, hasPendingGets } from "./reviewedGetQueue";
import {
  editors,
  activeEditor,
  setEditor,
  useLibrary,
  clearRequestedDetail,
  removeEditor,
  isAppInstalled,
} from "./library";

import { StoreGet, requestStoreGet, storeGetForVisit } from "./storeGet";
import { modMentionContext, requestMentionedMod } from "../chat/composerMods";
import { lookupStoreMod } from "./storeModCatalog";
import { confirmDialogsFor, resetConfirmDialogForTests } from "../../confirmDialog";

const agent = vi.hoisted(() => {
  const remove = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("launcherPackages", { remove });
  return { connected: false, remove };
});
vi.mock("~/state/environments", async (original) => ({
  ...(await original<typeof import("~/state/environments")>()),
  readPrimaryEnvironmentId: () => "local",
}));
vi.mock("~/state/server", async (original) => ({
  ...(await original<typeof import("~/state/server")>()),
  environmentServerConfigsAtom: Atom.make(
    new Map([
      [
        "local",
        { settings: { providerInstances: {}, projectSettingsOverrides: {} }, providers: [] },
      ],
    ]),
  ),
}));
vi.mock("./sourceAgent", async (original) => ({
  ...(await original<typeof import("./sourceAgent")>()),
  preferredAppChoice: () =>
    agent.connected ? { selection: { instanceId: "codex", model: "test" } } : undefined,
  choices: () => (agent.connected ? [{ selection: { instanceId: "codex", model: "test" } }] : []),
}));
vi.mock("~/lib/appLauncher", async (original) => ({
  ...(await original<typeof import("~/lib/appLauncher")>()),
  exploringWithoutAI: () => !agent.connected,
  setExploringWithoutAI: vi.fn(),
}));
vi.mock("~/state/waitForAtomValue", () => ({ waitForAtomValue: async () => true }));

const { source, createThread, sendTurn, openModChat } = vi.hoisted(() => ({
  source: vi.fn(),
  createThread: vi.fn(),
  sendTurn: vi.fn(),
  openModChat: vi.fn(),
}));
vi.mock("./sourceClient", () => ({
  source,
  hasT3: true,
  hasSource: true,
  subscribeToT3Update: vi.fn(),
}));
vi.mock("./modJobGateway", () => ({
  modJobGateway: { createThread, sendTurn },
  resumeModJobs: vi.fn(),
}));
vi.mock("./modAppChat", () => ({ openModChat }));

vi.unstubAllGlobals();

function View({ id }: { id: string }) {
  const { busy, error } = useLibrary();
  return (
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        <AppGet
          app={editors.find((a) => a.id === id)!}
          actionLabel="Get"
          installed={false}
          busyAppId={busy}
        />
        <output>{error}</output>
      </TooltipProvider>
    </GTProvider>
  );
}

function StoreChoices({ id }: { id: string }) {
  const { requestedDetail } = useLibrary();
  return (
    <StoreGet value={storeGetForVisit(requestedDetail)}>
      <EditorModStore preparing={editors.find((a) => a.id === id)!} />
    </StoreGet>
  );
}

it.each(["mention", "ready", "retry", "stopped", "dismiss", "reconnect", "cancel-first"])(
  "settles early mod choices after leaving a first Store Get (%s)",
  async (outcome) => {
    vi.clearAllMocks();
    const thread = {
      environmentId: EnvironmentId.make("local"),
      threadId: ThreadId.make("shared-" + outcome),
    };
    const draft = { ...thread, threadId: ThreadId.make("new-chat") };
    const drafts = useComposerDraftStore.getState();
    const claimed: string[] = [];
    const receipts: { message: string; installed: boolean }[] = [];
    const success = outcome !== "stopped" && outcome !== "dismiss";
    const connecting =
      outcome === "dismiss" || outcome === "reconnect" || outcome === "cancel-first";
    agent.connected = !connecting;
    createThread.mockResolvedValue(thread);
    sendTurn.mockImplementation(async (ref: ScopedThreadRef, _text: string, context: unknown) => {
      const prompt = JSON.stringify(context);
      if (prompt.includes("agent_native_app_get"))
        return acquireFromChat(ref, "excalidraw", "get", () => false);
      const mods = names
        .map((_, i) => app.id + ":" + outcome + i)
        .filter((id) => prompt.includes(id));
      const input = {
        operation: "appControl",
        action: "installMod",
        app: app.id,
        mods,
      } as const;
      const result = await claimModTool(ref, input);
      if (result?.status === "ok") {
        claimed.push(...mods);
        for (const mod of mods)
          receipts.push({
            message:
              mods.length === 1
                ? result.message
                : (result.message
                    .split("\n")
                    .find((line) => line.startsWith(mod + ": "))
                    ?.slice(mod.length + 2) ?? ""),
            installed: installed.includes(mod),
          });
      }
      expect((await claimModTool(ref, input))?.status).toBe("unavailable");
    });
    const app = editors.find((a) => a.id === "excalidraw")!;
    const expectMembership = (installed: boolean) => {
      expect(isAppInstalled(app.id)).toBe(installed);
      const saved = JSON.parse(localStorage.getItem("agent-native:launcher-library:v1") ?? "{}");
      expect(!!saved.installed?.[app.id]).toBe(installed);
    };
    expectMembership(false);
    const build = Promise.withResolvers<{ editionUrl: string } | { setupIssue: string }>();
    const names = ["Code window", "Fixed Dark Mode", "Present frames"];
    const installed: string[] = [];
    source.mockImplementation(async ({ action, ids }) => {
      if (action === "editorInstall") return build.promise;
      if (action === "reviewedInstall") installed.push(ids[0]);
      if (!action.startsWith("reviewed")) return {};
      const items = names.map((name, i) => {
        const id = app.id + ":" + outcome + i;
        const done = installed.includes(id);
        return {
          id,
          appId: app.id,
          name,
          description: name,
          canBatch: true,
          installed: done,
          canUndo: done,
          phase: done ? "installed" : "idle",
        };
      });
      return { reviewedStatus: { items, busy: false, canRetry: false } };
    });
    const choices = () => (
      <GTProvider translations={{ en: {} }} locale="en">
        <TooltipProvider>
          <View id={app.id} />
          <StoreChoices id={app.id} />
        </TooltipProvider>
      </GTProvider>
    );
    await using screen = await render(choices());
    const click = (name: string) => screen.getByRole("button", { name, exact: true }).click();
    try {
      if (!connecting) await click("Get Excalidraw");
      if (outcome === "mention") {
        using cleanup = new DisposableStack();
        cleanup.defer(resetConfirmDialogForTests);
        const confirmDialogs = confirmDialogsFor(window);
        cleanup.defer(confirmDialogs.subscribe(() => {}));
        const id = app.id + ":mention0";
        const selected = await lookupStoreMod(app.id, id);
        const message = {
          id: "one",
          text: "Install Code window",
          context: { version: 1 as const, records: [modMentionContext(selected!)] },
        };
        const requested = requestMentionedMod(
          { operation: "appControl", action: "installMod", app: app.id, mods: [id] },
          () => message,
          () => true,
          async (mod) => requestStoreGet("mods", mod.name, mod.id, mod.modFor),
        );
        await vi.waitFor(() => expect(confirmDialogs.read().status).toBe("confirming"));
        expect(installed).toEqual([]);
        confirmDialogs.respond(confirmDialogs.read(), true);
        confirmDialogs.completeClose(confirmDialogs.read());
        expect((await requested)?.status).toBe("busy");
        await vi.waitFor(() => expect(hasPendingGets(app.id)).toBe(true));
        clearRequestedDetail();
      } else await click("Get Code window");
      if (outcome === "retry") {
        await click("Cancel Code window");
        await vi.waitFor(() => expect(hasPendingGets(app.id)).toBe(false));
        await click("Get Code window");
      }
      await click("Get Fixed Dark Mode");
      if (outcome === "cancel-first") await click("Cancel Code window");
      setEditor("figcraft", true);
      drafts.setPrompt(draft, "Keep my draft");
      await screen.rerender(<div />);
      await screen.rerender(choices());
      await click("Get Present frames");
      expect(installed).toEqual([]);
      if (connecting) {
        const prompt = readConnectAi();
        expect(prompt).toBeTruthy();
        expect(sendTurn).not.toHaveBeenCalled();
        expect(createThread).not.toHaveBeenCalled();
        expect(source.mock.calls.some(([r]) => r.action === "editorInstall")).toBe(false);
        if (outcome === "dismiss") closeConnectAi();
        agent.connected = true;
        completeConnectAi(
          "chatgpt",
          { instanceId: ProviderInstanceId.make("codex"), model: "test" },
          prompt,
        );
      }
      build.resolve(
        outcome !== "stopped"
          ? { editionUrl: "t3code://excalidraw.artcraft.invalid/" }
          : { setupIssue: "cancelled" },
      );
      await vi.waitFor(() => expect(hasPendingGets(app.id)).toBe(false));
      expectMembership(success);
      expect(agent.remove).not.toHaveBeenCalled();
      const expected = names.map((_, i) => app.id + ":" + outcome + i);
      if (outcome === "cancel-first") expected.shift();
      expect(installed).toEqual(success ? expected : []);
      if (success) {
        expect(claimed).toEqual(expected);
        expect(receipts).toEqual(
          expected.map(() => ({
            message: "The selected mod was installed and verified.",
            installed: true,
          })),
        );
        expect(createThread).toHaveBeenCalledOnce();
        const requested = sendTurn.mock.calls.filter(([, , context]) =>
          JSON.stringify(context).includes("app_install_mod"),
        );
        expect(requested).toHaveLength(1);
        expect(
          requested.flatMap(([, , context]) =>
            expected.filter((id) => JSON.stringify(context).includes(id)),
          ),
        ).toEqual(expected);
        expect(sendTurn).toHaveBeenCalledTimes(requested.length + (connecting ? 0 : 1));
      }
      if (outcome === "dismiss") {
        expect(claimed).toEqual([]);
        expect(sendTurn).not.toHaveBeenCalled();
        expect(source.mock.calls.some(([r]) => r.action === "editorInstall")).toBe(false);
      }
      expect(drafts.getComposerDraft(draft)?.prompt).toBe("Keep my draft");
      expect(getModBatch(app.id)?.items.map((row) => row.state)).toEqual(
        names.map((_, i) =>
          success && !(outcome === "cancel-first" && i === 0) ? "installed" : "cancelled",
        ),
      );
      expect(activeEditor()).toBe("figcraft");
    } finally {
      clearRequestedDetail();
      drafts.setPrompt(draft, "");
      closeConnectAi();
      build.resolve({ setupIssue: "cancelled" });
      setEditor(null);
      if (success) {
        expect(await removeEditor(app)).toBe(true);
        expect(agent.remove).toHaveBeenCalledExactlyOnceWith(app.id);
      } else {
        expect(agent.remove).not.toHaveBeenCalled();
      }
      expectMembership(false);
    }
  },
);

it.each(["next Get", "search"])(
  "keeps Store focus as its background mod thread becomes ready (%s)",
  async (target) => {
    vi.clearAllMocks();
    agent.connected = true;
    const thread = {
      environmentId: EnvironmentId.make("local"),
      threadId: ThreadId.make("squoosh-" + target),
    };
    const pending = Promise.withResolvers<ScopedThreadRef>();
    createThread.mockReturnValueOnce(pending.promise);
    const sent = Promise.withResolvers<void>();
    sendTurn.mockReturnValueOnce(sent.promise);
    const items = (
      [
        ["squoosh-crop-freely", "Crop freely"],
        ["squoosh-choose-background", "Choose background"],
      ] as const
    ).map(([key, name]) => ({
      id: "squoosh:" + sourcePackages[key].patchId,
      appId: "squoosh",
      name,
      description: name,
      installed: false,
      canUndo: false,
      phase: "idle",
    }));
    source.mockImplementation(async ({ action }) =>
      action === "catalog"
        ? { base: "0".repeat(40), mods: [], editorPatches: ["squoosh"] }
        : { reviewedStatus: { items, busy: false, canRetry: false } },
    );
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <TooltipProvider>
          <main>
            <input aria-label="Search" />
            <StoreMods query="squoosh" onManage={vi.fn()} />
          </main>
        </TooltipProvider>
      </GTProvider>,
    );
    try {
      const get = screen.getByRole("button", { name: "Get Crop freely" });
      await get.click();
      await expect.element(get).not.toBeInTheDocument();
      const focus =
        target === "next Get"
          ? screen.getByRole("button", { name: "Get Choose background" })
          : screen.getByRole("textbox", { name: "Search" });
      (focus.element() as HTMLElement).focus();
      await expect.element(focus).toHaveFocus();
      pending.resolve(thread);
      await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
      expect(openModChat).not.toHaveBeenCalled();
      await expect.element(focus).toHaveFocus();
      await screen.getByRole("button", { name: "View progress" }).click();
      expect(openModChat).toHaveBeenCalledExactlyOnceWith(screen.router, thread, {
        progressFor: "squoosh",
      });
    } finally {
      sent.resolve();
      pending.resolve(thread);
      await vi.waitFor(() => expect(hasPendingGets("squoosh")).toBe(false));
      forgetAppGets("squoosh");
    }
  },
);
