import * as NodeEvents from "node:events";
import { expect, it, vi } from "vite-plus/test";
import { VoiceOnboardingController } from "../../shell/voice/onboarding";

const instances = vi.hoisted(() => [] as NodeEvents.EventEmitter[]);
vi.mock("./helper-client.ts", () => ({
  NativeExtensionHelper: class extends NodeEvents.EventEmitter {
    constructor() {
      super();
      instances.push(this);
    }
    ready = vi.fn(async () => {});
    request = vi.fn(async () => true);
    stop = vi.fn();
  },
}));
import { createVoiceSetupHost } from "./setup.ts";
function fixture() {
  let allowed = true;
  let spoken = "A synthetic practice sentence";
  const dispose = vi.fn(async () => {});
  const save = vi.fn(async () => {});
  const progress = vi.fn(async () => {});
  const suspendNormal = vi.fn(async () => {});
  const host = createVoiceSetupHost({
    shortcutHelper: "unused",
    permissions: { state: async () => "granted", openGrantHelp: async () => {} },
    authorize: async (signal) => {
      signal.throwIfAborted();
      if (!allowed) throw new Error("Workspace changed");
    },
    suspendNormal,
    preparePractice: async () => {},
    createPractice: async (_shortcut, deliver) => ({
      down: async () => {},
      up: async () => {
        await deliver(spoken, new AbortController().signal);
      },
      dispose,
    }),
    saveCompletion: save,
    saveProgress: progress,
  });
  const controller = new VoiceOnboardingController(host);
  controller.connect();
  const helper = instances.at(-1)!;
  return {
    host,
    controller,
    helper,
    dispose,
    save,
    progress,
    suspendNormal,
    revoke: () => {
      allowed = false;
    },
    speak: (text: string) => {
      spoken = text;
    },
  };
}
async function practice(f: ReturnType<typeof fixture>) {
  await f.controller.next();
  await f.controller.next();
  await f.controller.next();
  await f.controller.chooseShortcut("control+space");
  f.helper.emit("hotkeyDown", "control+space");
  f.helper.emit("hotkeyUp", "control+space");
  await f.controller.next();
}
it("wires native helper events to guided practice and completion", async () => {
  const f = fixture();
  await practice(f);
  f.helper.emit("hotkeyDown", "control+space");
  await vi.waitFor(() => expect(f.controller.getSnapshot().phase).toBe("recording"));
  f.helper.emit("hotkeyUp", "control+space");
  await vi.waitFor(() =>
    expect(f.controller.getSnapshot().transcript).toBe("A synthetic practice sentence"),
  );
  f.speak("");
  f.helper.emit("hotkeyDown", "control+space");
  await vi.waitFor(() => expect(f.controller.getSnapshot().phase).toBe("recording"));
  f.helper.emit("hotkeyUp", "control+space");
  await vi.waitFor(() => expect(f.controller.getSnapshot().phase).toBe("error"));
  await f.controller.finish();
  expect(f.save).toHaveBeenCalledOnce();
  expect(f.dispose).toHaveBeenCalledTimes(2);
  expect(f.controller.getSnapshot().step).toBe("complete");
  f.controller.disconnect();
  await f.host.dispose();
});
it("host rejects a renderer trying to complete without native practice evidence", async () => {
  const f = fixture();
  await practice(f);
  await expect(
    f.host.saveCompletion({ version: 1, shortcut: "control+space" }, new AbortController().signal),
  ).rejects.toThrow("Complete the shortcut test and a dictation");
  expect(f.save).not.toHaveBeenCalled();
  f.controller.disconnect();
  await f.host.dispose();
});
it("rechecks workspace before delivering a transcript", async () => {
  const f = fixture();
  await practice(f);
  f.helper.emit("hotkeyDown", "control+space");
  await vi.waitFor(() => expect(f.controller.getSnapshot().phase).toBe("recording"));
  f.revoke();
  f.helper.emit("hotkeyUp", "control+space");
  await vi.waitFor(() => expect(f.controller.getSnapshot().phase).toBe("error"));
  expect(f.controller.getSnapshot().transcript).toBe("");
  expect(f.save).not.toHaveBeenCalled();
  f.controller.disconnect();
  await f.host.dispose();
});
it("closing setup stops its dedicated helper and disposes its active practice", async () => {
  const f = fixture();
  await practice(f);
  f.helper.emit("hotkeyDown", "control+space");
  await vi.waitFor(() => expect(f.controller.getSnapshot().phase).toBe("recording"));
  f.controller.disconnect();
  await vi.waitFor(() => expect(f.dispose).toHaveBeenCalledOnce());
  expect(
    (f.helper as NodeEvents.EventEmitter & { stop: ReturnType<typeof vi.fn> }).stop,
  ).toHaveBeenCalledOnce();
  await f.host.dispose();
});

it("persists navigation only for the authorized setup owner", async () => {
  const f = fixture();
  const value = { version: 1 as const, step: "microphone" as const, shortcut: "fn" as const };
  await f.host.saveProgress(value, new AbortController().signal);
  expect(f.progress).toHaveBeenCalledExactlyOnceWith(value, expect.any(AbortSignal));
  f.revoke();
  await expect(f.host.saveProgress(value, new AbortController().signal)).rejects.toThrow(
    "Workspace changed",
  );
  expect(f.progress).toHaveBeenCalledOnce();
  f.controller.disconnect();
  await f.host.dispose();
});

it("requires normal dictation to suspend before registering a practice shortcut", async () => {
  const f = fixture();
  f.suspendNormal.mockRejectedValueOnce(new Error("Recording could not stop"));
  await expect(f.host.registerShortcut("fn", new AbortController().signal)).rejects.toThrow(
    "Recording could not stop",
  );
  await expect(f.host.preparePractice("fn", new AbortController().signal)).rejects.toThrow(
    "Test your shortcut",
  );
  await f.host.registerShortcut("fn", new AbortController().signal);
  expect(f.suspendNormal).toHaveBeenCalledTimes(2);
  f.controller.disconnect();
  await f.host.dispose();
});
