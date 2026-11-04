import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import * as NodeFSP from "node:fs/promises";
import * as NodeVM from "node:vm";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";

async function boot(
  argv: string[],
  existingHome?: string,
  options?: {
    realpathSync?: (path: string) => string;
    mkdirSync?: (path: string) => void;
    env?: Record<string, string>;
    execPath?: string;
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
  NodeVM.runInNewContext(code, {
    process: {
      argv,
      env,
      execPath:
        options?.execPath ??
        "/private/test-user/Applications/QA/update-qa-night/Agent-Native.app/Contents/MacOS/Agent-Native",
    },
    require(id: string) {
      if (id === "node:path") return NodePath;
      if (id === "node:os") return { userInfo: () => ({ homedir: "/private/test-user" }) };
      if (id === "node:fs")
        return {
          mkdirSync: options?.mkdirSync ?? (() => {}),
          realpathSync: options?.realpathSync ?? ((path: string) => path),
        };
      if (id.includes("mainHarness"))
        return {
          installMainHarness: () => {
            harness = true;
          },
        };
      return {};
    },
  });
  return { env, harness };
}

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
  NodeAssert.equal(env.T3CODE_DISABLE_AUTO_UPDATE, "1");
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
  NodeAssert.equal(env.T3CODE_DISABLE_AUTO_UPDATE, "1");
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
      NodeAssert.equal(env.T3CODE_DISABLE_AUTO_UPDATE, value);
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
