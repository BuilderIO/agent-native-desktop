import { afterEach, describe, expect, it, vi } from "vitest";
import { correctTranscript, processTranscript } from "./transcript";

afterEach(() => vi.useRealTimers());

describe("personal dictionary", () => {
  it("matches whole phrases case-insensitively without cascading or treating terms as regex", () => {
    expect(
      correctTranscript("New YORK, yorker, C++ and a.b. alpha", [
        { spoken: "new york", replacement: "NYC" },
        { spoken: "york", replacement: "elsewhere" },
        { spoken: "C++", replacement: "C plus plus" },
        { spoken: "a.b", replacement: "dot" },
        { spoken: "alpha", replacement: "new york" },
      ]),
    ).toBe("NYC, yorker, C plus plus and dot. new york");
  });

  it("selects scoped terms only for the supplied focused app", () => {
    const terms = [
      { spoken: "canvas", replacement: "Canvas" },
      { spoken: "canvas", replacement: "Kanvas", appId: "editor" },
    ];
    expect(correctTranscript("canvas", terms, "editor")).toBe("Kanvas");
    expect(correctTranscript("canvas", terms, "browser")).toBe("Canvas");
    expect(correctTranscript("canvas", terms)).toBe("Canvas");
  });
});

describe("optional cleanup", () => {
  it("returns cleaned text when it succeeds within the deadline", async () => {
    expect(await processTranscript("hello world", { cleanup: async () => "Hello world." })).toBe(
      "Hello world.",
    );
  });

  it.each(["empty", "error"])("falls back to corrected text on %s", async (mode) => {
    const cleanup = async () => {
      if (mode === "error") throw new Error("failed");
      return "  ";
    };
    expect(
      await processTranscript("hello world", {
        dictionary: [{ spoken: "world", replacement: "Earth" }],
        cleanup,
      }),
    ).toBe("hello Earth");
  });

  it("times out, aborts cleanup, and ignores a late result", async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    let resolve!: (text: string) => void;
    const cleanup = vi.fn((_text: string, received: AbortSignal) => {
      signal = received;
      return new Promise<string>((done) => {
        resolve = done;
      });
    });
    const result = processTranscript("hello", { cleanup, timeoutMs: 20 });
    await vi.advanceTimersByTimeAsync(20);
    expect(await result).toBe("hello");
    expect(signal?.aborted).toBe(true);
    resolve("late");
    await Promise.resolve();
  });

  it("does not return a cleanup result after caller cancellation", async () => {
    const controller = new AbortController();
    const result = processTranscript("hello", {
      signal: controller.signal,
      cleanup: async (_text, signal) => {
        controller.abort();
        expect(signal.aborted).toBe(true);
        return "stale";
      },
    });
    expect(await result).toBe("hello");
  });

  it("skips cleanup above the configured size limit", async () => {
    const cleanup = vi.fn(async () => "changed");
    expect(await processTranscript("too long", { cleanup, maxLength: 3 })).toBe("too long");
    expect(cleanup).not.toHaveBeenCalled();
  });
});

it("respects Unicode word boundaries", () => {
  expect(
    correctTranscript("café caféine pré-café café_1", [{ spoken: "café", replacement: "coffee" }]),
  ).toBe("coffee caféine pré-coffee café_1");
});
