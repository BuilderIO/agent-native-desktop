const STORAGE_KEY = "t3code:pair-mobile-resume:v1";
/** A restart takes seconds; anything older is a later launch that should open as usual. */
const RESUME_WINDOW_MS = 5 * 60_000;

export function savePairMobileResume(): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, String(Date.now()));
  } catch {}
}

export function clearPairMobileResume(): void {
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {}
}

export function isPairMobileResumePending(): boolean {
  try {
    const saved = Number(window.localStorage.getItem(STORAGE_KEY));
    return Date.now() - saved < RESUME_WINDOW_MS;
  } catch {
    return false;
  }
}
