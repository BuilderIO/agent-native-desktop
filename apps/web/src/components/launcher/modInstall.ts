import type { AppControlRequest, AppControlResult, ScopedThreadRef } from "@t3tools/contracts";
import type { AnyRouter } from "@tanstack/react-router";
import { isEditableFocused } from "~/lib/editableFocus";
import { threadSelection } from "~/launcherThreadTabs";
import { claimInstallMod, isInstallThread, startAppInstall } from "./installSession";

type Options = {
  sourceMod?: boolean;
  current?: () => boolean;
  cancel?: () => void;
  signal?: AbortSignal;
};
type Reply = (status: AppControlResult["status"], message: string) => void;
type Request = {
  appId: string;
  modId: string;
  thread?: ScopedThreadRef;
  take: () => Promise<AppControlResult>;
};
const requests = new Set<Request>();
const message = "This installation is no longer pending.";
const unavailable: AppControlResult = { status: "unavailable", message };

// A Store selection owns the arguments, including any trust decision or pinned
// digest. The model can only release that request, never replace its contents.
export function claimModTool(thread: ScopedThreadRef, input: AppControlRequest) {
  if (input.action !== "installMod" || !isInstallThread(thread)) return;
  if (input.mods?.length !== 1) return unavailable;
  const [id] = input.mods;
  for (const request of requests) {
    if (
      request.thread?.environmentId !== thread.environmentId ||
      request.thread.threadId !== thread.threadId ||
      request.appId !== input.app ||
      request.modId !== id
    )
      continue;
    if (!claimInstallMod(thread, request.appId, request.modId)) return unavailable;
    requests.delete(request);
    return request.take();
  }
  return unavailable;
}

export function startModInstall(
  appId: string,
  modId: string,
  name: string,
  router: AnyRouter,
  options: Options = {},
) {
  const location = router?.state?.location;
  const origin = threadSelection.current;
  const current =
    options.current ??
    (() =>
      router?.state?.location === location &&
      threadSelection.current === origin &&
      (typeof document === "undefined" || (!document.hidden && !isEditableFocused())));
  const handle = startAppInstall(appId, current, {
    router,
    modId,
    name,
    ...(options.sourceMod && { sourceMod: true }),
    ...(options.cancel && { cancel: options.cancel }),
  });
  const signal = options.signal ? AbortSignal.any([handle.signal, options.signal]) : handle.signal;
  const claimed = Promise.withResolvers<Reply | undefined>();
  const response = Promise.withResolvers<AppControlResult>();
  const reply: Reply = (status, message) => response.resolve({ status, message });
  const request: Request = {
    appId,
    modId,
    take() {
      if (signal.aborted) return Promise.resolve(unavailable);
      claimed.resolve(reply);
      return response.promise;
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
      release();
      if (signal.aborted || outcome === "cancelled") response.resolve(unavailable);
      else if (outcome === "reload")
        reply(
          "ok",
          "The mod was saved but is not active in the open app. Ask the user to save their work and choose Reopen. Do not reinstall it or close the app.",
        );
      else if (outcome === "installed") reply("ok", "The selected mod was installed and verified.");
      else reply("failed", "The installation could not be verified. Do not report success.");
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
