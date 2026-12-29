import { useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";

import { appAtomRegistry } from "../../rpc/atomRegistry";

/** Threads whose computer-use suggestion was dismissed, keyed by scoped thread key. */
const dismissedAtom = Atom.make<Readonly<Record<string, true>>>({}).pipe(Atom.keepAlive);

export function dismissComputerUseCard(threadKey: string): void {
  const current = appAtomRegistry.get(dismissedAtom);
  if (current[threadKey] === true) return;
  appAtomRegistry.set(dismissedAtom, { ...current, [threadKey]: true });
}

export function useComputerUseCardDismissed(threadKey: string): boolean {
  return useAtomValue(dismissedAtom)[threadKey] === true;
}
