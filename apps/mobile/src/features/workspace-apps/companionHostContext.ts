import { createContext, use } from "react";

import type { CompanionPresentationMode, CompanionSplitLayout } from "./companionLayout";

export type CompanionSplit = CompanionSplitLayout & {
  /** The chat column's left edge in the window. */
  readonly originX: number;
  /** Total workspace width available to the split panes. */
  readonly totalWidth: number;
};

export interface CompanionHostState {
  readonly mode: CompanionPresentationMode | null;
  readonly portraitDrawerActive: boolean;
  readonly screenTopInset: number;
}

export const SplitContext = createContext<CompanionSplit | null>(null);
export const CompanionHostContext = createContext<CompanionHostState>({
  mode: null,
  portraitDrawerActive: false,
  screenTopInset: 0,
});

export const useCompanionSplit = () => use(SplitContext);
export const useCompanionHost = () => use(CompanionHostContext);
