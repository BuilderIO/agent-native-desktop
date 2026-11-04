import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";

import { configureQaUpdater } from "../../apps/desktop/src/electron/QaUpdateConfiguration.ts";

const HOME = "/private/test-user";
const QA_ROOT = `${HOME}/Applications/QA/update-qa-night`;
const QA_APP = `${QA_ROOT}/Agent-Native.app`;
const QA_BINARY = `${QA_APP}/Contents/MacOS/Agent-Native`;
const PROFILE_ROOT = `${QA_ROOT}/.agent-native-desktop-proof/qa-night`;
const USER_DATA = `${PROFILE_ROOT}/Library/Application Support/agent-native-desktop`;
const QA_CONFIG = `${PROFILE_ROOT}/app-update-qa.yml`;
const ORIGINAL_CONFIG = `${QA_APP}/Contents/Resources/app-update.yml`;

const ORIGINAL_YML = [
  "provider: github",
  "owner: example",
  "repo: example-desktop",
  "updaterCacheDirName: agent-native-desktop-updater",
  "channel: latest",
  "",
].join("\n");
const QA_YML = ORIGINAL_YML.replace(
  "updaterCacheDirName: agent-native-desktop-updater",
  "updaterCacheDirName: agent-native-update-qa-qa-night",
);

function baseArgv() {
  return [
    "--agent-native-proof-update",
    `--agent-native-proof-root=${QA_ROOT}`,
    "--agent-native-proof-profile=qa-night",
    "--agent-native-background-proof",
    "--agent-native-proof-no-shortcut",
    "--use-mock-keychain",
  ];
}

function baseEnv(overrides: Record<string, string | undefined> = {}) {
  return {
    AGENT_NATIVE_ISOLATED: "1",
    AGENT_NATIVE_QA_UPDATE_PROFILE: "qa-night",
    AGENT_NATIVE_PROFILE_ROOT: PROFILE_ROOT,
    T3CODE_HOME: `${PROFILE_ROOT}/.t3-proof`,
    ...overrides,
  };
}

function makeFs(files: Record<string, string>, symlinks: Record<string, string> = {}) {
  let reads = 0;
  const fs = {
    readFileSync(path: string, _encoding: "utf8"): string {
      reads++;
      if (path in files) return files[path]!;
      throw new Error(`ENOENT: ${path}`);
    },
    realpathSync(path: string): string {
      return symlinks[path] ?? path;
    },
    get reads() {
      return reads;
    },
  };
  return fs;
}

function makeUpdater() {
  return {
    updateConfigPath: "original-config-path",
    autoRunAppAfterInstall: true,
  };
}

function validFiles() {
  return { [ORIGINAL_CONFIG]: ORIGINAL_YML, [QA_CONFIG]: QA_YML };
}

function configure(
  overrides: {
    argv?: string[];
    env?: Record<string, string | undefined>;
    execPath?: string;
    fs?: ReturnType<typeof makeFs>;
    updater?: ReturnType<typeof makeUpdater>;
    isPackaged?: boolean;
    userDataPath?: string | undefined;
  } = {},
) {
  const updater = overrides.updater ?? makeUpdater();
  const fs = overrides.fs ?? makeFs(validFiles());
  const result = configureQaUpdater({
    argv: overrides.argv ?? baseArgv(),
    env: overrides.env ?? baseEnv(),
    execPath: overrides.execPath ?? QA_BINARY,
    fs,
    updater,
    isPackaged: overrides.isPackaged ?? true,
    userDataPath: overrides.userDataPath ?? USER_DATA,
    userHome: HOME,
    qaConfigPath: QA_CONFIG,
    originalConfigPath: ORIGINAL_CONFIG,
  });
  return { result, updater, fs };
}

NodeTest.test("normal launch without the QA flag leaves the updater untouched", () => {
  const { result, updater, fs } = configure({
    argv: ["--agent-native-proof-profile=qa-night"],
    env: baseEnv(),
  });
  NodeAssert.equal(result.applied, false);
  NodeAssert.equal(updater.updateConfigPath, "original-config-path");
  NodeAssert.equal(updater.autoRunAppAfterInstall, true);
  NodeAssert.equal(fs.reads, 0);
});

NodeTest.test("normal launch never reads QA files even when env is spoofed", () => {
  const { result, updater, fs } = configure({
    argv: [],
    env: baseEnv({ AGENT_NATIVE_QA_UPDATE_PROFILE: "qa-night" }),
  });
  NodeAssert.equal(result.applied, false);
  NodeAssert.equal(updater.updateConfigPath, "original-config-path");
  NodeAssert.equal(updater.autoRunAppAfterInstall, true);
  NodeAssert.equal(fs.reads, 0);
});

NodeTest.test("valid QA launch applies cache config and disables auto-run before use", () => {
  const { result, updater } = configure();
  NodeAssert.equal(result.applied, true);
  NodeAssert.equal(updater.updateConfigPath, QA_CONFIG);
  NodeAssert.equal(updater.autoRunAppAfterInstall, false);
});

NodeTest.test("repeated QA configuration is idempotent", () => {
  const updater = makeUpdater();
  const fs = makeFs(validFiles());
  const first = configureQaUpdater({
    argv: baseArgv(),
    env: baseEnv(),
    execPath: QA_BINARY,
    fs,
    updater,
    isPackaged: true,
    userDataPath: USER_DATA,
    qaConfigPath: QA_CONFIG,
    userHome: HOME,
    originalConfigPath: ORIGINAL_CONFIG,
  });
  const second = configureQaUpdater({
    argv: baseArgv(),
    env: baseEnv(),
    execPath: QA_BINARY,
    fs,
    updater,
    isPackaged: true,
    userDataPath: USER_DATA,
    qaConfigPath: QA_CONFIG,
    userHome: HOME,
    originalConfigPath: ORIGINAL_CONFIG,
  });
  NodeAssert.equal(first.applied, true);
  NodeAssert.equal(second.applied, true);
  NodeAssert.equal(updater.updateConfigPath, QA_CONFIG);
  NodeAssert.equal(updater.autoRunAppAfterInstall, false);
  NodeAssert.equal((updater as Record<string, unknown>)["feedURL"], undefined);
});

for (const [label, mutate] of [
  ["changed provider", (s: string) => s.replace("provider: github", "provider: s3")],
  ["changed header", (s: string) => s.replace("owner: example", "owner: attacker")],
  ["extra line", (s: string) => `${s}extra: value\n`],
  ["missing cache line", (s: string) => s.replace(/^updaterCacheDirName:.*\n/m, "")],
] as const) {
  NodeTest.test(`QA config with ${label} is refused before touching the updater`, () => {
    const fs = makeFs({ [ORIGINAL_CONFIG]: ORIGINAL_YML, [QA_CONFIG]: mutate(QA_YML) });
    const updater = makeUpdater();
    NodeAssert.throws(
      () =>
        configureQaUpdater({
          argv: baseArgv(),
          env: baseEnv(),
          execPath: QA_BINARY,
          fs,
          updater,
          isPackaged: true,
          userDataPath: USER_DATA,
          qaConfigPath: QA_CONFIG,
          userHome: HOME,
          originalConfigPath: ORIGINAL_CONFIG,
        }),
      /QA configuration/,
    );
    NodeAssert.equal(updater.updateConfigPath, "original-config-path");
    NodeAssert.equal(updater.autoRunAppAfterInstall, true);
  });
}

NodeTest.test("QA config with an unsafe cache dir name is refused", () => {
  const fs = makeFs({
    [ORIGINAL_CONFIG]: ORIGINAL_YML.replace(
      "updaterCacheDirName: agent-native-desktop-updater",
      'updaterCacheDirName: "bad name"',
    ),
    [QA_CONFIG]: QA_YML,
  });
  NodeAssert.throws(
    () =>
      configureQaUpdater({
        argv: baseArgv(),
        env: baseEnv(),
        execPath: QA_BINARY,
        fs,
        updater: makeUpdater(),
        isPackaged: true,
        userDataPath: USER_DATA,
        qaConfigPath: QA_CONFIG,
        userHome: HOME,
        originalConfigPath: ORIGINAL_CONFIG,
      }),
    /QA configuration/,
  );
});

NodeTest.test("missing QA config is refused before touching the updater", () => {
  const updater = makeUpdater();
  NodeAssert.throws(
    () =>
      configureQaUpdater({
        argv: baseArgv(),
        env: baseEnv(),
        execPath: QA_BINARY,
        fs: makeFs({ [ORIGINAL_CONFIG]: ORIGINAL_YML }),
        updater,
        isPackaged: true,
        userDataPath: USER_DATA,
        qaConfigPath: QA_CONFIG,
        userHome: HOME,
        originalConfigPath: ORIGINAL_CONFIG,
      }),
    /QA configuration/,
  );
  NodeAssert.equal(updater.updateConfigPath, "original-config-path");
});

NodeTest.test("symlinked QA config is refused before touching the updater", () => {
  const fs = makeFs(validFiles(), { [QA_CONFIG]: "/private/foreign.yml" });
  NodeAssert.throws(
    () =>
      configureQaUpdater({
        argv: baseArgv(),
        env: baseEnv(),
        execPath: QA_BINARY,
        fs,
        updater: makeUpdater(),
        isPackaged: true,
        userDataPath: USER_DATA,
        qaConfigPath: QA_CONFIG,
        userHome: HOME,
        originalConfigPath: ORIGINAL_CONFIG,
      }),
    /QA configuration/,
  );
});

NodeTest.test("symlinked QA binary is refused before touching the updater", () => {
  const fs = makeFs(validFiles(), { [QA_BINARY]: `${QA_BINARY}-symlink` });
  const updater = makeUpdater();
  NodeAssert.throws(
    () =>
      configureQaUpdater({
        argv: baseArgv(),
        env: baseEnv(),
        execPath: QA_BINARY,
        fs,
        updater,
        isPackaged: true,
        userDataPath: USER_DATA,
        qaConfigPath: QA_CONFIG,
        userHome: HOME,
        originalConfigPath: ORIGINAL_CONFIG,
      }),
    /QA configuration/,
  );
  NodeAssert.equal(updater.updateConfigPath, "original-config-path");
});

const denyCases: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
  ["operator opt-out", { env: baseEnv({ T3CODE_DISABLE_AUTO_UPDATE: "1" }) }],
  ["mismatched user data path", { userDataPath: `${PROFILE_ROOT}/Library/Other` }],
  ["not packaged", { isPackaged: false }],
  ["wrong binary", { execPath: "/Applications/Agent-Native.app/Contents/MacOS/Agent-Native" }],
  ["env not isolated", { env: baseEnv({ AGENT_NATIVE_ISOLATED: undefined }) }],
  ["mismatched profile env", { env: baseEnv({ AGENT_NATIVE_QA_UPDATE_PROFILE: "other" }) }],
  ["mismatched profile root env", { env: baseEnv({ AGENT_NATIVE_PROFILE_ROOT: "/tmp/other" }) }],
  ["mismatched t3code home", { env: baseEnv({ T3CODE_HOME: "/tmp/other" }) }],
  ["mismatched argv root", { argv: baseArgv().map((a) => a.replace(QA_ROOT, "/tmp/other")) }],
  [
    "missing background proof",
    { argv: baseArgv().filter((a) => a !== "--agent-native-background-proof") },
  ],
  [
    "missing no-shortcut",
    { argv: baseArgv().filter((a) => a !== "--agent-native-proof-no-shortcut") },
  ],
  ["missing mock keychain", { argv: baseArgv().filter((a) => a !== "--use-mock-keychain") }],
  ["duplicate profile", { argv: [...baseArgv(), "--agent-native-proof-profile=qa-night"] }],
];

for (const [label, overrides] of denyCases) {
  NodeTest.test(`QA launch with ${label} is denied before any updater mutation`, () => {
    const updater = makeUpdater();
    NodeAssert.throws(() => configure({ ...overrides, updater }), /QA configuration/);
    NodeAssert.equal(updater.updateConfigPath, "original-config-path");
    NodeAssert.equal(updater.autoRunAppAfterInstall, true);
  });
}

NodeTest.test(
  "the pinned updater setter-only config API works without reading a nonexistent getter",
  () => {
    const writes: string[] = [];
    const updater = {
      set updateConfigPath(value: string) {
        writes.push(value);
      },
      autoRunAppAfterInstall: true,
    };
    NodeAssert.doesNotThrow(() => configure({ updater }));
    NodeAssert.deepEqual(writes, [QA_CONFIG]);
    NodeAssert.equal(updater.autoRunAppAfterInstall, false);
  },
);
NodeTest.test("duplicate cache keys in the packaged original are rejected", () => {
  const original = ORIGINAL_YML + "updaterCacheDirName: second-cache\n";
  const copy = original.replace(
    "updaterCacheDirName: agent-native-desktop-updater",
    "updaterCacheDirName: agent-native-update-qa-qa-night",
  );
  NodeAssert.throws(
    () => configure({ fs: makeFs({ [ORIGINAL_CONFIG]: original, [QA_CONFIG]: copy }) }),
    /QA configuration/,
  );
});
NodeTest.test("a profile redirected after bootstrap is rejected before updater mutation", () => {
  const updater = makeUpdater();
  NodeAssert.throws(
    () => configure({ updater, fs: makeFs(validFiles(), { [PROFILE_ROOT]: "/foreign-profile" }) }),
    /QA configuration/,
  );
  NodeAssert.equal(updater.updateConfigPath, "original-config-path");
});
NodeTest.test(
  "a failed realpath has the generic rejection rather than raw filesystem details",
  () => {
    const fs = makeFs(validFiles());
    fs.realpathSync = () => {
      throw new Error("private synthetic filesystem detail");
    };
    NodeAssert.throws(
      () => configure({ fs }),
      /^Error: QA configuration is not valid for this launch$/,
    );
  },
);
