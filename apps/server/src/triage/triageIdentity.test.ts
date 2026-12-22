// Shipped-string guard for in-app triage and the model-manifest refresh.
//
// Red-first: written before the identity module existed. The app puts the triage prompt in front of an agent running on
// a user's machine, so its strings are behaviour, not decoration - an agent follows "fetch X", "clone Y", "file an
// issue on Z". They used to name another project: a newer playbook fetched from that project's `main`, a source clone
// of that project, and a report filed into that project's tracker. Every prompt this build can emit must name our own
// product and repo, and must never send a user's report to somebody else's tracker.
// oxlint-disable effecttsgo/node-builtin-import -- boundary requires this outside Effect
import * as NodeFS from "node:fs";

import { expect, it } from "vite-plus/test";

import { TRIAGE_PRODUCT_NAME, TRIAGE_REPO_SLUG, TRIAGE_REPO_URL } from "./triageIdentity.ts";
import {
  TRIAGE_PLAYBOOK,
  buildTriageContext,
  buildTriageLaunchPrompt,
  buildTriageSeedPrompt,
} from "./triagePrompt.ts";

// The context builder takes the whole paths record; triage only prints these fields.
const TRIAGE_PATHS = {
  stateDir: "/tmp/state",
  dbPath: "/tmp/db.sqlite",
  settingsPath: "/tmp/state/settings.json",
  logsDir: "/tmp/state/logs",
  serviceLogPath: "/tmp/state/logs/service.log",
  relayClientLogPath: "/tmp/state/logs/relay-client.ndjson",
  desktopBackendLogGlob: "/tmp/state/logs/backend-*.log",
  sourceCacheDir: "/tmp/state/source",
  userDataDir: "/tmp/userdata",
  cliShimDir: "/tmp/bin",
  triageDir: "/tmp/state/triage",
  cliShimPath: "/tmp/bin/t3",
  serverTracePath: "/tmp/state/logs/server.trace.ndjson",
  providerEventLogPath: "/tmp/state/logs/provider-events.ndjson",
  terminalLogsDir: "/tmp/state/logs/terminal",
  providerStatusCacheDir: "/tmp/state/cache/provider-status",
  secretsDir: "/tmp/state/secrets",
} as const;

// What a scan of the notarized 0.2.297 bundle (app.asar) still found: 10 hits across these families.
const UPSTREAM = [/pingdotgg/i, /T3 Code/, /t3code/i, /t3tools/i, /app\.t3\.codes/i];

const prompts = (): Record<string, string> => {
  const context = (entry: Parameters<typeof buildTriageSeedPrompt>[0]["entry"]) =>
    buildTriageContext({
      entry,
      generatedAt: "2026-11-05T12:00:00.000Z",
      os: "macos 15.0 arm64",
      nodeVersion: "24.0.0",
      server: "agent-native 0.2.297 (pid 1)",
      paths: TRIAGE_PATHS,
    });
  return {
    playbook: TRIAGE_PLAYBOOK,
    launch: buildTriageLaunchPrompt("/tmp/triage-playbook.md"),
    seedApp: buildTriageSeedPrompt({
      contextFilePath: "/tmp/triage-context.md",
      entry: { kind: "app", client: "Agent-Native Desktop version 0.2.297 on macos" },
    }),
    seedCli: buildTriageSeedPrompt({
      contextFilePath: "/tmp/triage-context.md",
      entry: { kind: "cli", cliVersion: "0.2.297", launchedAs: "agent-native triage" },
    }),
    contextApp: context({ kind: "app", client: "Agent-Native Desktop version 0.2.297 on macos" }),
    contextCli: context({ kind: "cli", cliVersion: "0.2.297", launchedAs: "agent-native triage" }),
  };
};

it("no prompt this build can emit names or links another project", () => {
  for (const [name, text] of Object.entries(prompts())) {
    for (const pattern of UPSTREAM) {
      expect(pattern.test(text), `${name} still contains ${pattern}`).toBe(false);
    }
  }
});

it("every prompt names our own product and repo instead", () => {
  expect(TRIAGE_PRODUCT_NAME).toBe("Agent-Native");
  expect(TRIAGE_REPO_SLUG).toBe("BuilderIO/agent-native-desktop");
  expect(TRIAGE_REPO_URL).toBe("https://github.com/BuilderIO/agent-native-desktop");
  const all = prompts();
  expect(all.playbook).toContain("Agent-Native");
  expect(all.playbook).toContain(TRIAGE_REPO_URL);
  expect(all.seedApp).toContain("Agent-Native");
  expect(all.contextApp).toContain("Agent-Native");
  expect(all.contextApp).toContain(TRIAGE_REPO_URL);
});

it("the playbook never tells an agent to post a user's report to a repository", () => {
  // Posting is the one action here that can contact strangers. Our repo is private, so a user cannot file there, and
  // the report therefore stays in the session.
  expect(/gh issue create/i.test(TRIAGE_PLAYBOOK)).toBe(false);
  expect(/issues\/new\?template=/i.test(TRIAGE_PLAYBOOK)).toBe(false);
  expect(/do not post/i.test(TRIAGE_PLAYBOOK)).toBe(true);
});

it("the model manifest refreshes only from our own channel", () => {
  const source = NodeFS.readFileSync(
    new URL("../provider/ModelManifest.ts", import.meta.url),
    "utf8",
  );
  expect(/pingdotgg/i.test(source)).toBe(false);
  expect(/t3code/i.test(source)).toBe(false);
  // A remote copy may only come from our own release channel, and an explicit override can point elsewhere on purpose.
  expect(source).toContain("BuilderIO/agent-native-desktop-releases");
  expect(source).toContain("AGENT_NATIVE_MODEL_MANIFEST_URL");
  for (const url of source.match(/https:\/\/[^"'\s]+/g) ?? []) {
    expect(/builderio\/agent-native/i.test(url), url + " is not our own channel").toBe(true);
  }
});
