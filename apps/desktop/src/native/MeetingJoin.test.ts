import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("electron", () => ({ shell: { openExternal: mocks.open } }));

import { openMeetingJoinUrl } from "./MeetingJoin.ts";

describe("meeting link launch", () => {
  beforeEach(() => {
    mocks.open.mockReset();
  });

  it("keeps launch pending until the operating system completes it", async () => {
    const launch = Promise.withResolvers<void>();
    mocks.open.mockReturnValue(launch.promise);
    let settled = false;
    const result = Promise.resolve(
      openMeetingJoinUrl("https://meeting.example.invalid/room", vi.fn()),
    ).then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    launch.resolve();
    await result;
    expect(settled).toBe(true);
  });

  it("rejects a refused launch without exposing its private URL", async () => {
    const log = vi.fn();
    mocks.open.mockRejectedValue(
      new Error("Cannot open https://meeting.example.invalid/private-room"),
    );
    await expect(
      openMeetingJoinUrl("https://meeting.example.invalid/private-room", log),
    ).rejects.toThrow("Meeting link could not be opened");
    expect(JSON.stringify(log.mock.calls)).not.toContain("private-room");
  });

  it.each([
    "invalid URL",
    "http://meeting.example.invalid/room",
    "https://person:private@meeting.example.invalid/room",
  ])("rejects invalid or credential-bearing links (%s)", async (url) => {
    const log = vi.fn();
    await expect(openMeetingJoinUrl(url, log)).rejects.toThrow("Meeting link is not allowed");
    expect(mocks.open).not.toHaveBeenCalled();
    expect(JSON.stringify(log.mock.calls)).not.toContain(url);
  });

  it("turns a synchronous launcher failure into a safe rejection", async () => {
    mocks.open.mockImplementation(() => {
      throw new Error("private-room");
    });
    await expect(
      openMeetingJoinUrl("https://meeting.example.invalid/room", vi.fn()),
    ).rejects.toThrow("Meeting link could not be opened");
  });
});
