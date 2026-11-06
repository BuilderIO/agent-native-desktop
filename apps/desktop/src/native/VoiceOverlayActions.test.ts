import { expect, it, vi } from "vite-plus/test";
import { createVoiceOverlayActionDispatcher } from "./VoiceOverlayActions.ts";

it("dispatches against the held runtime without replacing it", async () => {
  const runtime = {
    cancel: vi.fn().mockResolvedValue(undefined),
    finish: vi.fn().mockResolvedValue(undefined),
  };
  const action = createVoiceOverlayActionDispatcher({
    current: () => runtime,
    available: () => true,
  });
  await action("finish");
  await action("cancel");
  expect(runtime.finish).toHaveBeenCalledTimes(1);
  expect(runtime.cancel).toHaveBeenCalledTimes(1);
});
it("refuses stale queued clicks after the runtime is cleared or dictation is disabled", async () => {
  const runtime = {
    cancel: vi.fn().mockResolvedValue(undefined),
    finish: vi.fn().mockResolvedValue(undefined),
  };
  let current: typeof runtime | undefined = runtime;
  let available = true;
  const action = createVoiceOverlayActionDispatcher({
    current: () => current,
    available: () => available,
  });
  current = undefined;
  await expect(action("finish")).rejects.toThrow("Voice session changed");
  current = runtime;
  available = false;
  await expect(action("cancel")).rejects.toThrow("Voice session changed");
  expect(runtime.finish).not.toHaveBeenCalled();
  expect(runtime.cancel).not.toHaveBeenCalled();
});
it("does not replay a failed finish into a newer runtime", async () => {
  let fail!: (error: Error) => void;
  const previous = {
    cancel: vi.fn(),
    finish: vi.fn(
      () =>
        new Promise<void>((_resolve, reject) => {
          fail = reject;
        }),
    ),
  };
  const next = { cancel: vi.fn(), finish: vi.fn() };
  let current = previous;
  const action = createVoiceOverlayActionDispatcher({
    current: () => current,
    available: () => true,
  });
  const pending = action("finish");
  current = next;
  fail(new Error("recording unavailable"));
  await expect(pending).rejects.toThrow("recording unavailable");
  expect(next.finish).not.toHaveBeenCalled();
});

it("reports a failed active action even after it unlocks, but ignores retired runtime failures", async () => {
  let fail!: (error: Error) => void;
  let locked = true;
  const runtime = {
    cancel: vi.fn(),
    finish: () =>
      new Promise<void>((_resolve, reject) => {
        fail = reject;
      }),
  };
  let current: typeof runtime | undefined = runtime;
  const onFailure = vi.fn();
  const action = createVoiceOverlayActionDispatcher({
    current: () => current,
    available: () => locked,
    onFailure,
  });
  const first = action("finish");
  locked = false;
  fail(new Error("capture failed"));
  await expect(first).rejects.toThrow("capture failed");
  expect(onFailure).toHaveBeenCalledTimes(1);
  locked = true;
  const second = action("finish");
  current = undefined;
  fail(new Error("retired"));
  await expect(second).rejects.toThrow("retired");
  expect(onFailure).toHaveBeenCalledTimes(1);
});

// The original's TranscriptionError actions (main bundle cda041f613de…js:145101-145112):
// Retry re-inserts the last transcript, Open History opens the dictation history.
it("retries the last transcript without touching the held recording runtime", async () => {
  const runtime = { cancel: vi.fn(), finish: vi.fn() };
  const retry = vi.fn().mockResolvedValue(undefined);
  const action = createVoiceOverlayActionDispatcher({
    current: () => runtime,
    available: () => false,
    retry,
  });
  await action("retry");
  expect(retry).toHaveBeenCalledTimes(1);
  expect(runtime.cancel).not.toHaveBeenCalled();
  expect(runtime.finish).not.toHaveBeenCalled();
});

it("opens history without touching the held recording runtime", async () => {
  const runtime = { cancel: vi.fn(), finish: vi.fn() };
  const history = vi.fn();
  const action = createVoiceOverlayActionDispatcher({
    current: () => runtime,
    available: () => false,
    history,
  });
  await action("history");
  expect(history).toHaveBeenCalledTimes(1);
  expect(runtime.cancel).not.toHaveBeenCalled();
  expect(runtime.finish).not.toHaveBeenCalled();
});

it("reports a failed retry and refuses retry or history when unwired", async () => {
  const onFailure = vi.fn();
  const failing = createVoiceOverlayActionDispatcher({
    current: () => undefined,
    available: () => false,
    retry: () => Promise.reject(new Error("nothing to retry")),
    onFailure,
  });
  await expect(failing("retry")).rejects.toThrow("nothing to retry");
  expect(onFailure).toHaveBeenCalledTimes(1);
  const unwired = createVoiceOverlayActionDispatcher({
    current: () => undefined,
    available: () => false,
  });
  await expect(unwired("retry")).rejects.toThrow("Voice retry is unavailable");
  await expect(unwired("history")).rejects.toThrow("Voice history is unavailable");
});
