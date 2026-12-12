import { STARTER_MODS, type StarterModOption } from "../onboarding/starterCatalog";

/**
 * Matches a prompt against the mod catalog. The catalog is a small static list, so a lexical
 * match over shared concepts (synonyms folded to one term, weighted by rarity in the catalog)
 * is both instant and precise enough; an embedding model would add a download or a network
 * round trip for ten listings. Matching runs on the catalog's English source text.
 */

export const MOD_MATCH_THRESHOLD = 0.6;
const MAX_MATCHES = 2;
/** A second chip shows only when it is nearly as strong as the first. */
const SECOND_MATCH_RATIO = 0.95;
/** The rest of the score rewards terms the title names, which breaks ties between siblings. */
const TITLE_SHARE = 0.2;
const MAX_PROMPT_WORDS = 60;

const CHANGE_REQUEST =
  /\b(add|make|show|build|create|put|give|let|change|turn|customi[sz]e|enable|want|wish|need|automatically|auto|keep|move|highlight|surface|group|bundle|rank|sort|prioriti[sz]e|protect|block|save|attach|bring|open|dock|split)\b/i;
/** Code, paths and links mean the prompt is about a codebase, not an app. */
const CODE_SIGNAL = /```|`[^`]+`|\b[\w-]+\.(?:tsx?|jsx?|json|md|css|py|rs|go)\b|\w\/\w|https?:\/\//;

const APP_TERMS: Record<string, string> = {
  docs: "content-2",
  document: "content-2",
  notion: "content-2",
  mail: "mail-2",
  email: "mail-2",
  inbox: "mail-2",
  gmail: "mail-2",
  calendar: "calendar-2",
  gcal: "calendar-2",
  granola: "meeting-notes-2",
  slack: "slack-2",
  brain: "brain-2",
};

const SYNONYMS: Record<string, string> = {
  defend: "protect",
  deep: "focus",
  concentrate: "focus",
  distraction: "focus",
  uninterrupt: "focus",
  heads: "focus",
  slot: "block",
  chunk: "block",
  hour: "time",
  stretch: "time",
  free: "time",
  urgent: "priority",
  important: "priority",
  prioritiz: "priority",
  prioritis: "priority",
  rank: "priority",
  triage: "priority",
  first: "priority",
  top: "priority",
  newsletter: "bulk",
  promo: "bulk",
  promotion: "bulk",
  marketing: "bulk",
  pane: "split",
  preview: "split",
  side: "split",
  column: "split",
  draft: "compose",
  write: "compose",
  popout: "dock",
  popup: "dock",
  floating: "dock",
  briefing: "brief",
  before: "upcom",
  prep: "brief",
  prepar: "brief",
  agenda: "brief",
  todo: "task",
  action: "task",
  item: "task",
  vip: "vip",
  boss: "vip",
  snippet: "clip",
  bookmark: "clip",
  highlight: "clip",
  mention: "mention",
  blocker: "mention",
  decision: "mention",
  meeting: "meeting",
  call: "meeting",
  event: "meeting",
};

const STOPWORDS = new Set(
  (
    "a an the to of in on for with and or my me i we our your it this that these those is are be " +
    "can could would please just also so some any all each every per when while from into onto by " +
    "at as up out over under let lets make add show build create put give change turn want wish " +
    "need enable like should new button feature option setting mod way thing app view page tab panel " +
    "auto automatically get have has do does how what there their them they you use keep"
  ).split(" "),
);

const SUFFIXES = ["ing", "ed", "es", "s", "ly", "e"];

function stem(word: string) {
  const suffix = SUFFIXES.find((end) => word.endsWith(end) && word.length - end.length >= 4);
  return suffix ? word.slice(0, -suffix.length) : word;
}

interface Terms {
  readonly apps: ReadonlySet<string>;
  readonly content: ReadonlySet<string>;
}

function terms(text: string): Terms {
  const apps = new Set<string>();
  const content = new Set<string>();
  for (const raw of text.toLowerCase().match(/[a-z]+/g) ?? []) {
    const app = APP_TERMS[raw] ?? APP_TERMS[stem(raw)];
    if (app) {
      apps.add(app);
      continue;
    }
    if (STOPWORDS.has(raw)) continue;
    const stemmed = stem(raw);
    content.add(SYNONYMS[raw] ?? SYNONYMS[stemmed] ?? stemmed);
  }
  return { apps, content };
}

interface IndexedMod {
  readonly mod: StarterModOption;
  readonly terms: ReadonlySet<string>;
  readonly titleTerms: ReadonlySet<string>;
  /** Its own app plus apps its listing names ("recent emails" on a calendar mod). */
  readonly apps: ReadonlySet<string>;
}

interface ModIndex {
  readonly mods: ReadonlyArray<IndexedMod>;
  readonly weight: (term: string) => number;
}

const indexes = new WeakMap<ReadonlyArray<StarterModOption>, ModIndex>();

/** Built on first use and keyed by the catalog array, so a new catalog gets a new index. */
function indexFor(catalog: ReadonlyArray<StarterModOption>): ModIndex {
  const cached = indexes.get(catalog);
  if (cached) return cached;
  const mods = catalog.map((mod) => {
    const listing = terms(`${mod.title} ${mod.tagline} ${mod.permissions.actions}`);
    return {
      mod,
      terms: listing.content,
      titleTerms: terms(mod.title).content,
      apps: new Set([mod.appCatalogId, ...listing.apps]),
    };
  });
  const frequency = new Map<string, number>();
  for (const { terms: modTerms } of mods) {
    for (const term of modTerms) frequency.set(term, (frequency.get(term) ?? 0) + 1);
  }
  const index: ModIndex = {
    mods,
    weight: (term) => Math.log(1 + mods.length / (1 + (frequency.get(term) ?? 0))),
  };
  indexes.set(catalog, index);
  return index;
}

function looksLikeAppChange(prompt: string): boolean {
  const words = prompt.trim().split(/\s+/).length;
  return (
    words >= 3 &&
    words <= MAX_PROMPT_WORDS &&
    CHANGE_REQUEST.test(prompt) &&
    !CODE_SIGNAL.test(prompt)
  );
}

export interface ModMatch {
  readonly mod: StarterModOption;
  readonly score: number;
}

/**
 * Score is mostly the share of the prompt's meaning (rarity-weighted) that a mod covers, so "add a
 * focus-time button to calendar" fully matches a focus-time mod while "show unread counts per
 * split" only shares "split" with the reading-pane mod and stays below the threshold.
 */
export function scoreMods(
  prompt: string,
  catalog: ReadonlyArray<StarterModOption> = STARTER_MODS,
): ModMatch[] {
  const index = indexFor(catalog);
  const query = terms(prompt);
  let total = 0;
  for (const term of query.content) total += index.weight(term);
  if (total === 0) return [];
  return index.mods
    .flatMap(({ mod, terms: modTerms, titleTerms, apps }) => {
      if (query.apps.size > 0 && ![...query.apps].some((app) => apps.has(app))) return [];
      let shared = 0;
      let inTitle = 0;
      for (const term of query.content) {
        if (modTerms.has(term)) shared += index.weight(term);
        if (titleTerms.has(term)) inTitle += index.weight(term);
      }
      const score = ((1 - TITLE_SHARE) * shared + TITLE_SHARE * inTitle) / total;
      return shared > 0 ? [{ mod, score }] : [];
    })
    .toSorted((a, b) => b.score - a.score);
}

export function matchMods(
  prompt: string,
  isAvailable: (mod: StarterModOption) => boolean,
  catalog: ReadonlyArray<StarterModOption> = STARTER_MODS,
): ModMatch[] {
  if (!looksLikeAppChange(prompt)) return [];
  const strong = scoreMods(prompt, catalog).filter(
    (match) => match.score >= MOD_MATCH_THRESHOLD && isAvailable(match.mod),
  );
  const best = strong[0];
  if (!best) return [];
  return strong
    .filter((match, i) => i === 0 || match.score >= best.score * SECOND_MATCH_RATIO)
    .slice(0, MAX_MATCHES);
}
