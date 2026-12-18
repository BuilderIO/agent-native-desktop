import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ChevronDownIcon, PlusIcon } from "lucide-react";
import { Fragment } from "react";
import { Button } from "../ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemDetail,
  MenuSeparator,
  MenuPopup,
  MenuTrigger,
} from "../ui/menu";
import { canMakeMod, editors, openEditorMods, useLibrary } from "./library";
import { AppTile } from "./StoreArt";

export function MakeModButton({ active }: { active: string }) {
  const gt = useGT();
  const router = useRouter();
  const { busy, library } = useLibrary();
  const apps = editors
    .filter(canMakeMod)
    .sort(
      (a, b) =>
        Number(!!library.installed[b.id]) - Number(!!library.installed[a.id]) ||
        a.name.localeCompare(b.name),
    );
  if (!apps.length) return null;
  const firstDownload = apps.findIndex((app) => !library.installed[app.id]);
  const chosen = apps.find((app) => app.id === active);
  if (chosen)
    return (
      <Button
        variant="outline"
        size="sm"
        disabled={!!busy}
        aria-label={gt("Make a mod for {name}", { name: chosen.name })}
        onClick={() => void openEditorMods(chosen, "compose", router)}
      >
        <PlusIcon />
        {gt("Make a mod")}
        {!library.installed[chosen.id] && (
          <span className="text-muted-foreground">{gt("Download required")}</span>
        )}
      </Button>
    );
  return (
    <Menu>
      <MenuTrigger disabled={!!busy} render={<Button variant="outline" size="sm" />}>
        <PlusIcon />
        {gt("Make a mod")}
        <ChevronDownIcon />
      </MenuTrigger>
      <MenuPopup align="end">
        <MenuGroup>
          <MenuGroupLabel>{gt("Choose an app")}</MenuGroupLabel>
          {apps.map((app, index) => (
            <Fragment key={app.id}>
              {index > 0 && index === firstDownload && <MenuSeparator />}
              <MenuItem onClick={() => void openEditorMods(app, "compose", router)}>
                <AppTile app={app} small />
                {app.name}
                {!library.installed[app.id] && (
                  <MenuItemDetail>{gt("Download required")}</MenuItemDetail>
                )}
              </MenuItem>
            </Fragment>
          ))}
        </MenuGroup>
      </MenuPopup>
    </Menu>
  );
}
