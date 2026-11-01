import type { NativeExtensionHelper } from "./helper-client.ts";

type Helper = Pick<NativeExtensionHelper, "on" | "removeListener" | "request" | "stop">;
type Actions = { down(): void | Promise<void>; up(): void | Promise<void> };

export async function bindShortcut(
  helper: Helper,
  actions: Actions,
  report: (error: unknown) => void,
) {
  let active = true;
  const invoke = (action: () => void | Promise<void>) => {
    if (!active) return;
    try {
      void Promise.resolve(action()).catch(report);
    } catch (error) {
      report(error);
    }
  };
  const down = () => invoke(() => actions.down());
  const up = () => invoke(() => actions.up());
  helper.on("hotkeyDown", down);
  helper.on("hotkeyUp", up);
  const remove = () => {
    active = false;
    helper.removeListener("hotkeyDown", down);
    helper.removeListener("hotkeyUp", up);
  };
  try {
    if ((await helper.request("setHotkeys", { hotkeys: ["fn"] })) !== true)
      throw new Error("Shortcut registration failed");
  } catch (error) {
    remove();
    helper.stop();
    throw error;
  }
  let closing: Promise<void> | undefined;
  return () =>
    (closing ??= (async () => {
      remove();
      try {
        if ((await helper.request("setHotkeys", { hotkeys: [] })) !== true)
          throw new Error("Shortcut unregister failed");
      } catch (error) {
        helper.stop();
        throw error;
      }
    })());
}
