import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import {
  DownloadIcon,
  Grid2X2Icon,
  MonitorIcon,
  PlusIcon,
  RulerIcon,
  SlidersHorizontalIcon,
  SmartphoneIcon,
  TabletIcon,
  Trash2Icon,
  UploadIcon,
} from "lucide-react";
import { useRef, useState, type ReactElement } from "react";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import {
  NumberField,
  NumberFieldDecrement,
  NumberFieldGroup,
  NumberFieldIncrement,
  NumberFieldInput,
} from "~/components/ui/number-field";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { Toggle } from "~/components/ui/toggle";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { Guides } from "./Guides";
import {
  applyRecipe,
  defaults,
  frames,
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

function Overlay({ appId, tools }: { appId: string; tools: Tool[] }) {
  const gt = useGT();
  const labels = useTools();
  const [prefs, save] = usePreferences(appId);
  const [width, height] = frames[prefs.frame];
  const visible = (tool: Tool) => tools.includes(tool) && !prefs.hidden.includes(tool);
  const gridLine = "currentColor 1px, transparent 1px";
  return (
    <div className="pointer-events-none absolute inset-0 z-10 @container">
      {/* FigCraft draws both panels into its WASM canvas. Below 760px they collapse. */}
      <div
        className={
          appId === "figcraft"
            ? "absolute inset-x-11 top-[var(--figcraft-top,40px)] bottom-[68px] overflow-hidden @min-[760px]:right-[240px] @min-[760px]:left-[296px]"
            : "absolute inset-0 overflow-hidden"
        }
      >
        {visible("device-frame") && (
          <div
            aria-hidden="true"
            className="absolute inset-x-7 top-20 bottom-3 grid place-items-center [container-type:size]"
          >
            <div
              // oxlint-disable-next-line shadcn/no-arbitrary-values -- mask the canvas outside the device up to its clipped edges at any viewport size.
              className={`border-2 border-black/70 outline-black/15 outline-[100vmax] ring-1 ring-inset ring-white/70 ${prefs.frame === "phone" ? "rounded-3xl" : "rounded-lg"}`}
              style={{
                aspectRatio: `${width}/${height}`,
                width: `min(100cqw, ${(width / height) * 100}cqh, ${width}px)`,
              }}
            />
          </div>
        )}
        {visible("alignment-grid") && (
          <div
            aria-hidden="true"
            className="absolute inset-0 text-info opacity-20"
            style={{
              backgroundImage: `linear-gradient(to right, ${gridLine}), linear-gradient(to bottom, ${gridLine})`,
              backgroundSize: `${prefs.spacing}px ${prefs.spacing}px`,
            }}
          />
        )}
        {visible("layout-guides") && (
          <Guides guides={prefs.guides} onChange={(guides) => save({ ...prefs, guides })} />
        )}
        <div
          role="group"
          aria-label={gt("Design tools")}
          className="pointer-events-auto absolute top-7 left-1/2 flex -translate-x-1/2 items-center gap-1 rounded-xl border bg-popover p-1 text-popover-foreground shadow-md"
        >
          {tools.map((tool) => {
            const { Icon, label } = labels[tool];
            return (
              <Hint key={tool} label={label}>
                <Toggle
                  size="sm"
                  aria-label={label}
                  pressed={visible(tool)}
                  onPressedChange={(show) =>
                    save({
                      ...prefs,
                      hidden: show
                        ? prefs.hidden.filter((id) => id !== tool)
                        : [...prefs.hidden, tool],
                    })
                  }
                >
                  <Icon />
                  {tool === "alignment-grid" && (
                    <span className="text-xs tabular-nums">
                      {gt("{value} px", { value: prefs.spacing })}
                    </span>
                  )}
                </Toggle>
              </Hint>
            );
          })}
          <span className="h-4 w-px bg-border" />
          <Popover>
            <PopoverTrigger
              render={
                <Button
                  size="icon-sm"
                  variant="ghost-muted"
                  aria-label={gt("Design tool settings")}
                />
              }
            >
              <SlidersHorizontalIcon />
            </PopoverTrigger>
            <PopoverPopup width="sm" padding="compact" aria-label={gt("Design tool settings")}>
              <div className="grid divide-y text-xs">
                {tools.map((tool) => (
                  <div key={tool} className="py-2">
                    <ToolValues
                      tool={tool}
                      values={prefs}
                      onChange={(value) =>
                        save({ ...value, hidden: prefs.hidden.filter((id) => id !== tool) })
                      }
                    />
                  </div>
                ))}
              </div>
            </PopoverPopup>
          </Popover>
        </div>
      </div>
    </div>
  );
}

export function DesignMods({ appId, enabled }: { appId: string; enabled: readonly string[] }) {
  const tools = toolIds.filter((id) => enabled.includes(id));
  return tools.length ? <Overlay key={appId} appId={appId} tools={tools} /> : null;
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
