export function appMemoryPressure(memory: {
  total: number;
  free: number;
  available?: number;
  purgeable?: number;
}): boolean {
  const available = memory.available ?? memory.free + (memory.purgeable ?? 0);
  return (
    Number.isFinite(available) &&
    memory.total > 0 &&
    available < Math.min(memory.total * 0.03, 512 * 1024)
  );
}
