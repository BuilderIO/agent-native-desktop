import { folderAccessDeniedText } from "@t3tools/client-runtime/state/filesystem";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { FilesystemBrowseResult } from "@t3tools/contracts/filesystem";
import { T, useGT, useMessages } from "gt-react";
import { useEffect, useEffectEvent } from "react";

import { cn } from "~/lib/utils";
import { readLocalApi } from "../localApi";
import { useIsClientHostEnvironment } from "../state/clientHostEnvironment";
import { Button } from "./ui/button";
import { toastManager } from "./ui/toast";

/** Replaces a blank folder list when the folder may not be read. */
export function FolderAccessNotice(props: {
  readonly environmentId: EnvironmentId | null;
  readonly listing: FilesystemBrowseResult | null;
  readonly onRefresh: () => void;
  readonly className?: string;
}) {
  const gt = useGT();
  const messages = useMessages();
  const isThisComputer = useIsClientHostEnvironment(props.environmentId);
  const text = folderAccessDeniedText(props.listing, isThisComputer, messages);
  const isDenied = text !== null;
  const refresh = useEffectEvent(props.onRefresh);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- lists the folder again when the person comes back from System Settings
  useEffect(() => {
    if (!isDenied) return;
    const onFocus = () => refresh();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [isDenied]);
  if (text === null) return null;

  const denial = props.listing?.accessDenied;
  const pane =
    isThisComputer &&
    window.desktopBridge !== undefined &&
    (denial === "files-and-folders" || denial === "full-disk-access")
      ? denial
      : null;
  const openSettings = async () => {
    if (pane === null) return;
    await readLocalApi()
      ?.shell.openSystemSettings(pane)
      .catch(() => {
        toastManager.add({
          type: "error",
          title: gt`Could not open System Settings`,
          description: gt`Open Privacy & Security in System Settings.`,
        });
      });
  };
  return (
    <div
      role="alert"
      className={cn(
        "flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground",
        props.className,
      )}
    >
      <span className="min-w-0 flex-1 basis-56">{text}</span>
      {pane !== null ? (
        <Button size="xs" variant="outline" onClick={() => void openSettings()}>
          <T>Open System Settings</T>
        </Button>
      ) : null}
    </div>
  );
}
