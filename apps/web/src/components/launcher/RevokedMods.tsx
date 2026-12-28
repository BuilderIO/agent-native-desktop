import { T3_APP_NAME } from "@agent-native/shell/appNames";
import { useGT } from "gt-react";
import { createContext, useContext, useEffect, useState } from "react";
import { requestConfirmDialog } from "~/confirmDialog";
import { Button } from "../ui/button";
import { formatLauncherError, mailCraftBlocked, mailCraftQuitMessage } from "./launcherError";
import { noteModChanges } from "./library";
import { hasSource, source } from "./sourceClient";

type Revoked = { app: string; sha: string; title: string; latest: boolean; browser?: boolean };
export const BlockedAppInPane = createContext<string | undefined>(undefined);

async function blockedMods(appId?: string) {
  const reply = await source({ action: "modRevoked", ...(appId && { id: appId }) });
  return reply.revoked ?? [];
}

/** Kept community mods that were blocked afterward, with the way back. */
export function RevokedMods({
  appId,
  browserMailbox = false,
  onRestored,
}: {
  appId?: string;
  browserMailbox?: boolean;
  onRestored?: (blockedBeforeOpen: boolean) => void;
}) {
  const gt = useGT();
  const inPane = useContext(BlockedAppInPane);
  const [mods, setMods] = useState<Revoked[]>([]);
  const [busy, setBusy] = useState("");
  const [failed, setFailed] = useState<{ sha: string; message: string }>();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Ask the desktop which kept mods are blocked.
  useEffect(() => {
    if (!hasSource) return;
    let latest: Promise<Revoked[]> | undefined;
    const refresh = () => {
      const read = blockedMods(appId);
      latest = read;
      void read
        .then((items) => {
          if (read === latest) setMods(browserMailbox ? items.filter((mod) => mod.browser) : items);
        })
        .catch(() => {});
    };
    refresh();
    const timer = browserMailbox ? window.setInterval(refresh, 60_000) : undefined;
    if (browserMailbox) window.addEventListener("focus", refresh);
    window.addEventListener("launcher-mods-changed", refresh);
    window.addEventListener("launcher-source-updated", refresh);
    return () => {
      latest = undefined;
      if (timer !== undefined) window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("launcher-mods-changed", refresh);
      window.removeEventListener("launcher-source-updated", refresh);
    };
  }, [appId, browserMailbox]);
  const restoreHint = (mod: Revoked) =>
    mod.browser ? gt`Could not restore this version.` : gt`Choose Original in History.`;
  function remove(mod: Revoked) {
    setBusy(mod.sha);
    setFailed(undefined);
    void restore(mod)
      .catch((error: unknown) => {
        setFailed({
          sha: mod.sha,
          message: mailCraftBlocked(mod.app, error)
            ? mailCraftQuitMessage()
            : formatLauncherError(error, "").includes("clear staged changes")
              ? gt`You have unsaved changes. Review them before trying another mod.`
              : restoreHint(mod),
        });
      })
      .finally(() => setBusy(""));
  }
  async function restore(mod: Revoked) {
    if (
      mod.browser &&
      !(await requestConfirmDialog(
        gt`Restore the original browser version of MailCraft? Your changes will stay in History.`,
      ))
    )
      return;
    if (mod.app === "t3") {
      const review = await source({ action: "review" });
      if (review.setupIssue === "cancelled") return;
      if (review.setupIssue) throw new Error();
      if (review.patch) {
        setFailed({
          sha: mod.sha,
          message: gt`You have unsaved changes. Review them before trying another mod.`,
        });
        return;
      }
      if (
        !(await requestConfirmDialog(
          gt`Restore the previous version of ${{ appName: T3_APP_NAME }}?`,
        ))
      )
        return;
    }
    const reply = await source(
      mod.app === "t3"
        ? { action: "rollback", reviewedDigest: mod.sha }
        : {
            action: "editorRollback",
            id: mod.app,
            reviewedDigest: mod.sha,
            ...(mod.browser && { checkpointId: "original" }),
          },
    );
    if (reply.reopenBlocked) {
      setFailed({
        sha: mod.sha,
        message: gt`Finish active work in ${{ appName: T3_APP_NAME }} before reopening.`,
      });
      return;
    }
    setMods((current) => current.filter((item) => item !== mod));
    window.dispatchEvent(new Event("launcher-mods-changed"));
    if (mod.browser && browserMailbox && reply.blockedBeforeOpen) onRestored?.(true);
    if (mod.app === "t3" || mod.browser) return;
    // One rollback can restore the original, removing several blocked changes together.
    if (
      mods.some((item) => item !== mod && item.app === mod.app) &&
      (await blockedMods(mod.app)).some((item) => item.app === mod.app)
    )
      return;
    if (onRestored) onRestored(reply.blockedBeforeOpen === true);
    else noteModChanges([{ appId: mod.app, id: "source-edition", update: true }]);
  }
  return mods
    .filter((mod) => mod.app !== inPane && (!appId || mod.app === appId))
    .toSorted((a, b) => Number(b.latest) - Number(a.latest))
    .filter(
      (mod, index, all) =>
        all.findIndex(
          (item) => item.app === mod.app && item.sha === mod.sha && item.browser === mod.browser,
        ) === index,
    )
    .map((mod) => (
      <div
        key={mod.app + mod.sha + (mod.browser ? "browser" : "")}
        role="alert"
        className="flex flex-wrap items-center gap-2 rounded-lg border border-destructive/40 p-3 text-sm [[data-store-steps]>&]:mb-3 [[data-app-warning]>&]:m-2 [[data-app-warning]>&]:p-2"
      >
        <p className="min-w-0 flex-1 wrap-anywhere">
          {gt`${{ name: mod.title }} was blocked after you installed it.`}{" "}
          {failed?.sha === mod.sha
            ? failed.message
            : !mod.browser &&
              !mod.latest &&
              !mods.some((item) => item.app === mod.app && item.latest) &&
              restoreHint(mod)}
        </p>
        {(mod.browser || mod.latest) && (
          <Button
            className="max-w-full wrap-anywhere"
            size="sm-multiline"
            disabled={!!busy}
            onClick={() => void remove(mod)}
          >
            {busy === mod.sha ? gt`Removing…` : mod.browser ? gt`Restore original` : gt`Remove mod`}
          </Button>
        )}
      </div>
    ));
}
