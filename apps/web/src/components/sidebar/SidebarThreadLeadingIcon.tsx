import { AppIcon, workspaceAppEntries } from "@agent-native/shell";
import { resolveThreadProviderStack } from "@t3tools/client-runtime/state/models";
import { resolveOriginAppLabel } from "../../lib/originAppLabel";
import type { SidebarThreadSummary } from "../../types";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import type { SidebarProviderEntry } from "./SidebarThreadRow";

export function SidebarThreadLeadingIcon(props: {
  thread: SidebarThreadSummary;
  providerEntryByInstanceId: ReadonlyMap<string, SidebarProviderEntry>;
}) {
  const app = resolveOriginAppLabel(workspaceAppEntries(), props.thread.originApp);
  const provider = props.providerEntryByInstanceId.get(
    resolveThreadProviderStack(props.thread).at(-1)!,
  );
  return (
    <span
      aria-hidden
      className="flex size-4 shrink-0 items-center justify-center [&>svg]:size-4"
      data-origin-app={app ? props.thread.originApp : undefined}
    >
      {app ? (
        <AppIcon entry={app} />
      ) : provider ? (
        <ProviderInstanceIcon {...provider} size="compact" iconClassName="size-4" />
      ) : null}
    </span>
  );
}
