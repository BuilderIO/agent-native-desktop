// @effect-diagnostics nodeBuiltinImport:off globalTimers:off - The main-process owner tracks session cookies and its runtime lifetime.
import * as Electron from "electron";
import * as NodeCrypto from "node:crypto";

// Scope comes from the registered main-owned session, not from the renderer.
export function createVoiceRuntimeOwner<T extends { dispose(): Promise<void> }>(options: {
  origin: string;
  session(): Electron.Session;
  create(scope: { workspaceId: string; accountId: string }, session: Electron.Session): Promise<T>;
  onInvalidated(): void;
}) {
  let generation = 0;
  let closed = false;
  let active: { runtime: T; key: string; session: Electron.Session } | undefined;
  let queue: Promise<void> = Promise.resolve();
  let retiring: Promise<void> = Promise.resolve();
  let watched: Electron.Session | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  const retire = (runtime: T) => {
    retiring = retiring.then(() => runtime.dispose());
    void retiring.catch(() => {});
    return retiring;
  };
  const stopWatch = () => {
    watched?.cookies.off("changed", changed);
    watched = undefined;
    if (timer) clearInterval(timer);
    timer = undefined;
  };
  const invalidate = () => {
    generation++;
    const old = active;
    active = undefined;
    stopWatch();
    if (old) {
      options.onInvalidated();
      void retire(old.runtime);
    }
  };
  const changed = (_event: Electron.Event, cookie: Electron.Cookie) => {
    if (cookie.httpOnly) invalidate();
  };
  async function scope(session: Electron.Session) {
    const before = generation;
    const response = await session.fetch(
      new URL("/_agent-native/auth/session", options.origin).href,
      {
        credentials: "include",
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(5000),
      },
    );
    if (!response.ok) throw new Error("Sign in to Voice first");
    const text = await response.text();
    if (text.length > 65536) throw new Error("Voice session unavailable");
    const data: unknown = JSON.parse(text);
    if (!data || typeof data !== "object") throw new Error("Voice session unavailable");
    const value = data as Record<string, unknown>;
    const accountId = value.userId ?? value.authUserId;
    const workspaceId = value.orgId;
    if (
      typeof accountId !== "string" ||
      !accountId ||
      accountId.length > 512 ||
      typeof workspaceId !== "string" ||
      !workspaceId ||
      workspaceId.length > 512
    )
      throw new Error("Open an authenticated Voice workspace first");
    const cookies = await session.cookies.get({ url: options.origin });
    const epoch = NodeCrypto.createHash("sha256")
      .update(
        JSON.stringify(
          cookies
            .filter((c) => c.httpOnly)
            .map((c) => [c.name, c.domain, c.path, c.value])
            .sort(),
        ),
      )
      .digest("hex");
    if (closed || before !== generation || options.session() !== session)
      throw new Error("Voice session changed");
    return {
      key: JSON.stringify([options.origin, workspaceId, accountId, epoch]),
      identity: { workspaceId, accountId },
    };
  }
  async function get(expectedKey?: string): Promise<T> {
    let result: T | undefined;
    const run = async () => {
      if (closed) throw new Error("Voice unavailable");
      let session: Electron.Session;
      let identity: Awaited<ReturnType<typeof scope>>;
      try {
        session = options.session();
        identity = await scope(session);
        if (expectedKey !== undefined && identity.key !== expectedKey)
          throw new Error("Voice session changed");
      } catch (error) {
        if (active) invalidate();
        throw error;
      }
      if (active && (active.key !== identity.key || active.session !== session)) {
        const old = active;
        active = undefined;
        stopWatch();
        generation++;
        options.onInvalidated();
        await retire(old.runtime);
      }
      if (active) {
        result = active.runtime;
        return;
      }
      await retiring;
      const expected = generation;
      const runtime = await options.create(identity.identity, session);
      watched = session;
      session.cookies.on("changed", changed);
      let latest: Awaited<ReturnType<typeof scope>>;
      try {
        latest = await scope(session);
      } catch (error) {
        stopWatch();
        await retire(runtime);
        throw error;
      }
      if (
        closed ||
        expected !== generation ||
        options.session() !== session ||
        latest.key !== identity.key
      ) {
        stopWatch();
        await retire(runtime);
        throw new Error("Voice session changed");
      }
      active = { runtime, key: identity.key, session };
      timer = setInterval(() => {
        const current = active;
        if (!current) return;
        void scope(current.session)
          .then((next) => {
            if (active === current && next.key !== current.key) invalidate();
          })
          .catch(() => {
            if (active === current) invalidate();
          });
      }, 2000);
      timer.unref();
      result = runtime;
    };
    const pending = queue.then(run);
    queue = pending.then(
      () => {},
      () => {},
    );
    await pending;
    if (!result) throw new Error("Voice unavailable");
    return result;
  }
  return {
    get,
    async authorize(signal: AbortSignal) {
      signal.throwIfAborted();
      const owner = await scope(options.session());
      signal.throwIfAborted();
      return { key: owner.key, scope: owner.identity };
    },
    invalidate,
    async retire(runtime: T) {
      if (active?.runtime === runtime) invalidate();
      await retiring;
    },
    async suspend() {
      invalidate();
      await retiring;
    },
    async dispose() {
      closed = true;
      invalidate();
      await queue;
      await retiring;
    },
  };
}
