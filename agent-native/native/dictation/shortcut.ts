import type { NativeExtensionHelper } from "./helper-client.ts";

type Helper = Pick<NativeExtensionHelper, "on" | "removeListener" | "request" | "stop">;
type Actions = {
  down(): void | Promise<void>;
  up(): void | Promise<void>;
  handsFree?(): void | Promise<void>;
  cancel?(): void | Promise<void>;
  pasteLast?(): void | Promise<void>;
};

export async function bindShortcut(
  helper: Helper,
  actions: Actions,
  report: (error: unknown) => void,
  hotkey:
    | "fn"
    | "control+space"
    | "option+space"
    | (() => "fn" | "control+space" | "option+space") = "fn",
) {
  const selected = () => (typeof hotkey === "function" ? hotkey() : hotkey);
  let active = true;
  const invoke = (action: () => void | Promise<void>) => {
    if (!active) return;
    try {
      void Promise.resolve(action()).catch(report);
    } catch (error) {
      report(error);
    }
  };
  const down = (key: unknown) => {
    if (key === selected()) invoke(() => actions.down());
  };
  const up = (key: unknown) => {
    if (key === selected()) invoke(() => actions.up());
  };
  const shortcut = (event: { action: string; phase: string }) => {
    if (event.phase !== "down") return;
    const action =
      event.action === "hands-free"
        ? actions.handsFree
        : event.action === "dismiss"
          ? actions.cancel
          : event.action === "paste-last"
            ? actions.pasteLast
            : undefined;
    if (action) invoke(() => action());
  };
  helper.on("shortcut", shortcut);
  helper.on("hotkeyDown", down);
  helper.on("hotkeyUp", up);
  const remove = () => {
    active = false;
    helper.removeListener("shortcut", shortcut);
    helper.removeListener("hotkeyDown", down);
    helper.removeListener("hotkeyUp", up);
  };
  try {
    if ((await helper.request("setHotkeys", { hotkeys: [selected()] })) !== true)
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
