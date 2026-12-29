import { StoreTile } from "./FeaturedRail";
import type { StoreClip } from "./StoreVideo";
import { useGT, T } from "gt-react";
import type { ReactNode, Ref } from "react";
import { StoreActionButton } from "./StoreActionButton";
import { ModManageMenu } from "./ModManageMenu";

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
        aria-label={gt`Get ${{ name }}`}
        disabled={disabled}
        onClick={() => onChange(true)}
      >
        {gt`Get`}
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
                ? { label: gt`Pause`, onSelect: () => onChange(false) }
                : { label: gt`Resume`, onSelect: () => onChange(true) },
            ]
          : []),
        ...(remove ? [{ label: gt`Uninstall mod`, onSelect: remove }] : []),
      ]}
    />
  );
}

export function ModAppLabel({ app }: { app: string }) {
  const gt = useGT();
  return <span className="font-medium text-foreground/70">{gt`for ${{ app }}`}</span>;
}

function modListingSummary(
  app: string | undefined,
  summary: string | undefined,
  setupNote?: ReactNode,
) {
  if (setupNote) return <span role="status">{setupNote}</span>;
  if (!app) return summary;
  return (
    <>
      <ModAppLabel app={app} />
      {summary && <> · {summary}</>}
    </>
  );
}

export function ModListing({
  name,
  summary,
  app,
  creator,
  setupNote,
  icon,
  action,
  onSelect,
  triggerRef,
  poster,
  promoted,
}: {
  name: string;
  summary: string | undefined;
  app?: string | undefined;
  creator?: string | undefined;
  setupNote?: ReactNode;
  icon: ReactNode;
  action: ReactNode;
  promoted?: boolean;
  onSelect: (trigger: HTMLElement) => void;
  triggerRef?: Ref<HTMLButtonElement>;
  poster?:
    | { id: string; image: string; video?: StoreClip | undefined; badge: ReactNode }
    | undefined;
}) {
  return (
    <article
      aria-label={promoted ? undefined : name}
      data-mod-card={poster?.id}
      className="min-w-0"
    >
      <StoreTile
        {...poster}
        cta={promoted ? <T>View mod</T> : undefined}
        mod
        name={name}
        icon={icon}
        titleBadge={
          creator && (
            <span className="max-w-[44%] truncate text-xs font-normal text-muted-foreground">
              @{creator}
            </span>
          )
        }
        pitch={modListingSummary(app, summary, setupNote)}
        triggerRef={triggerRef}
        onSelect={onSelect}
        action={action}
      />
    </article>
  );
}
