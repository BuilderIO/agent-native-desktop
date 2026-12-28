import { useGT } from "gt-react";
import { useEffect, useState } from "react";
import { Button } from "../ui/button";
import { noteModChanges } from "./library";
import { hasSource, source } from "./sourceClient";

type Revoked = { app: string; sha: string; title: string; latest: boolean };

async function blockedMods(appId?: string) {
  const reply = await source({ action: "modRevoked", ...(appId && { id: appId }) });
  return reply.revoked ?? [];
}

/** Kept community mods that were blocked afterward, with the way back. */
export function RevokedMods({ appId }: { appId?: string }) {
  const gt = useGT();
  const [mods, setMods] = useState<Revoked[]>([]);
  const [busy, setBusy] = useState("");
  const [failed, setFailed] = useState("");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Ask the desktop which kept mods are blocked.
  useEffect(() => {
    if (!hasSource) return;
    let live = true;
    void blockedMods(appId)
      .then((items) => live && setMods(items))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [appId]);
  async function remove(mod: Revoked) {
    setBusy(mod.sha);
    setFailed("");
    try {
      await source(
        mod.app === "t3"
          ? { action: "rollback", reviewedDigest: mod.sha }
          : { action: "editorRollback", id: mod.app, reviewedDigest: mod.sha },
      );
      noteModChanges([{ appId: mod.app, id: "source-edition", update: true }]);
      setMods((current) => current.filter((item) => item !== mod));
      // Restoring the preceding edition may make another blocked mod removable.
      if (mods.some((item) => item !== mod && item.app === mod.app))
        await blockedMods(appId)
          .then(setMods)
          .catch(() => {});
      window.dispatchEvent(new Event("launcher-mods-changed"));
    } catch {
      setFailed(mod.sha);
    }
    setBusy("");
  }
  return mods
    .filter((mod) => !appId || mod.app === appId)
    .toSorted((a, b) => Number(b.latest) - Number(a.latest))
    .map((mod) => (
      <div
        key={mod.app + mod.sha}
        role="alert"
        className="flex flex-wrap items-center gap-2 rounded-lg border border-destructive/40 p-3 text-sm [[data-store-steps]>&]:mb-3"
      >
        <p className="min-w-0 flex-1 wrap-anywhere">
          {gt`${{ name: mod.title }} was blocked after you installed it.`}{" "}
          {failed === mod.sha
            ? gt`Could not remove it. Ask your agent to remove it.`
            : !mod.latest &&
              !mods.some((item) => item.app === mod.app && item.latest) &&
              gt`Ask your agent to remove it.`}
        </p>
        {mod.latest && (
          <Button
            className="h-auto max-w-full whitespace-normal wrap-anywhere"
            size="sm"
            disabled={!!busy}
            onClick={() => void remove(mod)}
          >
            {busy === mod.sha ? gt`Removing…` : gt`Remove mod`}
          </Button>
        )}
      </div>
    ));
}
