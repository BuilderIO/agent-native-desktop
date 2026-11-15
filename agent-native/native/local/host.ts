import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import { LocalWorkspace } from "@agent-native/workspaces/local";
import { parseNativeManifest } from "../manifest.ts";
import { AudioInputOwner, type AudioInputState } from "../audio/owner.ts";
import { localNativeSocketParent } from "./socketPath.ts";

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
type Grant = { folder: string; appId: string; name: string };
type Saved = { grants: Grant[]; owner: Grant | null; enabled: boolean };
type Attachment = { local: LocalWorkspace; epoch: string; token: string; grants: Grant[] };
export function localAudioDeclarations(value: unknown, folder: string): Grant[] {
  if (!record(value) || !Array.isArray(value.apps))
    throw new Error("Unreadable local app manifest");
  const ids = new Set<string>();
  return value.apps.flatMap((app) => {
    if (!record(app) || typeof app.id !== "string" || !app.id)
      throw new Error("Invalid local app declaration");
    if (ids.has(app.id)) throw new Error("Duplicate local app declaration");
    ids.add(app.id);
    if (app.native === undefined) return [];
    const native = parseNativeManifest(app.native);
    if (native.uses.some((capability) => capability !== "audio.input@1"))
      throw new Error("Local native capability is not supported by this Desktop build");
    return native.uses.includes("audio.input@1")
      ? [{ folder, appId: app.id, name: typeof app.name === "string" ? app.name : app.id }]
      : [];
  });
}
function parseSaved(value: unknown): Saved {
  const grant = (v: unknown): v is Grant =>
    record(v) &&
    typeof v.folder === "string" &&
    NodePath.isAbsolute(v.folder) &&
    typeof v.appId === "string" &&
    typeof v.name === "string";
  if (
    !record(value) ||
    !Array.isArray(value.grants) ||
    !value.grants.every(grant) ||
    !(value.owner === null || grant(value.owner)) ||
    typeof value.enabled !== "boolean"
  )
    throw new Error("Unreadable local native preferences");
  return { grants: value.grants, owner: value.owner, enabled: value.enabled };
}
const sameGrant = (a: Grant, b: Grant) => a.folder === b.folder && a.appId === b.appId;

/** Only an explicitly connected, authenticated local workspace can receive a native grant. */
export class LocalNativeHost {
  private saved: Saved = { grants: [], owner: null, enabled: false };
  private attachments = new Map<string, Attachment>();
  private server: NodeNet.Server | undefined;
  private audio: Pick<AudioInputOwner, "request" | "close">;
  private state: AudioInputState | undefined;
  private issue: string | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private closed = false;
  private socket = "";
  private preferenceFile: string;
  private sockets = new Set<NodeNet.Socket>();
  private monitor: ReturnType<typeof setInterval> | undefined;
  private readonly options: {
    stateDir: string;
    executable: string;
    approve(app: Grant): Promise<boolean>;
    onState(state: AudioInputState | undefined, error: string | null, owner: string | null): void;
    audio?: Pick<AudioInputOwner, "request" | "close">;
  };
  constructor(options: {
    stateDir: string;
    executable: string;
    approve(app: Grant): Promise<boolean>;
    onState(state: AudioInputState | undefined, error: string | null, owner: string | null): void;
    audio?: Pick<AudioInputOwner, "request" | "close">;
  }) {
    this.options = options;
    this.preferenceFile = NodePath.join(options.stateDir, "local-native.json");
    this.audio =
      options.audio ??
      new AudioInputOwner({
        executable: options.executable,
        onState: (state) => {
          this.state = state;
          this.issue = null;
          this.draw();
        },
        onError: (error) => {
          this.issue = error.message;
          this.draw();
        },
      });
  }
  private draw() {
    this.options.onState(this.state, this.issue, this.saved.owner?.name ?? null);
  }
  private serial<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.queue.then(operation);
    this.queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }
  private async save() {
    const temporary = this.preferenceFile + "." + NodeCrypto.randomUUID();
    await NodeFSP.writeFile(temporary, JSON.stringify(this.saved), { mode: 0o600 });
    await NodeFSP.rename(temporary, this.preferenceFile);
  }
  async start() {
    try {
      this.saved = parseSaved(JSON.parse(await NodeFSP.readFile(this.preferenceFile, "utf8")));
    } catch (error) {
      if (!(record(error) && error.code === "ENOENT")) throw error;
    }
    const directory = await NodeFSP.mkdtemp(
      NodePath.join(localNativeSocketParent(NodeOS.tmpdir(), "/private/tmp"), "an-native-"),
    );
    await NodeFSP.chmod(directory, 0o700);
    this.socket = NodePath.join(directory, "bridge.sock");
    this.server = NodeNet.createServer((socket) => {
      this.sockets.add(socket);
      socket.setTimeout(10000, () => socket.destroy());
      socket.once("close", () => this.sockets.delete(socket));
      socket.on("error", () => socket.destroy());
      let size = 0;
      socket.on("data", (data) => {
        size += data.length;
        if (size > 4096) socket.destroy();
      });
      const lines = NodeReadline.createInterface({ input: socket });
      let handled = false;
      lines.on("line", (line) => {
        if (handled || line.length > 4096) {
          socket.destroy();
          return;
        }
        handled = true;
        void this.serial(async () => {
          try {
            const value = await this.invoke(JSON.parse(line));
            socket.end(JSON.stringify({ ok: true, value }) + "\n");
          } catch (error) {
            socket.end(
              JSON.stringify({
                ok: false,
                error: error instanceof Error ? error.message : String(error),
              }) + "\n",
            );
          }
        });
      });
      socket.once("close", () => lines.close());
    });
    await new Promise<void>((resolve, reject) => {
      this.server!.once("error", reject);
      this.server!.listen(this.socket, resolve);
    });
    await NodeFSP.chmod(this.socket, 0o600);
    this.monitor = setInterval(() => {
      void this.serial(() => this.verifyBackground());
    }, 5000);
    this.monitor.unref();
  }
  private async verifyBackground(): Promise<void> {
    const owner = this.saved.owner;
    if (this.closed || !this.saved.enabled || !owner) return;
    const entry = this.attachments.get(owner.folder);
    if (!entry) return;
    try {
      await this.invoke({
        token: entry.token,
        appId: owner.appId,
        capability: "audio.input@1",
        action: "status",
      });
    } catch (error) {
      try {
        this.state = await this.audio.request("set-enabled", false);
        this.saved.enabled = false;
        await this.save();
        await this.removeBridge(owner.folder, entry.token);
        entry.local.dispose();
        this.attachments.delete(owner.folder);
      } catch (cleanup) {
        this.issue = `Native microphone access failed: ${String(error)}; cleanup failed: ${String(cleanup)}`;
        this.draw();
        return;
      }
      this.issue = error instanceof Error ? error.message : String(error);
      this.draw();
    }
  }
  attach(folder: string, ask = false): Promise<void> {
    return this.serial(async () => {
      if (this.closed) throw new Error("Local native host closed");
      folder = await NodeFSP.realpath(folder);
      const local = new LocalWorkspace(folder);
      const connection = await local.refresh();
      if (connection.status !== "ok") {
        local.dispose();
        throw new Error("Local workspace unavailable");
      }
      const manifest = await local.read(
        connection.connection,
        connection.identity,
        new AbortController().signal,
      );
      if (manifest.status !== "ok") {
        local.dispose();
        throw new Error("Local workspace manifest unavailable");
      }
      const declarations = localAudioDeclarations(manifest.value, folder);
      const grants: Grant[] = [];
      try {
        for (const app of declarations) {
          const saved = this.saved.grants.some((item) => sameGrant(item, app));
          if (saved || (ask && (await this.options.approve(app)))) grants.push(app);
        }
        if (this.closed) throw new Error("Local native host closed");
        const verified = await local.refresh();
        if (verified.status !== "ok" || verified.identity.epoch !== connection.identity.epoch)
          throw new Error("Local workspace changed during approval");
        const previous = this.attachments.get(folder);
        if (
          previous &&
          previous.epoch === connection.identity.epoch &&
          previous.grants.length === grants.length &&
          previous.grants.every((item) => grants.some((grant) => sameGrant(item, grant)))
        ) {
          local.dispose();
          return;
        }
        if (grants.length === 0) {
          local.dispose();
          return;
        }
        const token = NodeCrypto.randomBytes(32).toString("hex");
        const old = this.attachments.get(folder);
        this.attachments.set(folder, { local, epoch: connection.identity.epoch, token, grants });
        old?.local.dispose();
        for (const grant of grants)
          if (!this.saved.grants.some((item) => sameGrant(item, grant)))
            this.saved.grants.push(grant);
        if (!this.saved.owner) this.saved.owner = grants[0] ?? null;
        await this.save();
        const metadata = NodePath.join(folder, ".agent-native");
        const stat = await NodeFSP.lstat(metadata);
        if (
          !stat.isDirectory() ||
          stat.isSymbolicLink() ||
          stat.uid !== process.getuid?.() ||
          (stat.mode & 0o077) !== 0
        )
          throw new Error("Local metadata directory must be private");
        const file = NodePath.join(metadata, "native-bridge.json");
        const temporary = file + "." + NodeCrypto.randomUUID();
        await NodeFSP.writeFile(temporary, JSON.stringify({ socket: this.socket, token }), {
          mode: 0o600,
          flag: "wx",
        });
        await NodeFSP.rename(temporary, file);
        if (
          this.saved.enabled &&
          this.saved.owner &&
          grants.some((grant) => this.saved.owner !== null && sameGrant(grant, this.saved.owner))
        ) {
          this.state = await this.audio.request("set-enabled", true);
          this.draw();
        } else {
          this.state = await this.audio.request("status");
          this.draw();
        }
      } catch (error) {
        local.dispose();
        this.attachments.delete(folder);
        throw error;
      }
    });
  }
  private async invoke(request: unknown): Promise<AudioInputState> {
    if (
      this.closed ||
      !record(request) ||
      typeof request.token !== "string" ||
      typeof request.appId !== "string" ||
      request.capability !== "audio.input@1" ||
      !["status", "set-enabled"].includes(String(request.action)) ||
      Object.keys(request).some(
        (key) => !["token", "appId", "capability", "action", "enabled"].includes(key),
      )
    )
      throw new Error("Invalid native request");
    const entry = [...this.attachments.values()].find((item) => item.token === request.token);
    const grant = entry?.grants.find((item) => item.appId === request.appId);
    if (!entry || !grant) throw new Error("Native capability denied");
    const current = await entry.local.refresh();
    if (current.status !== "ok" || current.identity.epoch !== entry.epoch) {
      if (this.saved.owner && sameGrant(this.saved.owner, grant)) {
        this.state = await this.audio.request("set-enabled", false);
        this.draw();
      }
      throw new Error("Local native grant revoked; reconnect the workspace");
    }
    const manifest = await entry.local.read(
      current.connection,
      current.identity,
      new AbortController().signal,
    );
    if (
      manifest.status !== "ok" ||
      !localAudioDeclarations(manifest.value, grant.folder).some((app) => sameGrant(app, grant))
    ) {
      if (this.saved.owner && sameGrant(this.saved.owner, grant)) {
        this.state = await this.audio.request("set-enabled", false);
        this.draw();
      }
      throw new Error("Native capability no longer declared");
    }
    if (request.action === "set-enabled") {
      if (typeof request.enabled !== "boolean") throw new Error("enabled must be a boolean");
      if (this.saved.enabled && this.saved.owner && !sameGrant(this.saved.owner, grant))
        throw new Error("Another local app owns the microphone lock");
      return this.apply(grant, request.enabled);
    }
    this.state = await this.audio.request("status");
    this.draw();
    return this.state;
  }
  private async apply(grant: Grant, enabled: boolean): Promise<AudioInputState> {
    const previous = this.saved;
    const state = await this.audio.request("set-enabled", enabled);
    this.saved = { ...this.saved, owner: grant, enabled };
    try {
      await this.save();
    } catch (error) {
      this.saved = previous;
      await this.audio.request("set-enabled", previous.enabled);
      throw error;
    }
    this.state = state;
    this.issue = null;
    this.draw();
    return state;
  }
  toggle(): Promise<void> {
    return this.serial(async () => {
      const grant = this.saved.owner;
      if (!grant) throw new Error("Open a permitted local app first");
      const entry = this.attachments.get(grant.folder);
      if (!entry?.grants.some((item) => sameGrant(item, grant)))
        throw new Error("Local native app unavailable");
      await this.invoke({
        token: entry.token,
        appId: grant.appId,
        capability: "audio.input@1",
        action: "set-enabled",
        enabled: !this.saved.enabled,
      });
    });
  }
  async revoke(): Promise<void> {
    await this.serial(async () => {
      this.state = await this.audio.request("set-enabled", false);
      this.saved = { grants: [], owner: null, enabled: false };
      await this.save();
      for (const [folder, entry] of this.attachments) {
        entry.local.dispose();
        await this.removeBridge(folder, entry.token);
      }
      this.attachments.clear();
      this.draw();
    });
  }
  private async removeBridge(folder: string, token: string) {
    const file = NodePath.join(folder, ".agent-native/native-bridge.json");
    try {
      const value: unknown = JSON.parse(await NodeFSP.readFile(file, "utf8"));
      if (record(value) && value.token === token) await NodeFSP.unlink(file);
    } catch (error) {
      if (!(record(error) && error.code === "ENOENT")) throw error;
    }
  }
  async close(): Promise<void> {
    this.closed = true;
    if (this.monitor) clearInterval(this.monitor);
    await this.queue;
    for (const socket of this.sockets) socket.destroy();
    await this.audio.close();
    if (this.server)
      await new Promise<void>((resolve, reject) =>
        this.server!.close((error) => (error ? reject(error) : resolve())),
      );
    for (const [folder, entry] of this.attachments) {
      entry.local.dispose();
      await this.removeBridge(folder, entry.token);
    }
    this.attachments.clear();
    if (this.socket) await NodeFSP.rm(NodePath.dirname(this.socket), { recursive: true });
  }
}
