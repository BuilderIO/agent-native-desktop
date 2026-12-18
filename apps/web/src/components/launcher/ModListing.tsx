import { StoreTitle } from "./StoreTitle";
import { useGT } from "gt-react";
import type { ReactNode, Ref } from "react";
import { cn } from "~/lib/utils";
import { StoreActionButton } from "./StoreActionButton";
import { ModManageMenu } from "./ModManageMenu";
import theme from "./icons/mods/independent-theme.svg";
import tabs from "./icons/mods/original-tabs.svg";
import custom from "./icons/mods/custom.svg";
import stay from "./icons/mods/stay.svg";

const icons = {
  "independent-theme": theme,
  "original-tabs": tabs,
  custom,
  stay,
};

export function ModIcon({ id }: { id: keyof typeof icons }) {
  return <img alt="" className="size-11 shrink-0 rounded-xl shadow-xs" src={icons[id]} />;
}

export function ModAction({
  name,
  installed,
  disabled,
  onChange,
  onRemove,
  pause = false,
}: {
  name: string;
  installed: boolean;
  disabled?: boolean;
  onChange: (enable: boolean) => void;
  onRemove?: () => void;
  pause?: boolean;
}) {
  const gt = useGT();
  if (!installed && !pause)
    return (
      <StoreActionButton
        installed={false}
        aria-label={gt("Get {name}", { name })}
        disabled={disabled}
        onClick={() => onChange(true)}
      >
        {gt("Get")}
      </StoreActionButton>
    );
  const remove = pause ? onRemove : () => onChange(false);
  return (
    <ModManageMenu
      name={name}
      installed={installed}
      disabled={disabled ?? false}
      items={[
        ...(pause
          ? [
              installed
                ? { label: gt("Pause"), onSelect: () => onChange(false) }
                : { label: gt("Resume"), onSelect: () => onChange(true) },
            ]
          : []),
        ...(remove ? [{ label: gt("Uninstall mod"), onSelect: remove }] : []),
      ]}
    />
  );
}

export function ModAppLabel({ app }: { app: string }) {
  const gt = useGT();
  return <span className="font-medium text-foreground/70">{gt("for {app}", { app })}</span>;
}

export function ModListing({
  name,
  summary,
  app,
  setupNote,
  icon,
  action,
  onSelect,
  triggerRef,
}: {
  name: string;
  summary: string | undefined;
  app?: string | undefined;
  setupNote?: ReactNode;
  icon: ReactNode;
  action: ReactNode;
  onSelect: () => void;
  triggerRef?: Ref<HTMLButtonElement>;
}) {
  return (
    <article
      aria-label={name}
      className={cn(
        "@container/listing flex min-w-0 flex-wrap items-center gap-2",
        summary === undefined && !app ? "py-1" : "py-3.5",
      )}
    >
      <button
        type="button"
        ref={triggerRef}
        aria-label={name}
        onClick={onSelect}
        className="group flex min-w-0 flex-1 basis-36 @max-3xs/listing:basis-full items-center gap-3 rounded-xl text-start focus-visible:inset-ring-2 focus-visible:inset-ring-ring"
      >
        {icon}
        <span className="min-w-0 flex-1">
          <StoreTitle className="text-sm leading-tight font-semibold tracking-tight group-hover:text-foreground/80">
            {name}
          </StoreTitle>
          {(app || summary) && (
            <span className="mt-1 block truncate text-xs leading-4 text-muted-foreground">
              {!setupNote && app && <ModAppLabel app={app} />}
              {!setupNote && app && summary ? " · " : null}
              {setupNote ? <span role="status">{setupNote}</span> : summary}
            </span>
          )}
        </span>
      </button>
      {action}
    </article>
  );
}
