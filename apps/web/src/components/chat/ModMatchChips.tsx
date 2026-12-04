import { resolveUserMessagePresentation } from "@t3tools/client-runtime/user-message";
import { useGT, useMessages } from "gt-react";
import { CheckIcon, PuzzleIcon } from "lucide-react";
import { createContext, use, useState, type ReactNode } from "react";

import { usePrimarySettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { matchMods } from "../mods/modMatch";
import { changeModStatus, modStatus, type ModState } from "../mods/modState";
import type { StarterModOption } from "../onboarding/starterCatalog";
import { Button } from "../ui/button";

const LatestUserMessageContext = createContext<string | null>(null);

export function ModMatchProvider({
  latestUserMessageId,
  children,
}: {
  latestUserMessageId: string | null;
  children: ReactNode;
}) {
  return (
    <LatestUserMessageContext value={latestUserMessageId}>{children}</LatestUserMessageContext>
  );
}

/** Offers a catalog mod that already does what the latest prompt asks. Never applies on its own. */
export function ModMatchChips({
  message,
}: {
  message: Parameters<typeof resolveUserMessagePresentation>[0] & { readonly id: string };
}) {
  const latestUserMessageId = use(LatestUserMessageContext);
  if (message.id !== latestUserMessageId) return null;
  const { text, attribution } = resolveUserMessagePresentation(message);
  if (attribution !== null) return null;
  return <MatchedMods key={message.id} prompt={text} />;
}

function MatchedMods({ prompt }: { prompt: string }) {
  const environmentId = usePrimaryEnvironmentId();
  const enabledStarterMods = usePrimarySettings((s) => s.enabledStarterMods);
  const pausedStarterMods = usePrimarySettings((s) => s.pausedStarterMods);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const [applied, setApplied] = useState<ReadonlyArray<string>>([]);
  const [saving, setSaving] = useState(false);
  const state: ModState = { enabledStarterMods, pausedStarterMods };
  // A mod applied from here keeps its chip so its undo stays in reach.
  const matches = matchMods(
    prompt,
    (mod) => applied.includes(mod.id) || modStatus(state, mod.id) === "available",
  );
  if (environmentId === null || matches.length === 0) return null;

  const save = (mod: StarterModOption, install: boolean) => {
    setSaving(true);
    updateSettings(changeModStatus(state, mod.id, install ? "installed" : "available"), {
      onFailed: () => setSaving(false),
      onSaved: () => {
        setSaving(false);
        setApplied((ids) => (install ? [...ids, mod.id] : ids.filter((id) => id !== mod.id)));
      },
    });
  };

  return (
    <div className="mt-2 flex max-w-[80%] flex-col items-end gap-1.5" data-mod-match="">
      {matches.map(({ mod }) => (
        <ModMatchChip
          key={mod.id}
          mod={mod}
          applied={applied.includes(mod.id)}
          disabled={saving}
          apply={() => save(mod, true)}
          undo={() => save(mod, false)}
        />
      ))}
    </div>
  );
}

function ModMatchChip({
  mod,
  applied,
  disabled,
  apply,
  undo,
}: {
  mod: StarterModOption;
  applied: boolean;
  disabled: boolean;
  apply: () => void;
  undo: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  if (applied) {
    return (
      <div className="flex items-center gap-1 text-xs text-muted-foreground">
        <CheckIcon aria-hidden="true" className="size-3.5" />
        <span role="status">{gt("Applied {name}", { name: m(mod.title) })}</span>
        <Button variant="ghost" size="xs" disabled={disabled} onClick={undo}>
          {gt("Undo")}
        </Button>
      </div>
    );
  }
  return (
    <Button variant="outline" size="sm-multiline" disabled={disabled} onClick={apply}>
      <PuzzleIcon aria-hidden="true" />
      <span className="flex min-w-0 flex-col text-left wrap-break-word">
        <span>{gt("Apply existing mod: {name}", { name: m(mod.title) })}</span>
        <span className="text-xs font-normal text-muted-foreground">{m(mod.tagline)}</span>
      </span>
    </Button>
  );
}
