export interface RecentApp {
  /** Scoped thread key, the identity of the Recent item. */
  readonly id: string;
  /** What the person sees in Recent: the app's name. */
  readonly name: string;
  readonly title: string;
  /** Catalog words that describe the app, such as its category and summary. */
  readonly about: readonly string[];
  readonly visitedAt: number;
}

// Words that carry the ask, not the app: "Open my drawing again" is about "drawing".
const FILLER = new Set([
  "open",
  "reopen",
  "show",
  "bring",
  "back",
  "up",
  "my",
  "the",
  "a",
  "an",
  "again",
  "last",
  "recent",
  "that",
  "it",
  "me",
  "app",
  "board",
  "file",
  "please",
]);

const stem = (word: string) => word.replace(/(ing|es|s)$/, "");
const words = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

function score(tokens: readonly string[], app: RecentApp) {
  const fields = [
    { stems: words(`${app.name} ${app.title}`).map(stem), weight: 3 },
    { stems: app.about.flatMap(words).map(stem), weight: 1 },
  ];
  let total = 0;
  for (const token of tokens)
    for (const field of fields) {
      if (field.stems.some((word) => word === token || word.startsWith(token)))
        total += field.weight;
    }
  return total;
}

export type RecentMatch =
  | { readonly kind: "open"; readonly app: RecentApp }
  | { readonly kind: "choose"; readonly apps: readonly RecentApp[] }
  | { readonly kind: "none" };

/** Picks the Recent item an ordinary ask describes. An exact id always wins; otherwise the
 * best-scoring item opens, and only a real tie between apps is left for the person to choose. */
export function matchRecentApp(
  input: { readonly query?: string | undefined; readonly id?: string | undefined },
  recent: readonly RecentApp[],
): RecentMatch {
  if (input.id) {
    const app = recent.find((candidate) => candidate.id === input.id);
    return app ? { kind: "open", app } : { kind: "none" };
  }
  const tokens = words(input.query ?? "")
    .filter((word) => !FILLER.has(word))
    .map(stem);
  const ranked = recent
    .map((app) => ({ app, score: tokens.length === 0 ? 1 : score(tokens, app) }))
    .filter((entry) => entry.score > 0)
    .toSorted((a, b) => b.score - a.score || b.app.visitedAt - a.app.visitedAt);
  const best = ranked[0];
  if (!best) return { kind: "none" };
  const tied = ranked.filter(
    (entry) => entry.score === best.score && entry.app.name !== best.app.name,
  );
  // A bare "open it again" means the most recent item.
  if (tokens.length === 0 || tied.length === 0) return { kind: "open", app: best.app };
  return { kind: "choose", apps: [best, ...tied].slice(0, 5).map((entry) => entry.app) };
}
