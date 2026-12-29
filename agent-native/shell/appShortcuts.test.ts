import { describe, expect, it, vi } from "vite-plus/test";
import type { AppShortcutRow, AppShortcutState } from "@t3tools/contracts/appShortcuts";

import {
  DESKTOP_ORIGIN_ALLOWLIST,
  DESKTOP_WORKSPACES,
  resolveWorkspaceApps,
  shellAppKey,
} from "./appProfile";
import {
  AppShortcutController,
  acceleratorFromKeyEvent,
  migrateLegacyShortcuts,
  normalizeAccelerator,
  type ShortcutApp,
  type ShortcutPort,
  type ShortcutRegistrar,
  type ShortcutStorage,
} from "./appShortcuts";

const MAIL_KEY = JSON.stringify(["beta", "mail"]);
const CONTENT_KEY = JSON.stringify(["beta", "content"]);
const CALENDAR_KEY = JSON.stringify(["beta", "calendar"]);
const CRM_KEY = JSON.stringify(["default", "crm"]);

const catalog: ReadonlyArray<ShortcutApp> = [
  { appKey: MAIL_KEY, appId: "mail", name: "Mail", workspaceName: "Beta" },
  { appKey: CONTENT_KEY, appId: "content", name: "Content", workspaceName: "Beta" },
  { appKey: CALENDAR_KEY, appId: "calendar", name: "Calendar", workspaceName: "Beta" },
  { appKey: CRM_KEY, appId: "crm", name: "CRM", workspaceName: "Default" },
];

function makeRegistrar() {
  const handlers = new Map<string, () => void>();
  const foreign = new Set<string>();
  const reject = new Set<string>();
  const unregistered: string[] = [];
  const registrar: ShortcutRegistrar & {
    handlers: Map<string, () => void>;
    foreign: Set<string>;
    reject: Set<string>;
    unregistered: string[];
  } = {
    handlers,
    foreign,
    reject,
    unregistered,
    register(accelerator, handler) {
      if (foreign.has(accelerator) || reject.has(accelerator)) return false;
      if (handlers.has(accelerator)) return false;
      handlers.set(accelerator, handler);
      return true;
    },
    unregister(accelerator) {
      handlers.delete(accelerator);
      unregistered.push(accelerator);
    },
    isRegistered(accelerator) {
      return handlers.has(accelerator) || foreign.has(accelerator);
    },
  };
  return registrar;
}

function makeStorage(initial: string | null) {
  let value = initial;
  let failNext = false;
  const writes: string[] = [];
  const storage: ShortcutStorage & {
    writes: string[];
    value: () => string | null;
    failNextWrite: () => void;
  } = {
    writes,
    value: () => value,
    failNextWrite: () => {
      failNext = true;
    },
    load: async () => value,
    replace: async (next) => {
      if (failNext) {
        failNext = false;
        throw new Error("write failed");
      }
      value = next;
      writes.push(next);
    },
  };
  return storage;
}

function makePort(initial?: { visible: boolean; frontmost: boolean; appKey: string | null }) {
  let snap = initial ?? { visible: true, frontmost: true, appKey: null };
  const calls: string[] = [];
  let openResult = true;
  const port: ShortcutPort & {
    calls: string[];
    setSnapshot: (next: { visible: boolean; frontmost: boolean; appKey: string | null }) => void;
    setOpenResult: (next: boolean) => void;
  } = {
    calls,
    setSnapshot: (next) => {
      snap = { ...next };
    },
    setOpenResult: (next) => {
      openResult = next;
    },
    snapshot: () => ({ ...snap }),
    open: async (appKey) => {
      calls.push(`open:${appKey}`);
      if (!openResult) return false;
      snap = { visible: true, frontmost: true, appKey };
      return true;
    },
    reveal: async () => {
      calls.push("reveal");
    },
    hide: () => {
      calls.push("hide");
      snap = { ...snap, visible: false };
    },
  };
  return port;
}

async function makeController(over?: {
  saved?: string | null;
  catalog?: ReadonlyArray<ShortcutApp>;
  registrar?: ReturnType<typeof makeRegistrar>;
  storage?: ReturnType<typeof makeStorage>;
  port?: ReturnType<typeof makePort>;
  loadLegacy?: () => Promise<{ current: unknown; backup: unknown }>;
  onChanged?: () => void;
}) {
  const registrar = over?.registrar ?? makeRegistrar();
  const storage = over?.storage ?? makeStorage(over?.saved ?? null);
  const port = over?.port ?? makePort();
  const loadLegacy = over?.loadLegacy ?? vi.fn(async () => ({ current: null, backup: null }));
  const controller = await AppShortcutController.open({
    catalog: over?.catalog ?? catalog,
    platform: "darwin",
    storage,
    registrar,
    port,
    loadLegacy,
    ...(over?.onChanged ? { onChanged: over.onChanged } : {}),
  });
  return { controller, registrar, storage, port, loadLegacy };
}

function row(state: AppShortcutState, appKey: string): AppShortcutRow | undefined {
  return state.rows.find((entry) => entry.appKey === appKey);
}

describe("normalizeAccelerator", () => {
  it("canonicalizes aliases and modifier order", () => {
    expect(normalizeAccelerator("Cmd+Shift+Control+Option+V")).toBe("Control+Alt+Shift+Command+V");
    expect(normalizeAccelerator("ctrl+v")).toBe("Control+V");
    expect(normalizeAccelerator("control + alt + v")).toBe("Control+Alt+V");
  });

  it("resolves CommandOrControl per platform", () => {
    expect(normalizeAccelerator("CommandOrControl+Q", "darwin")).toBe("Command+Q");
    expect(normalizeAccelerator("CommandOrControl+Q", "win32")).toBe("Control+Q");
    expect(normalizeAccelerator("CmdOrCtrl+Q", "linux")).toBe("Control+Q");
  });

  it("rejects modifier-only, unsafe single letters, and unknown keys", () => {
    expect(normalizeAccelerator("Control+Alt")).toBeNull();
    expect(normalizeAccelerator("A")).toBeNull();
    expect(normalizeAccelerator("")).toBeNull();
    expect(normalizeAccelerator("Control+NotAKey")).toBeNull();
    expect(normalizeAccelerator("Control+A+B")).toBeNull();
  });

  it("accepts function and named keys without modifiers", () => {
    expect(normalizeAccelerator("F5")).toBe("F5");
    expect(normalizeAccelerator("Control+ArrowUp")).toBe("Control+Up");
  });
});

describe("acceleratorFromKeyEvent", () => {
  it("builds canonical accelerators from key events", () => {
    expect(
      acceleratorFromKeyEvent({
        key: "v",
        ctrlKey: true,
        altKey: false,
        shiftKey: false,
        metaKey: false,
      }),
    ).toBe("Control+V");
    expect(
      acceleratorFromKeyEvent({
        key: "ArrowUp",
        ctrlKey: true,
        altKey: false,
        shiftKey: true,
        metaKey: false,
      }),
    ).toBe("Control+Shift+Up");
  });

  it("returns null for modifier-only, Escape, and unmodified letters", () => {
    expect(
      acceleratorFromKeyEvent({
        key: "Control",
        ctrlKey: true,
        altKey: false,
        shiftKey: false,
        metaKey: false,
      }),
    ).toBeNull();
    expect(
      acceleratorFromKeyEvent({
        key: "Escape",
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        metaKey: false,
      }),
    ).toBeNull();
    expect(
      acceleratorFromKeyEvent({
        key: "a",
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        metaKey: false,
      }),
    ).toBeNull();
  });
});

describe("migrateLegacyShortcuts", () => {
  const legacy = (bindings: unknown[]) => ({ version: 1, bindings });

  it("prefers the backup Control+Alt binding over a Command+Control current", () => {
    const config = migrateLegacyShortcuts(
      legacy([
        { app: "mail", accelerator: "Command+Control+V", enabled: true, behavior: "toggle" },
      ]),
      legacy([{ app: "mail", accelerator: "Control+Alt+V", enabled: true, behavior: "toggle" }]),
      catalog,
      "darwin",
    );
    expect(config).toEqual({
      version: 1,
      bindings: [{ appKey: MAIL_KEY, accelerator: "Control+Alt+V" }],
    });
  });

  it("normalizes Command+Control to Control+Alt when no backup exists", () => {
    const config = migrateLegacyShortcuts(
      legacy([
        { app: "mail", accelerator: "Command+Control+V", enabled: true, behavior: "toggle" },
      ]),
      null,
      catalog,
      "darwin",
    );
    expect(config.bindings).toEqual([{ appKey: MAIL_KEY, accelerator: "Control+Alt+V" }]);
  });

  it("maps legacy app ids to catalog app keys", () => {
    const config = migrateLegacyShortcuts(
      legacy([
        { app: "mail-2-beta", accelerator: "Alt+Command+J", enabled: true, behavior: "toggle" },
        {
          app: "content-2-beta",
          accelerator: "Control+Shift+D",
          enabled: true,
          behavior: "toggle",
        },
      ]),
      null,
      catalog,
      "darwin",
    );
    expect(config.bindings).toEqual([
      { appKey: MAIL_KEY, accelerator: "Alt+Command+J" },
      { appKey: CONTENT_KEY, accelerator: "Control+Shift+D" },
    ]);
  });

  it("preserves disabled current bindings", () => {
    const config = migrateLegacyShortcuts(
      legacy([{ app: "mail", accelerator: "Control+Alt+V", enabled: false, behavior: "toggle" }]),
      legacy([{ app: "mail", accelerator: "Control+Alt+V", enabled: true, behavior: "toggle" }]),
      catalog,
      "darwin",
    );
    expect(config.bindings).toEqual([{ appKey: MAIL_KEY, accelerator: null }]);
  });

  it("defaults the three beta apps only when both configs are invalid or absent", () => {
    const config = migrateLegacyShortcuts(null, null, catalog, "darwin");
    expect(config.bindings).toEqual([
      { appKey: MAIL_KEY, accelerator: "Control+Alt+V" },
      { appKey: CONTENT_KEY, accelerator: "Control+Alt+D" },
      { appKey: CALENDAR_KEY, accelerator: "Control+Alt+A" },
    ]);
  });

  it("imports a valid empty legacy config as empty", () => {
    const config = migrateLegacyShortcuts(legacy([]), null, catalog, "darwin");
    expect(config).toEqual({ version: 1, bindings: [] });
  });
});

describe("AppShortcutController", () => {
  it("registers bindings and reports rows", async () => {
    const { controller, registrar } = await makeController();
    await controller.setBinding({ appKey: MAIL_KEY, accelerator: "Control+Alt+V" });
    const state = controller.getState();
    expect(row(state, MAIL_KEY)).toMatchObject({
      appKey: MAIL_KEY,
      appId: "mail",
      name: "Mail",
      workspaceName: "Beta",
      accelerator: "Control+Alt+V",
      status: "registered",
      error: null,
    });
    expect(registrar.handlers.has("Control+Alt+V")).toBe(true);
  });

  it("dispatches owned native activation without opening, revealing, or hiding the main window", async () => {
    const port = makePort({ visible: true, frontmost: true, appKey: MAIL_KEY });
    const native = vi.fn(async () => true);
    Object.assign(port, { activateNative: native });
    const { controller } = await makeController({ port });
    expect(await controller.activate(MAIL_KEY)).toBe("native");
    expect(native).toHaveBeenCalledWith(MAIL_KEY);
    expect(port.calls).toEqual([]);
    native.mockRejectedValueOnce(new Error("recorder unavailable"));
    expect(await controller.activate(MAIL_KEY)).toBe("unavailable");
    expect(port.calls).toEqual([]);
    native.mockResolvedValueOnce(false);
    expect(await controller.activate(MAIL_KEY)).toBe("hidden");
    expect(port.calls).toEqual(["hide"]);
  });

  it("activates shown, switched, and hidden based on the snapshot", async () => {
    const { controller, port } = await makeController();
    await controller.setBinding({ appKey: MAIL_KEY, accelerator: "Control+Alt+V" });

    port.setSnapshot({ visible: false, frontmost: false, appKey: null });
    port.calls.length = 0;
    expect(await controller.activate(MAIL_KEY)).toBe("shown");
    expect(port.calls).toEqual([`open:${MAIL_KEY}`, "reveal"]);

    port.setSnapshot({ visible: true, frontmost: false, appKey: null });
    port.calls.length = 0;
    expect(await controller.activate(MAIL_KEY)).toBe("shown");
    expect(port.calls).toEqual([`open:${MAIL_KEY}`, "reveal"]);

    port.setSnapshot({ visible: true, frontmost: true, appKey: CONTENT_KEY });
    port.calls.length = 0;
    expect(await controller.activate(MAIL_KEY)).toBe("switched");
    expect(port.calls).toEqual([`open:${MAIL_KEY}`]);

    port.setSnapshot({ visible: true, frontmost: true, appKey: MAIL_KEY });
    port.calls.length = 0;
    expect(await controller.activate(MAIL_KEY)).toBe("hidden");
    expect(port.calls).toEqual(["hide"]);
  });

  it("returns blocked and preserves state when open is vetoed", async () => {
    const { controller, port } = await makeController();
    port.setOpenResult(false);
    port.setSnapshot({ visible: false, frontmost: false, appKey: null });
    expect(await controller.activate(MAIL_KEY)).toBe("blocked");
    expect(port.calls).toEqual([`open:${MAIL_KEY}`]);
  });

  it("rejects duplicate alias-normalized accelerators on both rows without losing old bindings", async () => {
    const { controller, registrar } = await makeController({
      saved: JSON.stringify({ version: 1, bindings: [] }),
    });
    await controller.setBinding({ appKey: MAIL_KEY, accelerator: "Control+Alt+V" });
    const state = await controller.setBinding({ appKey: CONTENT_KEY, accelerator: "Ctrl+Alt+V" });
    expect(row(state, MAIL_KEY)?.status).toBe("conflict");
    expect(row(state, CONTENT_KEY)?.status).toBe("conflict");
    expect(row(state, CONTENT_KEY)?.accelerator).toBeNull();
    expect(registrar.handlers.has("Control+Alt+D")).toBe(false);

    const recovered = await controller.setBinding({
      appKey: CONTENT_KEY,
      accelerator: "Control+Alt+D",
    });
    expect(row(recovered, MAIL_KEY)?.status).toBe("registered");
    expect(row(recovered, CONTENT_KEY)?.status).toBe("registered");
  });

  it("shows conflict on both rows for corrupted saved duplicates with no winner", async () => {
    const saved = JSON.stringify({
      version: 1,
      bindings: [
        { appKey: MAIL_KEY, accelerator: "Control+Alt+V" },
        { appKey: CONTENT_KEY, accelerator: "Control+Alt+V" },
      ],
    });
    const { controller, registrar } = await makeController({ saved });
    const state = controller.getState();
    expect(row(state, MAIL_KEY)?.status).toBe("conflict");
    expect(row(state, CONTENT_KEY)?.status).toBe("conflict");
    expect(registrar.handlers.size).toBe(0);
  });

  it("marks rows unavailable on registration failure and for foreign registrations", async () => {
    const registrar = makeRegistrar();
    registrar.reject.add("Control+Alt+D");
    registrar.foreign.add("Control+Alt+A");
    const { controller } = await makeController({ registrar });

    let state = await controller.setBinding({ appKey: CONTENT_KEY, accelerator: "Control+Alt+D" });
    expect(row(state, CONTENT_KEY)).toMatchObject({ status: "unavailable" });
    expect(row(state, CONTENT_KEY)?.error).toBeTruthy();

    state = await controller.setBinding({ appKey: CALENDAR_KEY, accelerator: "Control+Alt+A" });
    expect(row(state, CALENDAR_KEY)).toMatchObject({ status: "unavailable" });
    expect(registrar.handlers.has("Control+Alt+A")).toBe(false);
  });

  it("releases only its own registrations on rebind and quit", async () => {
    const registrar = makeRegistrar();
    registrar.foreign.add("Control+Alt+F");
    const { controller } = await makeController({ registrar });

    await controller.setBinding({ appKey: MAIL_KEY, accelerator: "Control+Alt+V" });
    await controller.setBinding({ appKey: CONTENT_KEY, accelerator: "Control+Alt+D" });
    await controller.setBinding({ appKey: MAIL_KEY, accelerator: "Control+Alt+J" });

    expect(registrar.unregistered).toContain("Control+Alt+V");
    expect(registrar.handlers.has("Control+Alt+J")).toBe(true);
    expect(registrar.handlers.has("Control+Alt+D")).toBe(true);
    expect(registrar.handlers.has("Control+Alt+V")).toBe(false);

    const beforeDispose = registrar.unregistered.length;
    controller.dispose();
    expect(registrar.handlers.has("Control+Alt+J")).toBe(false);
    expect(registrar.handlers.has("Control+Alt+D")).toBe(false);
    expect(registrar.unregistered.length).toBeGreaterThan(beforeDispose);
    expect(registrar.unregistered).not.toContain("Control+Alt+F");
    expect(registrar.foreign.has("Control+Alt+F")).toBe(true);
  });

  it("serializes binding writes so the latest value wins", async () => {
    const { controller, storage } = await makeController({
      saved: JSON.stringify({ version: 1, bindings: [] }),
    });
    const first = controller.setBinding({ appKey: MAIL_KEY, accelerator: "Control+Alt+V" });
    const second = controller.setBinding({ appKey: MAIL_KEY, accelerator: "Control+Alt+J" });
    await Promise.all([first, second]);
    const state = controller.getState();
    expect(row(state, MAIL_KEY)?.accelerator).toBe("Control+Alt+J");
    expect(storage.value()).toContain("Control+Alt+J");
    expect(storage.writes.length).toBe(2);
  });

  it("keeps old registrations and reports an inline error when the write fails", async () => {
    const { controller, registrar, storage } = await makeController({
      saved: JSON.stringify({ version: 1, bindings: [] }),
    });
    await controller.setBinding({ appKey: MAIL_KEY, accelerator: "Control+Alt+V" });
    storage.failNextWrite();

    const state = await controller.setBinding({
      appKey: CONTENT_KEY,
      accelerator: "Control+Alt+D",
    });
    expect(row(state, CONTENT_KEY)).toMatchObject({ status: "unavailable" });
    expect(row(state, CONTENT_KEY)?.error).toBeTruthy();
    expect(row(state, CONTENT_KEY)?.accelerator).toBeNull();
    expect(registrar.handlers.has("Control+Alt+V")).toBe(true);
    expect(registrar.handlers.has("Control+Alt+D")).toBe(false);
    expect(storage.value()).toContain("Control+Alt+V");
  });

  it("invokes the exact registered handler and rejects unavailable", async () => {
    const { controller, port } = await makeController({
      saved: JSON.stringify({ version: 1, bindings: [] }),
    });
    await controller.setBinding({ appKey: MAIL_KEY, accelerator: "Control+Alt+V" });
    port.setSnapshot({ visible: true, frontmost: true, appKey: MAIL_KEY });
    expect(await controller.invokeRegistered("Control+Alt+V")).toBe("hidden");
    await expect(controller.invokeRegistered("Control+Alt+D")).rejects.toThrow(/unavailable/i);
  });

  it("suppresses migration when a saved config exists, even empty", async () => {
    const loadLegacy = vi.fn(async () => ({ current: null, backup: null }));
    const saved = JSON.stringify({ version: 1, bindings: [] });
    const { controller } = await makeController({ saved, loadLegacy });
    expect(loadLegacy).toHaveBeenCalledTimes(0);
    expect(controller.getState().rows.every((entry) => entry.accelerator === null)).toBe(true);
  });

  it("throws on an invalid saved config", async () => {
    await expect(
      makeController({ saved: JSON.stringify({ version: 2, bindings: [] }) }),
    ).rejects.toThrow();
  });

  it("does not re-register when the catalog is unchanged", async () => {
    const { controller, registrar } = await makeController();
    await controller.setBinding({ appKey: MAIL_KEY, accelerator: "Control+Alt+V" });
    const before = registrar.handlers.size;
    controller.setCatalog(catalog);
    expect(registrar.handlers.size).toBe(before);
  });
});

describe("recorder ownership", () => {
  it("releases only owned keys during capture and restores them once", async () => {
    const { controller, registrar } = await makeController();
    registrar.foreign.add("Control+Alt+F19");
    const before = [...registrar.handlers.keys()];
    controller.setRecording(true);
    expect(registrar.handlers.size).toBe(0);
    expect(row(controller.getState(), MAIL_KEY)?.status).toBe("paused");
    expect(row(controller.getState(), MAIL_KEY)?.error).toBeNull();
    expect(registrar.foreign.has("Control+Alt+F19")).toBe(true);
    expect(await controller.activate(MAIL_KEY)).toBe("unavailable");
    controller.setRecording(false);
    expect([...registrar.handlers.keys()]).toEqual(before);
    controller.dispose();
    controller.setRecording(false);
    controller.setCatalog([]);
    expect(registrar.handlers.size).toBe(0);
  });
  it("does not activate first-launch bindings whose durable write failed", async () => {
    const storage = makeStorage(null);
    storage.failNextWrite();
    const { controller, registrar } = await makeController({ storage });
    expect(registrar.handlers.size).toBe(0);
    expect(
      controller.getState().rows.every((row) => row.error === "Failed to save shortcut settings."),
    ).toBe(true);
  });
});

describe("native accelerator failures", () => {
  it("keeps registration errors on their row and registers other apps", async () => {
    const registrar = makeRegistrar();
    const register = registrar.register;
    registrar.register = (key, handler) => {
      if (key === "Control+Alt+V") throw new Error("OS refused");
      return register(key, handler);
    };
    const { controller } = await makeController({ registrar });
    expect(row(controller.getState(), MAIL_KEY)?.status).toBe("unavailable");
    expect(row(controller.getState(), CONTENT_KEY)?.status).toBe("registered");
    controller.dispose();
  });
  it("uses Electron punctuation key codes rather than DOM code names", () => {
    expect(normalizeAccelerator("Control+Comma")).toBe("Control+,");
    expect(normalizeAccelerator("Control+/")).toBe("Control+/");
    expect(
      acceleratorFromKeyEvent({
        key: "+",
        code: "Equal",
        ctrlKey: true,
        altKey: false,
        shiftKey: true,
        metaKey: false,
      }),
    ).toBe("Control+Shift+Plus");
  });
});

describe("safe global key recording", () => {
  it("rejects unmodified typing and navigation keys while accepting function keys", () => {
    for (const key of ["Space", "Tab", "Enter", "Backspace", "Delete", "Up", "Home", ",", "/"])
      expect(normalizeAccelerator(key)).toBeNull();
    expect(normalizeAccelerator("F19")).toBe("F19");
    expect(normalizeAccelerator("Control+Alt+Space")).toBe("Control+Alt+Space");
  });
});

describe("stale native callbacks", () => {
  it("ignores an OS callback queued before capture released its registration", async () => {
    const { controller, registrar, port } = await makeController();
    const stale = registrar.handlers.get("Control+Alt+V")!;
    controller.setRecording(true);
    controller.setRecording(false);
    await stale();
    expect(port.calls).toEqual([]);
    controller.dispose();
  });
});

describe("desktop workspace shortcut catalog", () => {
  it("includes Chat from DESKTOP_WORKSPACES and supports binding a shortcut to it", async () => {
    const desktopCatalog: ShortcutApp[] = resolveWorkspaceApps(
      DESKTOP_WORKSPACES,
      DESKTOP_ORIGIN_ALLOWLIST,
    ).entries.map((entry) => ({
      appKey: shellAppKey(entry),
      appId: entry.appId,
      name: entry.displayName,
      workspaceName: entry.workspaceName,
    }));
    const teamChatKey = JSON.stringify(["beta", "team-chat"]);
    expect(desktopCatalog.find((app) => app.appKey === teamChatKey)).toEqual({
      appKey: teamChatKey,
      appId: "team-chat",
      name: "Team Chat",
      workspaceName: "Agent Native",
    });
    const { controller, registrar } = await makeController({ catalog: desktopCatalog });
    await controller.setBinding({ appKey: teamChatKey, accelerator: "Control+Alt+T" });
    expect(row(controller.getState(), teamChatKey)).toMatchObject({
      appId: "team-chat",
      name: "Team Chat",
      accelerator: "Control+Alt+T",
      status: "registered",
    });
    expect(registrar.handlers.has("Control+Alt+T")).toBe(true);
    controller.dispose();
  });
});
