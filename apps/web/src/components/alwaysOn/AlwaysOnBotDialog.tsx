import {
  ALWAYS_ON_BOT_INSTRUCTIONS_MAX,
  ALWAYS_ON_BOT_NAME_MAX,
  AlwaysOnBotHandle,
  deriveAlwaysOnBotHandle,
  isConsumerExternalProvider,
  type AlwaysOnBot,
  type AlwaysOnBotColor,
  type AlwaysOnExternalProvider,
  type AlwaysOnUpsertBotInput,
  type AlwaysOnWake,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { RefreshCwIcon } from "lucide-react";
import { useId, useState } from "react";

import { cn } from "../../lib/utils";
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
import { Textarea } from "../ui/textarea";
import { BOT_COLORS, BotAvatar, randomAvatarSeed } from "./botAppearance";

const isBotHandle = Schema.is(AlwaysOnBotHandle);

function toInput(draft: BotDraft): AlwaysOnUpsertBotInput {
  return {
    ...(draft.id === undefined ? { allowTeammateMentions: false } : { id: draft.id }),
    name: draft.name.trim(),
    ...(draft.handle.trim() === "" ? {} : { handle: draft.handle.trim() }),
    icon: draft.icon,
    color: draft.color,
    avatarSeed: draft.avatarSeed,
    ...(draft.externalProvider === undefined ? {} : { externalProvider: draft.externalProvider }),
    instructions: draft.instructions.trim(),
    proactive: draft.proactive,
    wakes: draft.wakes,
  };
}

interface BotDraft {
  readonly id: AlwaysOnBot["id"] | undefined;
  readonly name: string;
  readonly handle: string;
  readonly icon: AlwaysOnBot["icon"];
  readonly color: AlwaysOnBotColor;
  readonly avatarSeed: string;
  readonly externalProvider: AlwaysOnExternalProvider | undefined;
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
        avatarSeed: randomAvatarSeed(),
        externalProvider: undefined,
        instructions: "",
        proactive: false,
        wakes: [],
      }
    : {
        id: bot.id,
        name: bot.name,
        handle: bot.handle ?? "",
        icon: bot.icon,
        color: bot.color ?? "blue",
        avatarSeed: bot.avatarSeed ?? bot.id,
        externalProvider: bot.externalProvider,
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
  const handleValid = draft.handle.trim() === "" || isBotHandle(draft.handle.trim());

  return (
    <form
      className="flex min-h-0 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        if (!handleValid || saving) return;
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
                aria-invalid={handleValid ? undefined : true}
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
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <BotAvatar
                bot={{
                  icon: draft.icon,
                  color: draft.color,
                  avatarSeed: draft.avatarSeed,
                  ...(draft.externalProvider === undefined
                    ? {}
                    : { externalProvider: draft.externalProvider }),
                }}
              />
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => patch({ avatarSeed: randomAvatarSeed() })}
              >
                <RefreshCwIcon aria-hidden className="size-3.5" />
                {gt("Shuffle")}
              </Button>
            </div>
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
          </div>
          {isConsumerExternalProvider(draft.externalProvider) ? null : (
            <Textarea
              id={instructionsId}
              maxLength={ALWAYS_ON_BOT_INSTRUCTIONS_MAX}
              className="max-h-48 overflow-y-auto"
              placeholder={gt("Instructions (optional)")}
              aria-label={gt("Instructions")}
              value={draft.instructions}
              onChange={(event) => patch({ instructions: event.target.value })}
            />
          )}
        </div>
      </DialogPanel>
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onCancel}>
          {gt("Cancel")}
        </Button>
        <Button type="submit" disabled={!handleValid || saving}>
          {bot === null ? gt("Create") : gt("Save")}
        </Button>
      </DialogFooter>
    </form>
  );
}
