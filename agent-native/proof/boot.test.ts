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
  },
) {
  const source = await NodeFSP.readFile(
    new URL("../../apps/desktop/src/boot.ts", import.meta.url),
    "utf8",
  );
  const code = NodeModule.stripTypeScriptTypes(source);
  const env: Record<string, string> = { PATH: "/usr/bin", PRIVATE_TEST_VALUE: "discard" };
  if (existingHome !== undefined) env.HOME = existingHome;
  let harness = false;
  NodeVM.runInNewContext(code, {
    process: { argv, env },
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

NodeTest.test("shipped launches keep the real home so the keychain resolves", async () => {
  const { env, harness } = await boot([]);
  NodeAssert.equal(env.HOME, undefined);
  NodeAssert.equal(env.PRIVATE_TEST_VALUE, "discard");
  NodeAssert.equal(env.AGENT_NATIVE_ISOLATED, undefined);
  NodeAssert.equal(env.T3CODE_HOME, "/private/test-user/.agent-native-desktop");
  NodeAssert.equal(env.T3CODE_DISABLE_AUTO_UPDATE, "1");
  NodeAssert.equal(harness, false);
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
