import { useGT } from "gt-react";
import type { ReactNode, Ref } from "react";
import { cn } from "~/lib/utils";
import { StoreActionButton } from "./StoreActionButton";
import { ModManageMenu } from "./ModManageMenu";
import grid from "./icons/mods/alignment-grid.svg";
import guides from "./icons/mods/layout-guides.svg";
import frame from "./icons/mods/device-frame.svg";
import theme from "./icons/mods/independent-theme.svg";
import tabs from "./icons/mods/original-tabs.svg";
import custom from "./icons/mods/custom.svg";
import stay from "./icons/mods/stay.svg";

const icons = {
  "alignment-grid": grid,
  "layout-guides": guides,
  "device-frame": frame,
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
        className="min-w-14 shrink-0"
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
      disabled={disabled ?? false}
      items={[
        ...(pause
          ? [
              installed
                ? { label: gt("Pause"), onSelect: () => onChange(false) }
                : { label: gt("Resume"), onSelect: () => onChange(true) },
            ]
          : []),
        ...(remove ? [{ label: gt("Remove"), onSelect: remove }] : []),
      ]}
    />
  );
}
