import { expect, it } from "vite-plus/test";

import { changeModStatus, discoverMods, modStatus } from "./modState";

it("moves a mod between installed, paused, and available without affecting other selections", () => {
  const id = "brain-clips";
  const starting = { enabledStarterMods: ["mail-priority-inbox"], pausedStarterMods: [] };
  const installed = changeModStatus(starting, id, "installed");
  expect(modStatus(installed, id)).toBe("installed");

  const paused = changeModStatus(installed, id, "paused");
  expect(modStatus(paused, id)).toBe("paused");
  expect(paused.enabledStarterMods).toEqual(starting.enabledStarterMods);

  const resumed = changeModStatus(paused, id, "installed");
  expect(resumed).toEqual(installed);
  expect(changeModStatus(resumed, id, "available")).toEqual(starting);
  expect(changeModStatus(paused, id, "available")).toEqual(starting);
});

it("shows only catalog entries for the selected app, without the onboarding fallback", () => {
  expect(discoverMods("brain-2").map((mod) => mod.id)).toEqual(["brain-clips"]);
  expect(discoverMods("content-2")).toEqual([]);
  expect(discoverMods("all")).toContainEqual(discoverMods("brain-2")[0]);
});
