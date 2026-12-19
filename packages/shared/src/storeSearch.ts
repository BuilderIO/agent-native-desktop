import index from "./storeSearchIndex.json" with { type: "json" };

const profiles = new Map(Object.entries(index).map(([key, value]) => [key, value.split(" | ")]));
const stopWords = new Set(
  "a an the how can please for to of in on with and or my me i app apps tool tools mod mods store".split(
    " ",
  ),
);

const normalize = (value: string) =>
  value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
const tokens = (s: string) => s.split(" ").filter((t) => t && !stopWords.has(t));

function similarity(word: string, token: string) {
  if (word === token) return 1;
  if (word.length >= 3 && token.startsWith(word)) return 0.75;
  if (word.length < 5 || Math.abs(word.length - token.length) > 1) return 0;
  // One slip of the fingers: a swapped pair, a missing or extra letter, or a wrong one in a longer word.
  if (oneTypo(word, token)) return 0.8;
  let shared = 0;
  for (let i = 0; i < word.length - 2; i++) {
    if (token.includes(word.slice(i, i + 3))) shared++;
  }
  const overlap = shared / (Math.max(word.length, token.length) - 2);
  return overlap >= 0.55 ? overlap * 0.7 : 0;
}

/** Whether `word` is `token` with one swapped pair, one missing or extra letter, or (7+ letters) one wrong letter. */
function oneTypo(word: string, token: string) {
  let i = 0;
  while (i < word.length && i < token.length && word[i] === token[i]) i++;
  if (i === word.length && i === token.length) return false;
  const rest = (a: string, b: string) => a.slice(i + 1) === b.slice(i + 1);
  if (word.length === token.length) {
    if (
      word[i] === token[i + 1] &&
      word[i + 1] === token[i] &&
      word.slice(i + 2) === token.slice(i + 2)
    )
      return true;
    return word.length >= 7 && rest(word, token);
  }
  return word.length > token.length
    ? word.slice(i + 1) === token.slice(i)
    : token.slice(i + 1) === word.slice(i);
}

// Zen renamed these mods without changing their native IDs. Chat catalogs only carry titles.
export function storeModProfileKey(appId: string, title: string) {
  if (appId === "zen") {
    if (title === "Tab Cleanup" || title === "Archive idle tabs") return "zen:tab-cleanup";
    if (title === "Website Redesign" || title === "Site reading styles")
      return "zen:website-redesign";
    if (title === "Ask My Tabs" || title === "Ask across tabs") return "zen:ask-my-tabs";
  }
  return appId + ":" + title;
}

interface Listing {
  readonly name: string;
  readonly text: string;
  readonly id?: string | undefined;
  readonly modFor?: string;
  readonly mods?: readonly string[];
}

// Only callers know what is installable on this device. Profiles can enrich a row, never add one.
export function rankStore<T>(items: readonly T[], query: string, describe: (item: T) => Listing) {
  if (!query.trim()) return items;
  return createStoreSearch(items, describe)(query);
}

// The command palette keeps the same catalog while the user types.
export function createStoreSearch<T>(items: readonly T[], describe: (item: T) => Listing) {
  const frequency = new Map<string, number>();
  const docs = items.map((item) => {
    const { id, name, text, modFor, mods } = describe(item);
    const title = normalize(name);
    const compact = title.replaceAll(" ", "");
    const modCompacts = (mods ?? []).map((mod) => normalize(mod).replaceAll(" ", ""));
    const fields = normalize(text);
    const aliases = profiles.get(modFor ? storeModProfileKey(modFor, name) : (id ?? "")) ?? [];
    const vector = new Map<string, number>();
    function add(s: string, weight: number) {
      for (const token of tokens(s)) vector.set(token, weight);
    }
    add(fields, 1);
    if (modFor) add(profiles.get(modFor)?.join(" ") ?? "", 1);
    for (const mod of mods ?? []) {
      add(profiles.get(storeModProfileKey(id ?? "", mod))?.join(" ") ?? "", 1);
    }
    add(aliases.join(" "), 2);
    add(title, 3);
    for (const token of vector.keys()) frequency.set(token, (frequency.get(token) ?? 0) + 1);
    return { item, title, compact, modCompacts, fields, aliases, vector, mods };
  });
  const idf = new Map(
    [...frequency].map(([token, count]) => [token, 1 + Math.log((1 + items.length) / (1 + count))]),
  );
  const indexed = docs.map(({ vector, ...doc }) => {
    let norm = 0;
    const terms = Array.from(vector, ([token, weight]) => {
      const value = weight * idf.get(token)!;
      norm += value ** 2;
      return { token, value };
    });
    return { ...doc, terms, norm };
  });
  return (query: string) => {
    if (!query.trim()) return items;
    const phrase = normalize(query);
    if (!phrase)
      return items.filter((item) => {
        const { name, text } = describe(item);
        return (name + " " + text).includes(query.trim());
      });
    const words = [...new Set(tokens(phrase))];
    // "Fig Craft" and "FigCraft" name one app: compare names with the spaces taken out, both for
    // the whole request and for any run of up to three of its words.
    const spoken = phrase.split(" ");
    const runs = new Set([spoken.join("")]);
    for (let size = 2; size <= 3; size++)
      for (let start = 0; start + size <= spoken.length; start++)
        runs.add(spoken.slice(start, start + size).join(""));
    const hits = [];
    for (const {
      item,
      title,
      compact,
      modCompacts,
      fields,
      aliases,
      terms,
      mods,
      norm,
    } of indexed) {
      const boost =
        title === phrase
          ? 10
          : mods?.some((mod) => normalize(mod) === phrase)
            ? 8
            : title.startsWith(phrase)
              ? 5
              : title.includes(phrase)
                ? 4
                : aliases.includes(phrase)
                  ? 3
                  : fields.includes(phrase)
                    ? 1
                    : 0;
      const joined =
        compact.length < 4
          ? 0
          : compact === spoken.join("")
            ? 10
            : runs.has(compact)
              ? 8
              : modCompacts.some((mod) => mod.length >= 4 && runs.has(mod))
                ? 6
                : 0;
      // Sparse TF-IDF cosine. A prefix or misspelling contributes a fraction of its closest term.
      let dot = 0;
      for (const word of words) {
        let best = 0;
        for (const { token, value } of terms) {
          const match = similarity(word, token);
          if (match) best = Math.max(best, value * match);
        }
        if (!best) {
          dot = 0;
          break;
        }
        dot += best;
      }
      const score = Math.max(boost, joined) + (dot ? dot / Math.sqrt(norm * words.length) : 0);
      if (score) hits.push({ item, score });
    }
    return hits.sort((a, b) => b.score - a.score).map((hit) => hit.item);
  };
}
