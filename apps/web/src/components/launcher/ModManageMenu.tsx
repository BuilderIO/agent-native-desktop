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
  return (
    <>
      <Menu>
        <MenuTrigger
          disabled={disabled}
          render={
            <Button
              size="store-pill"
              variant="store-open"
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
              {item.label}
            </MenuItem>
          ))}
        </MenuPopup>
      </Menu>
      {installed && open}
    </>
  );
}
