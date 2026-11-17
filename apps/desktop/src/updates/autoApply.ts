export function shouldAutoApplyUpdate(input: {
  readonly enabled: boolean;
  readonly busy: boolean;
  readonly idleSeconds: number;
  readonly allWindowsHidden: boolean;
}): boolean {
  return input.enabled && !input.busy && (input.idleSeconds >= 600 || input.allWindowsHidden);
}
