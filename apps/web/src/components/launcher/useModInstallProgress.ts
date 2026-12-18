import { useRouter } from "@tanstack/react-router";
import { readPrimaryEnvironmentId } from "~/state/environments";
import { openModChat } from "./modAppChat";
import { resolveModInstallThread, useModInstallThread } from "./modInstallProgress";

export function useModInstallProgress(appId: string, modId: string) {
  const router = useRouter();
  const thread = useModInstallThread(appId, modId);
  if (!thread || thread.environmentId !== readPrimaryEnvironmentId()) return;
  return async () => {
    if ((await resolveModInstallThread(appId, modId)) === thread)
      await openModChat(router, thread, true);
  };
}
