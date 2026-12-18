import { T3_APP_NAME } from "@agent-native/shell/appNames";
import { useGT } from "gt-react";
import { useLayoutEffect, useRef, useState } from "react";
import { Button } from "../ui/button";
import { useRouter } from "@tanstack/react-router";
import { didReloadT3, t3App, useLibrary } from "./library";
import { reopenEditor } from "./reopenEditor";
import { useLocalModRefresh } from "./localModRefresh";
import { hasPendingGets } from "./reviewedGetQueue";
import { source } from "./sourceClient";
import type { ReviewedMod } from "./useReviewedMods";

type Props = {
  appId: string;
  fromChat?: boolean;
  items?: readonly ReviewedMod[];
  reopenRequired?: boolean | undefined;
};

export function ModReopenNotice(props: Props) {
  return useModReopenNotice(props);
}

export function useModReopenNotice({ appId, items, reopenRequired, fromChat }: Props) {
  const gt = useGT();
  const router = useRouter();
  const { tabs } = useLibrary();
  const refreshing = useLocalModRefresh();
  const isT3 = appId === t3App.id;
  // Names the reviewed change that needs a reopen, so one undone or replaced meanwhile is noticed.
  const required = reopenRequired
    ? "required"
    : (items ?? [])
        .filter((item) => item.appId === appId && item.reopenRequired)
        .map((item) => item.id)
        .join("\n");
  const latest = useRef(required);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- lets an open Reopen confirmation read the current change, and none once this notice is gone
  useLayoutEffect(() => {
    latest.current = required;
    return () => {
      latest.current = "";
    };
  });
  const pending = !!required;
  const needs = (tab: (typeof tabs)[number]) => pending || !!tab.pendingMods?.size;
  // Reopen only the tab this notice names. A photo copy keeps its only image in memory, so it
  // gets the reminder without a Reopen that would discard it.
  const stale =
    tabs.find((tab) => tab.app.id === appId && needs(tab)) ??
    (appId === "photocraft" ? tabs.find((tab) => tab.photo && needs(tab)) : undefined);
  if (!stale || (refreshing && stale.pendingMods === refreshing)) return null;
  // Another mod for this app is still installing, and its change may reload the app by itself.
  // Say nothing until the whole batch has settled.
  const working = (item: ReviewedMod) =>
    item.appId === appId &&
    (item.submitting ||
      item.phase === "waiting" ||
      item.phase === "preparing" ||
      item.phase === "building");
  if (hasPendingGets(appId) || items?.some(working)) return null;
  if (isT3) return <ReopenT3 fromChat={!!fromChat} />;
  const id = stale.app.id;
  const name = stale.photo ? "PhotoCraft" : stale.app.name;
  if (fromChat && !stale.photo)
    return (
      <Button
        size="sm"
        variant="outline"
        onClick={() => void reopenEditor(id, name, router, () => latest.current, true)}
      >
        {gt("Open {name}", { name })}
      </Button>
    );
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg bg-muted px-3 py-2 text-sm text-foreground">
      <p role="status" className="min-w-32 flex-1">
        {stale.photo
          ? gt("Save your work, then close and reopen {app} to apply mod changes.", { app: name })
          : gt("Updates applied. Reopen {app} to use them.", { app: name })}
      </p>
      {!stale.photo && (
        <Button size="sm" onClick={() => void reopenEditor(id, name, router, () => latest.current)}>
          {gt("Reopen")}
        </Button>
      )}
    </div>
  );
}

function ReopenT3({ fromChat }: { fromChat: boolean }) {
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
  if (fromChat && (state === "idle" || state === "opening"))
    return (
      <Button
        size="sm"
        variant="outline"
        disabled={state === "opening"}
        onClick={() => void reopen()}
      >
        {gt("Open {name}", { name: T3_APP_NAME })}
      </Button>
    );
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
