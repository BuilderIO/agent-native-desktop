import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { createBackgroundNotePages } from "./BackgroundNotePages.ts";

const SECOND = 1_000;
const MINUTE = 60 * SECOND;

function setup(status: () => string | undefined, open = new Set<string>()) {
  const closed: string[] = [];
  const opened: string[] = [];
  const pages = createBackgroundNotePages({
    noteOpen: (id) => open.has(id),
    open: (id) => {
      opened.push(id);
      return { close: () => closed.push(id) };
    },
    panelStatus: async () => status(),
    onError: vi.fn(),
  });
  return { pages, opened, closed };
}

describe("background note pages", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("loads the note hidden when a recording stops with no note page open", () => {
    const { pages, opened } = setup(() => undefined);
    pages.recordingStopped("note-1");
    pages.recordingStopped("note-1");
    expect(opened).toEqual(["note-1"]);
  });

  it("leaves generation to a note page that is already open", () => {
    const { pages, opened } = setup(() => undefined, new Set(["note-1"]));
    pages.recordingStopped("note-1");
    expect(opened).toEqual([]);
  });

  it("closes the hidden page once its first summary settles", async () => {
    let status: string | undefined;
    const { pages, closed } = setup(() => status);
    pages.recordingStopped("note-1");
    status = "generating";
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(closed).toEqual([]);
    status = "ready";
    await vi.advanceTimersByTimeAsync(10 * SECOND);
    expect(closed).toEqual(["note-1"]);
  });

  it("closes the hidden page when no summary starts or one never settles", async () => {
    const quiet = setup(() => undefined);
    quiet.pages.recordingStopped("note-1");
    await vi.advanceTimersByTimeAsync(2 * MINUTE);
    expect(quiet.closed).toEqual([]);
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(quiet.closed).toEqual(["note-1"]);

    const stuck = setup(() => "generating");
    stuck.pages.recordingStopped("note-2");
    await vi.advanceTimersByTimeAsync(15 * MINUTE);
    expect(stuck.closed).toEqual(["note-2"]);
  });

  it("holds a quit until the note's first summary leaves generating", async () => {
    let status: string | undefined = "generating";
    const { pages } = setup(() => status);
    let settled: unknown;
    void pages.settled("note-1").then((value) => (settled = value));
    await vi.advanceTimersByTimeAsync(60 * SECOND);
    expect(settled).toBeUndefined();
    status = "failed";
    await vi.advanceTimersByTimeAsync(2 * SECOND);
    expect(settled).toEqual({ outcome: "failed", ms: 62 * SECOND });
  });

  it("releases a quit when no summary starts within 30 seconds", async () => {
    const { pages } = setup(() => undefined);
    let settled: unknown;
    void pages.settled("note-1").then((value) => (settled = value));
    await vi.advanceTimersByTimeAsync(28 * SECOND);
    expect(settled).toBeUndefined();
    await vi.advanceTimersByTimeAsync(2 * SECOND);
    expect(settled).toEqual({ outcome: "none", ms: 30 * SECOND });
  });

  it("loads the note hidden on quit even while a note page shows it, once", () => {
    const { pages, opened } = setup(() => undefined, new Set(["note-1"]));
    pages.quitting("note-1");
    pages.quitting("note-1");
    pages.recordingStopped("note-1");
    expect(opened).toEqual(["note-1"]);
  });

  it("releases a quit after two minutes of generating", async () => {
    const { pages } = setup(() => "generating");
    let settled: unknown;
    void pages.settled("note-1").then((value) => (settled = value));
    await vi.advanceTimersByTimeAsync(118 * SECOND);
    expect(settled).toBeUndefined();
    await vi.advanceTimersByTimeAsync(2 * SECOND);
    expect(settled).toEqual({ outcome: "timeout", ms: 2 * MINUTE });
  });

  it.each(["deadline", "dispose"])(
    "releases quit with an unanswered status read on %s",
    async (end) => {
      const started = Promise.withResolvers<AbortSignal | undefined>();
      const response = Promise.withResolvers<string>();
      const pages = createBackgroundNotePages({
        noteOpen: () => false,
        open: () => ({ close() {} }),
        panelStatus: (_id, signal?: AbortSignal) => {
          started.resolve(signal);
          return response.promise;
        },
        onError: vi.fn(),
      });
      let settled: unknown;
      void pages.settled("note-1").then((value) => (settled = value));
      const signal = await started.promise;
      if (end === "dispose") pages.dispose();
      else await vi.advanceTimersByTimeAsync(2 * MINUTE);
      await Promise.resolve();
      expect(settled).toEqual({ outcome: "timeout", ms: end === "dispose" ? 0 : 2 * MINUTE });
      expect(signal?.aborted).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
      response.resolve("ready");
    },
  );

  it("closes every hidden page on dispose", () => {
    const { pages, closed } = setup(() => undefined);
    pages.recordingStopped("note-1");
    pages.recordingStopped("note-2");
    pages.dispose();
    expect(closed).toEqual(["note-1", "note-2"]);
  });
});
