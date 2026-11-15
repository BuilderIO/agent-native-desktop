import { net } from "electron";
import type { Session } from "electron";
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
  it("shares one protocol handler across native app adapters and keeps mounted paths bounded", async () => {
    const fixture = createMeetingHostFixture([
      ...flags,
      "--agent-native-menu-fixture-url=http://127.0.0.1:9999",
    ])!;
    let handler!: (request: Request) => Promise<Response>;
    const protocol = {
      handle: vi.fn(async (_scheme: string, next: (request: Request) => Promise<Response>) => {
        handler = next;
      }),
      unhandle: vi.fn(),
    };
    const first = { protocol } as unknown as Session;
    const second = { protocol } as unknown as Session;
    vi.mocked(net.fetch).mockResolvedValue(new Response("{}"));
    await fixture.attach(first, "https://labs.agent-native.com/calendar-2");
    await fixture.attach(second, "https://labs.agent-native.com/meeting-notes-2");
    expect(protocol.handle).toHaveBeenCalledTimes(1);
    await handler(
      new Request("https://labs.agent-native.com/calendar-2/_agent-native/auth/session"),
    );
    expect(net.fetch).toHaveBeenLastCalledWith(
      "http://127.0.0.1:9999/_agent-native/auth/session",
      expect.any(Object),
    );
    await handler(
      new Request("https://labs.agent-native.com/meeting-notes-2/_agent-native/auth/session"),
    );
    expect(net.fetch).toHaveBeenLastCalledWith(
      "http://127.0.0.1:9999/_agent-native/auth/session",
      expect.any(Object),
    );
    expect((await handler(new Request("https://labs.agent-native.com/mail-2/"))).status).toBe(403);
    expect(
      (await handler(new Request("https://labs.agent-native.com/calendar-2-evil/"))).status,
    ).toBe(403);
    fixture.detach(first);
    fixture.detach(second);
    expect(protocol.unhandle).toHaveBeenCalledTimes(1);
    protocol.handle.mockRejectedValueOnce(new Error("synthetic registration refusal"));
    await expect(fixture.attach(first, "https://labs.agent-native.com/calendar-2")).rejects.toThrow(
      "synthetic registration refusal",
    );
    await fixture.attach(first, "https://labs.agent-native.com/calendar-2");
    expect(protocol.handle).toHaveBeenCalledTimes(3);
    fixture.detach(first);
  });
});
