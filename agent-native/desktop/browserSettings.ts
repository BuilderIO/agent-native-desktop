type ExtensionState =
  | { status: "unavailable" }
  | {
      status: "available";
      enabled: boolean;
      extensionStatus: "connected" | "read-only" | "unavailable";
    };
type ExtensionOwner = {
  getState(): Promise<ExtensionState>;
  setEnabled(enabled: boolean): Promise<ExtensionState>;
  subscribe(listener: () => void): () => void;
};
type NormalOwner = {
  state(): "off" | "enabling" | "on";
  setEnabled(enabled: boolean): Promise<boolean>;
  subscribe(listener: () => void): () => void;
};
/** Trusted main-process adapter for the one setting. Construct only with provisioned owners. */
export function createBrowserSettingsHost(extension?: ExtensionOwner, normal?: NormalOwner) {
  const getState = async (): Promise<ExtensionState> => {
    if (!extension || !normal) return { status: "unavailable" };
    const current = await extension.getState();
    if (current.status !== "available") return current;
    const enabled = current.enabled && normal.state() === "on";
    return {
      ...current,
      enabled,
      extensionStatus:
        current.extensionStatus === "unavailable"
          ? "unavailable"
          : enabled
            ? "connected"
            : "read-only",
    };
  };
  let generation = 0;
  return Object.freeze({
    getState,
    subscribe(listener: () => void) {
      const off = [extension?.subscribe(listener), normal?.subscribe(listener)];
      return () => off.forEach((unsubscribe) => unsubscribe?.());
    },
    async setEnabled(enabled: boolean): Promise<ExtensionState> {
      const current = ++generation;
      if (!extension || !normal || typeof enabled !== "boolean")
        return { status: "unavailable" as const };
      if (!enabled) {
        // Revoke extension control immediately; a failed server refresh must not preserve access.
        const results = await Promise.allSettled([
          extension.setEnabled(false),
          normal.setEnabled(false),
        ]);
        if (
          results.some((result) => result.status === "rejected") ||
          (results[1].status === "fulfilled" && results[1].value !== true)
        )
          throw new Error("Browser control shutdown was not acknowledged");
        return getState();
      }
      try {
        if (!(await normal.setEnabled(true))) throw new Error("Browser tools unavailable");
        if (current !== generation) return getState();
        const result = await extension.setEnabled(true);
        if (current !== generation) return getState();
        if (result.status !== "available" || !result.enabled)
          throw new Error("Browser extension unavailable");
        return getState();
      } catch (error) {
        if (current === generation)
          await Promise.allSettled([extension.setEnabled(false), normal.setEnabled(false)]);
        throw error;
      }
    },
  });
}
