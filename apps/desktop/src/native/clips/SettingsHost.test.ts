// oxlint-disable effecttsgo/node-builtin-import -- Private local settings fixtures.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, test, vi } from "vite-plus/test";
vi.mock("electron", () => ({ globalShortcut: {}, app: {} }));
import { createSettingsHost, type SettingsHostOptions } from "./SettingsHost.ts";
import { SettingsError, type Session } from "./SettingsBackend.ts";
import type { SettingsServices } from "./SettingsServices.ts";

async function hostFixture(openSignIn: SettingsHostOptions["openSignIn"] = async () => {}) {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "settings-host-test-"));
  const session = {
    cookies: { on() {}, removeListener() {} },
    fetch: async () => {
      throw Error("unexpected network");
    },
  } as unknown as Session;
  const native = vi.fn(async () => {
    throw new SettingsError("refused");
  });
  const services = { native } as unknown as SettingsServices;
  const host = createSettingsHost({
    stateDir: dir,
    platform: "darwin",
    session: () => session,
    isCurrent: () => true,
    openSignIn,
    services,
    login: { get: () => false, set: () => {} },
    accelerator: { isRegistered: () => false, register: () => false, unregister: () => {} },
  });
  return { host, native, cleanup: () => NodeFSP.rm(dir, { recursive: true, force: true }) };
}
test("disposed host rejects valid dispatch", async () => {
  const { host, cleanup } = await hostFixture();
  host.dispose();
  await expect(host.dispatch({ operation: "snapshot" })).rejects.toEqual(
    expect.objectContaining({ code: "session_changed" }),
  );
  await cleanup();
});
test("browser sign-in forwards the chosen provider and refuses unknown ones", async () => {
  const openSignIn = vi.fn(async (_session: unknown, _context: { provider?: string }) => {});
  const { host, cleanup } = await hostFixture(openSignIn);
  await host.dispatch({ operation: "auth.browser" });
  await host.dispatch({ operation: "auth.browser", provider: "google" });
  await host.dispatch({ operation: "auth.browser", provider: "chatgpt" });
  expect(openSignIn.mock.calls.map(([, context]) => context.provider)).toEqual([
    undefined,
    "google",
    "chatgpt",
  ]);
  await expect(host.dispatch({ operation: "auth.browser", provider: "github" })).rejects.toEqual(
    expect.objectContaining({ code: "invalid" }),
  );
  expect(openSignIn).toHaveBeenCalledTimes(3);
  await cleanup();
});
test("native payloads are allowlisted and refusal propagates without retry", async () => {
  const { host, native, cleanup } = await hostFixture();
  await expect(
    host.dispatch({
      operation: "native",
      command: "screen_memory_install_agent_connection",
      payload: { client: "bad" },
    }),
  ).rejects.toEqual(expect.objectContaining({ code: "invalid" }));
  expect(native).not.toHaveBeenCalled();
  await expect(
    host.dispatch({
      operation: "native",
      command: "screen_memory_install_agent_connection",
      payload: { client: "codex" },
    }),
  ).rejects.toEqual(expect.objectContaining({ code: "refused" }));
  expect(native).toHaveBeenCalledTimes(1);
  host.dispose();
  await cleanup();
});

test("snapshot returns observed account, provider and Labs state", async () => {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "settings-host-test-"));
  const snapshot = {
    general: {
      launchAtLogin: true,
      hideWhenInactive: false,
      canOpenPrivacySettings: true,
      accessRows: [],
      update: { label: "Updates", description: "Checking", busy: true },
    },
    recording: {
      isMac: true,
      voiceCleanupEnabled: true,
      cameraCutout: false,
      captureControlsLocked: true,
      recordShortcut: "",
      cancelShortcut: "",
      pauseShortcut: "",
      localRecordingMode: "off",
    },
    advanced: {
      isMac: true,
      whisperEnabled: false,
      regionGuidesEnabled: false,
      regionGuidesAlwaysVisible: false,
      showInScreenCapture: false,
      voiceInstructions: "",
      whisperModelId: "",
      popoverShortcut: "",
      regionGuideCount: 0,
      transcriptionMode: "native",
      keyProvider: "gemini",
      whisperStatus: null,
      serverUrl: "https://example.test",
      builderConnected: true,
      builderConnecting: false,
      providerKeySet: true,
      signedInAs: "person@example.test",
      whisperModels: [],
      deletableModels: [],
    },
    dictation: { isMac: true, enabled: true, customShortcut: "", shortcut: "fn", mode: "toggle" },
    labs: {
      signedIn: true,
      values: [{ key: "x", description: "Example", enabled: true }],
      error: null,
    },
    meetingsEnabled: true,
    dictationEnabled: true,
    rewind: null,
  };
  const session = {
    cookies: { on() {}, removeListener() {} },
    fetch: async () => {
      throw Error("unexpected network");
    },
  } as unknown as Session;
  const services = { readSnapshot: async () => snapshot } as unknown as SettingsServices;
  const host = createSettingsHost({
    stateDir: dir,
    platform: "darwin",
    session: () => session,
    isCurrent: () => true,
    openSignIn: async () => {},
    services,
    login: { get: () => true, set: () => {} },
    accelerator: { isRegistered: () => false, register: () => false, unregister: () => {} },
  });
  try {
    const actual = (await host.dispatch({ operation: "snapshot" })) as typeof snapshot;
    expect(actual.advanced.builderConnected).toBe(true);
    expect(actual.advanced.providerKeySet).toBe(true);
    expect(actual.advanced.signedInAs).toBe("person@example.test");
    expect(actual.labs.values[0]?.enabled).toBe(true);
    expect(actual.meetingsEnabled).toBe(true);
    // The Meetings pane's feature-config values are validated when present: a real mode
    // passes through, a fabricated one is rejected rather than rendering an unknown select.
    const withMeetings = snapshot as { meetings?: unknown };
    withMeetings.meetings = {
      enabled: true,
      transcriptionMode: "auto",
      notificationsEnabled: false,
    };
    await expect(host.dispatch({ operation: "snapshot" })).resolves.toMatchObject({
      meetings: { transcriptionMode: "auto", notificationsEnabled: false },
    });
    withMeetings.meetings = {
      enabled: true,
      transcriptionMode: "sometimes",
      notificationsEnabled: false,
    };
    await expect(host.dispatch({ operation: "snapshot" })).rejects.toEqual(
      expect.objectContaining({ code: "invalid_response" }),
    );
    delete withMeetings.meetings;
    delete (snapshot.advanced as Partial<typeof snapshot.advanced>).providerKeySet;
    await expect(host.dispatch({ operation: "snapshot" })).rejects.toEqual(
      expect.objectContaining({ code: "invalid_response" }),
    );
  } finally {
    host.dispose();
    await NodeFSP.rm(dir, { recursive: true, force: true });
  }
});

test("login write followed by failed readback reports an uncertain outcome", async () => {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "settings-host-test-"));
  const session = { cookies: { on() {}, removeListener() {} } } as unknown as Session;
  let enabled = false;
  const set = vi.fn((value: boolean) => {
    enabled = value;
  });
  const host = createSettingsHost({
    stateDir: dir,
    platform: "darwin",
    session: () => session,
    isCurrent: () => true,
    openSignIn: async () => {},
    services: {} as SettingsServices,
    login: {
      get: () => {
        throw Error("readback failed");
      },
      set,
    },
    accelerator: { isRegistered: () => false, register: () => false, unregister: () => {} },
  });
  try {
    await expect(host.dispatch({ operation: "login.set", enabled: true })).rejects.toEqual(
      expect.objectContaining({ code: "outcome_uncertain" }),
    );
    expect(set).toHaveBeenCalledTimes(1);
    expect(enabled).toBe(true);
  } finally {
    host.dispose();
    await NodeFSP.rm(dir, { recursive: true, force: true });
  }
});

test("a saved shortcut cannot reuse a value an earlier row already saved", async () => {
  for (const persisted of [false, true]) {
    const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "settings-host-test-"));
    if (persisted) {
      await NodeFSP.mkdir(NodePath.join(dir, "clips-recorder"), { recursive: true });
      await NodeFSP.writeFile(
        NodePath.join(dir, "clips-recorder", "settings.json"),
        JSON.stringify({ recordShortcut: "Ctrl+Shift+9" }),
      );
    }
    const session = { cookies: { on() {}, removeListener() {} } } as unknown as Session;
    const host = createSettingsHost({
      stateDir: dir,
      platform: "darwin",
      session: () => session,
      isCurrent: () => true,
      openSignIn: async () => {},
      services: {} as SettingsServices,
      shortcutAction: () => {},
      login: { get: () => false, set: () => {} },
      // No OS registration at all: the port must refuse from its own table, like the source does
      // before it registers anything.
      accelerator: { isRegistered: () => false, register: () => true, unregister: () => {} },
    });
    try {
      if (!persisted) {
        await host.dispatch({
          operation: "preference.set",
          key: "recordShortcut",
          value: "Ctrl+Shift+9",
        });
      }
      // Source shortcuts.rs 401-417: "Pause/resume recording" is the last slot and must differ from
      // the "Start/stop recording" value saved before it (in this run or in the file).
      await expect(
        host.dispatch({ operation: "preference.set", key: "pauseShortcut", value: "Ctrl+Shift+9" }),
      ).rejects.toMatchObject({
        code: "invalid",
        serverMessage: "Pause/resume recording needs a different shortcut.",
      });
      // A value no earlier row holds is accepted, even when it matches a source default (the
      // source compares saved values only and applies the defaults per slot afterwards).
      await expect(
        host.dispatch({ operation: "preference.set", key: "pauseShortcut", value: "Alt+Shift+C" }),
      ).resolves.toBeUndefined();
    } finally {
      host.dispose();
      await NodeFSP.rm(dir, { recursive: true, force: true });
    }
  }
});

test("a refused shortcut names the row, as the source's own sentence does", async () => {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "settings-host-test-"));
  const session = { cookies: { on() {}, removeListener() {} } } as unknown as Session;
  const host = createSettingsHost({
    stateDir: dir,
    platform: "darwin",
    session: () => session,
    isCurrent: () => true,
    openSignIn: async () => {},
    services: {} as SettingsServices,
    shortcutAction: () => {},
    login: { get: () => false, set: () => {} },
    accelerator: {
      isRegistered: (value) => value === "Ctrl+R",
      register: () => true,
      unregister: () => {},
    },
  });
  try {
    // Source shortcuts.rs 387-417: a duplicate is refused with "<row> needs a different shortcut."
    await expect(
      host.dispatch({ operation: "preference.set", key: "recordShortcut", value: "Ctrl+R" }),
    ).rejects.toMatchObject({
      code: "invalid",
      serverMessage: "Start/stop recording needs a different shortcut.",
    });
    await expect(
      host.dispatch({ operation: "preference.set", key: "pauseShortcut", value: "Ctrl+R" }),
    ).rejects.toMatchObject({
      serverMessage: "Pause/resume recording needs a different shortcut.",
    });
  } finally {
    host.dispose();
    await NodeFSP.rm(dir, { recursive: true, force: true });
  }
});

test("shortcut callbacks cannot act after session change or disposal", async () => {
  for (const invalidate of ["session", "dispose"] as const) {
    const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "settings-host-test-"));
    const session = { cookies: { on() {}, removeListener() {} } } as unknown as Session;
    let current = true;
    let callback: (() => void) | undefined;
    const action = vi.fn();
    const host = createSettingsHost({
      stateDir: dir,
      platform: "darwin",
      session: () => session,
      isCurrent: () => current,
      openSignIn: async () => {},
      services: {} as SettingsServices,
      shortcutAction: action,
      login: { get: () => false, set: () => {} },
      accelerator: {
        isRegistered: () => false,
        register: (_value, registered) => {
          callback = registered;
          return true;
        },
        unregister: () => {},
      },
    });
    try {
      await host.dispatch({ operation: "preference.set", key: "recordShortcut", value: "Ctrl+R" });
      expect(callback).toBeDefined();
      callback!();
      expect(action).toHaveBeenCalledTimes(1);
      if (invalidate === "session") current = false;
      else host.dispose();
      callback!();
      expect(action).toHaveBeenCalledTimes(1);
    } finally {
      host.dispose();
      await NodeFSP.rm(dir, { recursive: true, force: true });
    }
  }
});

test("settings snapshot falls back to local truth when the settings service is unavailable", async () => {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "settings-host-test-"));
  await NodeFSP.mkdir(NodePath.join(dir, "clips-recorder"), { recursive: true });
  await NodeFSP.writeFile(
    NodePath.join(dir, "clips-recorder", "settings.json"),
    JSON.stringify({ hideWhenInactive: true, recordShortcut: "Cmd+R", voiceShortcut: "both" }),
  );
  const session = {
    cookies: { on() {}, removeListener() {} },
    fetch: async () => {
      throw Error("offline");
    },
  } as unknown as Session;
  const services = {
    readSnapshot: async () => {
      throw new SettingsError("unavailable");
    },
    getFeatureConfig: async () => ({ voiceEnabled: false, localRecordingMode: "composed" }),
  } as unknown as SettingsServices;
  const host = createSettingsHost({
    stateDir: dir,
    platform: "darwin",
    session: () => session,
    isCurrent: () => true,
    openSignIn: async () => {},
    services,
    login: { get: () => true, set: () => {} },
    accelerator: { isRegistered: () => false, register: () => false, unregister: () => {} },
  });
  try {
    const snapshot = (await host.dispatch({ operation: "snapshot" })) as {
      general: {
        launchAtLogin: boolean;
        hideWhenInactive: boolean;
        accessRows: Array<{ key: string; granted: boolean | null }>;
      };
      recording: { localRecordingMode: string; recordShortcut: string };
      advanced: { signedInAs: string | null };
      dictation: { enabled: boolean; shortcut: string };
      labs: { signedIn: boolean; values: unknown[] };
      preferences: { hideWhenInactive?: boolean; recordShortcut?: string };
    };
    expect(snapshot.general.launchAtLogin).toBe(true);
    expect(snapshot.general.hideWhenInactive).toBe(true);
    expect(snapshot.recording.localRecordingMode).toBe("composed");
    expect(snapshot.recording.recordShortcut).toBe("Cmd+R");
    expect(snapshot.dictation.enabled).toBe(false);
    expect(snapshot.dictation.shortcut).toBe("both");
    expect(snapshot.advanced.signedInAs).toBeNull();
    expect(snapshot.labs.signedIn).toBe(false);
    expect(snapshot.preferences.hideWhenInactive).toBe(true);
    expect(snapshot.general.accessRows.map((row) => row.key)).toEqual([
      "screen",
      "microphone",
      "camera",
      "speech",
      "input-monitoring",
    ]);
  } finally {
    host.dispose();
    await NodeFSP.rm(dir, { recursive: true, force: true });
  }
});

test("sign-in snapshot reports the service origin when its service is unavailable", async () => {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "settings-host-test-"));
  const session = { cookies: { on() {}, removeListener() {} } } as unknown as Session;
  const services = {
    readSignIn: async () => {
      throw new SettingsError("unavailable");
    },
  } as unknown as SettingsServices;
  const host = createSettingsHost({
    stateDir: dir,
    platform: "darwin",
    serviceBaseUrl: "https://labs.agent-native.com/clips",
    session: () => session,
    isCurrent: () => true,
    openSignIn: async () => {},
    services,
    login: { get: () => false, set: () => {} },
    accelerator: { isRegistered: () => false, register: () => false, unregister: () => {} },
  });
  try {
    await expect(host.dispatch({ operation: "signin.snapshot" })).resolves.toEqual({
      serverHost: "labs.agent-native.com",
      serverReachable: true,
    });
  } finally {
    host.dispose();
    await NodeFSP.rm(dir, { recursive: true, force: true });
  }
});
