function mulberry32(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffled<T>(items: readonly T[], seed: number): T[] {
  const next = mulberry32(seed);
  const result = [...items];
  for (let index = result.length - 1; index > 0; index--) {
    const other = Math.floor(next() * (index + 1));
    [result[index], result[other]] = [result[other]!, result[index]!];
  }
  return result;
}

// One key per item gives a weighted order without replacement. Equal weights
// preserve equal odds, and every item can still lead a visit.
export function weightedShuffle<T>(items: readonly T[], seed: number, weight: (item: T) => number) {
  const next = mulberry32(seed);
  return items
    .map((item) => ({ item, score: next() ** (1 / weight(item)) }))
    .sort((a, b) => b.score - a.score)
    .map(({ item }) => item);
}
