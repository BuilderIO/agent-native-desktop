type VoiceAction = "cancel" | "finish";
type Runtime = { cancel(): Promise<void>; finish(): Promise<void> };

/** Uses the held recording runtime; its flow validates the session before inserting. */
export function createVoiceOverlayActionDispatcher(options: {
  current(): Runtime | undefined;
  available(): boolean;
  onFailure?(): void;
}) {
  return async (action: VoiceAction) => {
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
