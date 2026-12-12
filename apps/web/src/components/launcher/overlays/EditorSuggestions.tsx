import { useGT } from "gt-react";
import { ArrowUpLeftIcon, Grid2X2Icon, LightbulbIcon, PaletteIcon } from "lucide-react";
import { useState } from "react";
import {
  composerDraftHasUserContent,
  useComposerDraftStore,
  type ComposerThreadTarget,
} from "~/composerDraftStore";
import { Button } from "~/components/ui/button";
import type { ChatMessage } from "~/types";
import { toggleMod, useLibrary } from "../library";
import { usePreferences } from "./DesignMods";
import { applyRecipe, recipeFromReply, type Recipe } from "./designRecipes";

function ProposedRecipe({ appId, recipe }: { appId: string; recipe: Recipe }) {
  const gt = useGT();
  const [, save] = usePreferences(appId);
  const [applied, setApplied] = useState(false);
  if (applied)
    return (
      <div role="status" className="mb-2 text-xs text-muted-foreground">
        {gt("Applied {name}.", { name: recipe.name })}
      </div>
    );
  const label =
    recipe.mod === "alignment-grid"
      ? gt("{value} px", { value: recipe.spacing })
      : recipe.mod === "device-frame"
        ? recipe.frame
        : gt("{count} guides", { count: recipe.guides.length });
  return (
    <div className="mb-2 flex items-center gap-2 rounded-xl border p-2 text-ui">
      <span className="flex-1 truncate">
        {recipe.name} · {label}
      </span>
      <Button
        size="sm"
        variant="outline"
        onClick={() => {
          save((current) => applyRecipe(current, recipe));
          toggleMod(appId, recipe.mod, true);
          setApplied(true);
        }}
      >
        {gt("Apply")}
      </Button>
    </div>
  );
}

export function EditorSuggestions({
  target,
  last,
  onPick,
}: {
  target: ComposerThreadTarget;
  last: ChatMessage | undefined;
  onPick: (text: string) => void;
}) {
  const gt = useGT();
  const { active, tabs } = useLibrary();
  const app = tabs.find((t) => t.app.id === active)?.app;
  const hasDraft = useComposerDraftStore((store) =>
    composerDraftHasUserContent(store.getComposerDraft(target)),
  );
  if (!app || hasDraft) return null;
  if (last) {
    const recipe = last.role === "assistant" && !last.streaming ? recipeFromReply(last.text) : null;
    return recipe ? <ProposedRecipe key={app.id + last.id} appId={app.id} recipe={recipe} /> : null;
  }
  const first =
    app.id === "figcraft"
      ? gt("Plan a mobile layout")
      : app.id === "photocraft"
        ? gt("Retouch a portrait")
        : app.id === "wordcraft"
          ? gt("Outline a document")
          : app.id === "deckcraft"
            ? gt("Outline a presentation")
            : app.id === "excalidraw"
              ? gt("Sketch a user flow")
              : gt("Start a project");
  const second =
    app.id === "figcraft"
      ? gt("Suggest a color palette")
      : app.id === "photocraft"
        ? gt("Choose export settings")
        : gt("Show useful shortcuts");
  const example = JSON.stringify({ version: 1, name: "Grid", mod: "alignment-grid", spacing: 8 });
  const ideas = [
    { Icon: LightbulbIcon, label: first, prompt: first + " · " + app.name },
    { Icon: PaletteIcon, label: second, prompt: second + " · " + app.name },
    {
      Icon: Grid2X2Icon,
      label: gt("Create a grid mod"),
      prompt: gt("Suggest a grid for {app}. Reply only with JSON like {example}.", {
        app: app.name,
        example,
      }),
    },
  ];
  return (
    <div className="mb-3 grid gap-0.5" role="group" aria-label={gt("Suggested prompts")}>
      {ideas.map(({ Icon, label, prompt }) => (
        <Button
          key={label}
          size="sm"
          variant="ghost-muted"
          className="min-w-0 justify-start"
          onClick={() => {
            if (
              !composerDraftHasUserContent(
                useComposerDraftStore.getState().getComposerDraft(target),
              )
            )
              onPick(prompt);
          }}
        >
          <Icon />
          <span className="flex-1 truncate text-left">{label}</span>
          <ArrowUpLeftIcon />
        </Button>
      ))}
    </div>
  );
}
