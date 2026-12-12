import {
  MessageAppChips,
  appsUsedByRun,
  messageAppChipEntries,
  openWorkspaceApp,
  reportWorkspaceAppError,
  useWorkspaceAppEntries,
  type AppToolItem,
} from "@agent-native/shell";
import { useGT } from "gt-react";
import { createContext, use } from "react";

import type { TimelineEntry } from "../../session-logic";

const EMPTY: ReadonlyMap<string, string[]> = new Map();
/** Lets each user message see the apps the agent's tool calls used in its run. */
export const MessageAppsContext = createContext(EMPTY);
const usedByEntries = new WeakMap<ReadonlyArray<TimelineEntry>, ReadonlyMap<string, string[]>>();
let lastUsed = { key: "[]", used: EMPTY };

export function messageAppsUsed(entries: ReadonlyArray<TimelineEntry>) {
  let used = usedByEntries.get(entries);
  if (!used) {
    used = appsUsedByRun(
      entries.flatMap((entry): AppToolItem[] => {
        if (entry.kind !== "work") return [];
        const item = entry.entry.projectedItem?.item ?? entry.entry.structuredPayload;
        return item ? [item] : [];
      }),
    );
    // Streamed text replaces the entries on every delta; keep the map so messages don't re-render.
    const key = JSON.stringify([...used]);
    if (key === lastUsed.key) used = lastUsed.used;
    else lastUsed = { key, used };
    usedByEntries.set(entries, used);
  }
  return used;
}

/** The apps a sent message tagged, then the apps the agent used answering it. */
export function UserMessageAppChips(props: { text: string; runId: string | null | undefined }) {
  const gt = useGT();
  const entries = useWorkspaceAppEntries();
  const used = use(MessageAppsContext);
  const chips = messageAppChipEntries(
    props.text,
    (props.runId ? used.get(props.runId) : undefined) ?? [],
    entries,
  );
  if (chips.length === 0) return null;
  return (
    <MessageAppChips
      entries={chips}
      openLabel={(entry) => gt("Open {name}", { name: entry.displayName })}
      onOpen={(entry) => {
        openWorkspaceApp(entry, "panel").catch(() =>
          reportWorkspaceAppError(gt("Could not open {name}.", { name: entry.displayName })),
        );
      }}
    />
  );
}
