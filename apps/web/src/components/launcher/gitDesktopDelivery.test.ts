// @effect-diagnostics nodeBuiltinImport:off -- This real-app test spawns the built fork against a synthetic repository.
// @effect-diagnostics globalTimers:off -- It polls a real Electron window.
// @effect-diagnostics globalFetch:off -- It talks to the fork's DevTools port on loopback.
/* oxlint-disable t3code/no-wall-clock-in-tests, t3code/no-polling-loop-in-tests, t3code/no-real-time-wait-in-tests, t3code/no-test-timeout-or-unreasoned-skip -- Env-gated proof against a real Electron process: its window and loopback bridge expose no event to await, and it is skipped unless AGENT_NATIVE_GIT_E2E_APP is set. */
import { githubDesktopSource } from "@agent-native/shell/githubDesktopSource";
import type { EnvironmentId, ProviderInstanceId } from "@t3tools/contracts";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { createGitDesktopHost, type GitMentionTarget } from "./gitDesktopBridge";
import type { GitDesktopStatus } from "./gitDesktopClient";

// Set to the `Agent Native Git.app` built from the pinned source with the shipped patches
// (see docs/user/agent-native-git.md). Without it this file is skipped, so CI never needs the app.
const appBundle = process.env.AGENT_NATIVE_GIT_E2E_APP;

const launcherModule = NodePath.resolve(
  import.meta.dirname,
  "../../../../desktop/src/electron/GitDesktopApp.ts",
);
const patchesDir = NodePath.resolve(
  import.meta.dirname,
  "../../../../../agent-native/mods/github-desktop",
);
const ENV_ID = "env-e2e" as EnvironmentId;

// The launcher half lives in the desktop package, outside this project's TypeScript scope, so it
// is loaded by path and described by the few members this proof uses.
interface Launcher {
  readonly createGitDesktopApp: (
    root: string,
    runner: object,
  ) => {
    readonly status: () => Promise<GitDesktopStatus>;
    readonly launch: (options: { readonly repo: string }) => Promise<GitDesktopStatus>;
    readonly action: (name: string, params?: Record<string, unknown>) => Promise<unknown>;
  };
  readonly defaultGitDesktopRunner: {
    readonly spawn: (
      file: string,
      args: readonly string[],
      env: NodeJS.ProcessEnv,
    ) => { readonly pid?: number | undefined };
  };
  readonly patchDigest: (patches: readonly { readonly text: string }[]) => string;
  readonly readVerifiedPatches: (dir: string) => Promise<{ name: string; text: string }[]>;
}

type Mention = Parameters<GitMentionTarget["deliver"]>[2];

function sh(file: string, args: string[], cwd: string, env: NodeJS.ProcessEnv) {
  return NodeChildProcess.execFileSync(file, args, { cwd, env, encoding: "utf8" }).trim();
}

async function freePort() {
  const server = NodeNet.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as NodeNet.AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function until<T>(
  what: string,
  read: () => Promise<T | null | undefined | false> | T,
  ms = 20_000,
) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}.`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

async function connectCdp(port: number) {
  const page = await until("the fork's window", async () => {
    try {
      const targets = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()) as {
        type: string;
        webSocketDebuggerUrl: string;
      }[];
      return targets.find((target) => target.type === "page");
    } catch {
      return null;
    }
  });
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  let next = 0;
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  socket.onmessage = (event) => {
    const message = JSON.parse(String(event.data)) as {
      id?: number;
      result?: unknown;
      error?: { message: string };
    };
    const waiter = message.id === undefined ? undefined : pending.get(message.id);
    if (!waiter || message.id === undefined) return;
    pending.delete(message.id);
    if (message.error) waiter.reject(new Error(message.error.message));
    else waiter.resolve(message.result);
  };
  const send = (method: string, params: object = {}) =>
    new Promise<unknown>((resolve, reject) => {
      const id = ++next;
      pending.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params }));
    });
  return {
    send,
    async evaluate<T>(expression: string): Promise<T> {
      const result = (await send("Runtime.evaluate", {
        expression,
        awaitPromise: true,
        returnByValue: true,
      })) as { result: { value: T }; exceptionDetails?: { exception?: { description?: string } } };
      if (result.exceptionDetails) {
        throw new Error(result.exceptionDetails.exception?.description ?? "evaluate failed");
      }
      return result.result.value;
    },
    close: () => socket.close(),
  };
}

describe.skipIf(!appBundle)("Agent Native Git real delivery", () => {
  const root = NodePath.join(NodeOS.tmpdir(), `git-e2e-${process.pid}-${Date.now()}`);
  const home = NodePath.join(root, "home");
  const repo = NodePath.join(root, "repo");
  const launcherRoot = NodePath.join(root, "launcher", "agent-native-git");
  const env: NodeJS.ProcessEnv = {
    HOME: home,
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    GIT_CONFIG_NOSYSTEM: "1",
  };
  const codexProvider = "codex-local" as ProviderInstanceId;
  const fixture = {
    mode: "answer" as "answer" | "hold",
    received: [] as {
      handle: string;
      editorProvider?: string;
      prompt: string;
      signal?: AbortSignal;
    }[],
    release: [] as (() => void)[],
  };
  let childPid = 0;
  let cdp: Awaited<ReturnType<typeof connectCdp>>;
  let hostLoop: { stop: () => void } | undefined;
  let launcher: Launcher;
  let app: ReturnType<Launcher["createGitDesktopApp"]>;
  let head = "";
  let blob = "";

  // The provider fixture stands in for the agent: it reads the question off the prompt and
  // answers with one finding on the line the prompt names. It never touches a network or account.
  const target: GitMentionTarget = {
    environmentId: ENV_ID,
    assistants: [{ handle: "claude", name: "Claude" }],
    editorRecipients: [{ handle: "editor-codex", name: "Codex", editorProvider: codexProvider }],
    deliver: async (_appId, _key, mention: Mention) => {
      fixture.received.push({
        handle: mention.handle,
        ...(mention.editorProvider ? { editorProvider: mention.editorProvider } : {}),
        prompt: mention.prompt,
        ...(mention.response ? { signal: mention.response.signal } : {}),
      });
      const reply = () => {
        const line = /line (\d+) \(new side\) of (\S+)/.exec(mention.prompt);
        mention.response?.send(
          `It multiplies twice.\n\`\`\`json\n${JSON.stringify({
            findings: line
              ? [
                  {
                    filePath: line[2],
                    side: "new",
                    line: Number(line[1]),
                    severity: "warning",
                    title: "Doubles the total",
                    body: "The factor is applied again below.",
                  },
                ]
              : [],
          })}\n\`\`\``,
        );
      };
      if (fixture.mode === "answer") setTimeout(reply, 150);
      else fixture.release.push(reply);
      return true;
    },
  };

  const act = async (name: string, params?: Record<string, unknown>) =>
    (await app.action(name, params)) as Record<string, unknown>;
  const composer = (js: string) =>
    cdp.evaluate<unknown>(
      `(() => { const d = document.querySelector('#agent-native-composer'); return ${js} })()`,
    );
  const text = () => composer("d ? d.innerText : ''") as Promise<string>;

  function startHost() {
    const host = createGitDesktopHost({
      status: () => app.status(),
      act,
      shellApis: { workspaceAppAssistantMentions: () => target },
      environmentId: () => ENV_ID,
    });
    const running = new AbortController();
    void (async () => {
      while (!running.signal.aborted) {
        await host.tick().catch(() => {});
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    })();
    hostLoop = {
      stop() {
        running.abort();
        hostLoop = undefined;
      },
    };
  }

  async function openComposer(marker: string) {
    await cdp.evaluate(`(() => {
      const { ipcRenderer } = require('electron');
      window.__orig ??= ipcRenderer.invoke.bind(ipcRenderer);
      window.__pick = 'Ask Agent About This Line';
      ipcRenderer.invoke = (channel, ...args) => {
        if (channel !== 'show-contextual-menu') return window.__orig(channel, ...args);
        const index = args[0].findIndex((item) => item.label && item.label.includes(window.__pick));
        return Promise.resolve(index >= 0 ? [index] : null);
      };
    })()`);
    await until("the marker line in the diff", () =>
      cdp.evaluate<boolean>(
        `[...document.querySelectorAll('.side-by-side-diff-container .content')].some((el) => el.textContent.includes(${JSON.stringify(marker)}))`,
      ),
    );
    await cdp.evaluate(`(() => {
      const content = [...document.querySelectorAll('.side-by-side-diff-container .content')].find((el) => el.textContent.includes(${JSON.stringify(marker)}));
      const number = content.parentElement.querySelector('.line-number label');
      number.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40 }));
    })()`);
    await until("the composer", () => composer("!!d"));
  }

  async function type(question: string) {
    await composer("d.querySelector('textarea').focus()");
    await cdp.send("Input.insertText", { text: question });
  }

  const pickerValue = () => composer("d.querySelector('select').value") as Promise<string>;
  const sendDisabled = () =>
    composer(
      "d.querySelector('.dialog-footer button[type=submit]').getAttribute('aria-disabled') === 'true'",
    ) as Promise<boolean>;
  const click = (label: string) =>
    composer(
      `[...d.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(label)}).click()`,
    );
  async function closeComposer() {
    await click("Cancel");
    await until("the composer to close", async () => !(await composer("!!d")));
  }

  beforeAll(async () => {
    launcher = (await import(/* @vite-ignore */ launcherModule)) as Launcher;
    await NodeFSP.mkdir(home, { recursive: true });
    await NodeFSP.mkdir(repo, { recursive: true });
    sh("git", ["init", "-q", "-b", "main"], repo, env);
    sh("git", ["config", "user.email", "e2e@example.invalid"], repo, env);
    sh("git", ["config", "user.name", "E2E"], repo, env);
    await NodeFSP.mkdir(NodePath.join(repo, "src"));
    const file = NodePath.join(repo, "src", "app.ts");
    const lines = Array.from({ length: 24 }, (_, i) => `export const value${i + 1} = ${i + 1};`);
    await NodeFSP.writeFile(file, `${lines.join("\n")}\n`);
    sh("git", ["add", "."], repo, env);
    sh("git", ["commit", "-q", "-m", "seed"], repo, env);
    lines[11] = "export const TOTAL_MARKER = value3 * 2 * 2;";
    await NodeFSP.writeFile(file, `${lines.join("\n")}\n`);
    head = sh("git", ["rev-parse", "HEAD"], repo, env);
    blob = sh("git", ["hash-object", "--", "src/app.ts"], repo, env);

    await NodeFSP.mkdir(NodePath.join(launcherRoot, "app"), { recursive: true });
    sh(
      "cp",
      ["-Rc", appBundle!, NodePath.join(launcherRoot, "app", "Agent Native Git.app")],
      root,
      env,
    );
    await NodeFSP.writeFile(
      NodePath.join(launcherRoot, "state.json"),
      JSON.stringify({
        revision: githubDesktopSource.revision,
        patchDigest: launcher.patchDigest(await launcher.readVerifiedPatches(patchesDir)),
        version: githubDesktopSource.version,
      }),
    );

    const port = await freePort();
    app = launcher.createGitDesktopApp(launcherRoot, {
      ...launcher.defaultGitDesktopRunner,
      enabled: true,
      patchesDir: () => patchesDir,
      // Same launch as the Store's, with a debugging port and a scratch HOME so nothing real is read.
      spawn: (file: string, args: readonly string[], launchEnv: NodeJS.ProcessEnv) => {
        const child = launcher.defaultGitDesktopRunner.spawn(
          file,
          [...args, `--remote-debugging-port=${port}`],
          { ...launchEnv, HOME: home },
        );
        childPid = child.pid ?? 0;
        return child;
      },
    });
    expect((await app.status()).outdated).toBe(false);
    await app.launch({ repo });
    cdp = await connectCdp(port);
    // The pinned app opens the folder through its Add Local Repository dialog, prefilled.
    await until("the Add Local Repository dialog", () =>
      cdp.evaluate<boolean>(
        `(() => { const add = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Add Repository'); if (!add) return false; add.click(); return true })()`,
      ),
    );
    await until("the repository diff", () =>
      cdp.evaluate<boolean>(
        `document.querySelectorAll('.side-by-side-diff-container .content').length > 0`,
      ),
    );
    startHost();
  }, 120_000);

  afterAll(async () => {
    hostLoop?.stop();
    cdp?.close();
    // Only the process this test started.
    if (childPid > 0) {
      try {
        process.kill(childPid, "SIGTERM");
      } catch {
        // Already gone.
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    await NodeFSP.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  }, 30_000);

  it("opens the composer with the roster, exact revision and no agent chosen for the person", async () => {
    await openComposer("TOTAL_MARKER");
    const body = await text();
    expect(body).toContain("src/app.ts");
    expect(body).toContain("line 12 (after)");
    expect(body).toContain(`Working tree on main at ${head.slice(0, 7)}, file ${blob.slice(0, 7)}`);
    expect(body).toContain("nothing is posted to GitHub");
    const options = (await composer(
      "[...d.querySelectorAll('select option')].map((o) => o.textContent)",
    )) as string[];
    expect(options).toEqual(["Choose an agent", "Claude", "Codex"]);
    expect(await pickerValue()).toBe("");
    expect(await sendDisabled()).toBe(true);
  }, 60_000);

  it("follows a typed @name, and a picker change rewrites it", async () => {
    await type("@codex why is this doubled?");
    expect(await pickerValue()).toBe("editor-codex");
    await composer(`(() => {
      const select = d.querySelector('select');
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, 'claude');
      select.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await until(
      "the question to follow the picker",
      async () =>
        (await composer("d.querySelector('textarea').value")) === "@Claude why is this doubled?",
    );
    expect(await sendDisabled()).toBe(false);
  }, 30_000);

  it("delivers to exactly the chosen agent, then lands the reply as a finding on that line", async () => {
    await click("Send to Claude");
    await until("the agent to receive it", () => fixture.received.length === 1);
    const [seen] = fixture.received;
    expect(seen).toMatchObject({ handle: "claude" });
    expect(seen!.editorProvider).toBeUndefined();
    expect(seen!.prompt.startsWith("@Claude why is this doubled?")).toBe(true);
    expect(seen!.prompt).toContain("line 12 (new side) of src/app.ts in repo");
    expect(seen!.prompt).toContain(`HEAD: ${head}`);
    expect(seen!.prompt).toContain(`File object: ${blob}`);
    expect(seen!.prompt).toContain("TOTAL_MARKER");
    expect(seen!.prompt.length).toBeLessThanOrEqual(8_000);

    await until("the reply summary", async () =>
      (await text()).includes("replied with 1 line finding"),
    );
    const stored = (await act("list_findings", { repoPath: repo })) as {
      findings: {
        agent: string;
        question: string;
        revisionKey: string;
        line: number;
        side: string;
      }[];
    };
    expect(stored.findings).toHaveLength(1);
    expect(stored.findings[0]).toMatchObject({
      agent: "Claude",
      question: "@Claude why is this doubled?",
      revisionKey: `${head}:${blob}`,
      line: 12,
      side: "new",
    });
    await click("Done");
    await until("a badge on the diff line", () =>
      cdp.evaluate<boolean>(
        `[...document.querySelectorAll('.agent-finding-label')].some((el) => el.textContent.includes('Doubles the total'))`,
      ),
    );
    // Nothing was ever sent over the network by the fork: only loopback sockets.
    const sockets = NodeChildProcess.spawnSync(
      "lsof",
      ["-a", "-p", String(childPid), "-i", "-nP"],
      {
        encoding: "utf8",
      },
    ).stdout;
    for (const row of sockets.split("\n").slice(1).filter(Boolean)) {
      expect(row).toMatch(/127\.0\.0\.1|\[::1\]|localhost|\*:\d+ \(LISTEN\)/);
    }
  }, 60_000);

  it("routes a local provider by its provider instance", async () => {
    await openComposer("TOTAL_MARKER");
    await type("@Codex any risk here?");
    expect(await pickerValue()).toBe("editor-codex");
    await click("Send to Codex");
    await until("the provider fixture to receive it", () => fixture.received.length === 2);
    expect(fixture.received[1]).toMatchObject({
      handle: "editor-codex",
      editorProvider: codexProvider,
    });
    await until("the reply summary", async () =>
      (await text()).includes("replied with 1 line finding"),
    );
    await click("Done");
  }, 60_000);

  it("withdraws a question before pickup so nothing reaches any agent", async () => {
    hostLoop?.stop();
    await new Promise((resolve) => setTimeout(resolve, 600));
    const before = fixture.received.length;
    await openComposer("TOTAL_MARKER");
    await type("@Claude never mind");
    await click("Send to Claude");
    await until("the question to wait", async () =>
      (await text()).includes("Waiting for Agent Native"),
    );
    await click("Cancel request");
    await until("the composer to close", async () => !(await composer("!!d")));
    startHost();
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    expect(fixture.received).toHaveLength(before);
    const context = (await act("get_context")) as { pendingRequests: number };
    expect(context.pendingRequests).toBe(0);
  }, 60_000);

  it("ignores a reply that arrives after the person discards it", async () => {
    fixture.mode = "hold";
    const before = fixture.received.length;
    const findingsBefore = (
      (await act("list_findings", { repoPath: repo })) as { findings: unknown[] }
    ).findings.length;
    await openComposer("TOTAL_MARKER");
    await type("@Claude slow question");
    await click("Send to Claude");
    await until("the agent to hold it", () => fixture.received.length === before + 1);
    await until("delivery to be recorded", async () => (await text()).includes("Sent to Claude"));
    await click("Discard reply");
    await until("the composer to close", async () => !(await composer("!!d")));
    const held = fixture.received.at(-1)!;
    await until("the abort to reach the watcher", () => held.signal?.aborted === true);
    for (const reply of fixture.release.splice(0)) reply();
    await new Promise((resolve) => setTimeout(resolve, 800));
    const after = ((await act("list_findings", { repoPath: repo })) as { findings: unknown[] })
      .findings.length;
    expect(after).toBe(findingsBefore);
    fixture.mode = "answer";
  }, 60_000);

  it("refuses a question about text that changed after it was selected", async () => {
    const before = fixture.received.length;
    await openComposer("TOTAL_MARKER");
    await type("@Claude is this still right?");
    await NodeFSP.appendFile(NodePath.join(repo, "src", "app.ts"), "export const later = 1;\n");
    await click("Send to Claude");
    await until("the stale refusal", async () =>
      (await text()).includes("This file changed after you selected"),
    );
    expect(fixture.received).toHaveLength(before);
    expect(((await act("get_context")) as { pendingRequests: number }).pendingRequests).toBe(0);
    await closeComposer();
  }, 60_000);

  it("says so, and cannot send, when Agent Native stops answering", async () => {
    hostLoop?.stop();
    // The roster expires on its own; no agent is guessed in its place.
    await until(
      "the roster to expire",
      async () => ((await act("get_context")) as { agents: unknown[] }).agents.length === 0,
      30_000,
    );
    await openComposer("TOTAL_MARKER");
    const body = await text();
    expect(body).toMatch(/Agent Native is not connected|No local agent is connected/);
    expect(await sendDisabled()).toBe(true);
    await closeComposer();
  }, 60_000);

  it("keeps the fork's own state inside the scratch folders", () => {
    expect(NodeFS.existsSync(NodePath.join(launcherRoot, "bridge", "review.json"))).toBe(true);
  });
});
