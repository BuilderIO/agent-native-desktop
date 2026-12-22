// oxlint-disable effecttsgo/node-builtin-import -- Experimental host connector persists scoped per-host consent locally.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

export type HostId =
  | "claude-desktop"
  | "claude-code"
  | "chatgpt-desktop"
  | "codex"
  | "agent-native";
export type ConsentScope = "read" | "launch" | "modify" | "embed";

export interface ConsentGrant {
  readonly hostId: HostId;
  readonly appId: string;
  readonly scopes: readonly ConsentScope[];
  readonly grantedAt: number;
  readonly expiresAt: number | null;
}

interface ConsentFile {
  readonly version: 1;
  readonly grants: ConsentGrant[];
}

export function createConsentStore(filePath: string, now = Date.now) {
  const resolved = NodePath.resolve(filePath);

  async function readAll(): Promise<ConsentFile> {
    try {
      const parsed = JSON.parse(await NodeFSP.readFile(resolved, "utf8")) as Partial<ConsentFile>;
      if (parsed.version === 1 && Array.isArray(parsed.grants)) {
        return { version: 1, grants: parsed.grants };
      }
    } catch {
      // Missing or invalid consent store defaults to deny-all.
    }
    return { version: 1, grants: [] };
  }

  async function writeAll(data: ConsentFile) {
    await NodeFSP.mkdir(NodePath.dirname(resolved), { recursive: true, mode: 0o700 });
    const tmp = `${resolved}.${NodeCrypto.randomUUID()}.tmp`;
    await NodeFSP.writeFile(tmp, JSON.stringify(data, null, 2), { flag: "wx", mode: 0o600 });
    await NodeFSP.rename(tmp, resolved);
  }

  function isActive(grant: ConsentGrant) {
    return (
      !!grant &&
      Array.isArray(grant.scopes) &&
      (grant.expiresAt === null || (typeof grant.expiresAt === "number" && grant.expiresAt > now()))
    );
  }

  return {
    async list(hostId?: HostId): Promise<readonly ConsentGrant[]> {
      const data = await readAll();
      return data.grants.filter((g) => isActive(g) && (!hostId || g.hostId === hostId));
    },

    // exactApp ignores the "*" wildcard so an app needs its own opt-in.
    async check(
      hostId: HostId,
      appId: string,
      scope: ConsentScope,
      options: { readonly exactApp?: boolean } = {},
    ): Promise<boolean> {
      const active = await this.list(hostId);
      return active.some(
        (g) =>
          (g.appId === appId || (g.appId === "*" && !options.exactApp)) && g.scopes.includes(scope),
      );
    },

    async grant(input: {
      readonly hostId: HostId;
      readonly appId: string;
      readonly scopes: readonly ConsentScope[];
      readonly ttlMs?: number;
    }): Promise<ConsentGrant> {
      const data = await readAll();
      const filtered = data.grants.filter(
        (g) => !(g.hostId === input.hostId && g.appId === input.appId) && isActive(g),
      );
      const grantedAt = now();
      const entry: ConsentGrant = {
        hostId: input.hostId,
        appId: input.appId,
        scopes: [...new Set(input.scopes)],
        grantedAt,
        expiresAt: input.ttlMs ? grantedAt + input.ttlMs : null,
      };
      filtered.push(entry);
      await writeAll({ version: 1, grants: filtered });
      return entry;
    },

    async revoke(hostId: HostId, appId?: string): Promise<number> {
      const data = await readAll();
      const before = data.grants.length;
      const next = data.grants.filter(
        (g) => !(g.hostId === hostId && (appId === undefined || g.appId === appId)),
      );
      await writeAll({ version: 1, grants: next });
      return before - next.length;
    },
  };
}
