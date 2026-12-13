import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import {
  DownloadIcon,
  Grid2X2Icon,
  MonitorIcon,
  PlusIcon,
  RulerIcon,
  SmartphoneIcon,
  TabletIcon,
  Trash2Icon,
  UploadIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState, type ReactElement } from "react";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import {
  NumberField,
  NumberFieldDecrement,
  NumberFieldGroup,
  NumberFieldIncrement,
  NumberFieldInput,
} from "~/components/ui/number-field";
import { Toggle } from "~/components/ui/toggle";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import {
  applyRecipe,
  defaults,
  frames,
  Guides,
  makeRecipe,
  Preferences,
  readRecipe,
  Recipe,
  Recipes,
  toolIds,
  type Tool,
} from "./designRecipes";

export function usePreferences(appId: string) {
  return useLocalStorage<Preferences, Preferences>(
    `launcher:design:v1:${appId}`,
    defaults,
    Preferences,
  );
}

function useTools() {
  const gt = useGT();
  return {
    "alignment-grid": { label: gt("Alignment grid"), Icon: Grid2X2Icon },
    "layout-guides": { label: gt("Layout guides"), Icon: RulerIcon },
    "device-frame": { label: gt("Device frame"), Icon: SmartphoneIcon },
  };
}

function Hint({ label, children }: { label: string; children: ReactElement }) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipPopup>{label}</TooltipPopup>
    </Tooltip>
  );
}

function ToolValues({
  tool,
  values,
  onChange,
  creating = false,
}: {
  tool: Tool;
  values: Preferences;
  onChange: (value: Preferences) => void;
  creating?: boolean;
}) {
  const gt = useGT();
  if (tool === "alignment-grid") {
    const label = gt("Spacing (px)");
    return (
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span>{label}</span>
        <div className="w-32">
          <NumberField
            size="sm"
            value={values.spacing}
            min={2}
            max={128}
            onValueChange={(value) => {
              if (value !== null && Number.isInteger(value) && value >= 2 && value <= 128)
                onChange({ ...values, spacing: value });
            }}
          >
            <NumberFieldGroup>
              <NumberFieldDecrement aria-label={gt("Decrease spacing")} />
              <NumberFieldInput aria-label={label} />
              <NumberFieldIncrement aria-label={gt("Increase spacing")} />
            </NumberFieldGroup>
          </NumberField>
        </div>
      </div>
    );
  }
  if (tool === "layout-guides") {
    return (
      <div className="flex items-center justify-between gap-2">
        <span className="text-muted-foreground">
          {creating
            ? gt("Save the current rulers and guides ({count}).", { count: values.guides.length })
            : gt("Drag from a ruler to add a guide. Double-click its handle to remove it.")}
        </span>
        {!creating && values.guides.length > 0 && (
          <Button size="xs" variant="outline" onClick={() => onChange({ ...values, guides: [] })}>
            {gt("Clear guides")}
          </Button>
        )}
      </div>
    );
  }
  const [width, height] = frames[values.frame];
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="tabular-nums">{gt("{width} × {height} · Fit", { width, height })}</span>
      <div className="flex gap-1">
        {(
          [
            ["phone", gt("Phone"), SmartphoneIcon],
            ["tablet", gt("Tablet"), TabletIcon],
            ["desktop", gt("Desktop"), MonitorIcon],
          ] as const
        ).map(([frame, label, Icon]) => (
          <Hint label={label} key={frame}>
            <Toggle
              size="sm"
              aria-label={label}
              pressed={values.frame === frame}
              onPressedChange={() => onChange({ ...values, frame })}
            >
              <Icon />
            </Toggle>
          </Hint>
        ))}
      </div>
    </div>
  );
}

// The editor owns the canvas. The launcher only persists its per-app preferences.
export function DesignMods({ appId, enabled }: { appId: string; enabled: readonly string[] }) {
  const gt = useGT();
  const [prefs, save] = usePreferences(appId);
  const visible = (tool: Tool) => enabled.includes(tool) && !prefs.hidden.includes(tool);
  const spacing = visible("alignment-grid") ? prefs.spacing : null;
  const size = visible("device-frame") ? frames[prefs.frame] : null;
  const lines = visible("layout-guides") ? prefs.guides : null;
  const labels = {
    vertical: gt("Vertical guide"),
    horizontal: gt("Horizontal guide"),
    addVertical: gt("Add vertical guide"),
    addHorizontal: gt("Add horizontal guide"),
  };
  const commit = useEffectEvent((data: unknown) => {
    if (!lines || !validGuides(data)) return;
    save((current) => ({ ...current, guides: data }));
  });
  const settings = JSON.stringify({ spacing, size, lines, labels });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Reconnect only this editor when the document loads or its settings change.
  useEffect(() => {
    const frame = document.querySelector<HTMLIFrameElement>(
      `[data-style-tab="${CSS.escape(appId)}"] iframe`,
    );
    if (!frame) return;
    const origin = window.location.protocol + "//" + appId + ".artcraft.invalid";
    let port: MessagePort | undefined;
    function connect() {
      port?.close();
      if (!frame?.contentWindow) return;
      const { port1, port2 } = new MessageChannel();
      port = port1;
      port1.onmessage = ({ data }) => commit(data);
      frame.contentWindow.postMessage(
        { channel: "artcraft:canvas", ...JSON.parse(settings) },
        origin,
        [port2],
      );
    }
    frame.addEventListener("load", connect);
    connect();
    return () => {
      frame.removeEventListener("load", connect);
      port?.close();
    };
  }, [appId, settings]);
  return null;
}

const validGuides = Schema.is(Guides);

export function CanvasSettings({ appId, id }: { appId: string; id: string }) {
  const gt = useGT();
  const [prefs, save] = usePreferences(appId);
  const tool = toolIds.find((tool) => tool === id);
  if (!tool) return null;
  const hidden = prefs.hidden.includes(tool);
  return (
    <div className="space-y-3 text-xs">
      <Button
        size="xs"
        variant="outline"
        aria-pressed={!hidden}
        onClick={() =>
          save({
            ...prefs,
            hidden: hidden ? prefs.hidden.filter((item) => item !== tool) : [...prefs.hidden, tool],
          })
        }
      >
        {hidden ? gt("Show on canvas") : gt("Hide on canvas")}
      </Button>
      <ToolValues
        tool={tool}
        values={prefs}
        onChange={(values) =>
          save({ ...values, hidden: values.hidden.filter((item) => item !== tool) })
        }
      />
    </div>
  );
}
function download(recipe: Recipe) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(recipe, null, 2)], { type: "application/json" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = `${recipe.mod}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

const validRecipe = Schema.is(Recipe);

type RecipeToolsProps = { appId: string; onEnable: (modId: string) => void };

export function RecipeTools(props: RecipeToolsProps) {
  return <RecipeLibrary key={props.appId} {...props} />;
}

function RecipeLibrary({ appId, onEnable }: RecipeToolsProps) {
  const gt = useGT();
  const tools = useTools();
  const [prefs, save] = usePreferences(appId);
  const [recipes, setRecipes] = useLocalStorage(`launcher:recipes:v1:${appId}`, [], Recipes);
  const input = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<Preferences | null>(null);
  const [name, setName] = useState("");
  const [tool, setTool] = useState<Tool>("alignment-grid");
  const [status, setStatus] = useState("");
  const candidate = makeRecipe(name, tool, tool === "layout-guides" ? prefs : (draft ?? prefs));

  function add(recipe: Recipe) {
    if (recipes.some((item) => item.name === recipe.name)) {
      setStatus(gt("A recipe with this name already exists."));
      return;
    }
    setRecipes([recipe, ...recipes]);
    setDraft(null);
    setStatus(gt("Saved {name} on this device.", { name: recipe.name }));
  }

  return (
    <section aria-label={gt("Mod recipes")} className="grid min-w-0 grid-cols-1 gap-3 text-xs">
      <div className="flex flex-wrap items-center gap-1.5">
        <h3 className="mr-auto text-sm font-medium">{gt("Mod recipes")}</h3>
        <Button
          size="compact"
          variant="ghost"
          disabled={!!draft}
          onClick={() => input.current?.click()}
        >
          <UploadIcon />
          {gt("Import")}
        </Button>
        <input
          ref={input}
          hidden
          type="file"
          accept=".json,application/json"
          onChange={async (event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (!file) return;
            const recipe = await readRecipe(file).catch(() => null);
            if (recipe) add(recipe);
            else setStatus(gt("Choose a valid recipe JSON file up to 8 KB."));
          }}
        />
        {!draft && (
          <Button
            size="compact"
            variant="outline"
            onClick={() => {
              setName("");
              setDraft(prefs);
              setStatus("");
            }}
          >
            <PlusIcon />
            {gt("Create")}
          </Button>
        )}
      </div>
      {draft && (
        <div className="grid gap-3 rounded-lg border p-3">
          <Input
            size="compact"
            value={name}
            maxLength={64}
            aria-label={gt("Recipe name")}
            placeholder={gt("Recipe name")}
            onChange={(event) => setName(event.target.value)}
          />
          <div className="flex flex-wrap items-center justify-between gap-1">
            <span>{tools[tool].label}</span>
            <div className="flex gap-1">
              {toolIds.map((id) => {
                const { Icon, label } = tools[id];
                return (
                  <Hint key={id} label={label}>
                    <Toggle
                      size="sm"
                      aria-label={label}
                      pressed={tool === id}
                      onPressedChange={() => setTool(id)}
                    >
                      <Icon />
                    </Toggle>
                  </Hint>
                );
              })}
            </div>
          </div>
          <ToolValues
            tool={tool}
            values={tool === "layout-guides" ? prefs : draft}
            onChange={setDraft}
            creating
          />
          <div className="flex justify-end gap-2">
            <Button
              size="compact"
              variant="ghost"
              onClick={() => {
                setDraft(null);
                setStatus("");
              }}
            >
              {gt("Cancel")}
            </Button>
            <Button
              size="compact"
              disabled={!validRecipe(candidate)}
              onClick={() => add(candidate)}
            >
              {gt("Save recipe")}
            </Button>
          </div>
        </div>
      )}
      {recipes.map((recipe) => {
        const detail =
          recipe.mod === "alignment-grid"
            ? gt("{value} px", { value: recipe.spacing })
            : recipe.mod === "device-frame"
              ? frames[recipe.frame].join(" × ")
              : gt("{count, plural, one {{count} guide} other {{count} guides}}", {
                  count: recipe.guides.length,
                });
        const share = gt("Export {name} as JSON", { name: recipe.name });
        const remove = gt("Delete {name}", { name: recipe.name });
        return (
          <div key={recipe.name} className="flex items-center gap-1">
            <div className="mr-auto min-w-0">
              <div className="truncate font-medium">{recipe.name}</div>
              <div className="text-muted-foreground">
                {gt("{tool} · {detail}", { tool: tools[recipe.mod].label, detail })}
              </div>
            </div>
            <Button
              size="compact"
              variant="outline"
              onClick={() => {
                save((current) => applyRecipe(current, recipe));
                onEnable(recipe.mod);
                setStatus(gt("Applied {name}.", { name: recipe.name }));
              }}
            >
              {gt("Use")}
            </Button>
            <Hint label={share}>
              <Button
                variant="ghost-muted"
                size="icon-sm"
                aria-label={share}
                onClick={() => download(recipe)}
              >
                <DownloadIcon />
              </Button>
            </Hint>
            <Hint label={remove}>
              <Button
                variant="ghost-destructive"
                size="icon-sm"
                aria-label={remove}
                onClick={() => {
                  setRecipes(recipes.filter((item) => item.name !== recipe.name));
                  setStatus("");
                }}
              >
                <Trash2Icon />
              </Button>
            </Hint>
          </div>
        );
      })}
      {status && (
        <p role="status" className="wrap-anywhere text-muted-foreground">
          {status}
        </p>
      )}
    </section>
  );
}
