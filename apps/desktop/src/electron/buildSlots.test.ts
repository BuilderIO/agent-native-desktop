import { expect, it } from "vite-plus/test";
import { createBuildSlots } from "./buildSlots.ts";

it("runs builds in request order and frees the slot after a failure or a cancelled wait", async () => {
  const slots = createBuildSlots(1);
  const order: string[] = [];
  const first = Promise.withResolvers<void>();
  const cancelled = new AbortController();
  const jobs = [
    slots.run(() => first.promise),
    slots.run(async () => void order.push("cancelled"), cancelled.signal),
    slots.run(async () => void order.push("second")),
    slots.run(async () => void order.push("third")),
  ];
  cancelled.abort(new Error("stop"));
  await expect(jobs[1]).rejects.toThrow("stop");
  expect(order).toEqual([]);
  first.reject(new Error("build failed"));
  await expect(jobs[0]).rejects.toThrow("build failed");
  await Promise.all(jobs.slice(2));
  expect(order).toEqual(["second", "third"]);
  await slots.run(async () => void order.push("later"));
  expect(order).toEqual(["second", "third", "later"]);
});
