export const readAppearance = "launcher:t3:appearance:read";
export const saveAppearance = "launcher:t3:appearance:save";
export const flushAppearance = "launcher:t3:appearance:flush";

// Each launch gets a new loopback origin. Carry only these presentation choices
// between origins. T3 owns all agent, account, project and permission settings.
export function t3Appearance(value: unknown): string | null {
  if (typeof value !== "object" || !value || Array.isArray(value)) return null;
  const source = value as Record<string, unknown>;
  const prefs: Record<string, string | boolean> = {};
  const completed = source.onboardingCompletedAt;
  if (
    typeof completed === "string" &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(completed) &&
    Number.isFinite(Date.parse(completed))
  ) {
    prefs.onboardingCompletedAt = completed;
  }
  for (const key of [
    "sidebarWorkingShelfEnabled",
    "boringSidebarEnabled",
    "boringSidebarMultilineRows",
  ]) {
    if (typeof source[key] === "boolean") prefs[key] = source[key];
  }
  const project = source.sidebarProjectSortOrder;
  if (project === "updated_at" || project === "created_at" || project === "manual")
    prefs.sidebarProjectSortOrder = project;
  const thread = source.sidebarThreadSortOrder;
  if (thread === "updated_at" || thread === "created_at") prefs.sidebarThreadSortOrder = thread;
  return Object.keys(prefs).length ? JSON.stringify(prefs) : null;
}
