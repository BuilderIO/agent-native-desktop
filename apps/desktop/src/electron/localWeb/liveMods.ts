// @effect-diagnostics nodeBuiltinImport:off -- Match bundled guest assets to their launch revision.
import * as NodeCrypto from "node:crypto";
import type { LocalWebMod } from "../LocalWebManifest.ts";

// Only pinned hosts with reversible installers may change a running document.
// Other guests keep their launch snapshot until an explicit, confirmed Reopen.
type LiveChange = (enabled: readonly LocalWebMod[]) => string;
type Session = {
  loaded?: readonly LocalWebMod[] | undefined;
  refresh?: () => Promise<void>;
};

export function createLiveMods() {
  let current: Session | undefined;
  return {
    open(
      signal: AbortSignal,
      origin: string,
      initial: readonly LocalWebMod[],
      change?: { enabled: () => Promise<readonly LocalWebMod[]>; script: LiveChange },
    ) {
      const session: Session = {};
      current = session;
      const active = () => current === session && !signal.aborted;
      signal.addEventListener(
        "abort",
        () => {
          if (current === session) current = undefined;
        },
        { once: true },
      );
      return async (contents: Electron.WebContents) => {
        if (!active()) return;
        let sequence = 0;
        const here = () =>
          active() && !contents.isDestroyed() && new URL(contents.getURL()).origin === origin;
        const refresh = async () => {
          const request = ++sequence;
          try {
            const next = change ? await change.enabled() : initial;
            if (sequence !== request || !here()) return;
            const script = change ? change.script(next) : loadedAssets(next);
            const result: unknown = await acknowledge(
              contents,
              `location.origin === ${JSON.stringify(origin)} && (${script})`,
            );
            if (sequence !== request || !here()) return;
            session.loaded = next.filter((mod) => Array.isArray(result) && result.includes(mod.id));
          } catch {
            // A saved preference still stands if its document navigated or refused the change.
            if (sequence === request) session.loaded = undefined;
          }
        };
        if (change) session.refresh = refresh;
        contents.on("did-start-navigation", (event) => {
          if (!event.isMainFrame || event.isSameDocument) return;
          sequence++;
          session.loaded = undefined;
        });
        contents.on("did-finish-load", () => void refresh());
        await refresh();
      };
    },
    async refresh() {
      await current?.refresh?.();
    },
    state(mod: LocalWebMod | string, enabled: boolean) {
      if (!current) return {};
      const id = typeof mod === "string" ? mod : mod.id;
      const loaded = current.loaded?.find((entry) => entry.id === id);
      const matches =
        loaded &&
        (typeof mod === "string" || (loaded.script === mod.script && loaded.style === mod.style));
      return {
        active: !!matches,
        ...((!current.loaded || (enabled ? !matches : !!loaded)) && { reopenRequired: true }),
      };
    },
  };
}

// A hung page must not block the next request or the tab opening. An unconfirmed
// document keeps Reopen available, even if its old renderer replies later.
async function acknowledge(contents: Electron.WebContents, script: string) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      contents.executeJavaScript(script),
      new Promise<never>((_, reject) => {
        // @effect-diagnostics-next-line globalTimers:off -- Bound the Electron guest callback outside any Effect runtime.
        timer = setTimeout(() => reject(new Error("Guest did not respond.")), 3000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

// A tag alone doesn't show whether the current revision ran. Stamp the script
// after it executes and check the stylesheet in the document's computed style.
export function modRevision({ script, style }: LocalWebMod) {
  return NodeCrypto.hash("sha256", JSON.stringify([script, style]));
}

export function trackedAssets(mods: readonly LocalWebMod[]) {
  return mods.map((mod) => {
    // Custom source must be served byte-for-byte. Its revision is on the
    // gateway response, never appended to the user's executable or stylesheet.
    if (mod.id === "custom") return mod;
    const stamp = modRevision(mod);
    return {
      ...mod,
      ...(mod.script && {
        script:
          mod.script +
          '\n;if (document.currentScript) document.currentScript.dataset.anLoaded = "' +
          stamp +
          '";',
      }),
      ...(mod.style && { style: mod.style + "\n:root { --an-loaded-" + stamp + ": yes; }" }),
    };
  });
}

function loadedAssets(mods: readonly LocalWebMod[]) {
  const assets = mods.map((mod) => ({
    id: mod.id,
    js: !!mod.script,
    css: !!mod.style,
    stamp: modRevision(mod),
  }));
  return `${JSON.stringify(assets)}.filter(({ id, js, css, stamp }) => {
    const script = js && document.querySelector('script[src="/__local-web/' + id + '.js"]');
    if (id === "custom") {
      const loaded = (url, kind) => url && performance.getEntriesByName(url, "resource").some(entry =>
        entry.initiatorType === kind && entry.responseStatus === 200 &&
        entry.serverTiming.some(metric => metric.name === "mod" && metric.description === stamp));
      const link = css && document.querySelector('link[href="/__local-web/custom.css"]');
      return (!js || loaded(script?.src, "script")) && (!css || (link?.sheet && loaded(link.href, "link")));
    }
    return (!js || script?.dataset.anLoaded === stamp) &&
      (!css || getComputedStyle(document.documentElement).getPropertyValue('--an-loaded-' + stamp).trim() === "yes");
  }).map(mod => mod.id)`;
}
