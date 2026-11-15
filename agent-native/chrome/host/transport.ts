import * as NodeCrypto from "node:crypto";
import * as NodeNet from "node:net";

export type Context = Readonly<{
  authority: string;
  workspace: string;
  accountEpoch: string;
  revocation: number;
}>;
export type RunContext = Readonly<{
  connection: { authority: string; workspaceId: string };
  identity: {
    authority: string;
    workspaceId: string;
    principalId: string;
    epoch: string;
    revocation: string;
  };
  sessionId: string;
  runId: string;
  target: string;
  bridge: Context;
}>;
export type Result<T> =
  | { status: "ok"; value: T }
  | { status: "unavailable" | "unauthenticated" | "revoked" };
// Invocation is a host-owned handle, never a value decoded from the peer.
export interface TrustedBroker<I> {
  resolve(invocation: I): Result<RunContext> | Promise<Result<RunContext>>;
  isCurrent(invocation: I): boolean;
  subscribe(listener: () => void): () => void;
}
export interface Bridge {
  begin(context: Context): Promise<string>;
  accept(
    response: { nonce: string; context: Context; chatPath: string; expiresAt: number },
    senderOrigin: string,
  ): Promise<boolean>;
  pushInventory(raw: unknown, context: Context): Promise<boolean>;
  control?(payload: unknown, context: Context): Promise<unknown>;
  revoke(): Promise<void>;
}
const MAX = 64 * 1024;
const TTL = 30_000;
const SESSION_TTL = 120_000;
const random = () => NodeCrypto.randomBytes(32).toString("hex");
const mac = (secret: Buffer, ...fields: unknown[]) =>
  NodeCrypto.createHmac("sha256", secret).update(JSON.stringify(fields)).digest("hex");
const equal = (a: unknown, b: string) =>
  typeof a === "string" &&
  /^[0-9a-f]{64}$/.test(a) &&
  NodeCrypto.timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
function validPeer(peer: string): boolean {
  return /^chrome-extension:\/\/[a-p]{32}\/$/.test(peer);
}
function validRun(c: RunContext): boolean {
  try {
    return (
      !!c &&
      new URL(c.connection.authority).origin === c.connection.authority &&
      c.connection.authority === c.identity.authority &&
      c.connection.workspaceId === c.identity.workspaceId &&
      c.bridge.authority === c.connection.authority &&
      c.bridge.workspace === c.connection.workspaceId &&
      c.bridge.accountEpoch === c.identity.epoch &&
      Number.isSafeInteger(c.bridge.revocation) &&
      c.bridge.revocation >= 0 &&
      [
        c.connection.workspaceId,
        c.identity.principalId,
        c.identity.epoch,
        c.identity.revocation,
        c.sessionId,
        c.runId,
        c.target,
      ].every((x) => typeof x === "string" && x.length > 0 && x.length <= 256)
    );
  } catch {
    return false;
  }
}
class Framed {
  private buffer = Buffer.alloc(0);
  private listeners = new Set<(v: unknown) => void>();
  private backlog: unknown[] = [];
  readonly socket: NodeNet.Socket;
  constructor(socket: NodeNet.Socket) {
    this.socket = socket;
    socket.on("error", () => socket.destroy());
    socket.on("data", (data: Buffer) => {
      if (this.buffer.length + data.length > MAX + 4) {
        socket.destroy();
        return;
      }
      this.buffer = Buffer.concat([this.buffer, data]);
      while (this.buffer.length >= 4) {
        const size = this.buffer.readUInt32BE(0);
        if (!size || size > MAX) {
          socket.destroy();
          return;
        }
        if (this.buffer.length < 4 + size) return;
        const body = this.buffer.subarray(4, 4 + size);
        this.buffer = this.buffer.subarray(4 + size);
        try {
          const value: unknown = JSON.parse(body.toString("utf8"));
          this.emit(value);
        } catch {
          socket.destroy();
          return;
        }
      }
    });
  }
  private emit(value: unknown): void {
    if (!this.listeners.size) {
      if (this.backlog.length >= 16) this.socket.destroy();
      else this.backlog.push(value);
      return;
    }
    for (const listener of this.listeners) listener(value);
  }
  on(fn: (v: unknown) => void): () => void {
    this.listeners.add(fn);
    queueMicrotask(() => {
      if (this.socket.destroyed) return;
      for (const value of this.backlog.splice(0)) this.emit(value);
    });
    return () => this.listeners.delete(fn);
  }
  send(value: unknown): void {
    const body = Buffer.from(JSON.stringify(value));
    if (!body.length || body.length > MAX) throw new Error("Frame too large");
    const header = Buffer.alloc(4);
    header.writeUInt32BE(body.length);
    this.socket.write(Buffer.concat([header, body]));
  }
}
function waitFrame(f: Framed, timeout: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error("Timeout")), timeout);
    const off = f.on((v) => finish(null, v));
    const closed = () => finish(new Error("Disconnected"));
    f.socket.once("close", closed);
    function finish(error: Error | null, v?: unknown) {
      clearTimeout(timer);
      off();
      f.socket.off("close", closed);
      if (error) reject(error);
      else resolve(v);
    }
  });
}
function key(secret: Buffer): void {
  if (secret.length !== 32) throw new Error("A 32-byte peer secret is required");
}

// The secret must be provisioned by a trusted native-host adapter, per exact extension origin.
export async function acceptHost<I>(
  socket: NodeNet.Socket,
  peerSecrets: ReadonlyMap<string, Buffer>,
  broker: TrustedBroker<I> | undefined,
  invocation: I,
): Promise<Result<HostSession<I>>> {
  if (!broker) {
    socket.destroy();
    return { status: "unavailable" };
  }
  let initial: Result<RunContext>;
  try {
    initial = await broker.resolve(invocation);
  } catch {
    socket.destroy();
    return { status: "unavailable" };
  }
  if (initial.status !== "ok" || !validRun(initial.value) || !broker.isCurrent(invocation)) {
    socket.destroy();
    return { status: initial.status === "ok" ? "unauthenticated" : initial.status };
  }
  const f = new Framed(socket);
  const nonce = random();
  const issued = Date.now();
  try {
    f.send({ type: "challenge", nonce, issued });
    const hello = await waitFrame(f, TTL);
    if (
      !object(hello) ||
      hello.type !== "hello" ||
      typeof hello.peer !== "string" ||
      !validPeer(hello.peer) ||
      typeof hello.clientNonce !== "string" ||
      !/^[0-9a-f]{64}$/.test(hello.clientNonce) ||
      Date.now() - issued > TTL ||
      Date.now() < issued
    )
      throw new Error("Invalid hello");
    const secret = peerSecrets.get(hello.peer);
    if (!secret) throw new Error("Unknown peer");
    key(secret);
    if (!equal(hello.proof, mac(secret, "client", nonce, issued, hello.peer, hello.clientNonce)))
      throw new Error("Invalid proof");
    const verified = await broker.resolve(invocation);
    if (
      verified.status !== "ok" ||
      !broker.isCurrent(invocation) ||
      JSON.stringify(verified.value) !== JSON.stringify(initial.value)
    )
      throw new Error("Revoked handshake");
    const sessionId = random();
    const expires = Date.now() + SESSION_TTL;
    f.send({
      type: "welcome",
      sessionId,
      expires,
      proof: mac(
        secret,
        "server",
        nonce,
        issued,
        hello.peer,
        hello.clientNonce,
        sessionId,
        expires,
      ),
    });
    return {
      status: "ok",
      value: new HostSession(f, secret, sessionId, expires, broker, invocation, initial.value),
    };
  } catch {
    socket.destroy();
    return { status: "unauthenticated" };
  }
}
export class HostSession<I> {
  private seq = 0;
  private closed = false;
  private pending: ((value: unknown) => void) | null = null;
  private unsubscribe: () => void;
  private timer: ReturnType<typeof setTimeout>;
  private off: () => void;
  private queue: Promise<unknown> = Promise.resolve();
  private f: Framed;
  private secret: Buffer;
  private id: string;
  private expires: number;
  private broker: TrustedBroker<I>;
  private invocation: I;
  private initial: RunContext;
  constructor(
    f: Framed,
    secret: Buffer,
    id: string,
    expires: number,
    broker: TrustedBroker<I>,
    invocation: I,
    initial: RunContext,
  ) {
    this.f = f;
    this.secret = secret;
    this.id = id;
    this.expires = expires;
    this.broker = broker;
    this.invocation = invocation;
    this.initial = initial;
    this.off = f.on((value) => {
      const p = this.pending;
      if (p) {
        this.pending = null;
        p(value);
      } else this.close();
    });
    f.socket.once("close", () => this.close());
    this.unsubscribe = broker.subscribe(() => {
      this.close();
    });
    this.timer = setTimeout(() => this.close(), Math.max(0, expires - Date.now()));
    void this.current().then((current) => {
      if (!current) this.close();
    });
  }
  private async current(): Promise<boolean> {
    try {
      const r = await this.broker.resolve(this.invocation);
      return (
        r.status === "ok" &&
        validRun(r.value) &&
        this.broker.isCurrent(this.invocation) &&
        JSON.stringify(r.value) === JSON.stringify(this.initial)
      );
    } catch {
      return false;
    }
  }
  scope(): Readonly<{ target: string; context: Context }> {
    return Object.freeze({
      target: this.initial.target,
      context: Object.freeze({ ...this.initial.bridge }),
    });
  }
  close(): void {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.timer);
    this.unsubscribe();
    this.off();
    const p = this.pending;
    this.pending = null;
    p?.(null);
    this.f.socket.destroy();
  }
  private call(op: string, payload: unknown): Promise<Result<unknown>> {
    const run = async (): Promise<Result<unknown>> => {
      if (this.closed || Date.now() >= this.expires || !(await this.current()) || this.closed) {
        this.close();
        return { status: "revoked" };
      }
      const seq = ++this.seq;
      const body = { op, payload, context: this.initial.bridge };
      const response = new Promise<unknown>((resolve) => {
        this.pending = resolve;
      });
      try {
        this.f.send({
          type: "request",
          seq,
          body,
          proof: mac(this.secret, "request", this.id, seq, body),
        });
      } catch {
        this.close();
        return { status: "unavailable" };
      }
      const v = await response;
      if (this.closed || !(await this.current()) || this.closed) {
        this.close();
        return { status: "revoked" };
      }
      if (
        !object(v) ||
        v.type !== "response" ||
        v.seq !== seq ||
        !equal(v.proof, mac(this.secret, "response", this.id, seq, v.value))
      ) {
        this.close();
        return { status: "unauthenticated" };
      }
      return { status: "ok", value: v.value };
    };
    const next = this.queue.then(run);
    this.queue = next;
    return next;
  }
  begin() {
    return this.call("begin", null);
  }
  accept(nonce: string, chatPath: string, expiresAt: number) {
    return this.call("accept", { nonce, chatPath, expiresAt });
  }
  control(payload: unknown) {
    return this.call("control", payload);
  }
  inventory(apps: unknown) {
    return this.call("inventory", apps);
  }
}

// The extension-side adapter invokes the existing HostBridge only after mutual proof.
export async function connectBridge(
  socket: NodeNet.Socket,
  peer: string,
  secret: Buffer,
  bridge: Bridge,
): Promise<void> {
  key(secret);
  if (!validPeer(peer)) throw new Error("Invalid peer");
  const f = new Framed(socket);
  let ended = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    if (ended) return;
    ended = true;
    if (timer) clearTimeout(timer);
    socket.destroy();
    void bridge.revoke();
  };
  socket.once("close", stop);
  socket.on("error", stop);
  try {
    const challenge = await waitFrame(f, TTL);
    if (
      !object(challenge) ||
      challenge.type !== "challenge" ||
      typeof challenge.nonce !== "string" ||
      !/^[0-9a-f]{64}$/.test(challenge.nonce) ||
      typeof challenge.issued !== "number" ||
      Date.now() < challenge.issued ||
      Date.now() - challenge.issued > TTL
    )
      throw new Error("Invalid challenge");
    const clientNonce = random();
    f.send({
      type: "hello",
      peer,
      clientNonce,
      proof: mac(secret, "client", challenge.nonce, challenge.issued, peer, clientNonce),
    });
    const welcome = await waitFrame(f, TTL);
    if (
      !object(welcome) ||
      welcome.type !== "welcome" ||
      typeof welcome.sessionId !== "string" ||
      !/^[0-9a-f]{64}$/.test(welcome.sessionId) ||
      typeof welcome.expires !== "number" ||
      welcome.expires <= Date.now() ||
      welcome.expires > Date.now() + SESSION_TTL ||
      !equal(
        welcome.proof,
        mac(
          secret,
          "server",
          challenge.nonce,
          challenge.issued,
          peer,
          clientNonce,
          welcome.sessionId,
          welcome.expires,
        ),
      )
    )
      throw new Error("Invalid welcome");
    const id = welcome.sessionId;
    const expires = welcome.expires;
    let seq = 0;
    let queue = Promise.resolve();
    let busy = false;
    timer = setTimeout(stop, expires - Date.now());
    f.on((value) => {
      if (busy) {
        stop();
        return;
      }
      busy = true;
      queue = queue
        .then(async () => {
          if (
            ended ||
            Date.now() >= expires ||
            !object(value) ||
            value.type !== "request" ||
            value.seq !== seq + 1 ||
            !object(value.body) ||
            !equal(value.proof, mac(secret, "request", id, value.seq, value.body))
          ) {
            stop();
            return;
          }
          seq++;
          const b = value.body;
          const c = b.context;
          if (
            !object(c) ||
            typeof c.authority !== "string" ||
            typeof c.workspace !== "string" ||
            typeof c.accountEpoch !== "string" ||
            typeof c.revocation !== "number"
          ) {
            stop();
            return;
          }
          const context: Context = {
            authority: c.authority,
            workspace: c.workspace,
            accountEpoch: c.accountEpoch,
            revocation: c.revocation,
          };
          let result: unknown;
          if (b.op === "begin") result = await bridge.begin(context);
          else if (
            b.op === "accept" &&
            object(b.payload) &&
            typeof b.payload.nonce === "string" &&
            typeof b.payload.chatPath === "string" &&
            typeof b.payload.expiresAt === "number"
          )
            result = await bridge.accept(
              {
                nonce: b.payload.nonce,
                context,
                chatPath: b.payload.chatPath,
                expiresAt: b.payload.expiresAt,
              },
              context.authority,
            );
          else if (b.op === "inventory")
            result = await bridge.pushInventory({ context, apps: b.payload }, context);
          else if (b.op === "control" && bridge.control)
            result = await bridge.control(b.payload, context);
          else {
            stop();
            return;
          }
          if (!ended && Date.now() < expires)
            f.send({
              type: "response",
              seq,
              value: result,
              proof: mac(secret, "response", id, seq, result),
            });
        })
        .catch(stop)
        .finally(() => {
          busy = false;
        });
    });
  } catch (error) {
    stop();
    throw error;
  }
}
