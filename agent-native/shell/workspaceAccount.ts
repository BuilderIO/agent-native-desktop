/**
 * Tracks opaque, non-PII workspace account fingerprints so the desktop can drop server-side
 * MCP credentials when the signed-in user signs out or switches accounts—even while the old
 * MCP token remains valid on the app server.
 */

export type WorkspaceAccountState = string | null | undefined;

export interface WorkspaceAccountChange {
  readonly origin: string;
  readonly account: string | null;
  /** True when an active session signed out or switched to a different account. */
  readonly changed: boolean;
}

const accounts = new Map<string, string | null>();
const listeners = new Set<(event: WorkspaceAccountChange) => void>();

/** Deterministic 64-bit non-reversible fingerprint for a normalized email/account id. */
export function workspaceAccountKey(identifier: string): string {
  const normalized = identifier.trim().toLowerCase();
  let first = 2166136261;
  let second = 3339675911;
  for (const character of normalized) {
    first = Math.imul(first ^ character.charCodeAt(0), 16777619);
    second = Math.imul(second ^ character.charCodeAt(0), 2246822519);
  }
  return `acct-${(first >>> 0).toString(16).padStart(8, "0")}${(second >>> 0).toString(16).padStart(8, "0")}`;
}

/**
 * Reads `/dispatch/_agent-native/auth/session` inside a same-origin pane and returns only an
 * opaque account fingerprint or explicit signed-out marker—never raw email or cookies.
 * Network errors, 404s, and 5xx return null ("unknown") so offline reopen never false-logs-out.
 */
export function workspaceAccountReadScript(): string {
  return `fetch("/dispatch/_agent-native/auth/session", {
    credentials: "same-origin",
    headers: { accept: "application/json" }
  }).then(async (response) => {
    if (response.status === 401) return { status: "signed-out" };
    if (!response.ok) return null;
    const data = await response.json().catch(() => null);
    if (!data || typeof data !== "object") return null;
    const raw =
      typeof data.email === "string"
        ? data.email
        : typeof data.user?.email === "string"
          ? data.user.email
          : "";
    const email = raw.trim().toLowerCase();
    if (email) {
      let first = 2166136261;
      let second = 3339675911;
      for (const ch of email) {
        first = Math.imul(first ^ ch.charCodeAt(0), 16777619);
        second = Math.imul(second ^ ch.charCodeAt(0), 2246822519);
      }
      const account =
        "acct-" +
        (first >>> 0).toString(16).padStart(8, "0") +
        (second >>> 0).toString(16).padStart(8, "0");
      return { status: "signed-in", account };
    }
    if (data.authenticated === false || data.email === null || typeof data.error === "string") {
      return { status: "signed-out" };
    }
    return null;
  }, () => null)`;
}

export function getWorkspaceAccount(origin: string): WorkspaceAccountState {
  return accounts.get(origin);
}

/**
 * Records the latest observed account state for `origin` and notifies subscribers whenever the
 * account is first observed, switches, or explicitly signs out.
 */
export function reportWorkspaceAccount(origin: string, account: string | null): boolean {
  const previous = accounts.get(origin);
  if (previous === account && account !== null) return false;
  const changed =
    account === null
      ? previous !== null
      : previous !== undefined && previous !== null && previous !== account;
  accounts.set(origin, account);
  const event: WorkspaceAccountChange = { origin, account, changed };
  for (const listener of listeners) listener(event);
  return changed;
}

export function forgetWorkspaceAccount(origin: string): void {
  accounts.delete(origin);
}

export function subscribeWorkspaceAccountChanges(
  listener: (event: WorkspaceAccountChange) => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function resetWorkspaceAccountsForTest(): void {
  accounts.clear();
  listeners.clear();
}
