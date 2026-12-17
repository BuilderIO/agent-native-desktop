import { T3_APP_NAME } from "@agent-native/shell/appNames";
import { useGT } from "gt-react";
import { useState } from "react";
import { Button } from "../ui/button";
import { useRouter } from "@tanstack/react-router";
import { didReloadT3, t3App, useLibrary } from "./library";
import { reopenEditor } from "./reopenEditor";
import { useLocalModRefresh } from "./localModRefresh";
import { source } from "./sourceClient";
import type { ReviewedMod } from "./useReviewedMods";

export function ModReopenNotice({
  appId,
  items,
  reopenRequired,
}: {
  appId: string;
  items?: readonly ReviewedMod[];
  reopenRequired?: boolean | undefined;
}) {
  const gt = useGT();
  const router = useRouter();
  const { tabs } = useLibrary();
  const refreshing = useLocalModRefresh();
  const isT3 = appId === t3App.id;
  const pending =
    reopenRequired || items?.some((item) => item.appId === appId && item.reopenRequired);
  const stale = tabs.find(
    (tab) =>
      (tab.app.id === appId || (appId === "photocraft" && tab.photo)) &&
      (pending || tab.pendingMods?.size),
  );
  if (!stale || (refreshing && stale.pendingMods === refreshing)) return null;
  if (isT3) return <ReopenT3 />;
  const id = stale.app.id;
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg bg-muted px-3 py-2 text-sm text-foreground">
      <p role="status" className="min-w-32 flex-1">
        {gt("Save your work, then close and reopen {app} to apply mod changes.", {
          app: stale.photo ? "PhotoCraft" : stale.app.name,
        })}
      </p>
      <Button
        size="sm"
        variant="secondary"
        onClick={() => void reopenEditor(id, stale.photo ? "PhotoCraft" : stale.app.name, router)}
      >
        {gt("Reopen")}
      </Button>
    </div>
  );
}

function ReopenT3() {
  const gt = useGT();
  const [state, setState] = useState<"idle" | "opening" | "busy" | "failed">("idle");
  async function reopen() {
    setState("opening");
    try {
      const reply = await source({ action: "reopenT3" });
      if (!reply.reopened) {
        setState(reply.reopenBlocked ? "busy" : "failed");
        return;
      }
      didReloadT3();
      window.dispatchEvent(new Event("launcher-mods-changed"));
      setState("idle");
    } catch {
      setState("failed");
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg bg-muted px-3 py-2 text-sm text-foreground">
      <p role="status" className="min-w-32 flex-1">
        {state === "busy"
          ? gt("Finish active work in {appName} before reopening.", { appName: T3_APP_NAME })
          : state === "failed"
            ? gt("Could not reopen this app. Try again from My Apps.")
            : gt("Changes saved. Reopen {appName} to apply them.", { appName: T3_APP_NAME })}
      </p>
      <Button size="sm" disabled={state === "opening"} onClick={() => void reopen()}>
        {state === "opening" ? gt("Reopening...") : gt("Reopen")}
      </Button>
    </div>
  );
}
