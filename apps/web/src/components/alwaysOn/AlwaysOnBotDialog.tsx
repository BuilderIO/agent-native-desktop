import {
  ALWAYS_ON_BOT_INSTRUCTIONS_MAX,
  ALWAYS_ON_BOT_NAME_MAX,
  AlwaysOnBotHandle,
  deriveAlwaysOnBotHandle,
  type AlwaysOnBot,
  type AlwaysOnBotColor,
  type AlwaysOnBotIcon,
  type AlwaysOnUpsertBotInput,
  type AlwaysOnWake,
} from "@t3tools/contracts";
import { IconPlus, IconTrash } from "@tabler/icons-react";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { useId, useState } from "react";

import { cn, randomUUID } from "../../lib/utils";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { BOT_COLORS } from "./botAppearance";
import { AlwaysOnBotGlyph, ALWAYS_ON_ICON_KEYS } from "./alwaysOnIcons";

const WEEKDAYS_ONLY: ReadonlyArray<number> = [1, 2, 3, 4, 5];
const MAX_WAKES = 8;
const isBotHandle = Schema.is(AlwaysOnBotHandle);

function isWeekdaysOnly(wake: AlwaysOnWake): boolean {
  return wake.weekdays !== undefined && wake.weekdays.length > 0;
}

function toInput(draft: BotDraft): AlwaysOnUpsertBotInput {
  return {
    ...(draft.id === undefined ? { allowTeammateMentions: false } : { id: draft.id }),
    name: draft.name.trim(),
    ...(draft.handle.trim() === "" ? {} : { handle: draft.handle.trim() }),
    icon: draft.icon,
    color: draft.color,
    instructions: draft.instructions.trim(),
    proactive: draft.proactive,
    wakes: draft.wakes,
  };
}

interface BotDraft {
  readonly id: AlwaysOnBot["id"] | undefined;
  readonly name: string;
  readonly handle: string;
  readonly icon: AlwaysOnBotIcon;
  readonly color: AlwaysOnBotColor;
  readonly instructions: string;
  readonly proactive: boolean;
  readonly wakes: ReadonlyArray<AlwaysOnWake>;
}

function draftFor(bot: AlwaysOnBot | null): BotDraft {
  return bot === null
    ? {
        id: undefined,
        name: "",
        handle: "",
        icon: "bot",
        color: "blue",
        instructions: "",
        proactive: true,
        wakes: [],
      }
    : {
        id: bot.id,
        name: bot.name,
        handle: bot.handle ?? "",
        icon: bot.icon,
        color: bot.color ?? "blue",
        instructions: bot.instructions,
        proactive: bot.proactive,
        wakes: bot.wakes,
      };
}

export function AlwaysOnBotDialog({
  open,
  bot,
  onOpenChange,
  onSave,
}: {
  readonly open: boolean;
  /** Null creates a bot. */
  readonly bot: AlwaysOnBot | null;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSave: (input: AlwaysOnUpsertBotInput) => Promise<boolean>;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup>
        {/* Remounts per bot so a closed dialog never carries the last draft. */}
        <AlwaysOnBotForm
          key={bot?.id ?? "new"}
          bot={bot}
          onCancel={() => onOpenChange(false)}
          onSave={async (input) => {
            if (await onSave(input)) onOpenChange(false);
          }}
        />
      </DialogPopup>
    </Dialog>
  );
}

function AlwaysOnBotForm({
  bot,
  onCancel,
  onSave,
}: {
  readonly bot: AlwaysOnBot | null;
  readonly onCancel: () => void;
  readonly onSave: (input: AlwaysOnUpsertBotInput) => Promise<void>;
}) {
  const gt = useGT();
  const nameId = useId();
  const instructionsId = useId();
  const [draft, setDraft] = useState(() => draftFor(bot));
  const [saving, setSaving] = useState(false);
  const patch = (next: Partial<BotDraft>) => setDraft((current) => ({ ...current, ...next }));
  const patchWake = (id: string, next: Partial<AlwaysOnWake>) =>
    patch({
      wakes: draft.wakes.map((wake) => (wake.id === id ? { ...wake, ...next } : wake)),
    });
  const handleValid = draft.handle.trim() === "" || isBotHandle(draft.handle.trim());
  const canSave =
    handleValid &&
    draft.wakes.every((wake) => wake.title.trim().length > 0 && wake.prompt.trim().length > 0);
  const addWake = () =>
    patch({
      wakes: [
        ...draft.wakes,
        {
          id: randomUUID(),
          kind: "check_in",
          title: gt("Check in"),
          timeOfDay: "09:00",
          prompt: gt("Check what needs my attention and share a card only if something matters."),
          enabled: true,
        },
      ],
    });
  const removeWeekdays = (wake: AlwaysOnWake): AlwaysOnWake => {
    const { weekdays: _weekdays, ...rest } = wake;
    return rest;
  };

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (!canSave || saving) return;
        setSaving(true);
        void onSave(toInput(draft)).finally(() => setSaving(false));
      }}
    >
      <DialogHeader>
        <DialogTitle>
          {bot === null ? gt("New assistant") : gt("Edit {name}", { name: bot.name })}
        </DialogTitle>
      </DialogHeader>
      <DialogPanel>
        <div className="space-y-4">
          <div className="grid grid-cols-2 items-center gap-2">
            <Input
              id={nameId}
              autoFocus={bot === null}
              maxLength={ALWAYS_ON_BOT_NAME_MAX}
              placeholder={gt("Name")}
              aria-label={gt("Assistant name")}
              value={draft.name}
              onChange={(event) => patch({ name: event.target.value })}
            />
            <InputGroup>
              <InputGroupAddon aria-hidden>@</InputGroupAddon>
              <InputGroupInput
                aria-label={gt("Assistant handle")}
                aria-invalid={!handleValid}
                autoCapitalize="none"
                autoComplete="off"
                spellCheck={false}
                maxLength={48}
                placeholder={bot?.handle ?? deriveAlwaysOnBotHandle(draft.name)}
                value={draft.handle}
                onChange={(event) => patch({ handle: event.target.value.replace(/^@/, "") })}
              />
            </InputGroup>
          </div>
          {handleValid ? null : (
            <p className="text-sm text-destructive-foreground">
              {gt("Start with a letter or number. Use lowercase letters, numbers, and hyphens.")}
            </p>
          )}
          <div role="group" aria-label={gt("Assistant color")} className="flex flex-wrap gap-1">
            {Object.entries(BOT_COLORS).map(([color, className]) => (
              <Button
                key={color}
                type="button"
                size="icon-sm"
                variant={draft.color === color ? "secondary" : "ghost"}
                aria-pressed={draft.color === color}
                aria-label={gt("{color} swatch", { color })}
                onClick={() => patch({ color: color as AlwaysOnBotColor })}
              >
                <span aria-hidden className={cn("size-3.5 rounded-full", className)} />
              </Button>
            ))}
          </div>
          <div role="radiogroup" aria-label={gt("Icon")} className="flex flex-wrap gap-1">
            {ALWAYS_ON_ICON_KEYS.map((icon) => (
              <Button
                key={icon}
                type="button"
                size="icon-sm"
                variant={draft.icon === icon ? "secondary" : "ghost"}
                role="radio"
                aria-checked={draft.icon === icon}
                aria-label={icon}
                onClick={() => patch({ icon })}
              >
                <AlwaysOnBotGlyph icon={icon} className="size-4" />
              </Button>
            ))}
          </div>
          <Textarea
            id={instructionsId}
            maxLength={ALWAYS_ON_BOT_INSTRUCTIONS_MAX}
            className="max-h-48 overflow-y-auto"
            placeholder={gt(
              "What should this assistant watch for, and how should it speak to you?",
            )}
            aria-label={gt("Instructions")}
            value={draft.instructions}
            onChange={(event) => patch({ instructions: event.target.value })}
          />
          <div className="flex items-center justify-between gap-3">
            <label htmlFor={`${nameId}-proactive`} className="text-sm">
              {gt("Share updates on its own")}
            </label>
            <Switch
              id={`${nameId}-proactive`}
              checked={draft.proactive}
              onCheckedChange={(checked) => patch({ proactive: Boolean(checked) })}
            />
          </div>
          {draft.proactive ? (
            <div className="space-y-2">
              {draft.wakes
                .filter((wake) => wake.manual !== true)
                .map((wake) => (
                  <div
                    key={wake.id}
                    className="flex flex-wrap items-center gap-2 rounded-lg border border-border/60 p-2"
                  >
                    <Input
                      type="time"
                      size="sm"
                      className="w-28"
                      aria-label={gt("Time")}
                      value={wake.timeOfDay}
                      onChange={(event) =>
                        event.target.value !== "" &&
                        patchWake(wake.id, { timeOfDay: event.target.value })
                      }
                    />
                    <Input
                      size="sm"
                      className="min-w-32 flex-1"
                      maxLength={ALWAYS_ON_BOT_NAME_MAX}
                      aria-label={gt("Title")}
                      value={wake.title}
                      onChange={(event) => patchWake(wake.id, { title: event.target.value })}
                    />
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      aria-pressed={isWeekdaysOnly(wake)}
                      onClick={() =>
                        setDraft((current) => ({
                          ...current,
                          wakes: current.wakes.map((entry) =>
                            entry.id !== wake.id
                              ? entry
                              : isWeekdaysOnly(entry)
                                ? removeWeekdays(entry)
                                : { ...entry, weekdays: WEEKDAYS_ONLY },
                          ),
                        }))
                      }
                    >
                      {isWeekdaysOnly(wake) ? gt("Weekdays") : gt("Every day")}
                    </Button>
                    <Switch
                      checked={wake.enabled}
                      aria-label={gt("Enabled")}
                      onCheckedChange={(checked) =>
                        patchWake(wake.id, { enabled: Boolean(checked) })
                      }
                    />
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      aria-label={gt("Remove wake")}
                      onClick={() =>
                        patch({ wakes: draft.wakes.filter((entry) => entry.id !== wake.id) })
                      }
                    >
                      <IconTrash aria-hidden="true" />
                    </Button>
                    <Textarea
                      className="w-full"
                      maxLength={ALWAYS_ON_BOT_INSTRUCTIONS_MAX}
                      aria-label={gt("What to do")}
                      value={wake.prompt}
                      onChange={(event) => patchWake(wake.id, { prompt: event.target.value })}
                    />
                  </div>
                ))}
              {draft.wakes.length < MAX_WAKES ? (
                <Button type="button" size="sm" variant="ghost" onClick={addWake}>
                  <IconPlus aria-hidden="true" />
                  {gt("Add a wake time")}
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      </DialogPanel>
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onCancel}>
          {gt("Cancel")}
        </Button>
        <Button type="submit" disabled={!canSave || saving}>
          {bot === null ? gt("Create") : gt("Save")}
        </Button>
      </DialogFooter>
    </form>
  );
}
