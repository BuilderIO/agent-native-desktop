import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import * as NodeFSP from "node:fs/promises";
import * as NodeVM from "node:vm";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import { configureQaCdp } from "./qaCdp.ts";
import { parseAppUrlOverrides } from "../shell/appUrlOverrides.ts";

// What boot leaves on the real process: its error listeners, what it printed, how it exited.
interface BootProcess {
  readonly uncaught: Set<(error: unknown) => void>;
  stderr: string;
  exitCode?: number;
}

function bootProcess(): BootProcess {
  return { uncaught: new Set(), stderr: "" };
}

async function boot(
  argv: string[],
  existingHome?: string,
  options?: {
    realpathSync?: (path: string) => string;
    mkdirSync?: (path: string) => void;
    lstatSync?: (path: string) => { isDirectory: () => boolean } | undefined;
    env?: Record<string, string>;
    execPath?: string;
    platform?: string;
    tmpdir?: () => string;
    inspectorUrl?: string;
    onInspectorClose?: () => void;
    qaQuarantined?: boolean;
    existsSync?: (path: string) => boolean;
    process?: BootProcess;
  },
) {
  const source = await NodeFSP.readFile(
    new URL("../../apps/desktop/src/boot.ts", import.meta.url),
    "utf8",
  );
  const code = NodeModule.stripTypeScriptTypes(source);
  const env: Record<string, string> = { PATH: "/usr/bin", PRIVATE_TEST_VALUE: "discard" };
  if (existingHome !== undefined) env.HOME = existingHome;
  Object.assign(env, options?.env);
  let harness = false;
  let activationPolicy: string | undefined;
  let focusable = true;
  const shortcut = { register: (): boolean => true };
  let inspectorCloseCount = 0;
  const switches = new Map<string, string>();
  for (const argument of argv) {
    const match = /^--([^=]+)(?:=(.*))?$/.exec(argument);
    if (match) switches.set(match[1]!, match[2] ?? "");
  }
  const commandLine = {
    appendSwitch(name: string, value = "") {
      switches.set(name, value);
    },
    getSwitchValue(name: string) {
      return switches.get(name) ?? "";
    },
    hasSwitch(name: string) {
      return switches.has(name);
    },
    removeSwitch(name: string) {
      switches.delete(name);
    },
  };
  const real = options?.process ?? bootProcess();
  NodeVM.runInNewContext(code, {
    URL,
    process: {
      argv,
      env,
      on(event: string, listener: (error: unknown) => void) {
        if (event === "uncaughtException") real.uncaught.add(listener);
      },
      off(event: string, listener: (error: unknown) => void) {
        if (event === "uncaughtException") real.uncaught.delete(listener);
      },
      stderr: {
        write(text: string) {
          real.stderr += text;
        },
      },
      exit(code: number) {
        real.exitCode = code;
      },
      platform: options?.platform ?? "darwin",
      versions: { electron: "test" },
      execPath:
        options?.execPath ??
        "/private/test-user/Applications/QA/update-qa-night/Agent-Native.app/Contents/MacOS/Agent-Native",
    },
    require(id: string) {
      if (id === "electron")
        return {
          globalShortcut: shortcut,
          app: {
            commandLine,
            setPath() {},
            setActivationPolicy(policy: string) {
              activationPolicy = policy;
            },
            on(event: string, listener: (event: unknown, window: unknown) => void) {
              if (event === "browser-window-created")
                listener(
                  {},
                  {
                    setFocusable: (value: boolean) => {
                      focusable = value;
                    },
                  },
                );
            },
            exit(code: number) {
              throw new Error(`electron.app.exit(${code})`);
            },
          },
        };
      if (id.includes("qaCdp")) return { configureQaCdp };
      if (id === "@agent-native/shell/appUrlOverrides") return { parseAppUrlOverrides };
      if (id === "node:inspector")
        return {
          close() {
            inspectorCloseCount++;
            options?.onInspectorClose?.();
          },
          url() {
            return options?.inspectorUrl;
          },
        };
      if (id === "node:path") return options?.platform === "win32" ? NodePath.win32 : NodePath;
      if (id === "node:os")
        return {
          userInfo: () => ({ homedir: "/private/test-user" }),
          platform: () => options?.platform ?? "darwin",
          tmpdir: options?.tmpdir ?? (() => "/private/tmp"),
        };
      if (id === "node:fs")
        return {
          mkdirSync: options?.mkdirSync ?? (() => {}),
          lstatSync: options?.lstatSync,
          realpathSync: options?.realpathSync ?? ((path: string) => path),
          existsSync: options?.existsSync ?? (() => false),
        };
      // boot validates a proof-project flag through this module before the harness loads. The
      // sandbox has no such flag, so the faithful stub is "no project" rather than a missing export.
      if (id.includes("proofProject")) return { proofProjectRoot: () => null };
      // The QA relaunch quarantine reads a marker beside the bundle; the sandbox has none unless requested.
      if (id.includes("QaUpdateRelaunch"))
        return {
          isSystemApplicationsBundle: () => false,
          qaQuarantineRequired: () => options?.qaQuarantined === true,
          resolveQaQuarantineRoots: () => ({
            kind: "bundle",
            userData: "/private/test-user/Applications/QA/relaunch-quarantine-userdata",
            home: "/private/test-user/Applications/QA/relaunch-quarantine-home",
            profileRoot: "/private/test-user/Applications/QA",
          }),
          markQaQuarantineTaken: () => true,
          qaQuarantineStatePath: () => null,
          qaRelaunchMarkerPath: () => null,
        };
      if (id.includes("mainHarness"))
        return {
          installMainHarness: () => {
            NodeAssert.equal(inspectorCloseCount, 1);
            harness = true;
          },
        };
      return {};
    },
  });
  return { env, harness, switches, inspectorCloseCount, activationPolicy, focusable, shortcut };
}

NodeTest.test("a launch boot refuses prints why and exits instead of idling", async () => {
  const real = bootProcess();
  const failure = await boot(["--agent-native-proof-typo"], undefined, { process: real }).then(
    () => undefined,
    (error: unknown) => error,
  );
  NodeAssert.match(String(failure), /Malformed proof option/);
  // Node hands the thrown error to the process's listeners. With none, Electron shows its modal.
  NodeAssert.equal(real.uncaught.size, 1);
  for (const listener of real.uncaught) listener(failure);
  NodeAssert.equal(real.stderr, "Agent Native could not start: Malformed proof option\n");
  NodeAssert.equal(real.exitCode, 1);
});

NodeTest.test("a launch boot accepts leaves later errors to the app", async () => {
  const real = bootProcess();
  await boot([], undefined, { process: real });
  NodeAssert.equal(real.uncaught.size, 0);
  NodeAssert.equal(real.exitCode, undefined);
});

NodeTest.test(
  "shipped launches keep the real home so the keychain resolves (operator opt-out)",
  async () => {
    const { env, harness } = await boot([], undefined, {
      env: { T3CODE_DISABLE_AUTO_UPDATE: "1" },
    });
    NodeAssert.equal(env.HOME, undefined);
    NodeAssert.equal(env.PRIVATE_TEST_VALUE, "discard");
    NodeAssert.equal(env.AGENT_NATIVE_ISOLATED, undefined);
    NodeAssert.equal(env.T3CODE_HOME, "/private/test-user/.agent-native-desktop");
    NodeAssert.equal(env.T3CODE_DISABLE_AUTO_UPDATE, "1");
    NodeAssert.equal(harness, false);
  },
);

NodeTest.test("normal shipped launch leaves the real updater enabled by default", async () => {
  const { env, harness } = await boot([]);
  NodeAssert.equal(env.HOME, undefined);
  NodeAssert.equal(env.AGENT_NATIVE_ISOLATED, undefined);
  NodeAssert.equal(env.T3CODE_HOME, "/private/test-user/.agent-native-desktop");
  NodeAssert.equal(env.T3CODE_DISABLE_AUTO_UPDATE, undefined);
  NodeAssert.equal(env.AGENT_NATIVE_PROOF_MODE, "1");
  NodeAssert.equal(env.AGENT_NATIVE_QA_UPDATE_PROFILE, undefined);
  NodeAssert.equal(env.PRIVATE_TEST_VALUE, "discard");
  NodeAssert.equal(harness, false);
});

NodeTest.test("normal launch removes Chromium debug switches supplied on argv", async () => {
  const { switches, harness } = await boot([
    "--remote-debugging-port=9222",
    "--remote-debugging-address=0.0.0.0",
    "--remote-debugging-pipe",
    "--remote-allow-origins=*",
  ]);
  for (const name of [
    "remote-debugging-port",
    "remote-debugging-address",
    "remote-debugging-pipe",
    "remote-allow-origins",
  ])
    NodeAssert.equal(switches.has(name), false, name);
  NodeAssert.equal(harness, false);
});

NodeTest.test("only isolated launches can opt into hidden background windows", async () => {
  const flag = "--agent-native-background-proof";
  const normal = await boot([flag], undefined, { env: { AGENT_NATIVE_BACKGROUND_PROOF: "1" } });
  NodeAssert.equal(normal.env.AGENT_NATIVE_BACKGROUND_PROOF, undefined);
  NodeAssert.equal(normal.activationPolicy, undefined);
  NodeAssert.equal(normal.focusable, true);
  const proof = await boot(["--agent-native-verify", flag]);
  NodeAssert.equal(proof.harness, true);
  NodeAssert.equal(proof.activationPolicy, "accessory");
  NodeAssert.equal(proof.focusable, false);
  NodeAssert.equal(proof.env.AGENT_NATIVE_BACKGROUND_PROOF, "1");
});

NodeTest.test("boot closes an inherited Node inspector before installing proof hooks", async () => {
  const { inspectorCloseCount, harness } = await boot(["--agent-native-verify"]);
  NodeAssert.equal(inspectorCloseCount, 1);
  NodeAssert.equal(harness, true);
});

NodeTest.test(
  "malformed proof arguments close the default Node inspector before failing",
  async () => {
    let inspectorCloseCount = 0;
    await NodeAssert.rejects(
      boot(["--agent-native-proof-profile"], undefined, {
        onInspectorClose: () => inspectorCloseCount++,
      }),
      /Malformed proof option/,
    );
    NodeAssert.equal(inspectorCloseCount, 1);
  },
);

NodeTest.test(
  "desktop smoke retains the inspector only for its validated isolated profile",
  async () => {
    const args = [
      "--agent-native-desktop-smoke",
      "--agent-native-proof-no-shortcut",
      "--agent-native-proof-root=/private/tmp/t3-desktop-launch-test",
      "--agent-native-proof-profile=desktop-smoke",
      "--remote-debugging-port=0",
    ];
    const options = {
      tmpdir: () => "/private/tmp",
      inspectorUrl: "ws://127.0.0.1:41237/abc123",
      env: {
        AGENT_NATIVE_APP_URL_OVERRIDES: "slides=http://127.0.0.1:3241,mail=http://[::1]:4321",
      },
    };
    const hidden = await boot([...args, "--agent-native-background-proof"], undefined, options);
    NodeAssert.equal(hidden.activationPolicy, "accessory");
    NodeAssert.equal(hidden.focusable, false);
    NodeAssert.equal(hidden.harness, false);
    NodeAssert.equal(hidden.env.AGENT_NATIVE_BACKGROUND_PROOF, "1");
    NodeAssert.equal(hidden.inspectorCloseCount, 0);
    const { env, inspectorCloseCount, switches, harness, focusable } = await boot(
      args,
      undefined,
      options,
    );
    NodeAssert.equal(focusable, true);
    NodeAssert.equal(inspectorCloseCount, 0);
    NodeAssert.equal(switches.get("remote-debugging-port"), "0");
    NodeAssert.equal(switches.get("remote-debugging-address"), "127.0.0.1");
    NodeAssert.equal(harness, false);
    NodeAssert.equal(switches.has("use-mock-keychain"), true);
    NodeAssert.equal(switches.get("proxy-server"), "http://127.0.0.1:9");
    NodeAssert.equal(
      switches.get("host-resolver-rules"),
      "MAP * ~NOTFOUND , EXCLUDE localhost , EXCLUDE 127.0.0.1 , EXCLUDE [::1]",
    );
    const profile = "/private/tmp/t3-desktop-launch-test/.agent-native-desktop-proof/desktop-smoke";
    NodeAssert.equal(env.AGENT_NATIVE_ISOLATED, "1");
    NodeAssert.equal(env.AGENT_NATIVE_DESKTOP_SMOKE, "1");
    NodeAssert.equal(env.AGENT_NATIVE_PROFILE_ROOT, profile);
    NodeAssert.equal(env.T3CODE_HOME, NodePath.join(profile, ".t3-proof"));
    NodeAssert.equal(env.TMPDIR, "/private/tmp/t3-desktop-launch-test/tmp");
    NodeAssert.equal(
      env.AGENT_NATIVE_APP_URL_OVERRIDES,
      "slides=http://127.0.0.1:3241,mail=http://[::1]:4321",
    );
    NodeAssert.equal(env.AGENT_NATIVE_DISABLE_AUTO_UPDATE, "1");
  },
);

NodeTest.test("Windows smoke retains system paths and isolates profile and temp data", async () => {
  const temp = "C:\\Temp";
  const root = NodePath.win32.join(temp, "t3-desktop-launch-test");
  const { env, switches } = await boot(
    [
      "--agent-native-desktop-smoke",
      "--agent-native-proof-no-shortcut",
      "--agent-native-proof-root=" + root,
      "--agent-native-proof-profile=desktop-smoke",
      "--remote-debugging-port=0",
    ],
    undefined,
    {
      platform: "win32",
      tmpdir: () => temp,
      env: {
        AGENT_NATIVE_APP_URL_OVERRIDES: "mail=http://127.0.0.1:4885",
        SystemRoot: "C:\\Windows",
        windir: "C:\\Windows",
        Path: "C:\\Windows\\System32",
        APPDATA: "C:\\Users\\regular\\AppData\\Roaming",
        USERPROFILE: "C:\\Users\\regular",
        TEMP: temp,
      },
    },
  );
  NodeAssert.equal(env.SystemRoot, "C:\\Windows");
  NodeAssert.equal(env.windir, "C:\\Windows");
  NodeAssert.equal(env.Path, "C:\\Windows\\System32");
  NodeAssert.equal(env.PRIVATE_TEST_VALUE, undefined);
  const profile = NodePath.win32.join(root, ".agent-native-desktop-proof", "desktop-smoke");
  NodeAssert.equal(env.USERPROFILE, profile);
  NodeAssert.equal(env.APPDATA, NodePath.win32.join(profile, "AppData", "Roaming"));
  NodeAssert.equal(env.LOCALAPPDATA, NodePath.win32.join(profile, "AppData", "Local"));
  NodeAssert.equal(env.TEMP, NodePath.win32.join(root, "tmp"));
  NodeAssert.equal(env.TMP, env.TEMP);
  NodeAssert.equal(switches.get("proxy-server"), "http://127.0.0.1:9");
});

NodeTest.test(
  "desktop smoke allows CDP-only launches with the Node inspector fuse off and rejects non-loopback inspectors",
  async () => {
    const args = [
      "--agent-native-desktop-smoke",
      "--agent-native-proof-no-shortcut",
      "--agent-native-proof-root=/private/tmp/t3-desktop-launch-test",
      "--agent-native-proof-profile=desktop-smoke",
      "--remote-debugging-port=0",
    ];
    const baseOptions = {
      tmpdir: () => "/private/tmp",
      env: {
        AGENT_NATIVE_APP_URL_OVERRIDES: "slides=http://127.0.0.1:3241,mail=http://[::1]:4321",
      },
    };
    const cdpOnly = await boot(args, undefined, baseOptions);
    NodeAssert.equal(cdpOnly.inspectorCloseCount, 1);
    NodeAssert.equal(cdpOnly.switches.get("remote-debugging-port"), "0");
    NodeAssert.equal(cdpOnly.switches.get("remote-debugging-address"), "127.0.0.1");
    NodeAssert.equal(cdpOnly.env.AGENT_NATIVE_DESKTOP_SMOKE, "1");

    await NodeAssert.rejects(
      boot(args, undefined, {
        ...baseOptions,
        inspectorUrl: "ws://0.0.0.0:9229/abc123",
      }),
      /Desktop smoke requires the loopback ephemeral inspector/,
    );
  },
);

NodeTest.test("desktop smoke refuses an empty app URL override", async () => {
  await NodeAssert.rejects(
    boot(
      [
        "--agent-native-desktop-smoke",
        "--agent-native-proof-root=/private/tmp/t3-desktop-launch-test",
        "--agent-native-proof-profile=desktop-smoke",
      ],
      undefined,
      {
        tmpdir: () => "/private/tmp",
        inspectorUrl: "ws://127.0.0.1:41237/abc123",
        env: { AGENT_NATIVE_APP_URL_OVERRIDES: "" },
      },
    ),
    /Desktop smoke requires AGENT_NATIVE_APP_URL_OVERRIDES/,
  );
});

NodeTest.test("desktop smoke refuses a live app URL override", async () => {
  await NodeAssert.rejects(
    boot(
      [
        "--agent-native-desktop-smoke",
        "--agent-native-proof-root=/private/tmp/t3-desktop-launch-test",
        "--agent-native-proof-profile=desktop-smoke",
      ],
      undefined,
      {
        tmpdir: () => "/private/tmp",
        inspectorUrl: "ws://127.0.0.1:41237/abc123",
        env: {
          AGENT_NATIVE_APP_URL_OVERRIDES:
            "slides=http://127.0.0.1:3241,labs=https://labs.agent-native.com/",
        },
      },
    ),
    /Desktop smoke refuses invalid AGENT_NATIVE_APP_URL_OVERRIDES/,
  );
});

NodeTest.test("desktop smoke refuses a malformed app URL override", async () => {
  await NodeAssert.rejects(
    boot(
      [
        "--agent-native-desktop-smoke",
        "--agent-native-proof-root=/private/tmp/t3-desktop-launch-test",
        "--agent-native-proof-profile=desktop-smoke",
      ],
      undefined,
      {
        tmpdir: () => "/private/tmp",
        inspectorUrl: "ws://127.0.0.1:41237/abc123",
        env: { AGENT_NATIVE_APP_URL_OVERRIDES: "slides=http://127.0.0.1:3241,broken-entry" },
      },
    ),
    /Desktop smoke refuses invalid AGENT_NATIVE_APP_URL_OVERRIDES/,
  );
});

NodeTest.test("desktop smoke refuses missing or mismatched isolation arguments", async () => {
  await NodeAssert.rejects(
    boot(["--agent-native-desktop-smoke", "--inspect=0", "--remote-debugging-port=0"]),
    /dedicated proof root and profile/,
  );
  await NodeAssert.rejects(
    boot(
      [
        "--agent-native-desktop-smoke-suffix",
        "--agent-native-proof-root=/private/tmp/t3-desktop-launch-test",
        "--agent-native-proof-profile=desktop-smoke",
      ],
      undefined,
      { tmpdir: () => "/private/tmp" },
    ),
    /Invalid desktop smoke opt-in/,
  );
  await NodeAssert.rejects(
    boot(
      [
        "--agent-native-desktop-smoke",
        "--agent-native-proof-root=/private/tmp/t3-desktop-launch-test",
        "--agent-native-proof-profile=daily-driver",
        "--remote-debugging-port=0",
      ],
      undefined,
      { tmpdir: () => "/private/tmp" },
    ),
    /dedicated proof root and profile/,
  );
  await NodeAssert.rejects(
    boot(
      [
        "--agent-native-desktop-smoke",
        "--agent-native-proof-root=/private/other/t3-desktop-launch-test",
        "--agent-native-proof-profile=desktop-smoke",
        "--remote-debugging-port=0",
      ],
      undefined,
      { tmpdir: () => "/private/tmp" },
    ),
    /dedicated temporary directory/,
  );
});

NodeTest.test(
  "explicit QA CDP enables a loopback-only Chromium endpoint without proof isolation",
  async () => {
    const { env, harness, switches, inspectorCloseCount } = await boot(
      [
        "--agent-native-qa-cdp",
        "--remote-debugging-port=9222",
        "--remote-debugging-address=0.0.0.0",
        "--remote-debugging-pipe",
        "--remote-allow-origins=*",
      ],
      undefined,
      {
        execPath: "/private/test-user/Applications/QA/Agent-Native.app/Contents/MacOS/Agent-Native",
      },
    );
    NodeAssert.equal(switches.get("remote-debugging-address"), "127.0.0.1");
    NodeAssert.equal(switches.get("remote-debugging-port"), "9419");
    NodeAssert.equal(env.AGENT_NATIVE_ISOLATED, undefined);
    NodeAssert.equal(env.AGENT_NATIVE_PROFILE_ROOT, undefined);
    NodeAssert.equal(harness, false);
    NodeAssert.equal(inspectorCloseCount, 1);
  },
);

NodeTest.test(
  "QA CDP refuses the /Applications install even with a Chromium port argument",
  async () => {
    await NodeAssert.rejects(
      boot(["--agent-native-qa-cdp", "--remote-debugging-port=9222"], undefined, {
        execPath: "/Applications/Agent-Native.app/Contents/MacOS/Agent-Native",
      }),
      /QA CDP is unavailable for the Applications install/,
    );
  },
);

NodeTest.test("QA CDP refuses an executable symlink that resolves into /Applications", async () => {
  await NodeAssert.rejects(
    boot(["--agent-native-qa-cdp"], undefined, {
      execPath: "/Users/test/Applications/Agent-Native.app/Contents/MacOS/Agent-Native",
      realpathSync: () => "/Applications/Agent-Native.app/Contents/MacOS/Agent-Native",
    }),
    /QA CDP is unavailable for the Applications install/,
  );
});

NodeTest.test(
  "QA CDP refuses a raw /Applications executable path that resolves outside",
  async () => {
    await NodeAssert.rejects(
      boot(["--agent-native-qa-cdp"], undefined, {
        execPath: "/Applications/Agent-Native.app/Contents/MacOS/Agent-Native",
        realpathSync: () => "/Users/test/Agent-Native.app/Contents/MacOS/Agent-Native",
      }),
      /QA CDP is unavailable for the Applications install/,
    );
  },
);

NodeTest.test("QA CDP can also be opted into with the exact environment value", async () => {
  const { env, harness, switches, inspectorCloseCount } = await boot([], undefined, {
    env: { AGENT_NATIVE_QA_CDP: "1" },
  });
  NodeAssert.equal(switches.get("remote-debugging-address"), "127.0.0.1");
  NodeAssert.equal(switches.get("remote-debugging-port"), "9419");
  NodeAssert.equal(env.AGENT_NATIVE_ISOLATED, undefined);
  NodeAssert.equal(harness, false);
  NodeAssert.equal(inspectorCloseCount, 1);
});

NodeTest.test("an unrelated QA CDP environment value does not enable debugging", async () => {
  const { switches } = await boot([], undefined, { env: { AGENT_NATIVE_QA_CDP: "true" } });
  NodeAssert.equal(switches.has("remote-debugging-port"), false);
  NodeAssert.equal(switches.has("remote-debugging-address"), false);
});

NodeTest.test("QA CDP rejects unsupported platforms and malformed opt-in flags", async () => {
  await NodeAssert.rejects(
    boot(["--agent-native-qa-cdp"], undefined, { platform: "linux" }),
    /QA CDP is only available on macOS/,
  );
  await NodeAssert.rejects(
    boot(["--agent-native-qa-cdp", "--agent-native-proof-profile=qa-test"]),
    /QA CDP cannot be used with an isolated proof profile/,
  );
  for (const argv of [
    ["--agent-native-qa-cdp", "--agent-native-qa-cdp"],
    ["--agent-native-qa-cdp=1"],
  ])
    await NodeAssert.rejects(boot(argv), /Invalid QA CDP opt-in/);
});

for (const [label, value, expected] of [
  ["false", "false", "false"],
  ["true", "true", "true"],
] as const) {
  NodeTest.test(`normal launch honors explicit operator value ${label}`, async () => {
    const { env } = await boot([], undefined, { env: { T3CODE_DISABLE_AUTO_UPDATE: value } });
    NodeAssert.equal(env.T3CODE_DISABLE_AUTO_UPDATE, expected);
  });
}

NodeTest.test("default isolated proof launch stays forced-disabled", async () => {
  const { env } = await boot(["--agent-native-verify"]);
  NodeAssert.equal(env.AGENT_NATIVE_DISABLE_AUTO_UPDATE, "1");
  NodeAssert.equal(env.T3CODE_DISABLE_AUTO_UPDATE, undefined);
  NodeAssert.equal(env.AGENT_NATIVE_QA_UPDATE_PROFILE, undefined);
});

NodeTest.test("verification is opt-in and isolated in the daily profile", async () => {
  const { env, harness } = await boot(["--agent-native-verify"]);
  NodeAssert.equal(env.HOME, undefined);
  NodeAssert.equal(
    env.AGENT_NATIVE_PROFILE_ROOT,
    "/private/test-user/.agent-native-desktop-proof/daily-driver",
  );
  NodeAssert.equal(env.PATH, "/usr/bin");
  NodeAssert.equal(env.PRIVATE_TEST_VALUE, undefined);
  NodeAssert.equal(env.AGENT_NATIVE_ISOLATED, "1");
  NodeAssert.equal(harness, true);
});

NodeTest.test(
  "isolated proof preserves the real home while all runtime stores remain scoped",
  async () => {
    const { env, harness } = await boot(
      ["--agent-native-proof-profile=qa-overnight-home"],
      "/private/test-user",
    );
    const profile = "/private/test-user/.agent-native-desktop-proof/qa-overnight-home";
    NodeAssert.equal(env.HOME, "/private/test-user");
    NodeAssert.equal(env.AGENT_NATIVE_PROFILE_ROOT, profile);
    NodeAssert.equal(env.TMPDIR, NodePath.join(profile, "tmp"));
    for (const key of [
      "T3CODE_HOME",
      "XDG_CONFIG_HOME",
      "XDG_DATA_HOME",
      "XDG_CACHE_HOME",
      "CLAUDE_CONFIG_DIR",
      "CODEX_HOME",
      "PI_CODING_AGENT_DIR",
      "TMPDIR",
    ])
      NodeAssert.ok(env[key]?.startsWith(profile + "/"), key);
    NodeAssert.equal(env.PRIVATE_TEST_VALUE, undefined);
    NodeAssert.equal(harness, true);
  },
);

NodeTest.test(
  "explicit proof root scopes every store under the root namespace and preserves HOME",
  async () => {
    const { env, harness } = await boot(
      ["--agent-native-proof-root=/var/tmp/night-root", "--agent-native-proof-profile=qa-root"],
      "/private/test-user",
    );
    const profile = "/var/tmp/night-root/.agent-native-desktop-proof/qa-root";
    NodeAssert.equal(env.HOME, "/private/test-user");
    NodeAssert.equal(env.AGENT_NATIVE_PROFILE_ROOT, profile);
    NodeAssert.equal(env.AGENT_NATIVE_ISOLATED, "1");
    for (const key of [
      "T3CODE_HOME",
      "XDG_CONFIG_HOME",
      "XDG_DATA_HOME",
      "XDG_CACHE_HOME",
      "CLAUDE_CONFIG_DIR",
      "CODEX_HOME",
      "PI_CODING_AGENT_DIR",
      "TMPDIR",
    ])
      NodeAssert.ok(env[key]?.startsWith(profile + "/"), key);
    NodeAssert.equal(env.PRIVATE_TEST_VALUE, undefined);
    NodeAssert.equal(harness, true);
  },
);

NodeTest.test(
  "only a synthetic Team fixture inside an explicit proof root survives boot",
  async () => {
    const root = "/private/tmp/team-proof";
    const args = [`--agent-native-proof-root=${root}`, "--agent-native-proof-profile=recipient"];
    const directory = NodePath.join(root, "team-mods");
    const actor = "recipient@example.test|Fixture Recipient";
    const preview = { AGENT_NATIVE_TEAM_MODS_DIR: directory, AGENT_NATIVE_TEAM_MODS_AS: actor };
    const lstatSync = (path: string) => ({ isDirectory: () => path === directory });
    const { env } = await boot(args, undefined, { env: preview, lstatSync });
    NodeAssert.equal(env.AGENT_NATIVE_TEAM_MODS_DIR, directory);
    NodeAssert.equal(env.AGENT_NATIVE_TEAM_MODS_AS, actor);
    NodeAssert.equal(env.PRIVATE_TEST_VALUE, undefined);

    for (const options of [
      { env: { AGENT_NATIVE_TEAM_MODS_DIR: directory } },
      { env: { ...preview, AGENT_NATIVE_TEAM_MODS_DIR: "/outside" } },
      { env: { ...preview, AGENT_NATIVE_TEAM_MODS_AS: "other@example.org" } },
      { env: preview, lstatSync: () => undefined },
      { env: preview, lstatSync: () => ({ isDirectory: () => false }) },
    ]) {
      const blocked = await boot(args, undefined, { lstatSync, ...options });
      NodeAssert.equal(blocked.env.AGENT_NATIVE_TEAM_MODS_DIR, undefined);
      NodeAssert.equal(blocked.env.AGENT_NATIVE_TEAM_MODS_AS, undefined);
    }
  },
);

NodeTest.test(
  "proof root alone opts into isolation with the default daily-driver profile",
  async () => {
    const { env, harness } = await boot(["--agent-native-proof-root=/var/tmp/night-root"]);
    NodeAssert.equal(
      env.AGENT_NATIVE_PROFILE_ROOT,
      "/var/tmp/night-root/.agent-native-desktop-proof/daily-driver",
    );
    NodeAssert.equal(env.AGENT_NATIVE_ISOLATED, "1");
    NodeAssert.equal(
      env.T3CODE_HOME,
      "/var/tmp/night-root/.agent-native-desktop-proof/daily-driver/.t3-proof",
    );
    NodeAssert.equal(harness, true);
  },
);

NodeTest.test("proof roots containing '=' are supported", async () => {
  const { env } = await boot(["--agent-native-proof-root=/var/tmp/cache=night"]);
  NodeAssert.equal(
    env.AGENT_NATIVE_PROFILE_ROOT,
    "/var/tmp/cache=night/.agent-native-desktop-proof/daily-driver",
  );
});

for (const [label, root] of [
  ["empty", ""],
  ["relative", "relative/night-root"],
  ["non-normalized traversal", "/var/tmp/night/../root"],
  ["non-normalized trailing slash", "/var/tmp/night-root/"],
] as const) {
  NodeTest.test(`proof root rejects ${label} paths`, async () => {
    await NodeAssert.rejects(boot([`--agent-native-proof-root=${root}`]), /Invalid proof root/);
  });
}

NodeTest.test("proof root rejects duplicate root arguments", async () => {
  await NodeAssert.rejects(
    boot(["--agent-native-proof-root=/var/tmp/one", "--agent-native-proof-root=/var/tmp/two"]),
    /Duplicate proof root/,
  );
});

function realpathFor(overrides: Record<string, string>) {
  return (path: string) => overrides[path] ?? path;
}

NodeTest.test("an isolated profile creates every provider home its own env points at", async () => {
  // A fresh profile must not start with a provider failing because its home is missing: the
  // Codex app server exits with "CODEX_HOME points to ... but that path does not exist".
  const root = "/var/tmp/provider-homes";
  const home = `${root}/.agent-native-desktop-proof/daily-driver`;
  const created: string[] = [];
  await boot([`--agent-native-proof-root=${root}`, "--agent-native-verify"], undefined, {
    mkdirSync: (path: string) => {
      created.push(path);
    },
  }).catch(() => undefined);
  for (const expected of [
    `${home}/.codex`,
    `${home}/.claude`,
    `${home}/.pi/agent`,
    `${home}/.config`,
    `${home}/.local/share`,
    `${home}/.cache`,
    `${home}/.t3-proof`,
    `${home}/tmp`,
  ])
    NodeAssert.ok(
      created.includes(expected),
      `expected the isolated boot to create ${expected}, created: ${created.join(", ")}`,
    );
});

NodeTest.test("symlinked explicit proof root is refused before any mkdir", async () => {
  let created = 0;
  await NodeAssert.rejects(
    boot(["--agent-native-proof-root=/var/tmp/night-root"], undefined, {
      realpathSync: realpathFor({ "/var/tmp/night-root": "/private/canonical-night" }),
      mkdirSync: () => {
        created++;
      },
    }),
    /non-symlink/,
  );
  NodeAssert.equal(created, 0);
});

NodeTest.test(
  "explicit proof root with only the full profile home symlinked is refused",
  async () => {
    const root = "/var/tmp/night-root";
    const home = `${root}/.agent-native-desktop-proof/daily-driver`;
    let created = 0;
    await NodeAssert.rejects(
      boot([`--agent-native-proof-root=${root}`], undefined, {
        realpathSync: realpathFor({ [home]: `${home}-symlink` }),
        mkdirSync: () => {
          created++;
        },
      }),
      /Proof home must be the dedicated non-symlink path/,
    );
    NodeAssert.ok(created > 0);
  },
);

NodeTest.test("aliased namespace is refused before mkdir even with a canonical root", async () => {
  const root = "/var/tmp/night-root";
  const namespace = `${root}/.agent-native-desktop-proof`;
  let created = 0;
  await NodeAssert.rejects(
    boot([`--agent-native-proof-root=${root}`], undefined, {
      realpathSync: realpathFor({ [namespace]: "/private/foreign-namespace" }),
      mkdirSync: () => {
        created++;
      },
    }),
    /non-symlink/,
  );
  NodeAssert.equal(created, 0);
});

for (const [label, argv] of [
  ["bare root", ["--agent-native-proof-root"]],
  ["bare profile", ["--agent-native-proof-profile"]],
  ["space-joined root", ["--agent-native-proof-root", "/var/tmp/night-root"]],
  ["space-joined profile", ["--agent-native-proof-profile", "qa-root"]],
  ["typo root", ["--agent-native-proof-rootx=/var/tmp/night-root"]],
  ["typo profile", ["--agent-native-proof-profilex=qa-root"]],
] as const) {
  NodeTest.test(`malformed proof option (${label}) fails closed before any mkdir`, async () => {
    let created = 0;
    await NodeAssert.rejects(
      boot([...argv], "/private/test-user", {
        mkdirSync: () => {
          created++;
        },
      }),
      /Malformed proof option/,
    );
    NodeAssert.equal(created, 0);
  });
}

NodeTest.test("existing shorthand opt-out token is still accepted", async () => {
  const { env, harness } = await boot(["--agent-native-proof-no-shortcut"]);
  NodeAssert.equal(env.AGENT_NATIVE_ISOLATED, undefined);
  NodeAssert.equal(env.T3CODE_HOME, "/private/test-user/.agent-native-desktop");
  NodeAssert.equal(harness, false);
});

NodeTest.test(
  "explicit proof roots reject symlinked parents before creating directories",
  async () => {
    let created = 0;
    await NodeAssert.rejects(
      boot(["--agent-native-proof-root=/var/tmp/night-root"], undefined, {
        realpathSync: (path) =>
          path === "/var/tmp/night-root" ? "/private/canonical-night" : path,
        mkdirSync: () => {
          created++;
        },
      }),
      /non-symlink/,
    );
    NodeAssert.equal(created, 0);
  },
);

const qaRoot = "/private/test-user/Applications/QA/update-qa-night";
const qaBinary = `${qaRoot}/Agent-Native.app/Contents/MacOS/Agent-Native`;
const qaArgv = [
  "--agent-native-proof-update",
  `--agent-native-proof-root=${qaRoot}`,
  "--agent-native-proof-profile=qa-night",
  "--agent-native-background-proof",
  "--agent-native-proof-no-shortcut",
  "--use-mock-keychain",
];

NodeTest.test(
  "restricted QA update launch enables the updater with its own isolated stores",
  async () => {
    const { env, harness } = await boot([...qaArgv], "/private/test-user", {
      execPath: qaBinary,
    });
    const profile = `${qaRoot}/.agent-native-desktop-proof/qa-night`;
    NodeAssert.equal(env.T3CODE_DISABLE_AUTO_UPDATE, undefined);
    NodeAssert.equal(env.HOME, "/private/test-user");
    NodeAssert.equal(env.AGENT_NATIVE_ISOLATED, "1");
    NodeAssert.equal(env.AGENT_NATIVE_QA_UPDATE_PROFILE, "qa-night");
    NodeAssert.equal(env.AGENT_NATIVE_PROFILE_ROOT, profile);
    for (const key of [
      "T3CODE_HOME",
      "XDG_CONFIG_HOME",
      "XDG_DATA_HOME",
      "XDG_CACHE_HOME",
      "CLAUDE_CONFIG_DIR",
      "CODEX_HOME",
      "PI_CODING_AGENT_DIR",
      "TMPDIR",
    ])
      NodeAssert.ok(env[key]?.startsWith(profile + "/"), key);
    NodeAssert.equal(env.PRIVATE_TEST_VALUE, undefined);
    NodeAssert.equal(harness, true);
  },
);

NodeTest.test("restricted QA update preserves an explicit operator opt-out", async () => {
  const { env } = await boot([...qaArgv], "/private/test-user", {
    execPath: qaBinary,
    env: { T3CODE_DISABLE_AUTO_UPDATE: "1" },
  });
  NodeAssert.equal(env.T3CODE_DISABLE_AUTO_UPDATE, undefined);
  NodeAssert.equal(env.AGENT_NATIVE_DISABLE_AUTO_UPDATE, "1");
  NodeAssert.equal(env.AGENT_NATIVE_ISOLATED, "1");
  NodeAssert.equal(env.AGENT_NATIVE_QA_UPDATE_PROFILE, "qa-night");
});

NodeTest.test("restricted QA update refuses duplicate flag before mkdir", async () => {
  let created = 0;
  await NodeAssert.rejects(
    boot([...qaArgv, "--agent-native-proof-update"], "/private/test-user", {
      execPath: qaBinary,
      mkdirSync: () => {
        created++;
      },
    }),
    /Duplicate proof update/,
  );
  NodeAssert.equal(created, 0);
});

for (const [label, argv] of [
  ["missing root", qaArgv.filter((a) => !a.startsWith("--agent-native-proof-root="))],
  ["missing profile", qaArgv.filter((a) => !a.startsWith("--agent-native-proof-profile="))],
  ["missing background proof", qaArgv.filter((a) => a !== "--agent-native-background-proof")],
  ["missing no-shortcut", qaArgv.filter((a) => a !== "--agent-native-proof-no-shortcut")],
  ["missing mock keychain", qaArgv.filter((a) => a !== "--use-mock-keychain")],
] as const) {
  NodeTest.test(`restricted QA update rejects ${label} before mkdir`, async () => {
    let created = 0;
    await NodeAssert.rejects(
      boot([...argv], "/private/test-user", {
        execPath: qaBinary,
        mkdirSync: () => {
          created++;
        },
      }),
      /Proof update (requires|missing)/,
    );
    NodeAssert.equal(created, 0);
  });
}

NodeTest.test("restricted QA update rejects a foreign binary path before mkdir", async () => {
  let created = 0;
  await NodeAssert.rejects(
    boot([...qaArgv], "/private/test-user", {
      execPath: "/Applications/Agent-Native.app/Contents/MacOS/Agent-Native",
      mkdirSync: () => {
        created++;
      },
    }),
    /dedicated QA path/,
  );
  NodeAssert.equal(created, 0);
});

NodeTest.test("restricted QA update rejects a symlinked binary before mkdir", async () => {
  let created = 0;
  await NodeAssert.rejects(
    boot([...qaArgv], "/private/test-user", {
      execPath: qaBinary,
      realpathSync: (path) => (path === qaBinary ? `${qaBinary}-symlink` : path),
      mkdirSync: () => {
        created++;
      },
    }),
    /dedicated QA path/,
  );
  NodeAssert.equal(created, 0);
});

NodeTest.test("restricted QA update rejects a mismatched run root before mkdir", async () => {
  let created = 0;
  const otherRoot = "/private/test-user/Applications/QA/update-other";
  await NodeAssert.rejects(
    boot(
      [
        "--agent-native-proof-update",
        `--agent-native-proof-root=${otherRoot}`,
        "--agent-native-proof-profile=qa-night",
        "--agent-native-background-proof",
        "--agent-native-proof-no-shortcut",
        "--use-mock-keychain",
      ],
      "/private/test-user",
      {
        execPath: qaBinary,
        mkdirSync: () => {
          created++;
        },
      },
    ),
    /profile must match run root/,
  );
  NodeAssert.equal(created, 0);
});

NodeTest.test("unknown proof-update suffix is rejected as malformed", async () => {
  await NodeAssert.rejects(
    boot(["--agent-native-proof-updatex"], "/private/test-user"),
    /Malformed proof option/,
  );
});

for (const value of ["TRUE", "yes", "on", "invalid"] as const) {
  NodeTest.test(
    `restricted QA bootstrap preserves the supplied update setting ${value}`,
    async () => {
      const { env } = await boot([...qaArgv], "/private/test-user", {
        execPath: qaBinary,
        env: { T3CODE_DISABLE_AUTO_UPDATE: value },
      });
      NodeAssert.equal(env.T3CODE_DISABLE_AUTO_UPDATE, undefined);
      NodeAssert.equal(env.AGENT_NATIVE_DISABLE_AUTO_UPDATE, value);
    },
  );
}

NodeTest.test("duplicate proof profile is rejected before any profile creation", async () => {
  let created = 0;
  await NodeAssert.rejects(
    boot([...qaArgv, "--agent-native-proof-profile=other"], "/private/test-user", {
      execPath: qaBinary,
      mkdirSync: () => {
        created++;
      },
    }),
    /Duplicate proof profile/,
  );
  NodeAssert.equal(created, 0);
});

NodeTest.test(
  "isolated proof profile preserves valid loopback overrides and disables auto-updater",
  async () => {
    const overrides =
      "mail=http://127.0.0.1:4885,calendar=http://localhost:4886,tasks=http://[::1]:4887";
    const { env, harness } = await boot(
      ["--agent-native-proof-profile=qa-installed-mail-02769"],
      "/private/test-user",
      {
        env: {
          AGENT_NATIVE_APP_URL_OVERRIDES: overrides,
          AGENT_NATIVE_DISABLE_AUTO_UPDATE: "0",
          AGENT_NATIVE_DESKTOP_SMOKE: "1",
        },
      },
    );
    NodeAssert.equal(env.AGENT_NATIVE_ISOLATED, "1");
    NodeAssert.equal(env.AGENT_NATIVE_APP_URL_OVERRIDES, overrides);
    NodeAssert.equal(env.AGENT_NATIVE_DESKTOP_SMOKE, undefined);
    NodeAssert.equal(env.AGENT_NATIVE_DISABLE_AUTO_UPDATE, "1");
    NodeAssert.equal(env.PRIVATE_TEST_VALUE, undefined);
    NodeAssert.equal(harness, true);
  },
);

for (const [label, invalidOverride] of [
  ["external https host", "mail=https://evil.example.com"],
  ["private LAN IP", "mail=http://192.168.1.5:3000"],
  ["loopback-prefix spoofed domain", "mail=http://127.0.0.1.evil.com"],
  ["file scheme", "mail=file:///etc/passwd"],
  ["javascript scheme", "mail=javascript:alert(1)"],
  ["embedded credentials", "mail=http://user:pass@127.0.0.1:3000"],
  ["malformed JSON", '{"mail":"http://127.0.0.1:3000"}'],
  ["unknown app id", "unknown-app=http://127.0.0.1:3000"],
] as const) {
  NodeTest.test(
    `isolated proof profile rejects ${label} override before profile creation`,
    async () => {
      let created = 0;
      await NodeAssert.rejects(
        boot(["--agent-native-proof-profile=qa-installed-mail-02769"], "/private/test-user", {
          env: { AGENT_NATIVE_APP_URL_OVERRIDES: invalidOverride },
          mkdirSync: () => {
            created++;
          },
        }),
        /Proof profile refuses invalid AGENT_NATIVE_APP_URL_OVERRIDES/,
      );
      NodeAssert.equal(created, 0);
    },
  );
}

NodeTest.test(
  "normal launch strips spoofed smoke env and keeps auto-updater unchanged",
  async () => {
    const { env, harness } = await boot([], undefined, {
      env: { AGENT_NATIVE_DESKTOP_SMOKE: "1" },
    });
    NodeAssert.equal(env.AGENT_NATIVE_DESKTOP_SMOKE, undefined);
    NodeAssert.equal(env.AGENT_NATIVE_DISABLE_AUTO_UPDATE, undefined);
    NodeAssert.equal(env.AGENT_NATIVE_ISOLATED, undefined);
    NodeAssert.equal(harness, false);
  },
);

NodeTest.test("proof verify and proof update scrub app URL overrides", async () => {
  const verify = await boot(["--agent-native-verify"], "/private/test-user", {
    env: { AGENT_NATIVE_APP_URL_OVERRIDES: "mail=http://127.0.0.1:4885" },
  });
  NodeAssert.equal(verify.env.AGENT_NATIVE_APP_URL_OVERRIDES, undefined);
  NodeAssert.equal(verify.env.AGENT_NATIVE_DISABLE_AUTO_UPDATE, "1");

  const update = await boot([...qaArgv], "/private/test-user", {
    execPath: qaBinary,
    env: { AGENT_NATIVE_APP_URL_OVERRIDES: "mail=http://127.0.0.1:4885" },
  });
  NodeAssert.equal(update.env.AGENT_NATIVE_APP_URL_OVERRIDES, undefined);
});

NodeTest.test(
  "QA quarantined relaunch disables auto-updater and scrubs overrides and smoke env",
  async () => {
    const { env, harness } = await boot([], "/private/test-user", {
      qaQuarantined: true,
      env: {
        AGENT_NATIVE_APP_URL_OVERRIDES: "mail=http://127.0.0.1:4885",
        AGENT_NATIVE_DESKTOP_SMOKE: "1",
      },
    });
    NodeAssert.equal(env.AGENT_NATIVE_DISABLE_AUTO_UPDATE, "1");
    NodeAssert.equal(env.AGENT_NATIVE_APP_URL_OVERRIDES, undefined);
    NodeAssert.equal(env.AGENT_NATIVE_DESKTOP_SMOKE, undefined);
    NodeAssert.equal(env.T3CODE_TELEMETRY_ENABLED, "false");
    NodeAssert.equal(harness, false);
  },
);

const qaTmp = "/private/tmp";
const qaLauncherRoot = `${qaTmp}/t3-qa-launcher-0f8c2d4e-1a2b-4c3d-8e9f-0123456789ab`;
const qaLauncherArgv = [
  "--agent-native-proof-qa",
  `--agent-native-proof-root=${qaLauncherRoot}`,
  "--agent-native-proof-profile=qa-launcher",
  "--agent-native-background-proof",
  "--agent-native-proof-no-shortcut",
  "--use-mock-keychain",
];

NodeTest.test(
  "ordinary QA launch gets a fresh isolated hidden profile with no shortcuts",
  async () => {
    const { env, harness, activationPolicy, focusable, shortcut } = await boot(
      [...qaLauncherArgv],
      "/private/test-user",
      { env: { AGENT_NATIVE_LAUNCHER: "1", AGENT_NATIVE_QA_LAUNCHER: "0" } },
    );
    const profile = `${qaLauncherRoot}/.agent-native-desktop-proof/qa-launcher`;
    NodeAssert.equal(env.AGENT_NATIVE_QA_LAUNCHER, "1");
    NodeAssert.equal(env.AGENT_NATIVE_ISOLATED, "1");
    NodeAssert.equal(env.AGENT_NATIVE_DESKTOP_SMOKE, undefined);
    NodeAssert.equal(env.AGENT_NATIVE_LAUNCHER, undefined);
    NodeAssert.equal(env.AGENT_NATIVE_PROFILE_ROOT, profile);
    for (const key of [
      "T3CODE_HOME",
      "XDG_CONFIG_HOME",
      "CLAUDE_CONFIG_DIR",
      "CODEX_HOME",
      "TMPDIR",
    ])
      NodeAssert.ok(env[key]?.startsWith(profile + "/"), key);
    NodeAssert.equal(env.AGENT_NATIVE_DISABLE_AUTO_UPDATE, "1");
    NodeAssert.equal(env.PRIVATE_TEST_VALUE, undefined);
    NodeAssert.equal(env.AGENT_NATIVE_BACKGROUND_PROOF, "1");
    NodeAssert.equal(activationPolicy, "accessory");
    NodeAssert.equal(focusable, false);
    NodeAssert.equal(shortcut.register(), false);
    NodeAssert.equal(harness, true);
  },
);

NodeTest.test("ordinary QA launch refuses a reused root before creating anything", async () => {
  let created = 0;
  await NodeAssert.rejects(
    boot([...qaLauncherArgv], "/private/test-user", {
      existsSync: (path) => path.endsWith("/.agent-native-desktop-proof"),
      mkdirSync: () => {
        created++;
      },
    }),
    /already used/,
  );
  NodeAssert.equal(created, 0);
});

for (const [label, argv, pattern] of [
  [
    "missing background proof",
    qaLauncherArgv.filter((a) => a !== "--agent-native-background-proof"),
    /required flag/,
  ],
  [
    "missing no-shortcut",
    qaLauncherArgv.filter((a) => a !== "--agent-native-proof-no-shortcut"),
    /required flag/,
  ],
  [
    "missing mock keychain",
    qaLauncherArgv.filter((a) => a !== "--use-mock-keychain"),
    /required flag/,
  ],
  [
    "missing root",
    qaLauncherArgv.filter((a) => !a.startsWith("--agent-native-proof-root=")),
    /own proof root/,
  ],
  [
    "missing profile",
    qaLauncherArgv.filter((a) => !a.startsWith("--agent-native-proof-profile=")),
    /own proof root/,
  ],
  [
    "non-qa profile",
    qaLauncherArgv.map((a) =>
      a.startsWith("--agent-native-proof-profile=")
        ? "--agent-native-proof-profile=daily-driver"
        : a,
    ),
    /own proof root/,
  ],
  [
    "fixed root name",
    qaLauncherArgv.map((a) =>
      a.startsWith("--agent-native-proof-root=")
        ? `--agent-native-proof-root=${qaTmp}/t3-qa-launcher-fixed`
        : a,
    ),
    /fresh t3-qa-launcher/,
  ],
  [
    "root outside tmp",
    qaLauncherArgv.map((a) =>
      a.startsWith("--agent-native-proof-root=")
        ? "--agent-native-proof-root=/private/test-user/t3-qa-launcher-0f8c2d4e-1a2b-4c3d-8e9f-0123456789ab"
        : a,
    ),
    /fresh t3-qa-launcher/,
  ],
  ["duplicate flag", [...qaLauncherArgv, "--agent-native-proof-qa"], /Duplicate QA/],
  ["with update", [...qaLauncherArgv, "--agent-native-proof-update"], /cannot combine/],
  ["with verify", [...qaLauncherArgv, "--agent-native-verify"], /cannot combine/],
  ["with smoke", [...qaLauncherArgv, "--agent-native-desktop-smoke"], /Desktop smoke requires/],
] as const) {
  NodeTest.test(`ordinary QA launch fails closed: ${label}`, async () => {
    let created = 0;
    await NodeAssert.rejects(
      boot([...argv], "/private/test-user", {
        mkdirSync: () => {
          created++;
        },
      }),
      pattern,
    );
    NodeAssert.equal(created, 0);
  });
}

NodeTest.test("the QA launcher marker never survives a normal or smoke boot", async () => {
  const normal = await boot([], "/private/test-user", { env: { AGENT_NATIVE_QA_LAUNCHER: "1" } });
  NodeAssert.equal(normal.env.AGENT_NATIVE_QA_LAUNCHER, undefined);
  NodeAssert.equal(normal.shortcut.register(), true);
  NodeAssert.equal(normal.focusable, true);
});

const qaReopenArgv = [
  "--agent-native-proof-qa-reopen",
  `--agent-native-proof-root=${qaLauncherRoot}`,
  "--agent-native-proof-profile=qa-launcher",
  "--agent-native-background-proof",
  "--agent-native-proof-no-shortcut",
  "--use-mock-keychain",
];

NodeTest.test(
  "QA reopen boots an existing isolated hidden QA profile with no shortcuts",
  async () => {
    const profile = `${qaLauncherRoot}/.agent-native-desktop-proof/qa-launcher`;
    const { env, harness, activationPolicy, focusable, shortcut } = await boot(
      [...qaReopenArgv],
      "/private/test-user",
      {
        existsSync: (path) => path === profile,
      },
    );
    NodeAssert.equal(env.AGENT_NATIVE_QA_LAUNCHER, "1");
    NodeAssert.equal(env.AGENT_NATIVE_ISOLATED, "1");
    NodeAssert.equal(env.AGENT_NATIVE_PROFILE_ROOT, profile);
    NodeAssert.equal(env.AGENT_NATIVE_BACKGROUND_PROOF, "1");
    NodeAssert.equal(activationPolicy, "accessory");
    NodeAssert.equal(focusable, false);
    NodeAssert.equal(shortcut.register(), false);
    NodeAssert.equal(harness, true);
  },
);

NodeTest.test("only a QA launch may point the updater at a loopback test feed", async () => {
  const feed = {
    T3CODE_DESKTOP_MOCK_UPDATES: "true",
    T3CODE_DESKTOP_MOCK_UPDATE_SERVER_PORT: "41999",
  };
  const profile = `${qaLauncherRoot}/.agent-native-desktop-proof/qa-launcher`;
  const qa = (env: Record<string, string>) =>
    boot([...qaReopenArgv], "/private/test-user", {
      existsSync: (path) => path === profile,
      env,
    });
  const valid = await qa(feed);
  NodeAssert.equal(valid.env.T3CODE_DESKTOP_MOCK_UPDATES, "true");
  NodeAssert.equal(valid.env.T3CODE_DESKTOP_MOCK_UPDATE_SERVER_PORT, "41999");
  NodeAssert.equal(valid.env.AGENT_NATIVE_DISABLE_AUTO_UPDATE, undefined);

  const smokeTemp = "C:\\Temp";
  const refused = {
    "operator opt-out": await qa({ ...feed, AGENT_NATIVE_DISABLE_AUTO_UPDATE: "1" }),
    "invalid port": await qa({ ...feed, T3CODE_DESKTOP_MOCK_UPDATE_SERVER_PORT: "99999" }),
    "no opt-in": await qa({ T3CODE_DESKTOP_MOCK_UPDATE_SERVER_PORT: "41999" }),
    smoke: await boot(
      [
        "--agent-native-desktop-smoke",
        "--agent-native-proof-no-shortcut",
        "--agent-native-proof-root=" + NodePath.win32.join(smokeTemp, "t3-desktop-launch-updater"),
        "--agent-native-proof-profile=desktop-smoke",
        "--remote-debugging-port=0",
      ],
      undefined,
      {
        platform: "win32",
        tmpdir: () => smokeTemp,
        env: { ...feed, AGENT_NATIVE_APP_URL_OVERRIDES: "mail=http://127.0.0.1:4885" },
      },
    ),
  };
  for (const [label, { env }] of Object.entries(refused)) {
    NodeAssert.equal(env.T3CODE_DESKTOP_MOCK_UPDATES, undefined, label);
    NodeAssert.equal(env.AGENT_NATIVE_DISABLE_AUTO_UPDATE, "1", label);
  }
});

NodeTest.test("QA reopen fails closed when the profile does not exist yet", async () => {
  let created = 0;
  await NodeAssert.rejects(
    boot([...qaReopenArgv], "/private/test-user", {
      existsSync: () => false,
      mkdirSync: () => {
        created++;
      },
    }),
    /requires an existing QA profile/,
  );
  NodeAssert.equal(created, 0);
});

NodeTest.test("QA reopen refuses combining with fresh --agent-native-proof-qa", async () => {
  const profile = `${qaLauncherRoot}/.agent-native-desktop-proof/qa-launcher`;
  await NodeAssert.rejects(
    boot([...qaReopenArgv, "--agent-native-proof-qa"], "/private/test-user", {
      existsSync: (path) => path === profile,
    }),
    /cannot combine fresh and reopen/,
  );
});

const linuxQaTmp = "/tmp";
const linuxQaLauncherRoot = `${linuxQaTmp}/anq-0f8c2d4e`;
const linuxQaLauncherArgv = [
  "--agent-native-proof-qa",
  `--agent-native-proof-root=${linuxQaLauncherRoot}`,
  "--agent-native-proof-profile=qa-store",
  "--agent-native-background-proof",
  "--agent-native-proof-no-shortcut",
  "--password-store=basic",
];

NodeTest.test(
  "Linux ordinary QA launch uses --password-store=basic, short TMPDIR, and preserves X11 env",
  async () => {
    const { env, harness, activationPolicy, focusable, shortcut } = await boot(
      [...linuxQaLauncherArgv],
      "/home/test-user",
      {
        platform: "linux",
        tmpdir: () => linuxQaTmp,
        env: { DISPLAY: ":99", XAUTHORITY: "/tmp/xvfb-auth", SECRET_TOKEN: "drop-me" },
      },
    );
    NodeAssert.equal(env.AGENT_NATIVE_QA_LAUNCHER, "1");
    NodeAssert.equal(env.AGENT_NATIVE_ISOLATED, "1");
    NodeAssert.equal(env.AGENT_NATIVE_BACKGROUND_PROOF, "1");
    NodeAssert.equal(env.TMPDIR, `${linuxQaLauncherRoot}/tmp`);
    // Chromium places SingletonSocket at $TMPDIR/scoped_dirXXXXXX/SingletonSocket; keep it well under 80 bytes.
    NodeAssert.ok(
      `${env.TMPDIR}/scoped_dirXXXXXX/SingletonSocket`.length < 80,
      `Expected short SingletonSocket path, got ${env.TMPDIR}`,
    );
    NodeAssert.equal(env.DISPLAY, ":99");
    NodeAssert.equal(env.XAUTHORITY, "/tmp/xvfb-auth");
    NodeAssert.equal(env.SECRET_TOKEN, undefined);
    NodeAssert.equal(activationPolicy, undefined);
    NodeAssert.equal(focusable, false);
    NodeAssert.equal(shortcut.register(), false);
    NodeAssert.equal(harness, true);
  },
);

NodeTest.test("Windows QA launch keeps TEMP short enough for the installer", async () => {
  const temp = "C:\\Users\\RUNNER~1\\AppData\\Local\\Temp";
  const root = NodePath.win32.join(temp, "anq-0123456789ab");
  const { env } = await boot(
    [
      "--agent-native-proof-qa",
      `--agent-native-proof-root=${root}`,
      "--agent-native-proof-profile=qa-updater",
      "--agent-native-background-proof",
      "--agent-native-proof-no-shortcut",
      "--use-mock-keychain",
    ],
    undefined,
    { platform: "win32", tmpdir: () => temp },
  );
  NodeAssert.equal(env.TEMP, NodePath.win32.join(root, "tmp"));
  NodeAssert.equal(env.TMP, env.TEMP);
});

NodeTest.test("Linux ordinary QA launch fails closed without --password-store=basic", async () => {
  const macOnlyArgv = linuxQaLauncherArgv.map((arg) =>
    arg === "--password-store=basic" ? "--use-mock-keychain" : arg,
  );
  await NodeAssert.rejects(
    boot(macOnlyArgv, "/home/test-user", {
      platform: "linux",
      tmpdir: () => linuxQaTmp,
    }),
    /required flag/,
  );
});

NodeTest.test("Linux QA reopen boots an existing isolated hidden QA profile", async () => {
  const profile = `${linuxQaLauncherRoot}/.agent-native-desktop-proof/qa-store`;
  const linuxQaReopenArgv = linuxQaLauncherArgv.map((arg) =>
    arg === "--agent-native-proof-qa" ? "--agent-native-proof-qa-reopen" : arg,
  );
  const { env, harness, activationPolicy, focusable, shortcut } = await boot(
    linuxQaReopenArgv,
    "/home/test-user",
    {
      platform: "linux",
      tmpdir: () => linuxQaTmp,
      existsSync: (path) => path === profile,
      env: { DISPLAY: ":99" },
    },
  );
  NodeAssert.equal(env.AGENT_NATIVE_QA_LAUNCHER, "1");
  NodeAssert.equal(env.TMPDIR, `${linuxQaLauncherRoot}/tmp`);
  NodeAssert.equal(env.DISPLAY, ":99");
  NodeAssert.equal(activationPolicy, undefined);
  NodeAssert.equal(focusable, false);
  NodeAssert.equal(shortcut.register(), false);
  NodeAssert.equal(harness, true);
});
