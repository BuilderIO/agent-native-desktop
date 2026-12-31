import { firstPartyStoreApps } from "@t3tools/shared/storeLink";
// App ids end in "craft". Their mod ids add a suffix, e.g. photocraft-darkroom.
const isCraft = (id: string) => /craft(?:-|$)/.test(id);

const ordinaryOnly = new Set([
  "blood-browser",
  "musescore",
  "syncthing",
  "hex",
  "meetily",
  "openwhispr",
  "helio",
  "storybook",
  "jspaint",
]);

export const canHighlight = (id: string) => !firstPartyStoreApps.has(id) && !ordinaryOnly.has(id);

export function splitHighlights<T>(
  items: readonly T[],
  appId: (item: T) => string,
  eligible: (item: T) => boolean,
) {
  const highlights = items
    .filter((item) => canHighlight(appId(item)) && eligible(item))
    .slice(0, 2);
  return { highlights, rows: items.filter((item) => !highlights.includes(item)) };
}

// Keep the shuffled or curated order within each group. Reserve a gap for
// later pairs so a run at the end can still borrow earlier non-Craft tiles.
export function mixCraft<T>(items: readonly T[], id: (item: T) => string): readonly T[] {
  const craft: T[] = [];
  const others: T[] = [];
  const positions: number[] = [];
  for (const [index, item] of items.entries()) {
    if (isCraft(id(item))) {
      craft.push(item);
      positions.push(index);
    } else {
      others.push(item);
    }
  }
  if (!others.length || !positions.some((pos, i) => positions[i + 1] === pos + 1)) return items;

  const result: T[] = [];
  if (craft.length > others.length + 1) {
    // Unavoidable pairs: keep the first two tiles mixed, then space out the remaining breaks.
    let start = 0;
    for (const [i, item] of others.entries()) {
      const end = 1 + Math.floor((i * (craft.length - 1)) / others.length);
      result.push(...craft.slice(start, end), item);
      start = end;
    }
    return result.concat(craft.slice(start));
  }

  let other = 0;
  for (const [i, item] of craft.entries()) {
    const latest = items.length - 1 - 2 * (craft.length - i - 1);
    const slot = Math.min(latest, Math.max(i ? result.length + 1 : 0, positions[i]!));
    while (result.length < slot) result.push(others[other++]!);
    result.push(item);
  }
  return result.concat(others.slice(other));
}
