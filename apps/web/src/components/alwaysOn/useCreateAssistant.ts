import { useAtomSet, useAtomValue } from "@effect/atom-react";
import type { AlwaysOnBot } from "@t3tools/contracts/alwaysOn";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";

import { useAlwaysOn } from "../../state/alwaysOn";
import { serverEnvironment } from "../../state/server";

// The empty sidebar's Create menu and the Assistants header share one editor.
export const assistantEditorAtom = Atom.make<{
  environmentId: EnvironmentId;
  bot: AlwaysOnBot | null;
} | null>(null);

export function useCreateAssistant() {
  const { environmentId, state } = useAlwaysOn();
  const canSave = useAtomValue(serverEnvironment.upsertAlwaysOnBot.permissionAtom(environmentId));
  const setEditor = useAtomSet(assistantEditorAtom);
  if (!canSave || environmentId === null || state === null) return null;
  return () => setEditor({ environmentId, bot: null });
}
