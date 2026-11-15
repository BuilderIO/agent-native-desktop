import type { ReactNode } from "react";

import { companionKey, useCompanion } from "./companionStore";

/** The new-chat context controls (checkout, branch) step aside while an app fills the screen. */
export function HideWhenAppOpen(props: {
  readonly environmentId: string;
  readonly threadId: string;
  readonly children: ReactNode;
}) {
  const companion = useCompanion(companionKey(props.environmentId, props.threadId));
  return companion ? null : props.children;
}
