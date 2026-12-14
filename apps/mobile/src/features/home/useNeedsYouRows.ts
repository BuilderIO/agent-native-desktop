import type { NeedsYouRow } from "@t3tools/client-runtime/state/needs-you";

import { useAlwaysOn } from "../../state/alwaysOn";
import { needsYouRowsAtom } from "../../state/needs-you";
import { useAtomValueWhileVisible } from "./home-route-visibility";

/**
 * Chats waiting on the user, like the thread list leaving out the assistant's own chats, which
 * have their own entry. A hidden list keeps what it showed instead of following every request.
 */
export function useNeedsYouRows(visible = true): ReadonlyArray<NeedsYouRow> {
  const rows = useAtomValueWhileVisible(needsYouRowsAtom, visible);
  const { environmentId, state } = useAlwaysOn();
  if (environmentId === null || state === null || state.bots.length === 0) return rows;
  const assistantThreadIds = new Set(state.bots.map((bot) => bot.threadId));
  return rows.filter(
    (row) =>
      row.thread.environmentId !== environmentId || !assistantThreadIds.has(row.thread.threadId),
  );
}
