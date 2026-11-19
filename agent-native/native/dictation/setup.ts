import { NativeExtensionHelper } from "./helper-client.ts";
import type { PermissionStateAdapter } from "../permissions/index.ts";

type Shortcut = "fn" | "control+space" | "option+space";
type Permission = "microphone" | "accessibility" | "inputMonitoring";
type Grant = "granted" | "denied" | "unknown" | "unavailable";
type Event =
  | {
      type: "modelProgress";
      modelId: string;
      state: "downloading" | "verifying" | "ready";
      downloadedBytes?: number;
      totalBytes?: number;
    }
  | { type: "key"; shortcut: Shortcut; phase: "down" | "up" }
  | { type: "transcript"; attempt: string; text: string }
  | { type: "error"; attempt: string; message: string };
type Practice = { down(): Promise<void>; up(): Promise<void>; dispose(): Promise<void> };
type Progress = {
  version: 1;
  step: "welcome" | "microphone" | "accessibility" | "shortcut" | "practice";
  shortcut: Shortcut;
};

export function createVoiceSetupHost(options: {
  shortcutHelper: string;
  permissions: Pick<PermissionStateAdapter, "state" | "openGrantHelp">;
  authorize(signal: AbortSignal): Promise<void>;
  suspendNormal(signal: AbortSignal): Promise<void>;
  preparePractice(
    shortcut: Shortcut,
    signal: AbortSignal,
    report: (progress: Extract<Event, { type: "modelProgress" }>) => void,
  ): Promise<void>;
  createPractice(
    shortcut: Shortcut,
    deliver: (text: string, signal: AbortSignal) => Promise<void>,
    signal: AbortSignal,
    report: (message: string) => void,
  ): Promise<Practice>;
  saveCompletion(value: { version: 1; shortcut: Shortcut }, signal: AbortSignal): Promise<void>;
  saveProgress(value: Progress, signal: AbortSignal): Promise<void>;
}) {
  const helper = new NativeExtensionHelper(options.shortcutHelper);
  const listeners = new Set<(event: Event) => void>();
  let lifetime = new AbortController();
  let selected: Shortcut | undefined;
  let pressed = false;
  let tested = false;
  let dictated = false;
  type Owner = {
    id: string;
    abort: AbortController;
    flow: Practice | undefined;
    closing: Promise<void> | undefined;
  };
  let active: Owner | undefined;
  const emit = (event: Event) => {
    for (const listener of listeners) listener(event);
  };
  const key = (phase: "down" | "up") => (shortcut: unknown) => {
    if (selected && shortcut === selected && !lifetime.signal.aborted) {
      if (phase === "down") pressed = true;
      else {
        tested ||= pressed;
        pressed = false;
      }
      emit({ type: "key", shortcut: selected, phase });
    }
  };
  helper.on("hotkeyDown", key("down"));
  helper.on("hotkeyUp", key("up"));
  const signalFor = (signal: AbortSignal) => AbortSignal.any([signal, lifetime.signal]);
  const authorize = async (signal: AbortSignal) => {
    signal.throwIfAborted();
    await options.authorize(signal);
    signal.throwIfAborted();
  };
  const cleanup = (owner: Owner): Promise<void> => {
    owner.abort.abort();
    if (!owner.flow) return Promise.resolve();
    return (owner.closing ??= owner.flow.dispose());
  };
  const cancelPractice = async (id: string) => {
    if (active?.id !== id) return;
    const previous = active;
    active = undefined;
    await cleanup(previous);
  };
  const grants = async (signal: AbortSignal) => {
    await authorize(signal);
    const states = await Promise.all([
      options.permissions.state("microphone"),
      options.permissions.state("accessibility"),
      options.permissions.state("input-monitoring"),
    ]);
    await authorize(signal);
    const normalize = (state: string): Grant =>
      state === "granted" || state === "denied" || state === "unavailable" ? state : "unknown";
    return {
      microphone: normalize(states[0]!),
      accessibility: normalize(states[1]!),
      inputMonitoring: normalize(states[2]!),
    };
  };
  return {
    async checkPermissions(input: AbortSignal) {
      return grants(signalFor(input));
    },
    async requestPermission(permission: Permission, input: AbortSignal) {
      const signal = signalFor(input);
      await authorize(signal);
      await options.permissions.openGrantHelp(
        permission === "inputMonitoring" ? "input-monitoring" : permission,
      );
      await authorize(signal);
    },
    async registerShortcut(shortcut: Shortcut, input: AbortSignal) {
      const signal = signalFor(input);
      if (!["fn", "control+space", "option+space"].includes(shortcut))
        throw new Error("Unsupported hold shortcut");
      await authorize(signal);
      if (active) await cancelPractice(active.id);
      selected = undefined;
      pressed = false;
      tested = false;
      dictated = false;
      await options.suspendNormal(signal);
      await authorize(signal);
      const permissions = await grants(signal);
      if (Object.values(permissions).some((state) => state !== "granted"))
        throw new Error("Allow microphone, Accessibility and Input Monitoring first");
      try {
        await helper.ready();
        await authorize(signal);
        if ((await helper.request("setHotkeys", { hotkeys: [shortcut] })) !== true)
          throw new Error("Shortcut registration failed");
        await authorize(signal);
        selected = shortcut;
      } catch (error) {
        helper.stop();
        throw error;
      }
    },
    async preparePractice(shortcut: Shortcut, input: AbortSignal) {
      const signal = signalFor(input);
      await authorize(signal);
      if (shortcut !== selected || !tested)
        throw new Error("Test your shortcut before preparing dictation");
      await options.preparePractice(shortcut, signal, (progress) => {
        if (!signal.aborted) emit(progress);
      });
      await authorize(signal);
    },
    async beginPractice(id: string, input: AbortSignal) {
      const signal = signalFor(input);
      if (!selected || active)
        throw new Error("Practice is unavailable. Register your shortcut again.");
      if (!id || id.length > 100) throw new Error("Invalid practice attempt");
      const owner: Owner = {
        id,
        abort: new AbortController(),
        flow: undefined,
        closing: undefined,
      };
      active = owner;
      const practiceSignal = AbortSignal.any([signal, owner.abort.signal]);
      try {
        const flow = await options.createPractice(
          selected,
          async (text, resultSignal) => {
            const deliverySignal = AbortSignal.any([
              owner.abort.signal,
              lifetime.signal,
              resultSignal,
            ]);
            await authorize(deliverySignal);
            if (active !== owner) throw new Error("Practice was cancelled");
            if (text.trim()) dictated = true;
            emit({ type: "transcript", attempt: id, text });
          },
          practiceSignal,
          (message) => {
            if (active === owner) emit({ type: "error", attempt: id, message });
          },
        );
        owner.flow = flow;
        if (active !== owner) throw new Error("Practice was cancelled");
        // Pressed before the checks so the attempt keeps the words spoken while they run.
        await flow.down();
        await authorize(practiceSignal);
        const permissions = await grants(practiceSignal);
        if (Object.values(permissions).some((state) => state !== "granted"))
          throw new Error("Dictation permissions changed. Check access again.");
      } catch (error) {
        if (active === owner) active = undefined;
        await cleanup(owner);
        throw error;
      }
    },
    async endPractice(id: string, input: AbortSignal) {
      const signal = signalFor(input);
      await authorize(signal);
      const owner = active;
      if (!owner || owner.id !== id || !owner.flow) throw new Error("Practice was cancelled");
      try {
        await owner.flow.up();
        await authorize(signal);
      } finally {
        await cancelPractice(id);
      }
    },
    cancelPractice,
    async saveProgress(value: Progress, input: AbortSignal) {
      const signal = signalFor(input);
      await authorize(signal);
      await options.saveProgress(value, signal);
      await authorize(signal);
    },
    async saveCompletion(value: { version: 1; shortcut: Shortcut }, input: AbortSignal) {
      const signal = signalFor(input);
      await authorize(signal);
      if (value.version !== 1 || value.shortcut !== selected)
        throw new Error("Shortcut changed. Test it again.");
      const permissions = await grants(signal);
      if (!tested || !dictated || Object.values(permissions).some((state) => state !== "granted"))
        throw new Error("Complete the shortcut test and a dictation before finishing setup");
      await options.saveCompletion(value, signal);
      await authorize(signal);
    },
    subscribe(listener: (event: Event) => void) {
      if (lifetime.signal.aborted) lifetime = new AbortController();
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size) return;
        lifetime.abort();
        selected = undefined;
        helper.stop();
        if (active) void cancelPractice(active.id).catch(() => {});
      };
    },
    async dispose() {
      lifetime.abort();
      selected = undefined;
      helper.stop();
      listeners.clear();
      if (active) await cancelPractice(active.id);
    },
  };
}
