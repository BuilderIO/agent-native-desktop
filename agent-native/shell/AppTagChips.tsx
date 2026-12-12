import { AppMark } from "./AppIcon";
import type { ShellAppEntry } from "./appProfile";
import type { AppTagMatch } from "./appTags";

/**
 * The composer's inline `@` tag: 14px mark and name on the user-bubble grey. A tag for an app
 * this build lacks keeps its written name and no mark.
 */
export function AppTag({ entry, name }: { entry: ShellAppEntry | undefined; name: string }) {
  return (
    <span
      data-app-tag={entry?.appId ?? ""}
      contentEditable={false}
      className="mx-0.5 inline-flex h-[22px] items-center whitespace-nowrap rounded-[6px] bg-secondary pr-1.5 pl-[3px] align-middle font-[550] text-[13px] text-foreground leading-[22px] select-all"
    >
      {entry ? <AppMark entry={entry} size={14} className="mr-1" /> : null}
      {entry?.displayName ?? name}
    </span>
  );
}

/** A row of the `@` menu: 18px mark and the name with the matched letters in bold. */
export function AppTagMenuLabel({ match }: { match: AppTagMatch }) {
  const name = match.entry.displayName;
  return (
    <span className="flex min-w-0 items-center gap-2.5">
      <AppMark entry={match.entry} size={18} />
      <span className="truncate text-[13px]">
        {Array.from(name, (char, index) =>
          match.matched.includes(index) ? (
            <mark key={index} className="bg-transparent font-[650] text-foreground">
              {char}
            </mark>
          ) : (
            char
          ),
        )}
      </span>
    </span>
  );
}

/** A group header in the `@` menu: the workspace name, or "Apps" with one workspace. */
export function AppTagMenuHeader({ label }: { label: string }) {
  return (
    <div
      role="presentation"
      className="flex h-7 items-center px-2 font-[550] text-[11px] text-muted-foreground"
    >
      {label}
    </div>
  );
}

/** Chips above a sent message: the apps it tagged and the apps the agent used for it. */
export function MessageAppChips({
  entries,
  openLabel,
  onOpen,
}: {
  entries: ReadonlyArray<ShellAppEntry>;
  openLabel: (entry: ShellAppEntry) => string;
  onOpen: (entry: ShellAppEntry) => void;
}) {
  if (entries.length === 0) return null;
  return (
    <div data-message-app-chips="" className="mb-1.5 flex flex-wrap justify-end gap-1">
      {entries.map((entry) => (
        <button
          key={`${entry.workspaceId}:${entry.appId}`}
          type="button"
          data-message-app-chip={entry.appId}
          aria-label={openLabel(entry)}
          onClick={() => onOpen(entry)}
          className="inline-flex h-[22px] items-center gap-[5px] rounded-[6px] bg-foreground/7 pr-[7px] pl-1 font-[550] text-foreground text-xs hover:bg-foreground/10"
        >
          <AppMark entry={entry} size={14} />
          {entry.displayName}
        </button>
      ))}
    </div>
  );
}
