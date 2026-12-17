const FRICTION_AT_KEY = "t3code:github-star-prompt:friction-at";

export const STAR_PROMPT_FRICTION_COOLDOWN_MS = 15 * 60_000;

let lastFrictionAt = 0;

function readStoredFrictionAt(): number {
  try {
    if (typeof window === "undefined") return 0;
    const raw = window.localStorage?.getItem(FRICTION_AT_KEY);
    if (!raw) return 0;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  } catch {
    return 0;
  }
}

/** Records a user-visible error or failure so the GitHub star prompt backs off during cooldown. */
export function recordStarPromptFriction(now = Date.now()): void {
  if (!Number.isFinite(now) || now <= 0) return;
  if (now > lastFrictionAt) lastFrictionAt = now;
  try {
    if (typeof window !== "undefined") {
      window.localStorage?.setItem(FRICTION_AT_KEY, String(lastFrictionAt));
    }
  } catch {}
}

export function isStarPromptFrictionCoolingDown(now = Date.now()): boolean {
  const latest = Math.max(lastFrictionAt, readStoredFrictionAt());
  return latest > 0 && now - latest < STAR_PROMPT_FRICTION_COOLDOWN_MS;
}
