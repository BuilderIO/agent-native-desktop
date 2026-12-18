import { useGT } from "gt-react";
import { createContext, useContext, type ReactNode } from "react";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";

export type ManageItem = {
  readonly label: string;
  readonly onSelect: () => void;
  readonly disabled?: boolean | undefined;
};

// Only the Store detail header supplies a target. Lists and sidebars stay compact.
export const ModDetailOpen = createContext<ReactNode>(null);
export const ModBatchRow = createContext<{ queued: boolean } | null>(null);

export function ModManageMenu({
  name,
  installed = false,
  items,
  disabled = false,
}: {
  readonly name: string;
  readonly installed?: boolean;
  readonly items: readonly ManageItem[];
  readonly disabled?: boolean;
}) {
  const gt = useGT();
  const open = useContext(ModDetailOpen);
  const batch = useContext(ModBatchRow);
  return (
    <>
      <Menu>
        <MenuTrigger
          disabled={disabled}
          render={
            <Button
              size={batch ? "compact" : "store-pill"}
              variant="outline"
              data-store-action="open"
              aria-label={gt("Manage {name}", { name })}
            />
          }
        >
          {gt("Manage")}
        </MenuTrigger>
        <MenuPopup align="end" width="content">
          {items.map((item) => (
            <MenuItem key={item.label} disabled={item.disabled} onClick={item.onSelect}>
              {/* Reviewed actions share labels with the editor and supply only a localized label. */}
              {item.label === gt("Remove")
                ? gt("Uninstall mod")
                : item.label === gt("Roll back")
                  ? gt("Undo last change")
                  : item.label}
            </MenuItem>
          ))}
        </MenuPopup>
      </Menu>
      {installed && open}
    </>
  );
}
