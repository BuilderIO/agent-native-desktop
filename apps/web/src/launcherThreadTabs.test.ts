import { expect, it } from "vite-plus/test";
import { showThreadTab, useLauncherThreads, visitThreadTabs } from "./launcherThreadTabs";

it("keeps a local app's Recent name current without taking over other titles", () => {
  const tab = "editor:local:habit";
  showThreadTab("build", tab, true, "New app");
  showThreadTab("build", tab, true, "Habit Tracker");
  const current = () => useLauncherThreads.getState().get("build")!;
  expect(current().name).toBe("Habit Tracker");
  showThreadTab("build", "editor:other", true, "Other");
  expect(current().name).toBe("Habit Tracker");
  showThreadTab("build", tab, true, "Daily habits");
  expect(current().name).toBe("Daily habits");
  const unchanged = current();
  showThreadTab("build", tab, true, "Daily habits");
  expect(current()).toBe(unchanged);
  visitThreadTabs("custom", { name: "My goals", tabs: [tab], active: tab, chat: true });
  showThreadTab("custom", tab, true, "Daily habits");
  expect(useLauncherThreads.getState().get("custom")?.name).toBe("My goals");
});
