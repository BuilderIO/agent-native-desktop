import type { AlwaysOnBot } from "@t3tools/contracts/alwaysOn";

export const ASSISTANT_NAME_POOL = [
  "Nova",
  "Atlas",
  "Sage",
  "Milo",
  "Cleo",
  "Juno",
  "Wren",
  "Sora",
  "River",
  "Lumi",
  "Koda",
  "Theo",
  "Iris",
  "Quinn",
  "Aria",
  "Felix",
] as const;

export function nextAssistantName(bots: ReadonlyArray<Pick<AlwaysOnBot, "name">>): string {
  const used = new Set(bots.map((bot) => bot.name.trim().toLocaleLowerCase()));
  const available = ASSISTANT_NAME_POOL.filter((name) => !used.has(name.toLocaleLowerCase()));
  if (available.length > 0) return available[randomIndex(available.length)]!;
  const base = ASSISTANT_NAME_POOL[randomIndex(ASSISTANT_NAME_POOL.length)]!;
  let suffix = 2;
  while (used.has(`${base} ${suffix}`.toLocaleLowerCase())) suffix += 1;
  return `${base} ${suffix}`;
}

function randomIndex(length: number): number {
  const value = new Uint32Array(1);
  globalThis.crypto.getRandomValues(value);
  return value[0]! % length;
}
