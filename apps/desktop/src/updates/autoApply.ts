export function shouldAutoApplyUpdate(input: {
  readonly enabled: boolean;
  readonly busy: boolean;
  readonly idleSeconds: number;
}): boolean {
  return input.enabled && !input.busy && input.idleSeconds >= 600;
}
