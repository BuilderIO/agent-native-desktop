import type { BrowserMemoryEntry } from "@t3tools/contracts/browserMemory";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT, useMessages } from "gt-react";
import { Trash2Icon } from "lucide-react";
import { useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { browserMemoryEnvironment } from "../../state/browserMemory";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";
import { SettingsRow } from "./settingsLayout";
import { ScheduledRelativeLabel } from "./ScheduledRelativeLabel";

const SHOWN_ENTRIES = 25;

/** What the browser kept of the user's visits, with a way to forget one page or all of them. */
export function BrowserMemoryEntries({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const messages = useMessages();
  const memory = useEnvironmentQuery(
    browserMemoryEnvironment.list({
      environmentId,
      input: { limit: SHOWN_ENTRIES },
    }),
    messages,
  );
  const removeEntry = useAtomCommand(browserMemoryEnvironment.remove, {
    label: "browser memory remove",
  });
  const clearEntries = useAtomCommand(browserMemoryEnvironment.clear, {
    label: "browser memory clear",
  });
  const [busy, setBusy] = useState(false);

  const forget = async (entry: BrowserMemoryEntry) => {
    if (busy) return;
    setBusy(true);
    const result = await removeEntry({ environmentId, input: { id: entry.id } });
    setBusy(false);
    if (result._tag !== "Failure") memory.refresh();
  };
  const forgetAll = async () => {
    if (busy) return;
    const message = `${gt`Forget every page the browser kept?`}\n${gt`This cannot be undone.`}`;
    const confirmed =
      (await requestConfirmDialog(message, { variant: "destructive" })) ?? window.confirm(message);
    if (!confirmed) return;
    setBusy(true);
    const result = await clearEntries({ environmentId, input: {} });
    setBusy(false);
    if (result._tag !== "Failure") memory.refresh();
  };

  if (memory.error !== null) {
    return (
      <p className="py-2 text-xs text-destructive" role="status">
        <T>Could not load browsing memory.</T>
      </p>
    );
  }
  if (memory.data === null) {
    return (
      <div className="space-y-2 py-2" aria-hidden>
        <Skeleton className="h-8 w-full" />
        <Skeleton className="h-8 w-full" />
      </div>
    );
  }
  const { entries, total } = memory.data;
  if (total === 0) return null;
  return (
    <div data-browser-memory-entries>
      <SettingsRow
        className="px-0 py-2 sm:px-0"
        title={gt`${{ count: total }} pages kept`}
        control={
          <Button size="xs" variant="ghost-muted" disabled={busy} onClick={() => void forgetAll()}>
            <Trash2Icon className="size-3" />
            <T>Forget all</T>
          </Button>
        }
      />
      {entries.map((entry) => (
        <SettingsRow
          key={entry.id}
          className="px-0 py-2 sm:px-0"
          title={<span className="block truncate">{entry.title || entry.url}</span>}
          status={
            <span className="block truncate">
              {entry.site} · <ScheduledRelativeLabel value={entry.lastVisitedAt} />
            </span>
          }
          control={
            <Button
              size="icon-xs"
              variant="ghost-muted"
              disabled={busy}
              aria-label={gt`Forget ${{ title: entry.title || entry.site }}`}
              onClick={() => void forget(entry)}
            >
              <Trash2Icon className="size-3.5" />
            </Button>
          }
        />
      ))}
      {total > entries.length ? (
        <p className="py-1 text-2xs text-muted-foreground">
          {gt`Showing the latest ${{ count: entries.length }}.`}
        </p>
      ) : null}
    </div>
  );
}
