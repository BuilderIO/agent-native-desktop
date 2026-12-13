import { FigcraftReview } from "./FigcraftReview";
import { useGT } from "gt-react";
import {
  ContrastIcon,
  SquareIcon,
  PuzzleIcon,
  LightbulbIcon,
  PaletteIcon,
  BookOpenIcon,
  CalendarDaysIcon,
  ListChecksIcon,
  Rows3Icon,
  PinIcon,
  MailOpenIcon,
} from "lucide-react";
import {
  composerDraftHasUserContent,
  useComposerDraftStore,
  type ComposerThreadTarget,
} from "~/composerDraftStore";
import { Button } from "~/components/ui/button";
import type { ChatMessage } from "~/types";
import { setEditor, isLocalApp, toggleDrawer, useLibrary } from "../library";

export function EditorSuggestions({
  workspaceRoot,
  target,
  last,
  onPick,
}: {
  workspaceRoot: string | null;
  target: ComposerThreadTarget;
  last: ChatMessage | undefined;
  onPick: (text: string) => void;
}) {
  const gt = useGT();
  const { active, tabs, styleWorkspace } = useLibrary();
  const app = tabs.find((t) => t.app.id === active)?.app;
  const hasDraft = useComposerDraftStore((store) =>
    composerDraftHasUserContent(store.getComposerDraft(target)),
  );
  if (hasDraft) return null;
  if (
    tabs.some((tab) => tab.app.id === active && tab.photo) &&
    tabs.some((tab) => tab.app.id === "figcraft")
  ) {
    return (
      <Button
        size="sm-pill"
        variant="outline"
        className="mb-2"
        onClick={() => setEditor("figcraft", true)}
      >
        {gt("Back to FigCraft")}
      </Button>
    );
  }
  const styling = !!app && !!styleWorkspace && styleWorkspace === workspaceRoot;
  if ((styling || app?.id === "t3") && last?.role === "assistant" && !last.streaming) {
    return (
      <Button size="sm-pill" className="mb-3" variant="outline" onClick={toggleDrawer}>
        <PuzzleIcon />
        {gt("Review in Mods")}
      </Button>
    );
  }
  if (styling || !app || app.id === "t3" || isLocalApp(app)) {
    if (last) return null;
    const editing = app && isLocalApp(app) && app.saved;
    const prompts = styling
      ? [
          { Icon: ContrastIcon, label: gt("Increase canvas contrast") },
          { Icon: PaletteIcon, label: gt("Show the canvas in grayscale") },
          { Icon: SquareIcon, label: gt("Add a blue outline to the canvas") },
        ]
      : editing
        ? [
            { Icon: PaletteIcon, label: gt("Add a dark theme") },
            { Icon: Rows3Icon, label: gt("Make the layout more compact") },
            { Icon: LightbulbIcon, label: gt("Improve keyboard navigation") },
          ]
        : app?.id === "t3"
          ? [
              { Icon: Rows3Icon, label: gt("Make thread rows slimmer") },
              { Icon: PinIcon, label: gt("Pin favorite projects") },
              { Icon: MailOpenIcon, label: gt("Highlight unread chats") },
            ]
          : [
              { Icon: BookOpenIcon, label: gt("Build a reading list") },
              { Icon: CalendarDaysIcon, label: gt("Create a weekly planner") },
              { Icon: ListChecksIcon, label: gt("Make a habit tracker") },
            ];
    return (
      <div
        className="mb-3 flex flex-col items-start gap-2"
        data-editor-suggestions=""
        role="group"
        aria-label={gt("Suggested prompts")}
      >
        <p className="mb-1 text-sm font-medium">
          {styling
            ? gt("How should the canvas look?")
            : editing
              ? gt("What would you change in {name}?", { name: app.name })
              : app?.id === "t3"
                ? gt("What would you change in T3?")
                : gt("What would you like to build?")}
        </p>
        {prompts.map(({ Icon, label }) => (
          <Button
            key={label}
            size="sm-pill"
            variant="outline"
            className="max-w-full min-w-0"
            onClick={() => {
              if (
                !composerDraftHasUserContent(
                  useComposerDraftStore.getState().getComposerDraft(target),
                )
              )
                onPick(label);
            }}
          >
            <Icon />
            <span className="truncate">{label}</span>
          </Button>
        ))}
      </div>
    );
  }
  const review =
    app.id === "figcraft" &&
    tabs.some(
      (t) =>
        t.app.id === app.id &&
        t.version === "0.20.0" &&
        t.url === window.location.protocol + "//figcraft.artcraft.invalid/",
    ) ? (
      <FigcraftReview
        key={JSON.stringify(target)}
        scope={JSON.stringify(target)}
        last={last}
        onPick={onPick}
      />
    ) : null;
  return review;
}
