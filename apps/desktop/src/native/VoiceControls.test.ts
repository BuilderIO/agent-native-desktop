import { expect, it, vi } from "vite-plus/test";
import { createVoiceControls } from "./VoiceControls.ts";

it("enables dictation after successful onboarding without another toggle", async () => {
  let enabled = false;
  const events: string[] = [];
  const controls = createVoiceControls({
    isEnabled: () => enabled,
    enable: async () => {
      events.push("enable");
      enabled = true;
    },
    disable: vi.fn(),
  });
  await controls.completeSetup(async () => {
    events.push("save");
  }, new AbortController().signal);
  expect(events).toEqual(["save", "enable"]);
  expect(enabled).toBe(true);
});

it("activates only after setup is durably saved, and reports activation failure", async () => {
  let saved!: () => void;
  const pending = new Promise<void>((resolve) => {
    saved = resolve;
  });
  const enable = vi.fn(async () => {
    throw new Error("Microphone unavailable");
  });
  const controls = createVoiceControls({ isEnabled: () => false, enable, disable: vi.fn() });
  const signal = new AbortController().signal;
  const result = controls.completeSetup(() => pending, signal);
  expect(enable).not.toHaveBeenCalled();
  saved();
  await expect(result).rejects.toThrow("Microphone unavailable");
  expect(enable).toHaveBeenCalledExactlyOnceWith(signal);
});

it("does not activate after failed or cancelled setup", async () => {
  const enable = vi.fn();
  const controls = createVoiceControls({ isEnabled: () => false, enable, disable: vi.fn() });
  const abort = new AbortController();
  await expect(
    controls.completeSetup(async () => {
      throw new Error("Save failed");
    }, abort.signal),
  ).rejects.toThrow("Save failed");
  await expect(
    controls.completeSetup(async () => {
      abort.abort(new Error("Account changed"));
    }, abort.signal),
  ).rejects.toThrow("Account changed");
  expect(enable).not.toHaveBeenCalled();
});

it("uses explicit enable intent rather than toggling an already enabled runtime", async () => {
  let enabled = false;
  const enable = vi.fn(async () => {
    enabled = true;
  });
  const disable = vi.fn(async () => {
    enabled = false;
  });
  const controls = createVoiceControls({ isEnabled: () => enabled, enable, disable });
  const signal = new AbortController().signal;
  await controls.setEnabled(true, signal);
  await controls.setEnabled(true, signal);
  expect(enable).toHaveBeenCalledOnce();
  expect(disable).not.toHaveBeenCalled();
  await controls.setEnabled(false, signal);
  expect(disable).toHaveBeenCalledOnce();
  expect(enabled).toBe(false);
});
