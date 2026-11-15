import { describe, expect, it } from "@effect/vitest";
import { appDateContext } from "./appDateContext.ts";

describe("app date context", () => {
  it.each([
    [
      "2026-11-15T07:45:00Z",
      "America/Los_Angeles",
      "2026-11-14, Saturday",
      "2026-11-08 through 2026-11-14",
      "/week/2026/11/08",
    ],
    [
      "2026-11-15T08:00:00Z",
      "America/Los_Angeles",
      "2026-11-15, Sunday",
      "2026-11-15 through 2026-11-21",
      "/week/2026/11/15",
    ],
    [
      "2027-01-01T01:00:00Z",
      "Asia/Tokyo",
      "2027-01-01, Friday",
      "2026-12-27 through 2027-01-02",
      "/week/2026/12/27",
    ],
    [
      "2026-03-08T10:30:00Z",
      "America/Los_Angeles",
      "2026-03-08, Sunday",
      "2026-03-08 through 2026-03-14",
      "/week/2026/03/08",
    ],
    [
      "2026-11-15T07:45:00Z",
      "invalid",
      "2026-11-15, Sunday",
      "2026-11-15 through 2026-11-21",
      "/week/2026/11/15",
    ],
  ])("uses the pane's civil week at %s in %s", (now, zone, today, range, link) => {
    const text = appDateContext(Date.parse(now), zone);
    expect(text).toContain(today);
    expect(text).toContain(range);
    expect(text).toContain(link);
    expect(text).toContain(`Timezone: ${zone === "invalid" ? "UTC" : zone}`);
  });
});
