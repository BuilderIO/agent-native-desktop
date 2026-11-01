import * as NodeChildProcess from "node:child_process";
import * as NodeUtil from "node:util";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import type { Connection, Identity, ManifestSource, Result } from "./service.ts";

const runFile = NodeUtil.promisify(NodeChildProcess.execFile);

async function gatewayHost(pid: number, port: number): Promise<string> {
  const { stdout } = await runFile(
    "/usr/sbin/lsof",
    ["-nP", "-a", "-p", String(pid), "-iTCP:" + port, "-sTCP:LISTEN", "-Fn"],
    { timeout: 2000, maxBuffer: 16384 },
  );
  if (stdout.split("\n").includes(`n127.0.0.1:${port}`)) return "127.0.0.1";
  if (stdout.split("\n").includes(`n[::1]:${port}`)) return "[::1]";
  throw new Error("Gateway must listen on loopback in its declared process");
}

type Active = { connection: Connection; identity: Identity; token: string; fingerprint: string };
type LocalResult =
  | { status: "ok"; connection: Connection; identity: Identity }
  | { status: "unavailable" };

// The folder is chosen by the host. Neither the credential nor the folder goes to a renderer.
export class LocalWorkspace implements ManifestSource {
  private active: Active | null = null;
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private generation = 0;
  private closed = false;
  private deniedFingerprint: string | null = null;
  private readonly folder: string;
  constructor(folder: string) {
    this.folder = folder;
  }
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  current(connection: Connection): Result<Identity> {
    const active = this.active;
    return active && JSON.stringify(active.connection) === JSON.stringify(connection)
      ? { status: "ok", value: active.identity }
      : { status: "unavailable" };
  }
  start(intervalMs = 1000): void {
    if (!this.closed && !this.timer) {
      this.timer = setInterval(() => {
        void this.refresh();
      }, intervalMs);
      this.timer.unref();
    }
  }
  dispose(): void {
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.generation++;
    this.active = null;
    this.listeners.clear();
  }
  private publish(next: Active | null): void {
    const changed = this.active?.fingerprint !== next?.fingerprint;
    if (changed) this.active = next;
    if (changed) for (const listener of this.listeners) listener();
  }
  async refresh(): Promise<LocalResult> {
    if (this.closed) return { status: "unavailable" };
    const generation = ++this.generation;
    try {
      const root = await NodeFSP.realpath(this.folder);
      const dir = NodePath.join(root, ".agent-native");
      const dirStat = await NodeFSP.lstat(dir);
      if (!dirStat.isDirectory() || dirStat.isSymbolicLink())
        throw new Error("Invalid metadata directory");
      const file = NodePath.join(dir, "dev-gateway.json");
      const handle = await NodeFSP.open(
        file,
        NodeFS.constants.O_RDONLY | NodeFS.constants.O_NOFOLLOW,
      );
      let data: unknown;
      try {
        const stat = await handle.stat();
        if (
          !stat.isFile() ||
          stat.uid !== process.getuid?.() ||
          (stat.mode & 0o7777) !== 0o600 ||
          stat.size > 4096
        )
          throw new Error("Invalid credential file");
        data = JSON.parse(await handle.readFile("utf8"));
      } finally {
        await handle.close();
      }
      if (
        !data ||
        typeof data !== "object" ||
        !("port" in data) ||
        typeof data.port !== "number" ||
        !Number.isInteger(data.port) ||
        Number(data.port) < 1 ||
        Number(data.port) > 65535 ||
        !("pid" in data) ||
        typeof data.pid !== "number" ||
        !Number.isInteger(data.pid) ||
        Number(data.pid) < 1 ||
        !("startedAt" in data) ||
        typeof data.startedAt !== "string" ||
        !Number.isFinite(Date.parse(data.startedAt)) ||
        !("token" in data) ||
        typeof data.token !== "string" ||
        !data.token ||
        data.token.length > 256 ||
        /[\r\n]/.test(data.token)
      )
        throw new Error("Invalid gateway credential");
      process.kill(Number(data.pid), 0);
      const workspaceId = NodeCrypto.createHash("sha256").update(root).digest("hex");
      const fingerprint = NodeCrypto.createHash("sha256")
        .update(JSON.stringify([data.pid, data.startedAt, data.token, data.port]))
        .digest("hex");
      const connection: Connection = {
        authority: `http://${await gatewayHost(data.pid, data.port)}:${data.port}`,
        workspaceId,
        kind: "local-private",
      };
      const identity: Identity = {
        authority: connection.authority,
        workspaceId,
        principalId: `uid:${process.getuid?.()}`,
        epoch: fingerprint,
        revocation: fingerprint,
      };
      if (generation !== this.generation || this.deniedFingerprint === fingerprint)
        return { status: "unavailable" };
      this.publish({ connection, identity, token: data.token, fingerprint });
      return { status: "ok", connection, identity };
    } catch {
      if (generation === this.generation) this.publish(null);
      return { status: "unavailable" };
    }
  }
  async read(
    connection: Connection,
    identity: Identity,
    signal: AbortSignal,
  ): Promise<Result<unknown>> {
    const active = this.active;
    if (
      !active ||
      this.current(connection).status !== "ok" ||
      JSON.stringify(active.identity) !== JSON.stringify(identity)
    )
      return { status: "unavailable" };
    try {
      const response = await fetch(`${connection.authority}/_workspace/manifest`, {
        headers: { authorization: `Bearer ${active.token}` },
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
      });
      if (response.status === 401) {
        if (this.active === active) {
          this.deniedFingerprint = active.fingerprint;
          this.publish(null);
        }
        return { status: "unauthenticated" };
      }
      if (!response.ok) return { status: "unavailable" };
      const raw: unknown = await response.json();
      if (!raw || typeof raw !== "object" || !("apps" in raw) || !Array.isArray(raw.apps))
        return { status: "unreadable" };
      for (const app of raw.apps) {
        if (!app || typeof app !== "object" || typeof app.url !== "string")
          return { status: "unreadable" };
        const url = new URL(app.url);
        if (
          url.protocol !== "http:" ||
          !["127.0.0.1", "[::1]"].includes(url.hostname) ||
          url.username ||
          url.password ||
          url.hash
        )
          return { status: "unreadable" };
      }
      if (this.active !== active) return { status: "revoked" };
      return { status: "ok", value: raw };
    } catch {
      return { status: "unavailable" };
    }
  }
}
