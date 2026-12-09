import { resolveUserMessagePresentation } from "@t3tools/client-runtime/user-message";
import { T, useGT, useMessages } from "gt-react";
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
  message: Parameters<typeof resolveUserMessagePresentation>[0] & {
    readonly id: string;
  };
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
  const [touched, setTouched] = useState<ReadonlyArray<string>>([]);
  const [saving, setSaving] = useState(false);
  const state: ModState = { enabledStarterMods, pausedStarterMods };
  // Keep controls for a mod changed from this prompt while its settings update.
  const matches = matchMods(
    prompt,
    (mod) => touched.includes(mod.id) || modStatus(state, mod.id) !== "installed",
  );
  if (environmentId === null || matches.length === 0) return null;

  const save = (mod: StarterModOption, status: ReturnType<typeof modStatus>) => {
    setSaving(true);
    updateSettings(changeModStatus(state, mod.id, status), {
      onFailed: () => setSaving(false),
      onSaved: () => {
        setSaving(false);
        setTouched((ids) => (ids.includes(mod.id) ? ids : [...ids, mod.id]));
      },
    });
  };

  return (
    <div className="mt-2 flex max-w-[80%] flex-col items-end gap-1.5" data-mod-match="">
      {matches.map(({ mod }) => (
        <ModMatchChip
          key={mod.id}
          mod={mod}
          status={modStatus(state, mod.id)}
          disabled={saving}
          apply={() => save(mod, "installed")}
          pause={() => save(mod, "paused")}
        />
      ))}
    </div>
  );
}

function ModMatchChip({
  mod,
  status,
  disabled,
  apply,
  pause,
}: {
  mod: StarterModOption;
  status: ReturnType<typeof modStatus>;
  disabled: boolean;
  apply: () => void;
  pause: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  if (status === "installed") {
    return (
      <div className="flex items-center gap-1 text-xs text-muted-foreground">
        <CheckIcon aria-hidden="true" className="size-3.5" />
        <span role="status">{gt("Applied {name}", { name: m(mod.title) })}</span>
        <Button variant="ghost" size="xs" disabled={disabled} onClick={pause}>
          <T>Pause</T>
        </Button>
      </div>
    );
  }
  return (
    <Button variant="outline" size="sm-multiline" disabled={disabled} onClick={apply}>
      <PuzzleIcon aria-hidden="true" />
      <span className="flex min-w-0 flex-col text-left wrap-break-word">
        <span>
          {status === "paused"
            ? gt("Resume {name}", { name: m(mod.title) })
            : gt("Apply existing plugin: {name}", { name: m(mod.title) })}
        </span>
        <span className="text-xs font-normal text-muted-foreground">{m(mod.tagline)}</span>
      </span>
    </Button>
  );
}
