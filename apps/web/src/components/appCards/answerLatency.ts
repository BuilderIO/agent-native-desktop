export interface AnswerLatencyRecord {
  readonly askedAt: string;
  readonly answeredAt: string;
  readonly latencyMs: number;
}

export function recordAnswerLatency(askedAt: string): void {
  const answeredAt = new Date().toISOString();
  const latencyMs = Math.max(0, Date.parse(answeredAt) - Date.parse(askedAt));
  try {
    const key = "t3.proactiveFeed.answerLatencies";
    const previous = JSON.parse(localStorage.getItem(key) ?? "[]") as AnswerLatencyRecord[];
    localStorage.setItem(
      key,
      JSON.stringify([...previous.slice(-99), { askedAt, answeredAt, latencyMs }]),
    );
  } catch {
    // Storage may be unavailable in a private or restricted browser context.
  }
}

export function medianAnswerLatency(records: ReadonlyArray<AnswerLatencyRecord>): number | null {
  const values = records.map((record) => record.latencyMs).sort((left, right) => left - right);
  if (values.length === 0) return null;
  const middle = Math.floor(values.length / 2);
  const lower = values[middle - 1];
  const upper = values[middle];
  return values.length % 2 === 0 ? ((lower ?? 0) + (upper ?? 0)) / 2 : (upper ?? null);
}
