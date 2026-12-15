import { AppIcon, useInstalledWorkspaceAppEntries } from "@agent-native/shell";
import { resolveThreadProviderStack } from "@t3tools/client-runtime/state/models";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { useThreadIconApp } from "../../appChatStore";
import { resolveOriginAppLabel } from "../../lib/originAppLabel";
import type { SidebarThreadSummary } from "../../types";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import type { SidebarProviderEntry } from "./SidebarThreadRow";

export function SidebarThreadLeadingIcon(props: {
  thread: SidebarThreadSummary;
  providerEntryByInstanceId: ReadonlyMap<string, SidebarProviderEntry>;
}) {
  const iconApp = useThreadIconApp(
    scopedThreadKey(scopeThreadRef(props.thread.environmentId, props.thread.id)),
  );
  const entries = useInstalledWorkspaceAppEntries();
  const originApp = resolveOriginAppLabel(entries, props.thread.originApp);
  // A chat started with an @-tag shows that app, but only an origin app makes it the app's chat.
  const app = originApp ?? resolveOriginAppLabel(entries, iconApp);
  const provider = props.providerEntryByInstanceId.get(
    resolveThreadProviderStack(props.thread).at(-1)!,
  );
  return (
    <span
      aria-hidden
      className="flex size-4 shrink-0 items-center justify-center [&>svg]:size-4"
      data-origin-app={originApp ? props.thread.originApp : undefined}
    >
      {app ? (
        <AppIcon entry={app} />
      ) : provider ? (
        <ProviderInstanceIcon {...provider} size="compact" iconClassName="size-4" />
      ) : null}
    </span>
  );
}
