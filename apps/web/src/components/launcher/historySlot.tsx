import type { ReactNode } from "react";

/** What an app's `...` menu needs to offer History: its items, and the trigger the popover opens beside. */
export type HistorySlot = {
  readonly anchor: (trigger: HTMLButtonElement | null) => void;
  readonly item: ReactNode;
  /** Switches between the app's original build and the user's version. */
  readonly compare?: ReactNode;
  /** The app shows its original build, not the user's version. The trigger shows a dot. */
  readonly marked?: boolean;
  readonly onOpen?: () => void;
};

/** Marks the `...` trigger while the app shows its original build. */
export function OriginalMark({ slot }: { readonly slot: HistorySlot | null }) {
  return slot?.marked ? (
    <span
      data-original-mark=""
      className="pointer-events-none absolute top-1 right-1 size-1.5 rounded-full bg-primary"
    />
  ) : null;
}
