export function appMemoryPressure(memory: {
  total: number;
  free: number;
  available?: number;
  purgeable?: number;
  fileBacked?: number;
}): boolean {
  const available = memory.available ?? memory.free + (memory.fileBacked ?? memory.purgeable ?? 0);
  return (
    Number.isFinite(available) &&
    memory.total > 0 &&
    available < Math.min(memory.total * 0.03, 512 * 1024)
  );
}
