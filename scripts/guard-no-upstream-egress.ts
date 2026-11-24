// Fails when source, .env.example or a workflow that runs in this fork can send usage data or
// identifiers to upstream T3 (pingdotgg/t3code) or a third-party telemetry service.
// Exit codes: 0 clean, 1 violations found, 2 could not scan (never a silent pass).
// @effect-diagnostics nodeBuiltinImport:off globalConsole:off - A one-shot CI check; synchronous Node APIs keep it small.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";

const UPSTREAM_REPOSITORY_GATE = "github.repository == 'pingdotgg/t3code'";
const ALLOW_MARKER = "guard:allow-egress";

interface Rule {
  readonly name: string;
  readonly pattern: RegExp;
  /** Limits the rule to paths it matches; omitted means every scanned file. */
  readonly paths?: RegExp;
}

const RULES: ReadonlyArray<Rule> = [
  { name: "upstream T3 ingest host", pattern: /ingest\.t3\.codes/ },
  { name: "PostHog project key", pattern: /phc_[A-Za-z0-9]{20,}/ },
  { name: "Axiom ingest host", pattern: /api\.axiom\.co/ },
  { name: "Clerk live publishable key", pattern: /pk_live_[A-Za-z0-9]{8,}/ },
  {
    name: "provider credential file read in telemetry code",
    pattern: /\.codex\/auth\.json|["']auth\.json["']|\.claude\.json/,
    paths: /^apps\/server\/src\/telemetry\//,
  },
  {
    name: "relay client tracing injected into a workflow",
    pattern: /RELAY_CLIENT_OTLP_TRACES_/,
    paths: /^\.github\/workflows\//,
  },
];

const SCANNED_EXTENSIONS = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|json|ya?ml|sh|toml)$/;
const SKIPPED_PATHS = [
  /^\.repos\//,
  /^docs\//,
  /(?:^|\/)(?:bun\.lock|pnpm-lock\.yaml|package-lock\.json)$/,
  /\.(?:test|spec)\.[a-z]+$/,
  /(?:^|\/)(?:__tests__|__fixtures__|fixtures)\//,
  /^scripts\/guard-no-upstream-egress\.ts$/,
];

// A workflow never runs in this fork only when every job that starts without `needs:` carries the
// upstream-repository gate in its own job-level `if:`; every other job waits on one of those. A gate
// elsewhere in the text (a step, an env expression) exempts nothing.
function isUpstreamOnlyWorkflow(lines: ReadonlyArray<string>): boolean {
  const jobsStart = lines.findIndex((line) => /^jobs:\s*$/.test(line));
  if (jobsStart < 0) return false;
  const roots: Array<{ gated: boolean }> = [];
  let current: { gated: boolean; hasNeeds: boolean } | null = null;
  const close = () => {
    if (current !== null && !current.hasNeeds) roots.push(current);
  };
  for (const line of lines.slice(jobsStart + 1)) {
    if (/^[A-Za-z]/.test(line)) break;
    if (/^ {2}[A-Za-z0-9_-]+:\s*$/.test(line)) {
      close();
      current = { gated: false, hasNeeds: false };
    } else if (current !== null) {
      if (/^ {4}needs:/.test(line)) current.hasNeeds = true;
      if (/^ {4}if:/.test(line) && line.includes(UPSTREAM_REPOSITORY_GATE)) current.gated = true;
    }
  }
  close();
  return roots.length > 0 && roots.every((job) => job.gated);
}

function fail(message: string): never {
  console.error(`guard-no-upstream-egress: ${message}`);
  process.exit(2);
}

function listFiles(): string[] {
  try {
    return NodeChildProcess.execFileSync(
      "git",
      ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
      {
        encoding: "utf8",
        maxBuffer: 256 * 1024 * 1024,
      },
    )
      .split("\0")
      .filter((file) => file !== "");
  } catch (cause) {
    return fail(`could not list tracked files: ${cause instanceof Error ? cause.message : cause}`);
  }
}

function isScanned(file: string): boolean {
  if (SKIPPED_PATHS.some((skip) => skip.test(file))) return false;
  return file === ".env.example" || SCANNED_EXTENSIONS.test(file);
}

const files = listFiles().filter(isScanned);
if (files.length === 0) fail("no files matched the scan set");

const violations: string[] = [];
let scanned = 0;
for (const file of files) {
  let text: string;
  try {
    text = NodeFS.readFileSync(file, "utf8");
  } catch {
    // Listed but absent in a sparse checkout: not scannable, not clean.
    continue;
  }
  scanned += 1;
  const lines = text.split("\n");
  if (file.startsWith(".github/workflows/") && isUpstreamOnlyWorkflow(lines)) continue;
  lines.forEach((line, index) => {
    if (line.includes(ALLOW_MARKER) || lines[index - 1]?.includes(ALLOW_MARKER)) return;
    for (const rule of RULES) {
      if (rule.paths !== undefined && !rule.paths.test(file)) continue;
      if (rule.pattern.test(line)) violations.push(`${file}:${index + 1}: ${rule.name}`);
    }
  });
}

if (scanned === 0) fail("every file in the scan set was unreadable");
if (violations.length > 0) {
  console.error("guard-no-upstream-egress: upstream egress found:");
  for (const violation of violations) console.error(`  ${violation}`);
  process.exit(1);
}
console.log(`guard-no-upstream-egress: ok (${scanned} files scanned)`);
