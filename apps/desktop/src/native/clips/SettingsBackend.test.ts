// oxlint-disable effecttsgo/node-builtin-import -- Private local settings fixtures.
import { test, vi } from "vite-plus/test";
import * as NodeAssert from "node:assert/strict";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { createSettingsBackend, safeFeatureConfig, SettingsError } from "./SettingsBackend.ts";
const syncFailure = vi.hoisted(() => ({ target: "" as "" | "file" | "directory" }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...fs,
    open: async (...args: Parameters<typeof fs.open>) => {
      const handle = await fs.open(...args);
      const isFile = String(args[0]).endsWith(".tmp");
      const isDirectory = String(args[0]).endsWith("clips-recorder") && args[1] === "r";
      return new Proxy(handle, {
        get(target, prop) {
          if (
            prop === "sync" &&
            ((isFile && syncFailure.target === "file") ||
              (isDirectory && syncFailure.target === "directory"))
          ) {
            return async () => {
              throw new Error("injected sync failure");
            };
          }
          const value = Reflect.get(target, prop, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    },
  };
});
function fixture() {
  const listeners = new Set<
      (event: unknown, cookie: { domain?: string; httpOnly?: boolean }) => void
    >(),
    calls: { url: string; init: RequestInit | undefined }[] = [];
  let responder: (path: string, init?: RequestInit) => Promise<unknown> = async (path) =>
    path.includes("/auth/session")
      ? { email: "steve@example.test", userId: "u" }
      : { result: { values: { demo: true } } };
  const session = {
    cookies: {
      on: (
        _e: "changed",
        fn: (event: unknown, cookie: { domain?: string; httpOnly?: boolean }) => void,
      ) => listeners.add(fn),
      removeListener: (
        _e: "changed",
        fn: (event: unknown, cookie: { domain?: string; httpOnly?: boolean }) => void,
      ) => listeners.delete(fn),
    },
    fetch: async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      const v = await responder(url, init);
      return v instanceof Response ? v : Response.json(v);
    },
  };
  return {
    session,
    calls,
    change: () => {
      for (const fn of listeners)
        fn(null, { domain: "beta.clips.agent-native.com", httpOnly: true });
    },
    setResponder: (fn: typeof responder) => (responder = fn),
    listenerCount: () => listeners.size,
  };
}
const rejectsCode = (promise: Promise<unknown>, code: string) =>
  NodeAssert.rejects(
    promise,
    (e: unknown) =>
      e instanceof Error && "code" in e && e.code === code && !e.message.includes("secret"),
  );
test("preference persistence is constrained, serial and never stores credentials", async () => {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "clips-test-"));
  try {
    const f = fixture();
    const b = createSettingsBackend({
      stateDir: dir,
      session: () => f.session,
      isCurrent: () => true,
      openSignIn: async () => {},
    });
    await Promise.all([
      b.setPreference("hideWhenInactive", true),
      b.setPreference("captureMode", "region"),
    ]);
    NodeAssert.deepEqual(await b.readPreferences(), {
      hideWhenInactive: true,
      captureMode: "region",
    });
    await rejectsCode(b.setPreference("password" as never, "secret"), "invalid");
    NodeAssert.equal(
      (
        await NodeFSP.readFile(NodePath.join(dir, "clips-recorder", "settings.json"), "utf8")
      ).includes("secret"),
      false,
    );
    await rejectsCode(b.setPreference("recordShortcut", "Cmd+Q"), "unavailable");
  } finally {
    await NodeFSP.rm(dir, { recursive: true, force: true });
  }
});
test("Labs actions are allowlisted and fence identity and account cookies", async () => {
  const f = fixture();
  const b = createSettingsBackend({
    stateDir: "/unused",
    session: () => f.session,
    isCurrent: () => true,
    openSignIn: async () => {},
  });
  NodeAssert.deepEqual(await b.getLabs(), { values: { demo: true } });
  NodeAssert.equal(
    f.calls[1]!.url,
    "https://beta.clips.agent-native.com/_agent-native/actions/get-lab-states",
  );
  NodeAssert.equal(f.listenerCount(), 0);
  f.setResponder(async (url) => {
    if (url.includes("/actions/")) {
      f.change();
      return { result: { values: {} } };
    }
    return { email: "steve@example.test", userId: "u" };
  });
  await rejectsCode(b.setLab("clips.meetings", true), "outcome_uncertain");
  NodeAssert.equal(f.listenerCount(), 0);
});
test("refusals do not retry or leak backend messages", async () => {
  const f = fixture();
  f.setResponder(async (url) =>
    url.includes("/actions/")
      ? Response.json({ error: "secret denied" }, { status: 403 })
      : { email: "steve@example.test" },
  );
  const b = createSettingsBackend({
    stateDir: "/unused",
    session: () => f.session,
    isCurrent: () => true,
    openSignIn: async () => {},
  });
  await rejectsCode(b.getLabs(), "refused");
  NodeAssert.equal(f.calls.filter((c) => c.url.includes("/actions/")).length, 1);
});
test("sign-in failures carry the server's own text while actions stay sanitised", async () => {
  const f = fixture();
  f.setResponder(async (url) => {
    if (url.includes("/auth/login"))
      return Response.json({ error: "Incorrect password. Try again." }, { status: 401 });
    if (url.includes("/actions/"))
      return Response.json({ error: "secret denied" }, { status: 403 });
    return { email: "steve@example.test" };
  });
  const b = createSettingsBackend({
    stateDir: "/unused",
    session: () => f.session,
    isCurrent: () => true,
    openSignIn: async () => {},
  });
  // Source app.tsx:6224 surfaces the server's json.error for a rejected password.
  await NodeAssert.rejects(
    b.password("steve@example.test", "wrong"),
    (e: unknown) =>
      e instanceof SettingsError &&
      e.code === "refused" &&
      e.message === "Incorrect password. Try again.",
  );
  // Actions keep the port's deliberate sanitisation (see the refusal test above).
  await NodeAssert.rejects(
    b.getLabs(),
    (e: unknown) =>
      e instanceof SettingsError && e.code === "refused" && !e.message.includes("secret"),
  );
});
test("a verification reply that cannot be read uses the source's own sentence", async () => {
  const f = fixture();
  f.setResponder(async (url) =>
    url.includes("/two-factor/verify")
      ? Response.json({ ok: false }, { status: 200 })
      : { email: "steve@example.test" },
  );
  const b = createSettingsBackend({
    stateDir: "/unused",
    session: () => f.session,
    isCurrent: () => true,
    openSignIn: async () => {},
    validateAuthToken: async () => {},
    acceptAuthToken: async () => {},
  });
  // Source app.tsx:6174/6184: a malformed verification reply gets its own sentence.
  await NodeAssert.rejects(
    b.verify("steve@example.test", "secret", "123456"),
    (e: unknown) =>
      e instanceof SettingsError &&
      e.code === "invalid_response" &&
      e.message === "Couldn't complete verification. Try signing in again." &&
      e.serverMessage === "Couldn't complete verification. Try signing in again.",
  );
});
test("a refused password sign-in without server text uses the source's sentence", async () => {
  const f = fixture();
  f.setResponder(async (url) =>
    url.includes("/auth/login")
      ? Response.json({}, { status: 401 })
      : { email: "steve@example.test" },
  );
  const b = createSettingsBackend({
    stateDir: "/unused",
    session: () => f.session,
    isCurrent: () => true,
    openSignIn: async () => {},
  });
  // Source app.tsx:6224: a refused password sign-in falls back to this sentence.
  await NodeAssert.rejects(
    b.password("steve@example.test", "wrong"),
    (e: unknown) =>
      e instanceof SettingsError &&
      e.code === "refused" &&
      e.message === "Couldn't sign you in. Check your email and password." &&
      e.serverMessage === "Couldn't sign you in. Check your email and password.",
  );
});
test("non-auth failures expose no server text so the renderer's copy stays authoritative", async () => {
  const f = fixture();
  f.setResponder(async (url) =>
    url.includes("/actions/")
      ? Response.json({ error: "secret denied" }, { status: 403 })
      : { email: "steve@example.test" },
  );
  const b = createSettingsBackend({
    stateDir: "/unused",
    session: () => f.session,
    isCurrent: () => true,
    openSignIn: async () => {},
  });
  await NodeAssert.rejects(
    b.getLabs(),
    (e: unknown) =>
      e instanceof SettingsError &&
      e.code === "refused" &&
      e.serverMessage === undefined &&
      !e.message.includes("secret"),
  );
});
test("session replacement after response invalidates transaction", async () => {
  const f = fixture(),
    other = fixture();
  let selected = f.session;
  f.setResponder(async (url) => {
    if (url.includes("/actions/")) selected = other.session;
    return url.includes("/auth/session") ? { email: "steve@example.test" } : { result: {} };
  });
  const b = createSettingsBackend({
    stateDir: "/unused",
    session: () => selected,
    isCurrent: () => true,
    openSignIn: async () => {},
  });
  await rejectsCode(b.getLabs(), "session_changed");
});
test("password authenticates exact source endpoint and verifies intended identity", async () => {
  const f = fixture();
  f.setResponder(async (url) =>
    url.includes("/auth/login") ? { token: "secret" } : { email: "steve@example.test" },
  );
  let tokenAccepted = false;
  const b = createSettingsBackend({
    stateDir: "/unused",
    session: () => f.session,
    isCurrent: () => true,
    openSignIn: async () => {},
    validateAuthToken: async (_s, _token, email) => {
      if (email !== "steve@example.test") throw new SettingsError("session_changed");
    },
    acceptAuthToken: async (s, token) => {
      NodeAssert.equal(s, f.session);
      NodeAssert.equal(token, "secret");
      tokenAccepted = true;
    },
  });
  NodeAssert.equal(await b.password("steve@example.test", "secret"), "signed-in");
  NodeAssert.equal(tokenAccepted, true);
  NodeAssert.equal(f.calls[0]!.url, "https://beta.clips.agent-native.com/_agent-native/auth/login");
  await rejectsCode(b.password("other@example.test", "secret"), "session_changed");
});
test("uses the app-prefixed actions and root auth with a Labs-style service base", async () => {
  const f = fixture();
  f.setResponder(async (url) =>
    url.includes("/auth/login") ? { token: "secret" } : { email: "steve@example.test" },
  );
  const b = createSettingsBackend({
    stateDir: "/unused",
    serviceBaseUrl: "https://labs.agent-native.com/clips",
    session: () => f.session,
    isCurrent: () => true,
    openSignIn: async () => {},
    validateAuthToken: async () => {},
    acceptAuthToken: async () => {},
  });
  NodeAssert.equal(await b.password("steve@example.test", "secret"), "signed-in");
  NodeAssert.equal(
    f.calls.find((call) => call.url.includes("/auth/login"))?.url,
    "https://labs.agent-native.com/_agent-native/auth/login",
  );
  f.setResponder(async (url) =>
    url.includes("/auth/session")
      ? { email: "steve@example.test" }
      : { result: { values: { demo: true } } },
  );
  NodeAssert.deepEqual(await b.getLabs(), { values: { demo: true } });
  NodeAssert.equal(
    f.calls.find((call) => call.url.includes("/actions/get-lab-states"))?.url,
    "https://labs.agent-native.com/clips/_agent-native/actions/get-lab-states",
  );
});
test("magic exchange keeps verifier private and rejects wrong identity", async () => {
  const f = fixture();
  f.setResponder(async (url) =>
    url.includes("/magic-link")
      ? { flowId: "flow", verifier: "secret" }
      : url.includes("/desktop-exchange")
        ? { token: "secret" }
        : { email: "other@example.test" },
  );
  let accepted = 0;
  const b = createSettingsBackend({
    stateDir: "/unused",
    session: () => f.session,
    isCurrent: () => true,
    openSignIn: async () => {},
    validateAuthToken: async () => {
      throw new SettingsError("session_changed");
    },
    acceptAuthToken: async () => {
      accepted++;
    },
  });
  await b.magicLink("steve@example.test");
  await rejectsCode(b.exchangeMagicLink(), "session_changed");
  NodeAssert.equal(accepted, 0);
  NodeAssert.equal(
    new Headers(f.calls[1]!.init!.headers).get("X-Agent-Native-Desktop-Verifier"),
    "secret",
  );
});
test("native unsupported and unapproved origin fail closed; invalid config never dispatches", async () => {
  const f = fixture();
  let calls = 0;
  const b = createSettingsBackend({
    stateDir: "/unused",
    session: () => f.session,
    isCurrent: () => true,
    openSignIn: async () => {},
    native: async () => {
      calls++;
    },
  });
  await rejectsCode(b.requestOrigin("https://example.test"), "approval_required");
  await rejectsCode(
    b.native("set_feature_config", { config: { voiceCleanupEnabled: "yes" } }),
    "invalid",
  );
  await rejectsCode(b.native("invented" as never, {}), "invalid");
  NodeAssert.equal(calls, 0);
  await rejectsCode(b.saveProviderKey("gemini", "secret"), "unavailable");
});

test("cookie change during shortcut registration aborts and restores previous registration", async () => {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "clips-test-"));
  try {
    const f = fixture();
    const registrations: string[] = [];
    const b = createSettingsBackend({
      stateDir: dir,
      session: () => f.session,
      isCurrent: () => true,
      openSignIn: async () => {},
      registerShortcut: async (_key, value) => {
        registrations.push(value);
        if (value) f.change();
      },
    });
    await rejectsCode(b.setPreference("recordShortcut", "Cmd+Q"), "session_changed");
    NodeAssert.deepEqual(registrations, ["Cmd+Q", ""]);
    NodeAssert.deepEqual(await b.readPreferences(), {});
  } finally {
    await NodeFSP.rm(dir, { recursive: true, force: true });
  }
});
test("two-factor validates response and verifies the resulting identity", async () => {
  const f = fixture();
  f.setResponder(async (url) =>
    url.includes("/two-factor/verify")
      ? { ok: true, token: "secret" }
      : { email: "steve@example.test" },
  );
  const b = createSettingsBackend({
    stateDir: "/unused",
    session: () => f.session,
    isCurrent: () => true,
    openSignIn: async () => {},
    validateAuthToken: async () => {},
    acceptAuthToken: async () => {},
  });
  await rejectsCode(b.verify("steve@example.test", "secret", "bad"), "invalid");
  await b.verify("steve@example.test", "secret", "123456");
  NodeAssert.equal(
    f.calls[0]!.url,
    "https://beta.clips.agent-native.com/_agent-native/auth/two-factor/verify",
  );
});
test("signed-out verification does not claim success when session remains active", async () => {
  const f = fixture();
  f.setResponder(async (url) =>
    url.includes("/auth/logout") ? Response.json({ ok: true }) : { email: "steve@example.test" },
  );
  const b = createSettingsBackend({
    stateDir: "/unused",
    session: () => f.session,
    isCurrent: () => true,
    openSignIn: async () => {},
  });
  await rejectsCode(b.signOut(), "operation_failed");
  NodeAssert.equal(f.calls.length, 2);
});

test("preference write failure leaves prior private state and removes temporary files", async () => {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "clips-test-"));
  try {
    const f = fixture();
    const b = createSettingsBackend({
      stateDir: dir,
      session: () => f.session,
      isCurrent: () => true,
      openSignIn: async () => {},
    });
    await b.setPreference("captureMode", "region");
    const prefs = NodePath.join(dir, "clips-recorder", "settings.json");
    const before = await NodeFSP.readFile(prefs, "utf8");
    await NodeFSP.chmod(NodePath.dirname(prefs), 0o500);
    try {
      await rejectsCode(b.setPreference("captureMode", "screen"), "operation_failed");
    } finally {
      await NodeFSP.chmod(NodePath.dirname(prefs), 0o700);
    }
    NodeAssert.equal(await NodeFSP.readFile(prefs, "utf8"), before);
    NodeAssert.deepEqual(await NodeFSP.readdir(NodePath.dirname(prefs)), ["settings.json"]);
    NodeAssert.equal((await NodeFSP.stat(prefs)).mode & 0o777, 0o600);
  } finally {
    await NodeFSP.rm(dir, { recursive: true, force: true });
  }
});

test("an invalidated binding cannot issue a request", async () => {
  const f = fixture();
  const b = createSettingsBackend({
    stateDir: "/unused",
    session: () => f.session,
    isCurrent: () => false,
    openSignIn: async () => {},
  });
  await rejectsCode(b.getLabs(), "session_changed");
  NodeAssert.equal(f.calls.length, 0);
});

test("token responses require a secure token acceptor before session verification", async () => {
  const f = fixture();
  f.setResponder(async (url) =>
    url.includes("/auth/login") ? { token: "secret" } : { email: "steve@example.test" },
  );
  let accepted = 0;
  const b = createSettingsBackend({
    stateDir: "/unused",
    session: () => f.session,
    isCurrent: () => true,
    openSignIn: async () => {},
    acceptAuthToken: async () => {
      accepted++;
    },
  });
  await rejectsCode(b.password("steve@example.test", "secret"), "unavailable");
  NodeAssert.equal(f.calls.length, 1);
  NodeAssert.equal(accepted, 0);
});

test("cancelled or superseded magic exchange never accepts its token", async () => {
  for (const cancel of ["cancel", "password", "browser"] as const) {
    const f = fixture();
    let release!: (value: unknown) => void;
    let started!: () => void;
    const waiting = new Promise<void>((resolve) => (started = resolve));
    f.setResponder(async (url) => {
      if (url.includes("/desktop-exchange")) {
        started();
        return new Promise((resolve) => (release = resolve));
      }
      if (url.includes("/magic-link")) return { flowId: "flow", verifier: "secret" };
      if (url.includes("/auth/login")) return { twoFactorRedirect: true };
      return { email: "steve@example.test" };
    });
    let accepted = 0;
    const b = createSettingsBackend({
      stateDir: "/unused",
      session: () => f.session,
      isCurrent: () => true,
      openSignIn: async () => {},
      acceptAuthToken: async () => {
        accepted++;
      },
    });
    await b.magicLink("steve@example.test");
    const exchange = b.exchangeMagicLink();
    await waiting;
    if (cancel === "cancel") await b.cancelMagicLink();
    if (cancel === "password") await b.password("steve@example.test", "secret");
    if (cancel === "browser") await b.openBrowserSignIn();
    release({ token: "secret" });
    await rejectsCode(exchange, "session_changed");
    NodeAssert.equal(accepted, 0);
  }
});

test("shortcut errors retain their code and revoked hosts never restore shortcuts", async () => {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "clips-test-"));
  try {
    const f = fixture();
    let active = true;
    const values: string[] = [];
    const b = createSettingsBackend({
      stateDir: dir,
      session: () => f.session,
      isCurrent: () => active,
      openSignIn: async () => {},
      registerShortcut: async (_key, value) => {
        values.push(value);
        if (value === "bad") throw new SettingsError("invalid");
        active = false;
      },
    });
    await rejectsCode(b.setPreference("recordShortcut", "bad"), "invalid");
    await rejectsCode(b.setPreference("recordShortcut", "Cmd+Q"), "session_changed");
    NodeAssert.deepEqual(values, ["bad", "Cmd+Q"]);
  } finally {
    await NodeFSP.rm(dir, { recursive: true, force: true });
  }
});

test("post-write session failure reports uncertain outcome", async () => {
  const f = fixture();
  const b = createSettingsBackend({
    stateDir: "/unused",
    session: () => f.session,
    isCurrent: () => true,
    openSignIn: async () => {},
    secretBroker: async () => {
      f.change();
    },
  });
  await rejectsCode(b.saveProviderKey("gemini", "secret"), "outcome_uncertain");
});

test("feature identifiers reject paths and controls while allowing common identifiers", () => {
  NodeAssert.equal(
    safeFeatureConfig({
      whisperModelId: "ggml-large-v3.bin",
      screenMemory: { excludedBundleIds: ["com.apple.Safari"] },
    }),
    true,
  );
  for (const id of ["../escape", "a\\b", "a\u0000b"]) {
    NodeAssert.equal(safeFeatureConfig({ whisperModelId: id }), false);
    NodeAssert.equal(safeFeatureConfig({ screenMemory: { excludedBundleIds: [id] } }), false);
  }
});

test("token validation refuses mismatched identities before any session mutation", async () => {
  const f = fixture();
  f.setResponder(async () => ({ token: "secret" }));
  let accepted = 0;
  const b = createSettingsBackend({
    stateDir: "/unused",
    session: () => f.session,
    isCurrent: () => true,
    openSignIn: async () => {},
    validateAuthToken: async (_s, _token, email) => {
      NodeAssert.equal(email, "steve@example.test");
      throw new SettingsError("session_changed");
    },
    acceptAuthToken: async () => {
      accepted++;
    },
  });
  await rejectsCode(b.password("steve@example.test", "secret"), "session_changed");
  NodeAssert.equal(accepted, 0);
  NodeAssert.equal(f.calls.length, 1);
});

test("file sync failure leaves the old preferences and removes the temporary file", async () => {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "clips-test-"));
  try {
    const f = fixture();
    const b = createSettingsBackend({
      stateDir: dir,
      session: () => f.session,
      isCurrent: () => true,
      openSignIn: async () => {},
    });
    await b.setPreference("captureMode", "region");
    syncFailure.target = "file";
    await rejectsCode(b.setPreference("captureMode", "screen"), "operation_failed");
    syncFailure.target = "";
    NodeAssert.deepEqual(await b.readPreferences(), { captureMode: "region" });
    NodeAssert.deepEqual(await NodeFSP.readdir(NodePath.join(dir, "clips-recorder")), [
      "settings.json",
    ]);
  } finally {
    syncFailure.target = "";
    await NodeFSP.rm(dir, { recursive: true, force: true });
  }
});

test("directory sync failure after rename keeps the new preferences without shortcut rollback", async () => {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "clips-test-"));
  try {
    const f = fixture();
    const registrations: string[] = [];
    const b = createSettingsBackend({
      stateDir: dir,
      session: () => f.session,
      isCurrent: () => true,
      openSignIn: async () => {},
      registerShortcut: async (_key, value) => {
        registrations.push(value);
      },
    });
    await b.setPreference("recordShortcut", "Cmd+R");
    syncFailure.target = "directory";
    await rejectsCode(b.setPreference("recordShortcut", "Cmd+Q"), "outcome_uncertain");
    syncFailure.target = "";
    NodeAssert.deepEqual(await b.readPreferences(), { recordShortcut: "Cmd+Q" });
    NodeAssert.deepEqual(registrations, ["Cmd+R", "Cmd+Q"]);
    NodeAssert.deepEqual(await NodeFSP.readdir(NodePath.join(dir, "clips-recorder")), [
      "settings.json",
    ]);
  } finally {
    syncFailure.target = "";
    await NodeFSP.rm(dir, { recursive: true, force: true });
  }
});

test("competing sign-in invalidates a pending password response before token acceptance", async () => {
  const f = fixture();
  let release!: (value: unknown) => void;
  let started!: () => void;
  const waiting = new Promise<void>((resolve) => (started = resolve));
  f.setResponder(async (url) => {
    if (url.includes("/auth/login")) {
      started();
      return new Promise((resolve) => {
        release = resolve;
      });
    }
    return { email: "steve@example.test" };
  });
  let accepted = 0;
  const b = createSettingsBackend({
    stateDir: "/unused",
    session: () => f.session,
    isCurrent: () => true,
    openSignIn: async () => {},
    validateAuthToken: async () => {},
    acceptAuthToken: async () => {
      accepted++;
    },
  });
  const pending = b.password("steve@example.test", "secret");
  await waiting;
  await b.openBrowserSignIn();
  release({ token: "secret" });
  await rejectsCode(pending, "session_changed");
  NodeAssert.equal(accepted, 0);
});

test("cancelling magic link during token acceptance reports an uncertain outcome", async () => {
  const f = fixture();
  f.setResponder(async (url) =>
    url.includes("/magic-link")
      ? { flowId: "flow", verifier: "secret" }
      : url.includes("/desktop-exchange")
        ? { token: "secret" }
        : { email: "steve@example.test" },
  );
  let release!: () => void;
  let started!: () => void;
  const waiting = new Promise<void>((resolve) => {
    started = resolve;
  });
  const b = createSettingsBackend({
    stateDir: "/unused",
    session: () => f.session,
    isCurrent: () => true,
    openSignIn: async () => {},
    validateAuthToken: async () => {},
    acceptAuthToken: async () => {
      started();
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    },
  });
  await b.magicLink("steve@example.test");
  const exchange = b.exchangeMagicLink();
  await waiting;
  await rejectsCode(b.cancelMagicLink(), "outcome_uncertain");
  release();
  await rejectsCode(exchange, "outcome_uncertain");
  NodeAssert.equal(await b.verifyIdentity(), JSON.stringify(["steve@example.test", null, null]));
  NodeAssert.equal(f.calls.filter((c) => c.url.includes("/desktop-exchange")).length, 1);
  NodeAssert.equal(f.calls.filter((c) => c.url.includes("/auth/logout")).length, 0);
});

test("login setting reports uncertainty after a write and preserves adapter errors", async () => {
  const f = fixture();
  const b = createSettingsBackend({
    stateDir: "/unused",
    session: () => f.session,
    isCurrent: () => true,
    openSignIn: async () => {},
    setLogin: async () => {
      f.change();
    },
  });
  await rejectsCode(b.setLogin(true), "outcome_uncertain");
  const other = createSettingsBackend({
    stateDir: "/unused",
    session: () => f.session,
    isCurrent: () => true,
    openSignIn: async () => {},
    setLogin: async () => {
      throw new SettingsError("outcome_uncertain");
    },
  });
  await rejectsCode(other.setLogin(true), "outcome_uncertain");
});

test("cancelling browser sign-in aborts its broker and rejects a late response", async () => {
  const f = fixture();
  let release!: () => void;
  let started!: () => void;
  let observed!: { signal: AbortSignal; assertCurrent(): void };
  let writes = 0;
  const waiting = new Promise<void>((resolve) => {
    started = resolve;
  });
  const b = createSettingsBackend({
    stateDir: "/unused",
    session: () => f.session,
    isCurrent: () => true,
    openSignIn: async (_session, context) => {
      observed = context;
      started();
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      context.assertCurrent();
      writes++;
    },
  });
  const pending = b.openBrowserSignIn();
  await waiting;
  await b.cancelMagicLink();
  NodeAssert.equal(observed.signal.aborted, true);
  release();
  await rejectsCode(pending, "session_changed");
  NodeAssert.equal(writes, 0);
});

test("a new authentication intent invalidates a late browser response", async () => {
  const f = fixture();
  f.setResponder(async (url) =>
    url.includes("/auth/login") ? { twoFactorRedirect: true } : { email: "steve@example.test" },
  );
  let release!: () => void;
  let started!: () => void;
  let signal!: AbortSignal;
  const waiting = new Promise<void>((resolve) => {
    started = resolve;
  });
  const b = createSettingsBackend({
    stateDir: "/unused",
    session: () => f.session,
    isCurrent: () => true,
    openSignIn: async (_session, context) => {
      signal = context.signal;
      started();
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    },
  });
  const pending = b.openBrowserSignIn();
  await waiting;
  await b.password("steve@example.test", "secret");
  NodeAssert.equal(signal.aborted, true);
  release();
  await rejectsCode(pending, "session_changed");
});

test("cancellation aborts a browser broker after its opening call resolves", async () => {
  const f = fixture();
  let context!: { signal: AbortSignal; assertCurrent(): void };
  const b = createSettingsBackend({
    stateDir: "/unused",
    session: () => f.session,
    isCurrent: () => true,
    openSignIn: async (_session, value) => {
      context = value;
    },
  });
  await b.openBrowserSignIn();
  await b.cancelMagicLink();
  NodeAssert.equal(context.signal.aborted, true);
  NodeAssert.throws(
    () => context.assertCurrent(),
    (error: unknown) => error instanceof SettingsError && error.code === "session_changed",
  );
});

test("disposal aborts an opened browser and fences a pending magic response", async () => {
  const f = fixture();
  let context!: { signal: AbortSignal; assertCurrent(): void };
  let release!: (value: unknown) => void;
  let started!: () => void;
  let accepted = 0;
  const waiting = new Promise<void>((resolve) => {
    started = resolve;
  });
  f.setResponder(async (url) => {
    if (url.includes("/magic-link")) {
      started();
      return new Promise((resolve) => {
        release = resolve;
      });
    }
    return { email: "steve@example.test" };
  });
  const b = createSettingsBackend({
    stateDir: "/unused",
    session: () => f.session,
    isCurrent: () => true,
    openSignIn: async (_session, value) => {
      context = value;
    },
    validateAuthToken: async () => {},
    acceptAuthToken: async () => {
      accepted++;
    },
  });
  await b.openBrowserSignIn();
  b.dispose();
  NodeAssert.equal(context.signal.aborted, true);
  NodeAssert.throws(() => context.assertCurrent());
  const second = createSettingsBackend({
    stateDir: "/unused",
    session: () => f.session,
    isCurrent: () => true,
    openSignIn: async () => {},
    validateAuthToken: async () => {},
    acceptAuthToken: async () => {
      accepted++;
    },
  });
  const pending = second.magicLink("steve@example.test");
  await waiting;
  second.dispose();
  release({ flowId: "flow", verifier: "secret" });
  await rejectsCode(pending, "session_changed");
  await rejectsCode(second.exchangeMagicLink(), "invalid");
  NodeAssert.equal(accepted, 0);
});

test("identity polling treats HTTP 401 as signed out but keeps 403 and 409 refusals", async () => {
  const f = fixture();
  let status = 401;
  f.setResponder(async () => Response.json({ error: "not signed in" }, { status }));
  const b = createSettingsBackend({
    stateDir: "/unused",
    session: () => f.session,
    isCurrent: () => true,
    openSignIn: async () => {},
  });
  await rejectsCode(b.verifyIdentity(), "unauthenticated");
  status = 403;
  await rejectsCode(b.verifyIdentity(), "refused");
  status = 409;
  await rejectsCode(b.verifyIdentity(), "refused");
});

test("terminal identity refusal or session loss aborts the retained browser broker", async () => {
  for (const reason of ["403", "409", "401-refusal", "session"] as const) {
    const f = fixture();
    let active = true;
    let context!: { signal: AbortSignal; assertCurrent(): void };
    f.setResponder(async () =>
      reason === "session"
        ? ((active = false), { email: "steve@example.test" })
        : Response.json(reason === "401-refusal" ? { status: "refused" } : {}, {
            status: reason === "401-refusal" ? 401 : Number(reason),
          }),
    );
    const b = createSettingsBackend({
      stateDir: "/unused",
      session: () => f.session,
      isCurrent: () => active,
      openSignIn: async (_session, value) => {
        context = value;
      },
    });
    await b.openBrowserSignIn();
    await rejectsCode(b.verifyIdentity(), reason === "session" ? "session_changed" : "refused");
    NodeAssert.equal(context.signal.aborted, true);
    NodeAssert.throws(() => context.assertCurrent());
    NodeAssert.equal(f.calls.filter((c) => c.url.includes("logout")).length, 0);
  }
});

test("ordinary signed-out identity polling retains the browser attempt", async () => {
  const f = fixture();
  f.setResponder(async () => Response.json({}, { status: 401 }));
  let context!: { signal: AbortSignal; assertCurrent(): void };
  const b = createSettingsBackend({
    stateDir: "/unused",
    session: () => f.session,
    isCurrent: () => true,
    openSignIn: async (_session, value) => {
      context = value;
    },
  });
  await b.openBrowserSignIn();
  await rejectsCode(b.verifyIdentity(), "unauthenticated");
  NodeAssert.equal(context.signal.aborted, false);
  context.assertCurrent();
});
