import { useGT } from "gt-react";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";

export type ManageItem = {
  readonly label: string;
  readonly onSelect: () => void;
  readonly disabled?: boolean | undefined;
};

// The quiet installed state, matching the Open pill on Apps.
export function ModManageMenu({
  name,
  items,
  disabled = false,
}: {
  readonly name: string;
  readonly items: readonly ManageItem[];
  readonly disabled?: boolean;
}) {
  const gt = useGT();
  return (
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
  );
}
