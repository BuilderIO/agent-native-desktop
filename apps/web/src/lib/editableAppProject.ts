import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

/** An editable local app's project, and the source folder its editor chat should show. */
export interface EditableAppBinding {
  readonly project: EnvironmentProject;
  readonly workspace?: string;
}

/** Finds the local project an editable local app's chats belong in, or null when the app has none. */
export type EditableAppProject = (
  environmentId: EnvironmentId,
  tab: string,
) => Promise<EditableAppBinding | null>;

let provider: EditableAppProject | null = null;

/** An editable local app adapter registers here once. Returns its unregister. */
export function provideEditableAppProject(next: EditableAppProject) {
  provider = next;
  return () => {
    if (provider === next) provider = null;
  };
}

const resolving = new Map<string, Promise<EditableAppBinding | null>>();
const startingFresh = new Set<string>();

const keyOf = (environmentId: EnvironmentId, tab: string) => JSON.stringify([environmentId, tab]);

/**
 * One resolution per open: concurrent opens and a New Chat beside the same app join one lookup,
 * so they cannot bind two different projects. A failure rejects; it never falls back to scratch,
 * because a chat bound to the wrong folder would edit the wrong place.
 */
export function editableAppProject(environmentId: EnvironmentId, tab: string) {
  const key = keyOf(environmentId, tab);
  const existing = resolving.get(key);
  if (existing) return existing;
  const pending = (provider ? provider(environmentId, tab) : Promise.resolve(null)).finally(() =>
    resolving.delete(key),
  );
  resolving.set(key, pending);
  return pending;
}

/** Repeated New Chat requests while one fresh editable-app chat is being created create no second chat. */
export async function startFreshEditableChat(
  environmentId: EnvironmentId,
  tab: string,
  start: () => Promise<boolean>,
): Promise<boolean | undefined> {
  const key = keyOf(environmentId, tab);
  if (startingFresh.has(key)) return undefined;
  startingFresh.add(key);
  try {
    return await start();
  } finally {
    startingFresh.delete(key);
  }
}
