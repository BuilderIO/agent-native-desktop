import { T3_APP_NAME } from "@agent-native/shell/appNames";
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
import { isModContext } from "~/lib/appViewContext";
import { removeInlineContextReference } from "@t3tools/client-runtime/composer-editor/inline-context-references";
import { Button } from "~/components/ui/button";
import type { ChatMessage } from "~/types";
import { isLocalApp, toggleDrawer, useLibrary } from "../library";

export function EditorSuggestions({
  workspaceRoot,
  target,
  last,
  buildIdeas,
  onPick,
}: {
  workspaceRoot: string | null;
  target: ComposerThreadTarget;
  buildIdeas?: boolean;
  last: ChatMessage | undefined;
  onPick: (text: string) => void;
}) {
  const gt = useGT();
  const { active, tabs, styleWorkspace, sourceChat } = useLibrary();
  const app = tabs.find((t) => t.app.id === active)?.app;
  const draft = useComposerDraftStore((store) => store.getComposerDraft(target));
  const context = draft?.appViewContexts[0];
  // A new mod chat carries the app's instructions before the user types anything.
  if (
    app &&
    sourceChat &&
    workspaceRoot &&
    workspaceRoot === styleWorkspace &&
    !last &&
    draft?.appViewContexts.length === 1 &&
    context &&
    isModContext(context) &&
    !composerDraftHasUserContent({
      ...draft,
      prompt: removeInlineContextReference(draft.prompt, context.contextId).prompt,
      appViewContexts: [],
    })
  ) {
    return (
      <p className="mb-3 text-sm font-medium">{gt`What would you change in ${{ name: app.name }}?`}</p>
    );
  }
  if (composerDraftHasUserContent(draft)) return null;
  const isT3 = app?.id === "t3";
  // Source checkouts also populate styleWorkspace. Only a canvas style chat owns these prompts.
  const styling =
    !!app &&
    !isT3 &&
    !sourceChat &&
    !isLocalApp(app) &&
    !!styleWorkspace &&
    styleWorkspace === workspaceRoot;
  const modding = !!app && sourceChat && !!workspaceRoot && workspaceRoot === styleWorkspace;
  if (app && !isT3 && !isLocalApp(app) && !styling && !modding) return null;
  if ((styling || isT3) && last?.role === "assistant" && !last.streaming) {
    return (
      <Button size="sm-pill" className="mb-3" variant="outline" onClick={toggleDrawer}>
        <PuzzleIcon />
        {gt`Review in Mods`}
      </Button>
    );
  }
  if (last) return null;
  const editing = app && !isT3 && (modding || (isLocalApp(app) && app.saved));
  const prompts = styling
    ? [
        {
          Icon: ContrastIcon,
          label:
            app.id === "filmcraft" ? gt`Boost contrast in FilmCraft` : gt`Increase canvas contrast`,
        },
        { Icon: PaletteIcon, label: gt`Show ${{ name: app.name }} in grayscale` },
        { Icon: SquareIcon, label: gt`Add a blue outline to the canvas` },
      ]
    : editing
      ? [
          { Icon: PaletteIcon, label: gt`Add a dark theme` },
          { Icon: Rows3Icon, label: gt`Make the layout more compact` },
          { Icon: LightbulbIcon, label: gt`Improve keyboard navigation` },
        ]
      : isT3
        ? [
            { Icon: Rows3Icon, label: gt`Make thread rows slimmer` },
            { Icon: PinIcon, label: gt`Pin favorite projects` },
            { Icon: MailOpenIcon, label: gt`Highlight unread chats` },
          ]
        : [
            { Icon: BookOpenIcon, label: gt`Build a reading list` },
            { Icon: CalendarDaysIcon, label: gt`Create a weekly planner` },
            { Icon: ListChecksIcon, label: gt`Make a habit tracker` },
          ];
  return (
    <div
      className={
        buildIdeas
          ? "mt-4 flex flex-wrap justify-center gap-2"
          : "mb-3 flex flex-col items-start gap-2"
      }
      data-editor-suggestions=""
      role="group"
      aria-label={gt`Suggested prompts`}
    >
      {!buildIdeas && (
        <p className="mb-1 text-sm font-medium">
          {styling
            ? gt`Make a mod for ${{ name: app.name }}`
            : editing
              ? gt`What would you change in ${{ name: app.name }}?`
              : isT3
                ? gt`What would you change in ${{ appName: T3_APP_NAME }}?`
                : gt`What would you like to build?`}
        </p>
      )}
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
