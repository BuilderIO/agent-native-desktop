let confirmation: (() => Promise<boolean> | null) | null = null;

/** One owner asks before quitting; today that is the meeting recorder. Null means nothing to ask. */
export function setQuitConfirmation(next: () => Promise<boolean> | null): () => void {
  confirmation = next;
  return () => {
    if (confirmation === next) confirmation = null;
  };
}

export function confirmQuit(): Promise<boolean> | null {
  return confirmation ? confirmation() : null;
}
