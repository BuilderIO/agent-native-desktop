type QuitOwner = {
  /** Null means nothing to ask; false means the person cancelled the quit. */
  confirm(): Promise<boolean> | null;
  /** Work a confirmed quit waits for with its windows hidden, handed out once; null means none. */
  hold(): Promise<void> | null;
};

let owner: QuitOwner | null = null;

/** One owner asks before quitting; today that is the meeting recorder. */
export function setQuitConfirmation(next: QuitOwner): () => void {
  owner = next;
  return () => {
    if (owner === next) owner = null;
  };
}

export function confirmQuit(): Promise<boolean> | null {
  return owner ? owner.confirm() : null;
}

export function holdQuit(): Promise<void> | null {
  return owner ? owner.hold() : null;
}
