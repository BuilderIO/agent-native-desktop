import { useRouter } from "@tanstack/react-router";
import { readPrimaryEnvironmentId } from "~/state/environments";
import { openModChat } from "./modAppChat";
import { useModInstallThread } from "./modInstallProgress";

export function useModInstallProgress(appId: string, modId: string) {
  const router = useRouter();
  const thread = useModInstallThread(appId, modId);
  if (!thread || thread.environmentId !== readPrimaryEnvironmentId()) return;
  return async () => {
    if (thread.environmentId === readPrimaryEnvironmentId())
      await openModChat(router, thread, true);
  };
}
