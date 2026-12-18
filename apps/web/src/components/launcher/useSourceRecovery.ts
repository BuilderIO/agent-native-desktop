import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { readThreadLayout, rememberThreadLayout } from "~/appChatStore";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useState } from "react";
import { toastManager } from "../ui/toast";
import { hasBackgroundAction, openBackgroundAction, runBackgroundAction } from "./backgroundAction";

type Execute = Parameters<typeof runBackgroundAction>[0]["execute"];

export function useSourceRecovery(appId: string, modId: "local-edit" | "build") {
  const router = useRouter();
  const gt = useGT();
  const target = { appId, action: "restore" as const, modId };
  const [available, setAvailable] = useState(() => hasBackgroundAction(target));
  async function open() {
    if (!(await openBackgroundAction(target, router).catch(() => false)))
      toastManager.add({ type: "error", title: gt("Could not open the chat.") });
  }
  return {
    open: available ? open : undefined,
    recover: (title: string, execute: Execute) =>
      runBackgroundAction({
        ...target,
        title,
        execute,
        retryable: false,
        onThread: (ref) => {
          const key = scopedThreadKey(ref);
          const active = `editor:${appId}` as const;
          if (!readThreadLayout(key))
            rememberThreadLayout(key, { tabs: [active], active, chat: true });
          setAvailable(true);
        },
      }),
  };
}
