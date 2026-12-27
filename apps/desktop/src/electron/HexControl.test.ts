import { expect, it, vi } from "vite-plus/test";
import { sameHexProcess, setHexSounds } from "./HexControl.ts";

const status =
  (pid: number, app_version = "3.9.1") =>
  async () => ({ pid, app_version });
const sound = (value: boolean) => ({ settings: [{ key: "sound_effects", value }] });

it("requires the launched PID and the pinned Hex version", async () => {
  expect(await sameHexProcess(status(42), 42)).toBe(true);
  expect(await sameHexProcess(status(73), 42)).toBe(false);
  expect(await sameHexProcess(status(42, "3.9.0"), 42)).toBe(false);
  expect(await sameHexProcess(async () => ({ code: "not-running" }), 42)).toBe(false);
});

it("only writes the fixed setting and requires a separate readback", async () => {
  const run = vi
    .fn()
    .mockResolvedValueOnce(sound(true))
    .mockResolvedValueOnce({ changed: true })
    .mockResolvedValueOnce(sound(false));
  expect(await setHexSounds(run, false, async () => true)).toBe(true);
  expect(run.mock.calls).toEqual([
    [["settings", "get", "sound_effects"]],
    [["settings", "set", "sound_effects", "false"]],
    [["settings", "get", "sound_effects"]],
  ]);
  run.mockResolvedValue(sound(true));
  expect(await setHexSounds(run, false, async () => true)).toBe(false);
});

it("leaves closed, changed, unknown and already correct targets alone", async () => {
  for (const [reply, current, success] of [
    [sound(true), false, false],
    [{ settings: [{ key: "something_else", value: true }] }, true, false],
    [{ settings: [] }, true, false],
    [sound(false), true, true],
  ] as const) {
    const run = vi.fn().mockResolvedValue(reply);
    expect(await setHexSounds(run, false, async () => current)).toBe(success);
    expect(run).toHaveBeenCalledOnce();
  }
});

it("does not confirm or undo a write when the turn stops before readback", async () => {
  let active = true;
  let enabled = true;
  const run = vi.fn(async (args: string[]) => {
    if (args[1] === "set") {
      enabled = args[3] === "true";
      active = false;
    }
    return sound(enabled);
  });
  expect(await setHexSounds(run, false, async () => active)).toBe(false);
  expect(enabled).toBe(false);
  expect(run.mock.calls.map(([args]) => args[1])).toEqual(["get", "set", "get"]);
});
