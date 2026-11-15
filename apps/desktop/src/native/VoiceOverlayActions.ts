type VoiceAction = "cancel" | "finish" | "retry" | "history";
type Runtime = { cancel(): Promise<void>; finish(): Promise<void> };

/**
 * Uses the held recording runtime; its flow validates the session before inserting.
 *
 * `retry` and `history` are the original's TranscriptionError actions
 * (main bundle `cda041f613de…js:145101-145112`): Retry re-inserts the last
 * transcript, Open History opens the dictation history.
 */
export function createVoiceOverlayActionDispatcher(options: {
  current(): Runtime | undefined;
  available(): boolean;
  retry?(): Promise<void>;
  history?(): void;
  onFailure?(): void;
}) {
  return async (action: VoiceAction) => {
    if (action === "retry" || action === "history") {
      if (action === "history") {
        if (!options.history) throw new Error("Voice history is unavailable");
        options.history();
        return;
      }
      if (!options.retry) throw new Error("Voice retry is unavailable");
      try {
        await options.retry();
      } catch (error) {
        options.onFailure?.();
        throw error;
      }
      return;
    }
    const runtime = options.current();
    if (!runtime || !options.available()) throw new Error("Voice session changed");
    // No owner lookup here: re-fetching it may retire live audio on a transient network error.
    try {
      if (action === "cancel") await runtime.cancel();
      else await runtime.finish();
    } catch (error) {
      if (options.current() === runtime) options.onFailure?.();
      throw error;
    }
  };
}
