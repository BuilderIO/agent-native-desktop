import { isSourceEditableEditor } from "@agent-native/shell/editorSources";
import { useGT } from "gt-react";
import { ChevronDownIcon, PlusIcon } from "lucide-react";
import { Button } from "../ui/button";
import { Menu, MenuGroup, MenuGroupLabel, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { canLaunch, editors, openEditorMods, t3App, useLibrary } from "./library";
import { hasSource, hasT3 } from "./sourceClient";
import { AppTile } from "./StoreArt";

const moddable = (app: (typeof editors)[number]) =>
  canLaunch(app) && (app.id === t3App.id ? hasT3 : hasSource && isSourceEditableEditor(app.id));

/** Store > Mods starts a new mod in the app's own Mods panel, which holds Create a mod. */
export function MakeModButton({ active }: { active: string }) {
  const gt = useGT();
  const { busy, library } = useLibrary();
  const apps = editors
    .filter(moddable)
    .sort(
      (a, b) =>
        Number(!!library.installed[b.id]) - Number(!!library.installed[a.id]) ||
        a.name.localeCompare(b.name),
    );
  if (!apps.length) return null;
  const chosen = apps.find((app) => app.id === active);
  if (chosen)
    return (
      <Button
        variant="outline"
        size="sm"
        disabled={!!busy}
        aria-label={gt("Make a mod for {name}", { name: chosen.name })}
        onClick={() => void openEditorMods(chosen)}
      >
        <PlusIcon />
        {gt("Make a mod")}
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
          {apps.map((app) => (
            <MenuItem key={app.id} onClick={() => void openEditorMods(app)}>
              <AppTile app={app} small />
              {app.name}
            </MenuItem>
          ))}
        </MenuGroup>
      </MenuPopup>
    </Menu>
  );
}
