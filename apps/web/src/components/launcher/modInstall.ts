import type { AppControlRequest, AppControlResult } from "@t3tools/contracts/agentNativeApps";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { AnyRouter } from "@tanstack/react-router";
import { trackDesktopEvent } from "../../lib/analytics";
import { trackModInstall } from "./modInstallProgress";
import {
  claimInstallMod,
  isInstallThread,
  sessionForThread,
  startAppInstall,
} from "./installSession";

import { stillChosen, type HeldInstall } from "./savedInstalls";

type Options = {
  batchable?: boolean;
  sourceMod?: boolean;
  nativeMod?: boolean;
  fromEditor?: boolean;
  cancel?: () => void;
  signal?: AbortSignal;
  resume?: HeldInstall | undefined;
};
type Reply = (status: AppControlResult["status"], message: string) => void;
type Request = {
  reservation: AbortSignal;
  appId: string;
  modId: string;
  thread?: ScopedThreadRef;
  take: () => Promise<AppControlResult>;
};
const requests = new Set<Request>();
const verifiedMessage = "The selected mod was installed and verified.";
const message = "This installation is no longer pending.";
const unavailable: AppControlResult = { status: "unavailable", message };

// A Store selection owns the arguments, including any trust decision or pinned
// digest. The model can only release that request, never replace its contents.
export function claimModTool(thread: ScopedThreadRef, input: AppControlRequest) {
  if (input.action !== "installMod" || !isInstallThread(thread)) return;
  const ids = input.mods;
  if (!input.app || !ids?.length || new Set(ids).size !== ids.length) return unavailable;
  const members = ids.length === 1 ? undefined : sessionForThread(thread)?.active?.members;
  if (ids.length > 1 && !members) return unavailable;
  const selected: Request[] = [];
  for (const [index, id] of ids.entries()) {
    const member = members?.[index];
    if (member?.signal.aborted) continue;
    const request = [...requests].find(
      (entry) =>
        entry.thread?.environmentId === thread.environmentId &&
        entry.thread.threadId === thread.threadId &&
        entry.appId === input.app &&
        entry.modId === id &&
        (!member || member.signal === entry.reservation),
    );
    if (!request) return unavailable;
    selected.push(request);
  }
  if (!selected.length || !claimInstallMod(thread, input.app, ids.length === 1 ? ids[0]! : ids))
    return unavailable;
  for (const entry of selected) requests.delete(entry);
  if (ids.length === 1) return selected[0]!.take();
  const response = Promise.withResolvers<AppControlResult>();
  // A repair needs this very turn to drain before the other receipts can arrive.
  void Promise.all(
    ids.map(async (id) => {
      const entry = selected.find((request) => request.modId === id);
      if (!entry) return unavailable;
      const result = await entry.take();
      if (result.status === "busy") response.resolve(result);
      return result;
    }),
  ).then(
    (results) =>
      response.resolve({
        status: results.find((result) => result.status !== "ok")?.status ?? "ok",
        message: results
          .map((result, index) => {
            // A shared board refresh can confirm an earlier mod while the last one finishes.
            const confirmed =
              input.app === "excalidraw" &&
              result.status === "ok" &&
              members?.[index]?.state === "installed";
            return ids[index] + ": " + (confirmed ? verifiedMessage : result.message);
          })
          .join("\n"),
      }),
    response.reject,
  );
  return response.promise;
}

export function startModInstall(
  appId: string,
  modId: string,
  name: string,
  router: AnyRouter,
  options: Options = {},
) {
  const handle = startAppInstall(appId, () => false, {
    router,
    fromEditor: options.fromEditor,
    batchable: options.batchable,
    sourceMod: options.sourceMod,
    nativeMod: options.nativeMod,
    modId,
    name,
    resume: options.resume,
    ...(options.cancel && { cancel: options.cancel }),
  });
  const signal = options.signal ? AbortSignal.any([handle.signal, options.signal]) : handle.signal;
  const claimed = Promise.withResolvers<Reply | undefined>();
  const response = Promise.withResolvers<AppControlResult>();
  const reply: Reply = (status, message) => response.resolve({ status, message });
  const request: Request = {
    reservation: handle.signal,
    appId,
    modId,
    take() {
      if (signal.aborted) return Promise.resolve(unavailable);
      if (!options.resume) {
        claimed.resolve(reply);
        return response.promise;
      }
      return stillChosen(options.resume).then((same) => {
        if (!same) handle.cancel();
        if (signal.aborted) return unavailable;
        claimed.resolve(reply);
        return response.promise;
      });
    },
  };
  const release = () => {
    requests.delete(request);
    signal.removeEventListener("abort", release);
    claimed.resolve(undefined);
    if (signal.aborted) response.resolve(unavailable);
  };
  requests.add(request);
  if (signal.aborted) release();
  else signal.addEventListener("abort", release, { once: true });
  const thread = handle.thread.then(
    (ref) => {
      if (ref) request.thread = ref;
      return ref;
    },
    () => null,
  );
  trackModInstall(appId, modId, handle.thread, signal);
  const withdraw = () => handle.finish("cancelled");
  if (options.signal?.aborted) withdraw();
  else options.signal?.addEventListener("abort", withdraw, { once: true });
  const turn = handle
    .run()
    .catch(() => false)
    .finally(release);
  return {
    thread,
    signal,
    claimed: claimed.promise,
    // A repair or diagnosis needs the same conversation. Release its tool
    // before waiting for the requesting turn to drain.
    continueInChat() {
      reply(
        "busy",
        "The install could not be verified. End this turn so Desktop can continue in this chat. Do not poll, retry, or report success.",
      );
      return turn;
    },
    finish(outcome: Parameters<typeof handle.finish>[0]) {
      options.signal?.removeEventListener("abort", withdraw);
      release();
      if (signal.aborted || outcome === "cancelled") response.resolve(unavailable);
      else if (outcome === "reload")
        reply(
          "ok",
          appId === "excalidraw" && options.sourceMod
            ? "The mod was saved. The drawing has not confirmed the change yet. Let it refresh automatically. Only suggest saving and choosing Reopen if Desktop still offers it after editing. Do not reinstall or close the app."
            : "The mod was saved but is not active in the open app. Ask the user to save their work and choose Reopen. Do not reinstall it or close the app.",
        );
      else if (outcome === "installed") reply("ok", verifiedMessage);
      else reply("failed", "The installation could not be verified. Do not report success.");
      if (
        options.nativeMod &&
        !signal.aborted &&
        (outcome === "installed" || outcome === "reload")
      ) {
        trackDesktopEvent("desktop.mod.install_finished", {
          appId,
          modId: `${appId}:${modId}`,
          modKind: "native",
          outcome: "succeeded",
        });
      }
      handle.finish(outcome);
    },
  };
}

export async function runModInstall(
  appId: string,
  modId: string,
  name: string,
  router: AnyRouter,
  apply: (signal: AbortSignal) => Promise<boolean | "reload">,
  options: Options = {},
) {
  const session = startModInstall(appId, modId, name, router, options);
  let installed: boolean | "reload" = false;
  try {
    const reply = await session.claimed;
    if (!reply || session.signal.aborted) return false;
    const outcome = await apply(session.signal).catch(() => false);
    installed = !session.signal.aborted && outcome;
    return !!installed;
  } finally {
    session.finish(
      installed === "reload"
        ? "reload"
        : installed
          ? "installed"
          : session.signal.aborted
            ? "cancelled"
            : "unverified",
    );
  }
}
