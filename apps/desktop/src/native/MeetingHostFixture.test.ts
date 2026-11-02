import { describe, it, expect, vi } from "vite-plus/test";
import { createMeetingHostFixture } from "./MeetingHostFixture.ts";
vi.mock("electron", () => ({ net: { fetch: vi.fn() } }));
const flags = [
  "--agent-native-proof-profile=qa-menubar",
  "--use-mock-keychain",
  "--agent-native-background-proof",
  "--agent-native-native-fixture",
];
describe("isolated menu fixture boundary", () => {
  it("never replaces production sessions and requires all isolation flags", () => {
    expect(createMeetingHostFixture([])).toBeUndefined();
    for (let omitted = 0; omitted < flags.length; omitted++)
      expect(() =>
        createMeetingHostFixture([
          ...flags.filter((_, index) => index !== omitted),
          "--agent-native-menu-fixture-url=http://127.0.0.1:9999",
        ]),
      ).toThrow();
    for (const url of [
      "https://example.invalid",
      "http://example.invalid",
      "http://user:pass@127.0.0.1:9999",
      "http://127.0.0.1:9999/path",
    ])
      expect(() =>
        createMeetingHostFixture([...flags, `--agent-native-menu-fixture-url=${url}`]),
      ).toThrow();
  });
  it("starts denied without native effects and rejects invalid permission snapshots atomically", () => {
    const fixture = createMeetingHostFixture([
      ...flags,
      "--agent-native-menu-fixture-url=http://127.0.0.1:9999",
    ])!;
    expect(fixture.requests).toEqual([]);
    expect(fixture.statuses().microphone).toBe("denied");
    expect(() =>
      fixture.setPermissions({
        microphone: "granted",
        "system-audio": "invalid",
        accessibility: "granted",
        calendar: "granted",
      } as never),
    ).toThrow();
    expect(fixture.statuses().microphone).toBe("denied");
  });
});
