import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";

import { configureQaCdp, type QaCdpInput } from "./qaCdp.ts";

function input(
  argv: string[],
  options?: {
    readonly desktopSmoke?: boolean;
    readonly isolated?: boolean;
    readonly env?: Record<string, string>;
  },
) {
  const switches = new Map<string, string>();
  for (const argument of argv) {
    const match = /^--([^=]+)(?:=(.*))?$/.exec(argument);
    const name = match?.[1];
    if (name !== undefined) switches.set(name, match[2] ?? "");
  }
  const context: QaCdpInput = {
    argv,
    env: options?.env ?? {},
    isolated: options?.isolated ?? true,
    platform: "linux",
    execPath: "/tmp/t3-desktop-launch-test/electron",
    realpathSync: (path) => path,
    desktopSmoke: options?.desktopSmoke ?? true,
    commandLine: {
      appendSwitch: (name, value = "") => switches.set(name, value),
      hasSwitch: (name) => switches.has(name),
      getSwitchValue: (name) => switches.get(name) ?? "",
      removeSwitch: (name) => switches.delete(name),
    },
  };
  return { context, switches };
}

NodeTest.test("desktop smoke keeps only the ephemeral port and forces loopback", () => {
  const { context } = input([
    "--agent-native-desktop-smoke",
    "--remote-debugging-port=0",
    "--remote-debugging-address=0.0.0.0",
  ]);
  NodeAssert.throws(() => configureQaCdp(context), /Invalid isolated desktop smoke/);

  const valid = input(["--agent-native-desktop-smoke", "--remote-debugging-port=0"]);
  valid.switches.set("remote-debugging-address", "0.0.0.0");
  valid.switches.set("remote-debugging-pipe", "");
  valid.switches.set("remote-allow-origins", "*");
  NodeAssert.deepStrictEqual(configureQaCdp(valid.context), { enabled: true });
  NodeAssert.equal(valid.switches.get("remote-debugging-port"), "0");
  NodeAssert.equal(valid.switches.get("remote-debugging-address"), "127.0.0.1");
  NodeAssert.equal(valid.switches.has("remote-debugging-pipe"), false);
  NodeAssert.equal(valid.switches.has("remote-allow-origins"), false);
});

NodeTest.test("desktop smoke rejects non-isolated, non-ephemeral, and QA-CDP requests", () => {
  for (const candidate of [
    input(["--remote-debugging-port=0"], { isolated: false }),
    input(["--remote-debugging-port=9222"]),
    input(["--remote-debugging-port=0", "--remote-debugging-port=9222"]),
    input(["--remote-debugging-port=0", "--remote-debugging-address=0.0.0.0"]),
    input(["--remote-debugging-port=0", "--remote-allow-origins=*"]),
    input(["--agent-native-qa-cdp", "--remote-debugging-port=0"]),
    input(["--remote-debugging-port=0"], { env: { AGENT_NATIVE_QA_CDP: "1" } }),
  ]) {
    NodeAssert.throws(() => configureQaCdp(candidate.context), /Invalid isolated desktop smoke/);
  }
});

NodeTest.test("desktop smoke keeps normal launch debugging scrubbed", () => {
  const { context, switches } = input(
    [
      "--remote-debugging-port=9222",
      "--remote-debugging-address=0.0.0.0",
      "--remote-debugging-pipe",
      "--remote-allow-origins=*",
    ],
    { desktopSmoke: false, isolated: false },
  );
  NodeAssert.deepStrictEqual(configureQaCdp(context), { enabled: false });
  for (const name of [
    "remote-debugging-port",
    "remote-debugging-address",
    "remote-debugging-pipe",
    "remote-allow-origins",
  ])
    NodeAssert.equal(switches.has(name), false, name);
});
