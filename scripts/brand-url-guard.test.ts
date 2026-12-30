// The built-bundle guard needs its own guard: it must catch what actually shipped in 0.2.297 (another project's URLs,
// vendor org, product name, public domain) and it must not fire on our own attribution, our own repo, a loopback URL
// that happens to contain our internal identifier, or the internal `@t3tools/*` package scope.
// oxlint-disable effecttsgo/node-builtin-import -- boundary requires this outside Effect
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { expect, it } from "vite-plus/test";

// @ts-expect-error -- plain .mjs module, no types shipped
import { classify, findLeaks } from "./brand-url-guard.mjs";

const leaksIn = (text: string) => classify(findLeaks(text, "bundle.js"));

it("allows only the audio.cpp repository literal and still scans its neighbors", () => {
  const audio = 'const repo = "pingdotgg/audio.cpp";';
  expect(leaksIn(audio).foreign).toHaveLength(0);
  expect(leaksIn(audio + 'fetch("https://github.com/pingdotgg/t3code")').foreign).toHaveLength(1);
  expect(leaksIn('"pingdotgg/audio.cpp-extra"').foreign).toHaveLength(1);
});

it("recognizes only the complete launcher package pin inside the desktop archive", () => {
  const source = NodeFS.readFileSync(
    new URL("../agent-native/shell/t3Guest.ts", import.meta.url),
    "utf8",
  );
  const pin = source.match(/pkg:github\/pingdotgg\/t3code@[0-9a-f]{40}/)?.[0];
  if (!pin) throw new Error("Missing launcher package pin");
  const archive = "Contents/Resources/app.asar";
  const text = `const a="${pin}";const b=\`${pin}\`;`;
  const approved = findLeaks(text, archive);
  expect(approved.guestPins).toBe(2);
  expect(classify(approved).foreign).toEqual([]);
  expect(leaksIn(text).foreign).toHaveLength(1);
  for (const foreign of [
    pin.slice(0, -40) + "0".repeat(40),
    pin + "/extra",
    "https://github.com/pingdotgg/t3code",
    "https://api.github.com/repos/pingdotgg/t3code/releases",
    "pingdotgg/t3code",
    "T3 Code",
    "app.t3.codes",
  ]) {
    expect(classify(findLeaks(`${text}const other="${foreign}"`, archive)).foreign).toHaveLength(1);
  }
});

it("catches every identifier family that shipped in 0.2.297", () => {
  const { foreign } = leaksIn(
    [
      'const u = "https://github.com/their-org/their-repo";'.replace(
        "their-org/their-repo",
        "pingdotgg/t3code",
      ),
      '"https://raw.githubusercontent.com/pingdotgg/t3code/main/x.json"',
      "Search existing issues in pingdotgg/t3code",
      "You are a support engineer for T3 Code",
      '? "(app.t3.codes)" : undefined',
    ].join("\n"),
  );
  expect(foreign.length).toBe(5);
});

it("does not fire on our own attribution, our repo, loopback URLs or the internal package scope", () => {
  const { foreign, ownAttribution, internalIdentifiers } = leaksIn(
    [
      "You are a support engineer for Agent-Native (https://github.com/BuilderIO/agent-native-desktop)",
      'const MODEL_MANIFEST_URL = "https://raw.githubusercontent.com/BuilderIO/agent-native-desktop-releases/main/m.json";',
      'const LINK_REDIRECT_URI = "http://127.0.0.1/t3code-peer-link";',
      'import { x } from "@t3tools/contracts";',
    ].join("\n"),
  );
  expect(foreign).toEqual([]);
  expect(ownAttribution.length).toBe(0);
  // The loopback URL carries our internal identifier: reported, never a failure. The `@t3tools/*` package scope is
  // not a product identifier at all, so it is not even counted.
  expect(internalIdentifiers.length).toBe(1);
  expect(internalIdentifiers[0].line).toContain("t3code-peer-link");
});

it("ignores the product name in code comments but not in strings or comment URLs", () => {
  const { foreign } = leaksIn(
    [
      "  /** Patched in T3 Code: `grep` without blocking the JS thread. */",
      "+   * Read scan progress without blocking the JS thread. Patched in T3 Code.",
      "// Patched in T3 Code",
      "You are a support engineer for T3 Code",
      "// see https://github.com/pingdotgg/t3code/issues/1",
    ].join("\n"),
  );
  expect(foreign.map((leak: { line: string }) => leak.line)).toEqual([
    "You are a support engineer for T3 Code",
    "// see https://github.com/pingdotgg/t3code/issues/1",
  ]);
});

it("treats the bundled license list as attribution, not a leak", () => {
  const { foreign, ownAttribution } = leaksIn(
    '{"schemaVersion":1,"entries":[{"name":"T3 Code","sourceUrl":"https://github.com/pingdotgg/t3code","noticeText":"MIT License"}]}',
  );
  expect(foreign).toEqual([]);
  expect(ownAttribution.length).toBe(1);
});

it("keeps an allowlist line visible instead of silently dropping it", () => {
  const { ownAttribution, foreign } = leaksIn(
    "upstream: pingdotgg/t3code compare with BuilderIO/agent-native-desktop",
  );
  expect(foreign).toEqual([]);
  expect(ownAttribution.length).toBe(1);
});

it("exits 1 on a built dir with a leak and 0 on a clean one", async () => {
  const { spawnSync } = await import("node:child_process");
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "brand-guard-"));
  const script = NodePath.join(import.meta.dirname, "brand-url-guard.mjs");
  NodeFS.writeFileSync(
    NodePath.join(dir, "leaky.js"),
    'fetch("https://github.com/pingdotgg/t3code");',
  );
  const failed = spawnSync(process.execPath, [script, dir], { encoding: "utf8" });
  expect(failed.status).toBe(1);
  expect(failed.stderr).toContain("pingdotgg");

  NodeFS.writeFileSync(
    NodePath.join(dir, "leaky.js"),
    'fetch("https://github.com/BuilderIO/agent-native-desktop");',
  );
  const clean = spawnSync(process.execPath, [script, dir], { encoding: "utf8" });
  expect(clean.status).toBe(0);
  expect(clean.stdout).toContain("0 leak(s)");

  // A path that does not exist is a usage error, not a clean result.
  expect(
    spawnSync(process.execPath, [script, NodePath.join(dir, "nope")], { encoding: "utf8" }).status,
  ).toBe(2);
  expect(spawnSync(process.execPath, [script], { encoding: "utf8" }).status).toBe(2);
  NodeFS.rmSync(dir, { recursive: true, force: true });
});

it("rejects upstream Relay even beside fork attribution without printing configuration", () => {
  const { foreign } = leaksIn('const brand="Agent-Native",url="https://relay.t3.codes";');
  expect(foreign).toHaveLength(1);
  expect(foreign[0].line).toBe("Upstream relay in bundle");
});
