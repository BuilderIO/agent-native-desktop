import { useRouter } from "@tanstack/react-router";
import { msg, useGT } from "gt-react";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { m } from "~/i18n/messages";
import { removalReceipt } from "./library";

export type RemovalStatus = "ok" | "failed" | "declined" | "busy" | "unavailable";

type Target = { appId: string; modId?: string };
function RemovalChat({
  target,
  openChat,
}: {
  target: Target;
  openChat: typeof import("./backgroundAction").openBackgroundAction;
}) {
  const router = useRouter();
  const gt = useGT();
  return (
    <Button
      variant="link"
      size="sm"
      onClick={() => void openChat({ ...target, action: "uninstall" }, router)}
    >
      {gt("Open in chat")}
    </Button>
  );
}

const active = new Map<string, Promise<RemovalStatus>>();

// A click authorizes exactly one target. Only a failed host operation can
// hand off a retry, never a dismissal, a changed target or an agent request.
export function removeWithRecovery(
  target: Target,
  remove: (signal?: AbortSignal) => Promise<RemovalStatus>,
): Promise<RemovalStatus> {
  const key = JSON.stringify([target.appId, target.modId]);
  const pending = active.get(key);
  if (pending) return pending;
  const work = run().finally(() => active.delete(key));
  active.set(key, work);
  return work;

  async function run(): Promise<RemovalStatus> {
    const first = await remove().catch(() => "failed" as const);
    if (first !== "failed") return first;
    let notice: ReturnType<typeof toastManager.add> | undefined;
    const controller = new AbortController();
    try {
      const { runBackgroundAction, openBackgroundAction } = await import("./backgroundAction");
      const result = await runBackgroundAction({
        ...target,
        action: "uninstall",
        title: target.modId
          ? m(msg("Finish removing a mod"))
          : m(msg("Finish uninstalling an app")),
        signal: controller.signal,
        onThread: () => {
          notice = toastManager.add({
            type: "info",
            title: target.modId ? m(msg("Removing mod…")) : m(msg("Uninstalling app…")),
            description: <RemovalChat target={target} openChat={openBackgroundAction} />,
            actionProps: { children: m(msg("Cancel")), onClick: () => controller.abort() },
            data: { onClose: () => controller.abort() },
            timeout: 0,
          });
        },
        execute: async (signal) => {
          const status = signal.aborted
            ? "declined"
            : await remove(signal).catch(() => "failed" as const);
          return {
            status,
            message:
              status === "ok"
                ? m(msg("Removal verified."))
                : status === "declined"
                  ? m(msg("Removal stopped. Keep the current files and changes."))
                  : m(
                      msg(
                        "Removal could not be verified. Keep all other apps, mods and user files unchanged.",
                      ),
                    ),
          };
        },
      });
      return result.status;
    } catch {
      // Keep the original failure and manual retry when no agent is connected.
      return "failed";
    } finally {
      if (notice) toastManager.close(notice);
    }
  }
}

export async function removeNativeMod(
  appId: string,
  modId: string,
  remove: () => Promise<unknown>,
) {
  const receipt = removalReceipt(appId);
  const outcome = await removeWithRecovery({ appId, modId }, async (signal) => {
    if (signal?.aborted || receipt !== removalReceipt(appId)) return "declined";
    await remove();
    return "ok";
  });
  if (outcome !== "ok" && outcome !== "declined")
    throw new Error(m(msg("Could not remove this mod. Try again.")));
}

export function nativeRemoval<T>(appId: string, setState: (state: T) => void) {
  return (modId: string, flag: keyof T, disable: () => Promise<T>) => () =>
    removeNativeMod(appId, modId, async () => {
      const next = await disable();
      setState(next);
      if (next[flag] !== false) throw new Error(m(msg("Could not verify mod removal.")));
    });
}
