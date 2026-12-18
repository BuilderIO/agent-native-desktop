import { useRouter } from "@tanstack/react-router";
import { isSourceEditableEditor } from "@agent-native/shell/editorSources";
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
import { canLaunch, editors, openEditorMods, t3App, useLibrary } from "./library";
import { hasSource, hasT3 } from "./sourceClient";
import { AppTile } from "./StoreArt";

const moddable = (app: (typeof editors)[number]) =>
  canLaunch(app) && (app.id === t3App.id ? hasT3 : hasSource && isSourceEditableEditor(app.id));

export function MakeModButton({ active }: { active: string }) {
  const gt = useGT();
  const router = useRouter();
  const { busy, library } = useLibrary();
  const apps = editors
    .filter(moddable)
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
