export type DictionaryEntry = {
  spoken: string;
  replacement: string;
  appId?: string;
};

export function correctTranscript(
  text: string,
  dictionary: readonly DictionaryEntry[] = [],
  appId?: string,
): string {
  const entries = dictionary
    .map((entry, index) => ({ ...entry, index }))
    .filter(
      (entry) => entry.spoken.length > 0 && (entry.appId === undefined || entry.appId === appId),
    )
    .sort(
      (a, b) =>
        b.spoken.length - a.spoken.length ||
        Number(b.appId !== undefined) - Number(a.appId !== undefined) ||
        a.index - b.index,
    );
  if (entries.length === 0) return text;

  const alternatives = entries
    .map((entry) => entry.spoken.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("|");
  const pattern = new RegExp(
    `(?<![\\p{L}\\p{N}\\p{M}_])(?:${alternatives})(?![\\p{L}\\p{N}\\p{M}_])`,
    "giu",
  );
  let result = "";
  let cursor = 0;
  for (const match of text.matchAll(pattern)) {
    const start = match.index;
    const end = start + match[0].length;
    const entry = entries.find(
      (candidate) => candidate.spoken.toLowerCase() === match[0].toLowerCase(),
    );
    if (!entry) continue;
    result += text.slice(cursor, start) + entry.replacement;
    cursor = end;
  }
  return result + text.slice(cursor);
}

export type TranscriptOptions = {
  dictionary?: readonly DictionaryEntry[];
  appId?: string;
  cleanup?: (text: string, signal: AbortSignal) => Promise<string>;
  timeoutMs?: number;
  maxLength?: number;
  signal?: AbortSignal;
};

export async function processTranscript(
  text: string,
  options: TranscriptOptions = {},
): Promise<string> {
  const corrected = correctTranscript(text, options.dictionary, options.appId);
  const timeoutMs = Number.isFinite(options.timeoutMs)
    ? Math.max(0, Math.min(options.timeoutMs!, 30_000))
    : 3_000;
  const maxLength = Number.isFinite(options.maxLength)
    ? Math.max(0, Math.min(options.maxLength!, 100_000))
    : 10_000;
  if (
    !options.cleanup ||
    options.signal?.aborted ||
    corrected.length > maxLength ||
    timeoutMs === 0
  )
    return corrected;

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const fallback = new Promise<string>((resolve) => {
    onAbort = () => {
      controller.abort();
      resolve(corrected);
    };
    options.signal?.addEventListener("abort", onAbort, { once: true });
    timer = setTimeout(onAbort, timeoutMs);
  });
  try {
    const cleaned = await Promise.race([
      Promise.resolve()
        .then(() => options.cleanup!(corrected, controller.signal))
        .then((value) =>
          !controller.signal.aborted && typeof value === "string" && value.trim()
            ? value
            : corrected,
        )
        .catch(() => corrected),
      fallback,
    ]);
    return controller.signal.aborted || options.signal?.aborted ? corrected : cleaned;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (onAbort) options.signal?.removeEventListener("abort", onAbort);
  }
}
