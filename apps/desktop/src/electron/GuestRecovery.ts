import type { WebContents } from "electron";
import { localAppOrigin } from "../preview/customAppOrigin.ts";

// A host-minted capability for this operation only. Login, a pairing token or
// a chat preference never authorizes a background turn. No renderer IPC.
export interface GuestRecovery {
  authorized(): boolean;
  propose(reason: "empty-shell", signal: AbortSignal): Promise<unknown>;
}

const transient = new Set([
  "ERR_CONNECTION_REFUSED",
  "ERR_CONNECTION_RESET",
  "ERR_CONNECTION_CLOSED",
  "ERR_EMPTY_RESPONSE",
  "ERR_TIMED_OUT",
]);

// First paint also fires for the background of an empty app shell. Wait for
// the mount without reading document text, storage or the user's draft.
function mountProbe(requireRoot: boolean) {
  return `new Promise(resolve => {
    const mounted = () => {
      const root = ${requireRoot ? 'document.getElementById("root")' : 'document.getElementById("root") ?? document.getElementById("app") ?? document.body'};
      return !!root?.querySelector(":scope > :not(script,style,link,meta,noscript,template,#boot-shell,#boot-error)");
    };
    if (mounted()) return resolve(true);
    const observer = new MutationObserver(() => { if (mounted()) finish(true); });
    const timer = setTimeout(() => finish(false), 8000);
    function finish(value) {
      observer.disconnect();
      clearTimeout(timer);
      resolve(value);
    }
    observer.observe(document, { childList: true, subtree: true });
  })`;
}

export async function loadLocalGuest(
  contents: WebContents,
  url: string,
  options: {
    signal: AbortSignal;
    requireRoot?: boolean;
    expectedEntry?: string;
    recovery?: GuestRecovery;
  },
) {
  const origin = localAppOrigin(url);
  if (!origin) throw new Error("Expected a local app.");
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(45_000)]);
  const check = () => {
    signal.throwIfAborted();
    if (contents.isDestroyed()) throw new Error("App closed.");
  };
  const checkDocument = () => {
    check();
    if (localAppOrigin(contents.getURL()) !== origin) throw new Error("App location changed.");
  };

  async function attempt(revalidate = false) {
    check();
    try {
      if (revalidate) await contents.loadURL(url, { extraHeaders: "Cache-Control: no-cache\n" });
      else await contents.loadURL(url);
    } catch (error) {
      check();
      if (
        error instanceof Error &&
        "code" in error &&
        typeof error.code === "string" &&
        transient.has(error.code)
      )
        return "unreachable";
      throw error;
    }
    checkDocument();
    const mounted: unknown = await contents.executeJavaScriptInIsolatedWorld(1003, [
      { code: mountProbe(options.requireRoot === true) },
    ]);
    checkDocument();
    if (mounted === false) return "empty-shell";
    if (mounted !== true) throw new Error("Could not verify app startup.");
    if (options.expectedEntry) {
      const active: unknown = await contents.executeJavaScriptInIsolatedWorld(1003, [
        { code: `document.querySelector('script[type="module"][src]')?.getAttribute('src')` },
      ]);
      checkDocument();
      if (active !== options.expectedEntry) return "stale-entry";
    }
    return "ready";
  }

  async function open() {
    const first = await attempt();
    if (first === "ready") return;
    const second = await attempt(first === "stale-entry");
    if (second === "ready") return;
    const { recovery } = options;
    if (first === "empty-shell" && second === "empty-shell" && recovery?.authorized()) {
      const proposal = await recovery.propose(second, signal);
      checkDocument();
      // Never accept a command, URL, path, or a claim of success from a model.
      if (
        proposal === "revalidate-entry" &&
        recovery.authorized() &&
        (await attempt(true)) === "ready"
      )
        return;
    }
    throw new Error("The local app did not finish opening.");
  }

  check();
  const cancelled = Promise.withResolvers<never>();
  const abort = () => cancelled.reject(signal.reason);
  signal.addEventListener("abort", abort, { once: true });
  try {
    await Promise.race([open(), cancelled.promise]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}
