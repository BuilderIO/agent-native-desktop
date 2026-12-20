import {
  currentWorkspaceAppMode,
  hideWorkspaceApp,
  selectedWorkspaceAppKey,
  setWorkspaceAppMode,
  shellAppKey,
  workspaceAppEntries,
} from "@agent-native/shell";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { showThreadTab, useLauncherThreads } from "../launcherThreadTabs";
import { DEFAULT_CLIENT_SETTINGS, EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { AnyRouter } from "@tanstack/react-router";
import { describe, expect, it, vi } from "vite-plus/test";

import { openAppWithChat, readAppLaunch, rememberAppLaunch } from "../appChatStore";
import * as commandPalette from "../commandPaletteBus";
import { DraftId, useComposerDraftStore } from "../composerDraftStore";
import * as previewActions from "../components/preview/previewActionBus";
import * as settings from "../hooks/useSettings";
import * as scratchProjects from "../hooks/useScratchProject";
import * as library from "../components/launcher/library";
import * as newThreadHandler from "../hooks/useHandleNewThread";
import { createNewThreadHandler } from "../hooks/useHandleNewThread";
import { provideEditableAppProject } from "../lib/editableAppProject";
import * as storage from "../hooks/useLocalStorage";
import * as threadActions from "../lib/chatThreadActions";
import { NEW_CHAT_BESIDE_APP_ACTION } from "../lib/chatThreadActions";
import * as previewFocus from "../lib/previewFocus";
import { useRightPanelStore } from "../rightPanelStore";
import * as entities from "../state/entities";
import * as projectsState from "../state/projects";
import * as session from "../state/session";
import { Atom } from "effect/reactivity";
import type { Project } from "../types";
import { installChatRouteCommands } from "./chatRouteCommands";
import * as dispatcher from "./dispatcher";

const edition = vi.hoisted(() => ({ agentNative: false }));
vi.mock(import("../branding"), async (original) => ({
  ...(await original()),
  get IS_AGENT_NATIVE() {
    return edition.agentNative;
  },
}));

function project(id: string): Project {
  return {
    id: ProjectId.make(id),
    environmentId: EnvironmentId.make("local"),
    title: id,
    workspaceRoot: `/projects/${id}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    scripts: [],
  };
}

describe("new thread commands", () => {
  it.each([
    { mode: "normal", count: 2, command: "chat.newLocal", picker: false },
    { mode: "boring", count: 2, command: "chat.newLocal", picker: false },
    { mode: "boring", count: 1, command: "chat.newLocal", picker: false },
  ] as const)("$mode sidebar, $count projects, $command: picker=$picker", (scenario) => {
    using _settings = vi.spyOn(settings, "getClientSettings").mockReturnValue({
      ...DEFAULT_CLIENT_SETTINGS,
      boringSidebarEnabled: scenario.mode === "boring",
    });
    using _projects = vi
      .spyOn(entities, "readProjects")
      .mockReturnValue([project("active"), project("idle")].slice(0, scenario.count));
    using _ready = vi
      .spyOn(projectsState, "defaultProjectFallbackReadyAtom")
      .mockReturnValue(Atom.make(true));
    using storedProject = vi.spyOn(storage, "getLocalStorageItem").mockReturnValue("local:active");
    using openPicker = vi.spyOn(commandPalette, "openCommandPalette").mockImplementation(() => {});
    using startLocal = vi.spyOn(threadActions, "startNewThreadFromContext").mockResolvedValue(true);
    using register = vi.spyOn(dispatcher, "registerCommands").mockReturnValue(() => {});
    const router = { state: { matches: [] } } as unknown as AnyRouter;
    using stack = new DisposableStack();
    stack.defer(installChatRouteCommands(router));
    const commands = Object.assign({}, ...register.mock.calls.map((call) => call[0]));
    const event = {
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    } as unknown as KeyboardEvent;

    storedProject.mockReturnValue("local:idle");
    commands[scenario.command](event);

    if (scenario.picker) {
      expect(openPicker).toHaveBeenCalledWith({ open: "new-thread-in" });
      expect(startLocal).not.toHaveBeenCalled();
    } else {
      expect(openPicker).not.toHaveBeenCalled();
      expect(startLocal).toHaveBeenCalledOnce();
      expect(startLocal.mock.calls[0]![0].defaultProjectRef).toEqual({
        environmentId: "local",
        projectId: scenario.count === 1 ? "active" : "idle",
      });
    }
  });
});

describe("chat.new", () => {
  // The fork binds chat.new to a plain chat (not the upstream new-thread project picker).
  it("starts a new chat without opening the project picker", () => {
    using _settings = vi
      .spyOn(settings, "getClientSettings")
      .mockReturnValue({ ...DEFAULT_CLIENT_SETTINGS, boringSidebarEnabled: false });
    using _projects = vi
      .spyOn(entities, "readProjects")
      .mockReturnValue([project("active"), project("idle")]);
    using _ready = vi
      .spyOn(projectsState, "defaultProjectFallbackReadyAtom")
      .mockReturnValue(Atom.make(true));
    using _stored = vi.spyOn(storage, "getLocalStorageItem").mockReturnValue("local:active");
    using openPicker = vi.spyOn(commandPalette, "openCommandPalette").mockImplementation(() => {});
    using startChat = vi.spyOn(threadActions, "startNewChatFromContext").mockResolvedValue();
    using register = vi.spyOn(dispatcher, "registerCommands").mockReturnValue(() => {});
    const router = { state: { matches: [] } } as unknown as AnyRouter;
    using stack = new DisposableStack();
    stack.defer(installChatRouteCommands(router));
    const commands = Object.assign({}, ...register.mock.calls.map((call) => call[0]));
    const event = {
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    } as unknown as KeyboardEvent;

    commands["chat.new"](event);

    expect(startChat).toHaveBeenCalledOnce();
    expect(openPicker).not.toHaveBeenCalled();
  });
});

it.each(["panel", "fullPage"] as const)(
  "the chat header's New chat starts a fresh app chat from %s and restores each app's unsent draft",
  async (mode) => {
    const fixture = project("chat-continuity");
    const projectRef = { environmentId: fixture.environmentId, projectId: fixture.id };
    using _projects = vi.spyOn(entities, "readProjects").mockReturnValue([fixture]);
    using _project = vi.spyOn(entities, "readProject").mockReturnValue(fixture);
    using _fetch = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(null, { status: 404 }));
    const mail = workspaceAppEntries().find((entry) => entry.appId === "mail")!;
    const calendar = workspaceAppEntries().find((entry) => entry.appId === "calendar")!;
    const previousMode = currentWorkspaceAppMode();
    setWorkspaceAppMode("panel");
    const drafts = useComposerDraftStore.getState();
    const openedDrafts = new Set<DraftId>();
    const state = { location: { href: "/" }, matches: [{ params: {} as { draftId?: DraftId } }] };
    const currentDraftId = () => state.matches[0]!.params.draftId!;
    const router = {
      state,
      navigate: async ({ params }: { params: { draftId: DraftId } }) => {
        openedDrafts.add(params.draftId);
        state.location.href = `/draft/${params.draftId}`;
        state.matches[0]!.params = params;
      },
    } as unknown as AnyRouter;
    const handleNewThread = createNewThreadHandler(router);
    using cleanup = new DisposableStack();
    cleanup.defer(() => {
      hideWorkspaceApp();
      setWorkspaceAppMode(previousMode);
      for (const draftId of openedDrafts) drafts.clearDraftThread(draftId);
    });
    cleanup.defer(installChatRouteCommands(router));
    const openApp = (entry: typeof mail) =>
      openAppWithChat({ entry, router, projectRef, handleNewThread });

    await openApp(mail);
    const mailDraft = currentDraftId();
    expect(drafts.getDraftSession(mailDraft)?.originApp).toBe(shellAppKey(mail));
    drafts.setPrompt(mailDraft, "Unsent Mail draft");

    await openApp(calendar);
    expect(drafts.getDraftSession(mailDraft)?.originApp).toBe(shellAppKey(mail));
    expect(drafts.getComposerDraft(mailDraft)?.prompt).toBe("Unsent Mail draft");
    const previousCalendarDraft = currentDraftId();
    drafts.setPrompt(previousCalendarDraft, "Earlier Calendar draft");
    setWorkspaceAppMode(mode);
    await openApp(calendar);

    dispatcher.dispatchMenuAction(NEW_CHAT_BESIDE_APP_ACTION);
    await vi.waitFor(() => {
      expect(currentDraftId()).not.toBe(previousCalendarDraft);
      expect(currentWorkspaceAppMode()).toBe("panel");
      expect(selectedWorkspaceAppKey()).toBe(shellAppKey(calendar));
    });
    const newCalendarDraft = currentDraftId();
    expect(drafts.getDraftSession(newCalendarDraft)?.originApp).toBe(shellAppKey(calendar));
    expect(drafts.getComposerDraft(newCalendarDraft)?.prompt ?? "").toBe("");
    drafts.setPrompt(newCalendarDraft, "Unsent Calendar draft");

    await openApp(mail);
    expect(currentDraftId()).toBe(mailDraft);
    expect(drafts.getComposerDraft(mailDraft)?.prompt).toBe("Unsent Mail draft");

    await openApp(calendar);
    expect(currentDraftId()).toBe(newCalendarDraft);
    expect(drafts.getComposerDraft(newCalendarDraft)?.prompt).toBe("Unsent Calendar draft");
    expect(drafts.getComposerDraft(previousCalendarDraft)?.prompt).toBe("Earlier Calendar draft");
  },
);

// Cmd+N and the sidebar's New thread always open the full-page new chat (apps grid
// and the big composer), even while an app is open beside the chat or at full width.
describe.each(["panel", "fullPage"] as const)("chat.new with an app open (%s)", (mode) => {
  it.each(["shortcut", "menu"] as const)(
    "the %s opens the full-page new chat and closes the app",
    async (via) => {
      const fixture = project("new-thread-full-page");
      const projectRef = { environmentId: fixture.environmentId, projectId: fixture.id };
      using _projects = vi.spyOn(entities, "readProjects").mockReturnValue([fixture]);
      using _project = vi.spyOn(entities, "readProject").mockReturnValue(fixture);
      using _fetch = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValue(new Response(null, { status: 404 }));
      const mail = workspaceAppEntries().find((entry) => entry.appId === "mail")!;
      const previousMode = currentWorkspaceAppMode();
      setWorkspaceAppMode(mode);
      const drafts = useComposerDraftStore.getState();
      const openedDrafts = new Set<DraftId>();
      const state = {
        location: { href: "/" },
        matches: [{ routeId: "/_chat", params: {} as { draftId?: DraftId } }],
      };
      const currentDraftId = () => state.matches[0]!.params.draftId!;
      const router = {
        state,
        navigate: async ({ params }: { params: { draftId: DraftId } }) => {
          openedDrafts.add(params.draftId);
          state.location.href = `/draft/${params.draftId}`;
          state.matches[0]!.params = params;
        },
      } as unknown as AnyRouter;
      const handleNewThread = createNewThreadHandler(router);
      using cleanup = new DisposableStack();
      cleanup.defer(() => {
        hideWorkspaceApp();
        setWorkspaceAppMode(previousMode);
        for (const draftId of openedDrafts) drafts.clearDraftThread(draftId);
      });
      using register = vi.spyOn(dispatcher, "registerCommands");
      cleanup.defer(installChatRouteCommands(router));
      await openAppWithChat({ entry: mail, router, projectRef, handleNewThread });
      const mailDraft = currentDraftId();
      expect(selectedWorkspaceAppKey()).toBe(shellAppKey(mail));

      if (via === "menu") dispatcher.dispatchMenuAction("chat.new");
      else {
        const commands = Object.assign({}, ...register.mock.calls.map((call) => call[0]));
        commands["chat.new"]({
          repeat: false,
          preventDefault: vi.fn(),
          stopPropagation: vi.fn(),
        } as unknown as KeyboardEvent);
      }

      await vi.waitFor(() => {
        expect(currentDraftId()).not.toBe(mailDraft);
        expect(selectedWorkspaceAppKey()).toBeNull();
      });
      expect(drafts.getDraftSession(currentDraftId())?.originApp ?? null).toBeNull();
    },
  );
});

describe("preview commands", () => {
  it("reads the active thread's right panel visibility at shortcut time", () => {
    const threadRef = scopeThreadRef(EnvironmentId.make("local"), ThreadId.make("panel-thread"));
    const router = {
      state: { matches: [{ params: threadRef }] },
    } as unknown as AnyRouter;
    using register = vi.spyOn(dispatcher, "registerCommands").mockReturnValue(() => {});
    using stack = new DisposableStack();
    const panels = useRightPanelStore.getState();
    stack.defer(() => useRightPanelStore.setState(panels, true));
    stack.defer(installChatRouteCommands(router));
    const readContext = register.mock.calls.find((call) => call[1]?.context !== undefined)![1]!
      .context!;

    panels.toggle(threadRef, "diff");
    expect(readContext()).toMatchObject({ rightPanelOpen: true, previewOpen: false });

    panels.close(threadRef);
    expect(readContext()).toMatchObject({ rightPanelOpen: false, previewOpen: false });
  });

  it.each([
    { command: "preview.find", action: "find" },
    { command: "preview.refresh", action: "refresh" },
    { command: "preview.focusUrl", action: "focus-url" },
  ] as const)("$command reaches the right panel on a draft thread", ({ command, action }) => {
    const draftId = DraftId.make("draft-1");
    useComposerDraftStore
      .getState()
      .setProjectDraftThreadId(
        { environmentId: EnvironmentId.make("local"), projectId: ProjectId.make("active") },
        draftId,
      );
    using stack = new DisposableStack();
    stack.defer(() => useComposerDraftStore.getState().clearDraftThread(draftId));
    using _focus = vi.spyOn(previewFocus, "isPanelFindAvailable").mockReturnValue(true);
    using _scope = vi.spyOn(session, "readEnvironmentScope").mockReturnValue(true);
    using dispatch = vi.spyOn(previewActions, "dispatchPreviewAction").mockImplementation(() => {});
    using register = vi.spyOn(dispatcher, "registerCommands").mockReturnValue(() => {});
    const router = {
      state: { matches: [{ routeId: "/_chat/draft/$draftId", params: { draftId } }] },
    } as unknown as AnyRouter;
    stack.defer(installChatRouteCommands(router));
    const event = { preventDefault: vi.fn(), stopPropagation: vi.fn() } as unknown as KeyboardEvent;

    Object.assign({}, ...register.mock.calls.map((call) => call[0]))[command](event);

    expect(dispatch).toHaveBeenCalledWith(action);
  });

  it("preview.find leaves the key unclaimed on non-thread chat routes", () => {
    using _focus = vi.spyOn(previewFocus, "isPanelFindAvailable").mockReturnValue(true);
    using dispatch = vi.spyOn(previewActions, "dispatchPreviewAction").mockImplementation(() => {});
    using register = vi.spyOn(dispatcher, "registerCommands").mockReturnValue(() => {});
    const router = {
      state: { matches: [{ routeId: "/_chat/pull-requests", params: {} }] },
    } as unknown as AnyRouter;
    using stack = new DisposableStack();
    stack.defer(installChatRouteCommands(router));
    const event = { preventDefault: vi.fn(), stopPropagation: vi.fn() } as unknown as KeyboardEvent;

    const result = Object.assign({}, ...register.mock.calls.map((call) => call[0]))[
      "preview.find"
    ]!(event);

    expect(result).toBe(false);
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });
});

describe("Agent-Native New Chat", () => {
  it.each(["chat.new", "chat.newLocal", "chat.newWithoutProject", "menu", "beside-app"] as const)(
    "starts a fresh chat from %s and copies tabs only for the inner button",
    async (entry) => {
      using cleanup = new DisposableStack();
      edition.agentNative = true;
      cleanup.defer(() => {
        edition.agentNative = false;
      });
      using _stored = vi.spyOn(storage, "getLocalStorageItem").mockReturnValue("local:active");
      using projects = vi.spyOn(entities, "readProjects").mockReturnValue([project("active")]);
      using openPicker = vi
        .spyOn(commandPalette, "openCommandPalette")
        .mockImplementation(() => {});
      const startScratchThread = vi.fn().mockResolvedValue(undefined);
      using _scratch = vi.spyOn(scratchProjects, "createScratchProjectActions").mockReturnValue({
        scratchEnvironmentId: () => EnvironmentId.make("local"),
        scratchWorkspaceRootFor: () => "/scratch",
        openScratchProject: async () => null,
        startScratchThread,
      });
      using register = vi.spyOn(dispatcher, "registerCommands").mockReturnValue(() => {});
      const environmentId = EnvironmentId.make("local");
      const threadId = ThreadId.make("original");
      const original = scopedThreadKey({ environmentId, threadId });
      const initial = useLauncherThreads.getState();
      cleanup.defer(() => useLauncherThreads.setState(initial, true));
      rememberAppLaunch(original, { editor: "photocraft" });
      showThreadTab(original, "editor:photocraft", true);
      showThreadTab(original, "editor:figcraft", true);
      const router = {
        state: { matches: [{ params: { environmentId, threadId } }] },
      } as unknown as AnyRouter;
      cleanup.defer(installChatRouteCommands(router));

      if (entry === "menu" || entry === "beside-app") {
        dispatcher.dispatchMenuAction(entry === "menu" ? "chat.new" : NEW_CHAT_BESIDE_APP_ACTION);
      } else {
        const commands = Object.assign({}, ...register.mock.calls.map((call) => call[0]));
        commands[entry]({
          preventDefault: vi.fn(),
          stopPropagation: vi.fn(),
          repeat: false,
        } as unknown as KeyboardEvent);
      }

      await vi.waitFor(() =>
        expect(startScratchThread).toHaveBeenCalledExactlyOnceWith("local", {
          fresh: true,
          originApp: null,
          ...(entry === "beside-app" ? { onFreshDraft: expect.any(Function) } : {}),
        }),
      );
      const next = ThreadId.make("next");
      startScratchThread.mock.calls[0]![1].onFreshDraft?.(next);
      const copy = useLauncherThreads
        .getState()
        .get(scopedThreadKey({ environmentId, threadId: next }));
      if (entry === "beside-app") {
        expect(copy?.tabs).toEqual(["editor:photocraft", "editor:figcraft"]);
        expect(copy?.active).toBe("editor:figcraft");
        expect(readAppLaunch(scopedThreadKey({ environmentId, threadId: next }))).toEqual({
          editor: "photocraft",
        });
      } else expect(copy).toBeUndefined();
      expect(projects).not.toHaveBeenCalled();
      expect(openPicker).not.toHaveBeenCalled();
    },
  );

  it("starts New Chat beside an editable local app in that app's project, once", async () => {
    using cleanup = new DisposableStack();
    edition.agentNative = true;
    cleanup.defer(() => {
      edition.agentNative = false;
    });
    const environmentId = EnvironmentId.make("local");
    const projectId = ProjectId.make("memos");
    const appProject = { environmentId, id: projectId } as unknown as EnvironmentProject;
    const provider = vi.fn(async () => ({ project: appProject, workspace: "/edit/memos" }));
    using setEditor = vi.spyOn(library, "setEditor").mockImplementation(() => {});
    cleanup.defer(provideEditableAppProject(provider));
    const startScratchThread = vi.fn().mockResolvedValue(undefined);
    using _scratch = vi.spyOn(scratchProjects, "createScratchProjectActions").mockReturnValue({
      scratchEnvironmentId: () => environmentId,
      scratchWorkspaceRootFor: () => "/scratch",
      openScratchProject: async () => null,
      startScratchThread,
    });
    const newThread = vi.fn().mockResolvedValue(undefined);
    using _handler = vi
      .spyOn(newThreadHandler, "createNewThreadHandler")
      .mockReturnValue(newThread);
    using _registered = vi.spyOn(dispatcher, "registerCommands").mockReturnValue(() => {});
    const threadId = ThreadId.make("memos-chat");
    const key = scopedThreadKey({ environmentId, threadId });
    rememberAppLaunch(key, { editor: "memos" });
    const router = {
      state: { matches: [{ params: { environmentId, threadId } }] },
    } as unknown as AnyRouter;
    cleanup.defer(installChatRouteCommands(router));

    dispatcher.dispatchMenuAction(NEW_CHAT_BESIDE_APP_ACTION);
    dispatcher.dispatchMenuAction(NEW_CHAT_BESIDE_APP_ACTION);
    await vi.waitFor(() => expect(newThread).toHaveBeenCalled());

    expect(newThread).toHaveBeenCalledExactlyOnceWith(
      { environmentId, projectId },
      expect.objectContaining({ fresh: true }),
    );
    expect(setEditor).toHaveBeenCalledExactlyOnceWith("memos", true, { source: "/edit/memos" });
    expect(startScratchThread).not.toHaveBeenCalled();
  });
});
