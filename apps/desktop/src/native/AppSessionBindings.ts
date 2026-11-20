import type { Session } from "electron";

type Storage = { load(): Promise<string | null>; replace(value: string): Promise<void> };
const listeners = new Set<(scope: string, session: Session) => void>();
export function observeAppSessions(listener: (scope: string, session: Session) => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function appSessionOpened(scope: string, session: Session) {
  for (const listener of listeners) listener(scope, session);
}
export async function createAppSessionBindings(
  storage: Storage,
  originForProfile: (profile: string) => string | undefined,
) {
  const bindings = new Map<string, string>();
  const changed = new Set<(origin: string) => void>();
  function parseScope(scope: string): [string, string] | undefined {
    try {
      if (scope.length > 4096) return;
      const value: unknown = JSON.parse(scope);
      if (
        !Array.isArray(value) ||
        value.length !== 2 ||
        typeof value[0] !== "string" ||
        !value[0] ||
        value[0].length > 1024 ||
        typeof value[1] !== "string" ||
        value[1].length > 128
      )
        return;
      return [value[0], value[1]];
    } catch {
      return;
    }
  }
  function origin(scope: string) {
    const parsed = parseScope(scope);
    return parsed ? originForProfile(parsed[1]) : undefined;
  }
  const raw = await storage.load();
  if (raw !== null) {
    const data: unknown = JSON.parse(raw);
    if (
      !data ||
      typeof data !== "object" ||
      !("version" in data) ||
      data.version !== 1 ||
      !("scopes" in data) ||
      !Array.isArray(data.scopes) ||
      data.scopes.length === 0 ||
      data.scopes.length > 100
    )
      throw new Error("App session bindings unavailable");
    for (const scope of data.scopes) {
      if (typeof scope !== "string") throw new Error("App session bindings unavailable");
      const parsed = parseScope(scope);
      if (!parsed) throw new Error("App session bindings unavailable");
      const key = originForProfile(parsed[1]);
      if (!key) continue;
      bindings.set(key, scope);
    }
    if (bindings.size === 0) throw new Error("App session bindings unavailable");
  }
  let saving = Promise.resolve();
  return {
    origin,
    scope: (value: string) => bindings.get(value),
    remember(scope: string): Promise<void> {
      const key = origin(scope);
      if (!key) return Promise.reject(new Error("Unknown app session profile"));
      if (bindings.get(key) === scope) return saving;
      bindings.set(key, scope);
      for (const listener of changed) listener(key);
      const value = JSON.stringify({ version: 1, scopes: [...bindings.values()] });
      const work = saving.catch(() => {}).then(() => storage.replace(value));
      saving = work;
      return work;
    },
    subscribe(listener: (origin: string) => void) {
      changed.add(listener);
      return () => {
        changed.delete(listener);
      };
    },
  };
}

export async function resolveBackgroundAppScope(
  selected: string | undefined,
  profile: string,
  readEnvironmentId: () => Promise<string>,
) {
  if (selected !== undefined) return selected;
  const environmentId = (await readEnvironmentId()).trim();
  if (
    !environmentId ||
    environmentId === "primary" ||
    environmentId.length > 1024 ||
    /[\x00-\x1f]/.test(environmentId)
  )
    throw new Error("App environment unavailable");
  return JSON.stringify([environmentId, profile]);
}
