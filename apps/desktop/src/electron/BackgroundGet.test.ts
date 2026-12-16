import { expect, it, vi } from "vite-plus/test";
import { createBackgroundGets } from "./BackgroundGet.ts";

function owner() {
  return { isDestroyed: () => false, once: vi.fn(), removeListener: vi.fn() };
}
const asOwner = (value: ReturnType<typeof owner>) => value as unknown as Electron.WebContents;

it("reports each stage of a Get with one start time, then clears it", async () => {
  const stages = vi.fn();
  const gets = createBackgroundGets(stages);
  const result = await gets.start(
    "appflowy",
    "one",
    asOwner(owner()),
    async (_signal, _before, report) => {
      report("installing");
      report("building");
      return "1.0";
    },
  );
  expect(result).toEqual({ version: "1.0" });
  expect(stages.mock.calls.map(([app, stage]) => [app, stage])).toEqual([
    ["appflowy", "downloading"],
    ["appflowy", "installing"],
    ["appflowy", "building"],
    ["appflowy", null],
  ]);
  expect(new Set(stages.mock.calls.map(([, , startedAt]) => startedAt)).size).toBe(1);
});

it("stops reporting once a Get is cancelled and still clears the stage", async () => {
  const stages = vi.fn();
  const gets = createBackgroundGets(stages);
  const web = owner();
  const reached = Promise.withResolvers<(stage: "building") => void>();
  const job = gets.start("appflowy", "two", asOwner(web), (signal, _before, report) => {
    reached.resolve(report);
    return new Promise<string>((_resolve, reject) =>
      signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }),
    );
  });
  const report = await reached.promise;
  expect(await gets.cancel("two", asOwner(web))).toEqual({ cancelled: true });
  report("building");
  expect(await job).toEqual({ setupIssue: "cancelled" });
  expect(stages.mock.calls.map(([, stage]) => stage)).toEqual(["downloading", null]);
});

it("clears the stage when a Get fails", async () => {
  const stages = vi.fn();
  const gets = createBackgroundGets(stages);
  await expect(
    gets.start("appflowy", "three", asOwner(owner()), async () => {
      throw new Error("Could not build AppFlowy.");
    }),
  ).rejects.toThrow("Could not build AppFlowy.");
  expect(stages.mock.calls.at(-1)?.[1]).toBeNull();
});
