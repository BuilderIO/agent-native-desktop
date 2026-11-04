export function createVoiceControls(options: {
  isEnabled(): boolean;
  enable(signal: AbortSignal): Promise<void>;
  disable(signal: AbortSignal): Promise<void>;
}) {
  const setEnabled = async (enabled: boolean, signal: AbortSignal) => {
    signal.throwIfAborted();
    if (enabled) {
      if (!options.isEnabled()) await options.enable(signal);
    } else await options.disable(signal);
    signal.throwIfAborted();
  };
  return {
    setEnabled,
    async completeSetup(save: () => Promise<void>, signal: AbortSignal) {
      signal.throwIfAborted();
      await save();
      signal.throwIfAborted();
      await setEnabled(true, signal);
    },
  };
}
