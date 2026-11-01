import { connectionKey, normalizeAuthority, type BrokerIdentity } from "./index.ts";

/** The session must be isolated to this connection and accept the exchange's Set-Cookie. */
export interface ExchangeSession {
  fetch(
    url: string,
    init: { headers: Record<string, string>; credentials: "include"; signal: AbortSignal },
  ): Promise<{ ok: boolean; json(): Promise<unknown> }>;
  verifyWorkspace(): Promise<BrokerIdentity | null>;
  clear(): Promise<void>;
}

type Connection = {
  generation: number;
  identity: BrokerIdentity | null;
  operation: Promise<"pending" | "verified" | "unavailable"> | null;
  controller: AbortController | null;
  clearing: boolean;
};

/** Per-connection exchange only; a trusted server adapter must verify workspace identity. */
export class DesktopExchangeBroker {
  private readonly connections = new Map<string, Connection>();
  private readonly listeners = new Set<() => void>();
  private readonly sessionFor: (authority: string, workspaceId: string) => ExchangeSession;
  constructor(sessionFor: (authority: string, workspaceId: string) => ExchangeSession) {
    this.sessionFor = sessionFor;
  }
  current(key: string): BrokerIdentity | null {
    return this.connections.get(key)?.identity ?? null;
  }
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  private changed(): void {
    for (const listener of this.listeners) listener();
  }
  private connection(key: string): Connection {
    let connection = this.connections.get(key);
    if (!connection) {
      connection = {
        generation: 0,
        identity: null,
        operation: null,
        controller: null,
        clearing: false,
      };
      this.connections.set(key, connection);
    }
    return connection;
  }
  exchange(
    authority: string,
    workspaceId: string,
    flowId: string,
    verifier: string,
  ): Promise<"pending" | "verified" | "unavailable"> {
    const normalized = normalizeAuthority(authority);
    const key = connectionKey(normalized, workspaceId);
    if (!flowId.trim() || !verifier.trim()) return Promise.resolve("unavailable");
    const connection = this.connection(key);
    if (connection.clearing) return Promise.resolve("unavailable");
    if (connection.operation) return connection.operation;
    if (connection.identity) {
      connection.identity = null;
      this.changed();
    }
    const generation = connection.generation;
    const controller = new AbortController();
    connection.controller = controller;
    const operation = (async (): Promise<"pending" | "verified" | "unavailable"> => {
      try {
        const session = this.sessionFor(normalized, workspaceId);
        const url = new URL("/_agent-native/auth/desktop-exchange", normalized);
        url.searchParams.set("flow_id", flowId);
        const response = await session.fetch(url.toString(), {
          credentials: "include",
          headers: { Accept: "application/json", "X-Agent-Native-Desktop-Verifier": verifier },
          signal: controller.signal,
        });
        const payload: unknown = await response.json();
        if (
          connection.generation !== generation ||
          controller.signal.aborted ||
          !response.ok ||
          !payload ||
          typeof payload !== "object"
        )
          return "unavailable";
        if ("pending" in payload && payload.pending === true) return "pending";
        // Exchange success alone is not workspace authorization. Ignore its token and email.
        const identity = await session.verifyWorkspace();
        if (
          connection.generation !== generation ||
          controller.signal.aborted ||
          !identity ||
          connectionKey(identity.authority, identity.serverWorkspaceId) !== key ||
          !identity.accountId.trim() ||
          !identity.accountEpoch.trim() ||
          !identity.revocation.trim()
        )
          return "unavailable";
        connection.identity = Object.freeze({ ...identity, authority: normalized });
        this.changed();
        return "verified";
      } catch {
        return "unavailable";
      }
    })();
    connection.operation = operation;
    void operation.finally(() => {
      if (connection.operation === operation) {
        connection.operation = null;
        connection.controller = null;
      }
    });
    return operation;
  }
  async logout(authority: string, workspaceId: string): Promise<void> {
    const normalized = normalizeAuthority(authority);
    const key = connectionKey(normalized, workspaceId);
    const connection = this.connection(key);
    connection.clearing = true;
    connection.generation++;
    connection.controller?.abort();
    connection.operation = null;
    connection.controller = null;
    connection.identity = null;
    this.changed();
    try {
      await this.sessionFor(normalized, workspaceId).clear();
    } finally {
      connection.clearing = false;
    }
  }
}
