import {
  subscribeWorkspaceAppAssistantMentions,
  workspaceAppAssistantMentions,
} from "@agent-native/shell";
import { useGT } from "gt-react";
import { useSyncExternalStore } from "react";
import { readPrimaryEnvironmentId } from "~/state/environments";

function useAgentRoster() {
  const target = useSyncExternalStore(subscribeWorkspaceAppAssistantMentions, () =>
    workspaceAppAssistantMentions(readPrimaryEnvironmentId(), true),
  );
  return target ? [...target.assistants, ...(target.editorRecipients ?? [])] : [];
}

export function AppDetailAgents({ name, diff = false }: { name: string; diff?: boolean }) {
  const gt = useGT();
  const agents = useAgentRoster();
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        {diff
          ? gt(
              "Enable Ask Agent in Mods, then right-click a hunk or line in {name}. The chat can read only that diff, and loses it when you change repository, selection or revision, or close the review. It cannot read the rest of the repository or post anywhere.",
              { name },
            )
          : gt(
              "Select a chart in {name} and ask an agent about it. The agent sees only that chart's name, date range and series, never your sign-in or other data.",
              { name },
            )}
      </p>
      {agents.length ? (
        <ul className="flex flex-wrap gap-2" aria-label={gt("Agents you can ask")}>
          {agents.map((agent) => (
            <li
              key={agent.handle}
              className="rounded-full border px-3 py-1 text-sm font-medium"
              data-testid="app-agent"
            >
              @{agent.name}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">
          {diff
            ? gt("Connect an agent in Settings to ask about changes.")
            : gt("Connect an agent in Settings to ask about charts.")}
        </p>
      )}
    </div>
  );
}
