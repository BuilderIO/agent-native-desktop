import {
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  DEFAULT_CLIENT_SETTINGS,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  type AuthEnvironmentScope,
  type AuthSessionState,
  type ClientSettings,
  type ServerSettings,
  type ServerSettingsPatch,
} from "@t3tools/contracts";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";

import { STAR_PROMPT_FRICTION_COOLDOWN_MS } from "../lib/starPromptFriction";
import { STAR_PROMPT_SETTLE_MS } from "./GitHubStarPrompt";
import type { toastManager } from "./ui/toast";

interface MockEnvState {
  phase: "connected" | "disconnected";
  generation: number;
  settings: ServerSettings | null;
  scopes: ReadonlyArray<AuthEnvironmentScope>;
  legacyServer?: boolean;
}

const {
  add,
  update,
  closeToast,
  toastCallbacks,
  openExternal,
  sourceControlCommands,
  serverCommands,
  starred,
  page,
  threads,
  registryState,
  clientSettingsState,
  serverUpdateCalls,
} = vi.hoisted(() => ({
  add: vi.fn<typeof toastManager.add>(),
  update: vi.fn<typeof toastManager.update>(),
  closeToast: vi.fn<typeof toastManager.close>(),
  toastCallbacks: new Map<string, (() => void) | undefined>(),
  openExternal: vi.fn(async (_url: string) => {}),
  sourceControlCommands: { checkStarred: Symbol("checkStarred"), star: Symbol("star") },
  serverCommands: { updateSettings: Symbol("updateSettings") },
  starred: {
    value: false,
    failed: false,
    starWorks: true,
    deferStar: null as Promise<void> | null,
    duringCheck: () => {},
  },
  page: {
    focused: true,
    alerts: [] as Array<{ textContent: string; visible?: boolean; role?: string }>,
  },
  threads: {
    running: false,
    pending: false,
  },
  registryState: {
    registry: null as AtomRegistry.AtomRegistry | null,
    catalogAtom: null as Atom.Writable<
      { readonly entries: ReadonlyMap<EnvironmentId, { readonly environmentId: EnvironmentId }> },
      { readonly entries: ReadonlyMap<EnvironmentId, { readonly environmentId: EnvironmentId }> }
    > | null,
    connectionAtoms: new Map<
      EnvironmentId,
      Atom.Writable<
        AsyncResult.AsyncResult<{ readonly phase: string; readonly generation: number }>,
        AsyncResult.AsyncResult<{ readonly phase: string; readonly generation: number }>
      >
    >(),
    settingsAtoms: new Map<EnvironmentId, Atom.Writable<ServerSettings | null>>(),
    sessionAtoms: new Map<
      EnvironmentId,
      Atom.Writable<AsyncResult.AsyncResult<AuthSessionState>>
    >(),
    envs: new Map<EnvironmentId, MockEnvState>(),
  },
  clientSettingsState: {
    value: null as ClientSettings | null,
    hydrated: true,
    hydrateError: null as Error | null,
    listeners: new Set<() => void>(),
    hydrationListeners: new Set<() => void>(),
  },
  serverUpdateCalls: [] as Array<{
    readonly environmentId: EnvironmentId;
    readonly patch: ServerSettingsPatch;
  }>,
}));

function getConnectionAtom(environmentId: EnvironmentId) {
  let atom = registryState.connectionAtoms.get(environmentId);
  if (!atom) {
    atom = Atom.make<
      AsyncResult.AsyncResult<{ readonly phase: string; readonly generation: number }>
    >(AsyncResult.initial()).pipe(Atom.keepAlive);
    registryState.connectionAtoms.set(environmentId, atom);
  }
  return atom;
}

function getSettingsAtom(environmentId: EnvironmentId) {
  let atom = registryState.settingsAtoms.get(environmentId);
  if (!atom) {
    atom = Atom.make<ServerSettings | null>(null).pipe(Atom.keepAlive);
    registryState.settingsAtoms.set(environmentId, atom);
  }
  return atom;
}

function getSessionAtom(environmentId: EnvironmentId) {
  let atom = registryState.sessionAtoms.get(environmentId);
  if (!atom) {
    atom = Atom.make<AsyncResult.AsyncResult<AuthSessionState>>(AsyncResult.initial()).pipe(
      Atom.keepAlive,
    );
    registryState.sessionAtoms.set(environmentId, atom);
  }
  return atom;
}

vi.mock("./ui/toast", () => ({ toastManager: { add, update, close: closeToast } }));
vi.mock("../localApi", () => ({ readLocalApi: () => ({ shell: { openExternal } }) }));
vi.mock("../rpc/atomRegistry", () => ({
  appAtomRegistry: {
    get: (atom: Atom.Atom<unknown>) => registryState.registry!.get(atom),
    subscribe: (
      atom: Atom.Atom<unknown>,
      listener: (value: unknown) => void,
      options?: { readonly immediate?: boolean },
    ) => registryState.registry!.subscribe(atom, listener, options),
  },
}));
vi.mock("../connection/catalog", () => ({
  environmentCatalog: {
    get catalogValueAtom() {
      return registryState.catalogAtom!;
    },
    stateAtom: (environmentId: EnvironmentId) => getConnectionAtom(environmentId),
  },
}));
vi.mock("../state/entities", () => ({
  readThreadShells: () => [
    {
      runtime: { status: threads.running ? "running" : "idle" },
      hasPendingApprovals: threads.pending,
    },
  ],
}));
vi.mock("../state/server", () => ({
  serverEnvironment: {
    settingsValueAtom: (environmentId: EnvironmentId) => getSettingsAtom(environmentId),
    updateSettings: serverCommands.updateSettings,
  },
}));
vi.mock("../state/session", async () => {
  const { sessionGrantsScope } = await import("@t3tools/contracts");
  return {
    environmentSession: {
      sessionStateAtom: (environmentId: EnvironmentId) => getSessionAtom(environmentId),
    },
    sessionHasScope: (
      result: AsyncResult.AsyncResult<AuthSessionState, unknown>,
      scope: AuthEnvironmentScope,
    ) => {
      const session = AsyncResult.getOrElse(result, () => null);
      return result._tag !== "Failure" && session !== null && sessionGrantsScope(session, scope);
    },
  };
});
vi.mock("../hooks/useSettings", () => ({
  ensureClientSettingsHydrated: async () => {
    if (clientSettingsState.hydrateError) throw clientSettingsState.hydrateError;
    if (!clientSettingsState.hydrated) {
      clientSettingsState.hydrated = true;
      for (const listener of clientSettingsState.hydrationListeners) listener();
    }
  },
  getClientSettings: () => clientSettingsState.value!,
  isClientSettingsHydrated: () => clientSettingsState.hydrated,
  persistClientSettingsUpdate: async (updateFn: (current: ClientSettings) => ClientSettings) => {
    if (clientSettingsState.hydrateError) throw clientSettingsState.hydrateError;
    if (!clientSettingsState.hydrated) {
      clientSettingsState.hydrated = true;
      for (const listener of clientSettingsState.hydrationListeners) listener();
    }
    const next = updateFn(clientSettingsState.value!);
    clientSettingsState.value = next;
    for (const listener of clientSettingsState.listeners) listener();
    return next;
  },
  subscribeClientSettings: (listener: () => void) => {
    clientSettingsState.listeners.add(listener);
    return () => {
      clientSettingsState.listeners.delete(listener);
    };
  },
  subscribeClientSettingsHydration: (listener: () => void) => {
    clientSettingsState.hydrationListeners.add(listener);
    return () => {
      clientSettingsState.hydrationListeners.delete(listener);
    };
  },
}));
vi.mock("../state/sourceControl", () => ({ sourceControlEnvironment: sourceControlCommands }));
vi.mock("@t3tools/client-runtime/state/runtime", () => ({
  runAtomCommand: async (
    _registry: unknown,
    command: unknown,
    request: {
      readonly environmentId: EnvironmentId;
      readonly input: { readonly patch?: ServerSettingsPatch };
    },
  ) => {
    if (command === sourceControlCommands.star) {
      if (starred.deferStar) await starred.deferStar;
      return { _tag: "Success", value: starred.starWorks };
    }
    if (command === sourceControlCommands.checkStarred) {
      starred.duringCheck();
      return starred.failed ? { _tag: "Failure" } : { _tag: "Success", value: starred.value };
    }
    if (command === serverCommands.updateSettings) {
      const patch = request.input.patch ?? {};
      serverUpdateCalls.push({ environmentId: request.environmentId, patch });
      const env = registryState.envs.get(request.environmentId);
      if (!env || env.settings === null) return { _tag: "Failure" };
      // An older server accepts the patch and drops the field it does not know.
      if (env.legacyServer) return { _tag: "Success", value: env.settings };
      const next: ServerSettings = { ...env.settings, ...patch } as ServerSettings;
      env.settings = next;
      registryState.registry!.set(getSettingsAtom(request.environmentId), next);
      return { _tag: "Success", value: next };
    }
    return { _tag: "Failure" };
  },
}));

const environmentId = EnvironmentId.make("environment-1");
const environment2Id = EnvironmentId.make("environment-2");
const DISMISSED_KEY = "t3code:github-star-prompt:dismissed";
const DISMISSED_SERVER_SETTINGS = { ...DEFAULT_SERVER_SETTINGS, githubStarPromptDismissed: true };

function setEnvironment(id: EnvironmentId, state: Partial<MockEnvState> = {}) {
  const next: MockEnvState = {
    phase: "connected",
    generation: 1,
    settings: DEFAULT_SERVER_SETTINGS,
    scopes: [AuthOrchestrationReadScope, AuthSettingsWriteScope],
    ...registryState.envs.get(id),
    ...state,
  };
  registryState.envs.set(id, next);
  const registry = registryState.registry!;
  registry.set(
    getConnectionAtom(id),
    AsyncResult.success({ phase: next.phase, generation: next.generation }),
  );
  registry.set(getSettingsAtom(id), next.settings);
  registry.set(
    getSessionAtom(id),
    AsyncResult.success({
      authenticated: true,
      auth: {
        policy: "desktop-managed-local" as const,
        bootstrapMethods: ["desktop-bootstrap"] as const,
        sessionMethods: ["bearer-access-token"] as const,
        sessionCookieName: "t3_session",
      },
      sessionMethod: "bearer-access-token" as const,
      scopes: next.scopes,
    } satisfies AuthSessionState),
  );
  registry.set(registryState.catalogAtom!, {
    entries: new Map(
      [...registryState.envs.keys()].map((envId) => [envId, { environmentId: envId }]),
    ),
  });
}

const serverDismissed = (id: EnvironmentId) =>
  registryState.envs.get(id)?.settings?.githubStarPromptDismissed;

function setup({
  writable = true,
  alreadyStarred = false,
  wins = 1,
  clientHydrated = true,
  clientHydrateError = null as Error | null,
  serverSettings = DEFAULT_SERVER_SETTINGS as ServerSettings | null,
  localDismissed = false,
} = {}) {
  vi.clearAllTimers();
  let nextToastId = 0;
  toastCallbacks.clear();
  add.mockReset().mockImplementation((options) => {
    const id = `toast-${++nextToastId}`;
    toastCallbacks.set(id, options.onClose);
    return id;
  });
  update.mockReset();
  closeToast.mockReset().mockImplementation((id) => {
    if (id === undefined) return;
    const onClose = toastCallbacks.get(id);
    toastCallbacks.delete(id);
    onClose?.();
  });
  openExternal.mockClear();
  serverUpdateCalls.length = 0;
  starred.value = alreadyStarred;
  starred.failed = false;
  starred.starWorks = true;
  starred.deferStar = null;
  starred.duringCheck = () => {};
  page.focused = true;
  page.alerts = [];
  threads.running = false;
  threads.pending = false;

  registryState.registry = AtomRegistry.make();
  registryState.catalogAtom = Atom.make<{
    readonly entries: ReadonlyMap<EnvironmentId, { readonly environmentId: EnvironmentId }>;
  }>({ entries: new Map() }).pipe(Atom.keepAlive);
  registryState.connectionAtoms.clear();
  registryState.settingsAtoms.clear();
  registryState.sessionAtoms.clear();
  registryState.envs.clear();
  setEnvironment(environmentId, { settings: serverSettings });

  clientSettingsState.value = DEFAULT_CLIENT_SETTINGS;
  clientSettingsState.hydrated = clientHydrated;
  clientSettingsState.hydrateError = clientHydrateError;
  clientSettingsState.listeners.clear();
  clientSettingsState.hydrationListeners.clear();

  const store = new Map<string, string>();
  if (wins > 0) store.set("t3code:github-star-prompt:clean-wins", String(wins));
  if (localDismissed) store.set(DISMISSED_KEY, "true");
  vi.stubGlobal("document", {
    hasFocus: () => page.focused,
    querySelectorAll: (selector: string) =>
      page.alerts
        .filter((alert) => selector.includes(`[role="${alert.role ?? "alert"}"]`))
        .map((alert) => ({
          textContent: alert.textContent,
          getAttribute: () => alert.role ?? "alert",
          getClientRects: () => (alert.visible === false ? [] : [{}]),
        })),
  });
  const windowEvents = new EventTarget();
  vi.stubGlobal("window", {
    addEventListener: windowEvents.addEventListener.bind(windowEvents),
    removeEventListener: windowEvents.removeEventListener.bind(windowEvents),
    dispatchEvent: windowEvents.dispatchEvent.bind(windowEvents),
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        if (!writable) throw new Error("QuotaExceededError");
        store.set(key, value);
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
    },
  });
  return store;
}

// A fresh module import stands in for an app reload; storage and settings survive it.
async function startSession() {
  vi.resetModules();
  return import("./GitHubStarPrompt");
}

type Session = Awaited<ReturnType<typeof startSession>>;
async function ask(session: Session | Promise<Session>) {
  const pending = (await session).recordPositiveMoment(environmentId);
  await vi.advanceTimersByTimeAsync(STAR_PROMPT_SETTLE_MS);
  await pending;
}

const click = (props: unknown) => (props as { onClick: () => unknown }).onClick();

describe("GitHubStarPrompt intentional gating", () => {
  vi.useFakeTimers();

  it("fires only on genuine positive moments, once per session, and never again once closed", async () => {
    vi.setSystemTime(new Date("2026-12-17T12:00:00Z"));
    const store = setup();
    let session = await startSession();
    // Blind idle time without a positive moment must never trigger the prompt.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(add).not.toHaveBeenCalled();

    await ask(session);
    await ask(session);
    expect(add).toHaveBeenCalledOnce();

    // A reload without a close saves nothing, so the next session asks again.
    expect(serverDismissed(environmentId)).toBe(false);
    session = await startSession();
    await ask(session);
    expect(add).toHaveBeenCalledTimes(2);

    add.mock.lastCall?.[0].onClose?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(store.get(DISMISSED_KEY)).toBe("true");
    expect(clientSettingsState.value?.githubStarPromptDismissed).toBe(true);
    expect(serverDismissed(environmentId)).toBe(true);

    // A reinstall or a new browser has empty client stores; the server still holds the dismissal.
    store.delete(DISMISSED_KEY);
    clientSettingsState.value = DEFAULT_CLIENT_SETTINGS;
    session = await startSession();
    await ask(session);
    expect(add).toHaveBeenCalledTimes(2);
    vi.unstubAllGlobals();
  });

  it("suppresses the prompt for at least 15 minutes after any friction or failed preview", async () => {
    vi.setSystemTime(new Date("2026-12-17T12:00:00Z"));
    setup();
    const session = await startSession();

    session.recordStarPromptFriction();
    await ask(session);
    expect(add).not.toHaveBeenCalled();

    // Still suppressed 14 minutes 59 seconds later, even across a reload.
    await vi.advanceTimersByTimeAsync(
      STAR_PROMPT_FRICTION_COOLDOWN_MS - STAR_PROMPT_SETTLE_MS - 1_000,
    );
    const reloaded = await startSession();
    await ask(reloaded);
    expect(add).not.toHaveBeenCalled();

    // Allowed once cooldown elapses.
    await vi.advanceTimersByTimeAsync(1_000);
    await ask(reloaded);
    expect(add).toHaveBeenCalledOnce();
    vi.unstubAllGlobals();
  });

  it("never shows while an error alert is visible, a turn is running, or the window is unfocused", async () => {
    vi.setSystemTime(new Date("2026-12-17T12:00:00Z"));
    setup();
    const session = await startSession();

    page.alerts = [{ textContent: "public/.htaccess: hidden files are not served." }];
    await ask(session);
    expect(add).not.toHaveBeenCalled();

    page.alerts = [{ textContent: "", role: "dialog" }];
    await ask(session);
    expect(add).not.toHaveBeenCalled();

    page.alerts = [];
    threads.running = true;
    await ask(session);
    expect(add).not.toHaveBeenCalled();

    threads.running = false;
    starred.duringCheck = () => {
      threads.pending = true;
    };
    await ask(session);
    expect(add).not.toHaveBeenCalled();

    threads.pending = false;
    starred.duringCheck = () => {};
    page.focused = false;
    await ask(session);
    expect(add).not.toHaveBeenCalled();

    // Friction arriving while alreadyStarred is in flight also blocks display.
    page.focused = true;
    starred.duringCheck = () => session.recordStarPromptFriction();
    await ask(session);
    expect(add).not.toHaveBeenCalled();

    // Once clear and past cooldown, a genuine positive moment succeeds.
    starred.duringCheck = () => {};
    await vi.advanceTimersByTimeAsync(STAR_PROMPT_FRICTION_COOLDOWN_MS);
    await ask(session);
    expect(add).toHaveBeenCalledOnce();
    vi.unstubAllGlobals();
  });

  it("never asks when a dismissal could not be saved", async () => {
    setup({ writable: false });
    const session = await startSession();
    await ask(session);
    expect(add).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("waits for client settings and every connected server's settings", async () => {
    setup({ clientHydrateError: new Error("read failed") });
    await ask(startSession());
    expect(add).not.toHaveBeenCalled();

    setup();
    setEnvironment(environment2Id, { settings: null });
    const session = await startSession();
    await ask(session);
    expect(add).not.toHaveBeenCalled();

    // A disconnected server cannot report a dismissal, so it does not hold the prompt back.
    setEnvironment(environment2Id, { phase: "disconnected" });
    await ask(session);
    expect(add).toHaveBeenCalledOnce();
    vi.unstubAllGlobals();
  });

  it("never asks once the environment's GitHub account starred the repo", async () => {
    setup({ alreadyStarred: true });
    let session = await startSession();
    await ask(session);
    expect(serverDismissed(environmentId)).toBe(true);
    starred.value = false;
    session = await startSession();
    await ask(session);
    expect(add).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("skips an unavailable server check without permanently dismissing", async () => {
    const store = setup();
    starred.failed = true;
    const session = await startSession();
    await ask(session);
    expect(add).not.toHaveBeenCalled();
    expect(store.has(DISMISSED_KEY)).toBe(false);
    expect(serverDismissed(environmentId)).toBe(false);
    starred.failed = false;
    await ask(session);
    expect(add).toHaveBeenCalledOnce();
    vi.unstubAllGlobals();
  });

  it("never asks when another tab or server dismisses it during the star check", async () => {
    const store = setup();
    starred.duringCheck = () => store.set(DISMISSED_KEY, "true");
    await ask(startSession());
    expect(add).not.toHaveBeenCalled();

    setup();
    starred.duringCheck = () =>
      setEnvironment(environment2Id, { settings: DISMISSED_SERVER_SETTINGS });
    await ask(startSession());
    expect(add).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("stars BuilderIO/agent-native on click, opens GitHub when starring fails, and handles expired activation", async () => {
    const store = setup();
    await ask(startSession());
    click(add.mock.lastCall?.[0].actionProps);
    await vi.advanceTimersByTimeAsync(0);
    expect(update.mock.lastCall?.[1]).toMatchObject({ title: "Thanks for the star!" });
    expect(store.get(DISMISSED_KEY)).toBe("true");
    expect(serverDismissed(environmentId)).toBe(true);
    expect(closeToast).not.toHaveBeenCalled();
    expect(openExternal).not.toHaveBeenCalled();

    setup();
    starred.starWorks = false;
    await ask(startSession());
    click(add.mock.lastCall?.[0].actionProps);
    await vi.advanceTimersByTimeAsync(0);
    expect(openExternal).toHaveBeenCalledWith("https://github.com/BuilderIO/agent-native");
    expect(serverDismissed(environmentId)).toBe(true);
    expect(update.mock.lastCall?.[1]).not.toMatchObject({
      actionProps: { children: "Open GitHub" },
    });

    const fallbackStore = setup();
    starred.starWorks = false;
    vi.stubGlobal("navigator", { userActivation: { isActive: false } });
    await ask(startSession());
    click(add.mock.lastCall?.[0].actionProps);
    await vi.advanceTimersByTimeAsync(0);
    const fallback = update.mock.lastCall?.[1];
    expect(fallback).toMatchObject({ actionProps: { children: "Open GitHub" } });
    expect(fallbackStore.has(DISMISSED_KEY)).toBe(false);
    expect(openExternal).not.toHaveBeenCalled();
    click(typeof fallback === "object" ? fallback.actionProps : undefined);
    expect(openExternal).toHaveBeenCalledOnce();
    expect(fallbackStore.get(DISMISSED_KEY)).toBe("true");
    vi.unstubAllGlobals();
  });
});

describe("startGitHubStarPromptSync", () => {
  vi.useFakeTimers();

  it("copies a dismissal from before server storage to client settings and every writable server", async () => {
    setup({ localDismissed: true, clientHydrated: false });
    const stop = (await startSession()).startGitHubStarPromptSync();
    await vi.advanceTimersByTimeAsync(0);
    expect(serverDismissed(environmentId)).toBe(true);
    expect(clientSettingsState.value?.githubStarPromptDismissed).toBe(false);

    clientSettingsState.hydrated = true;
    for (const listener of clientSettingsState.hydrationListeners) listener();
    await vi.advanceTimersByTimeAsync(0);
    expect(clientSettingsState.value?.githubStarPromptDismissed).toBe(true);

    // A server added to the fleet later gets the dismissal once this client may write its settings.
    setEnvironment(environment2Id, { scopes: [AuthOrchestrationReadScope] });
    await vi.advanceTimersByTimeAsync(0);
    expect(serverDismissed(environment2Id)).toBe(false);
    setEnvironment(environment2Id, {
      scopes: [AuthOrchestrationReadScope, AuthSettingsWriteScope],
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(serverDismissed(environment2Id)).toBe(true);
    stop();
    vi.unstubAllGlobals();
  });

  it("writes to a server that drops the field once per connection", async () => {
    setup({ localDismissed: true });
    const stop = (await startSession()).startGitHubStarPromptSync();
    setEnvironment(environment2Id, { legacyServer: true });
    await vi.advanceTimersByTimeAsync(0);
    // Later fleet changes run the sync again.
    setEnvironment(environment2Id, { scopes: [AuthOrchestrationReadScope] });
    setEnvironment(environment2Id, {
      scopes: [AuthOrchestrationReadScope, AuthSettingsWriteScope],
    });
    await vi.advanceTimersByTimeAsync(0);
    const writes = () => serverUpdateCalls.filter((call) => call.environmentId === environment2Id);
    expect(writes()).toHaveLength(1);

    // The server reconnects after an upgrade.
    setEnvironment(environment2Id, { legacyServer: false, generation: 2 });
    await vi.advanceTimersByTimeAsync(0);
    expect(writes()).toHaveLength(2);
    expect(serverDismissed(environment2Id)).toBe(true);
    stop();
    vi.unstubAllGlobals();
  });

  it("takes a dismissal from a server on a fresh install and closes an open prompt", async () => {
    const store = setup();
    const session = await startSession();
    const stop = session.startGitHubStarPromptSync();
    await ask(session);
    expect(add).toHaveBeenCalledOnce();

    setEnvironment(environment2Id, { settings: DISMISSED_SERVER_SETTINGS });
    await vi.advanceTimersByTimeAsync(0);
    expect(closeToast).toHaveBeenCalledWith(add.mock.results[0]?.value);
    expect(store.get(DISMISSED_KEY)).toBe("true");
    expect(clientSettingsState.value?.githubStarPromptDismissed).toBe(true);
    expect(serverDismissed(environmentId)).toBe(true);
    stop();
    vi.unstubAllGlobals();
  });

  it("does not thank or open GitHub when another server dismisses during a star request", async () => {
    setup();
    let finishStar!: () => void;
    starred.deferStar = new Promise<void>((resolve) => {
      finishStar = resolve;
    });
    const session = await startSession();
    const stop = session.startGitHubStarPromptSync();
    await ask(session);
    click(add.mock.lastCall?.[0].actionProps);
    setEnvironment(environment2Id, { settings: DISMISSED_SERVER_SETTINGS });
    await vi.advanceTimersByTimeAsync(0);
    expect(closeToast).toHaveBeenCalledWith(add.mock.results[0]?.value);

    finishStar();
    await vi.advanceTimersByTimeAsync(0);
    expect(update).toHaveBeenCalledOnce();
    expect(openExternal).not.toHaveBeenCalled();
    stop();
    vi.unstubAllGlobals();
  });

  it("asks only on the second clean win, and counts no win made under friction or while busy", async () => {
    vi.setSystemTime(new Date("2026-12-17T12:00:00Z"));
    const store = setup({ wins: 0 });
    const session = await startSession();
    await ask(session);
    expect(add).not.toHaveBeenCalled();

    // A win during cooldown or while a chat is running is not a clean win.
    session.recordStarPromptFriction();
    await ask(session);
    await vi.advanceTimersByTimeAsync(STAR_PROMPT_FRICTION_COOLDOWN_MS);
    threads.running = true;
    await ask(session);
    expect(store.get("t3code:github-star-prompt:clean-wins")).toBe("1");
    expect(add).not.toHaveBeenCalled();

    threads.running = false;
    await ask(session);
    expect(add).toHaveBeenCalledOnce();
    vi.unstubAllGlobals();
  });

  it("keeps the clean-win count across a restart", async () => {
    setup({ wins: 0 });
    await ask(startSession());
    await ask(startSession());
    expect(add).toHaveBeenCalledOnce();
    vi.unstubAllGlobals();
  });

  it("stays quiet when an error or another chat's work lands during the settle window", async () => {
    vi.setSystemTime(new Date("2026-12-17T12:00:00Z"));
    setup();
    const session = await startSession();
    const pending = session.recordPositiveMoment(environmentId);
    await vi.advanceTimersByTimeAsync(STAR_PROMPT_SETTLE_MS - 1);
    session.recordStarPromptFriction();
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(add).not.toHaveBeenCalled();

    // A second chat starting inside the window blocks it just the same.
    await vi.advanceTimersByTimeAsync(STAR_PROMPT_FRICTION_COOLDOWN_MS);
    const second = session.recordPositiveMoment(environmentId);
    threads.running = true;
    await vi.advanceTimersByTimeAsync(STAR_PROMPT_SETTLE_MS);
    await second;
    expect(add).not.toHaveBeenCalled();

    threads.running = false;
    await ask(session);
    expect(add).toHaveBeenCalledOnce();
    vi.unstubAllGlobals();
  });

  it("withdraws a visible request on a late error without recording a dismissal", async () => {
    vi.setSystemTime(new Date("2026-12-17T12:00:00Z"));
    const store = setup();
    const session = await startSession();
    await ask(session);
    const options = add.mock.lastCall?.[0];
    session.recordStarPromptFriction();
    options?.onClose?.();
    expect(store.has("t3code:github-star-prompt:dismissed")).toBe(false);
    vi.unstubAllGlobals();
  });

  it("needs no analytics or telemetry to decide", async () => {
    setup();
    vi.stubGlobal("navigator", { doNotTrack: "1" });
    await ask(startSession());
    expect(add).toHaveBeenCalledOnce();
    vi.unstubAllGlobals();
  });
});
