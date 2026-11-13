// @effect-diagnostics globalTimers:off -- Serialized DOM guest code has no Effect runtime.
import type { workspaceAppScreen } from "./workspaceAppScreen";

// Serialized into the guest; animation attributes must not delay a semantically ready page.
export function waitForWorkspaceAppScreen(
  snapshot: () => ReturnType<typeof workspaceAppScreen>,
  previousContent?: string,
  timeoutMs = 2500,
) {
  return new Promise<void>((resolve) => {
    let quiet: ReturnType<typeof setTimeout> | undefined;
    let readyContent: string | undefined;
    const finish = () => {
      clearTimeout(quiet);
      clearTimeout(deadline);
      observer.disconnect();
      resolve();
    };
    const ready = () => {
      const current = snapshot();
      if (current.busy || current.screen.length < 60 || current.contentKey === previousContent) {
        clearTimeout(quiet);
        quiet = undefined;
        return;
      }
      if (quiet !== undefined && current.contentKey === readyContent) return;
      clearTimeout(quiet);
      readyContent = current.contentKey;
      quiet = setTimeout(finish, 80);
    };
    const observer = new MutationObserver(ready);
    const deadline = setTimeout(finish, timeoutMs);
    observer.observe(document.documentElement, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["aria-busy", "aria-hidden", "hidden", "aria-selected", "data-selected"],
    });
    ready();
  });
}
