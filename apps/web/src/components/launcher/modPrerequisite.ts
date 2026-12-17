// Shared prerequisite state between `library.ts` and `reviewedGetQueue.ts` so partial test mocks
// of `./library` keep working without stubbing extra exports.
const prerequisiteErrors = new Map<string, string>();
let syncSourceApp: ((appId: string) => Promise<void>) | undefined;

export function clearPrerequisiteError(appId: string) {
  prerequisiteErrors.delete(appId);
}

export function recordPrerequisiteError(appId: string, reason: string) {
  if (reason) prerequisiteErrors.set(appId, reason);
}

export function hasPrerequisiteError(appId: string) {
  return prerequisiteErrors.has(appId);
}

export function consumePrerequisiteError(appId: string): string | undefined {
  const reason = prerequisiteErrors.get(appId);
  prerequisiteErrors.delete(appId);
  return reason;
}

export function registerSourceAppSync(sync: (appId: string) => Promise<void>) {
  syncSourceApp = sync;
}

export async function syncInstalledSourceApp(appId: string): Promise<void> {
  await syncSourceApp?.(appId);
}
