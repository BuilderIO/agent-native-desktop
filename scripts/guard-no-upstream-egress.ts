// Fails when source, .env.example or a workflow that runs in this fork can send usage data or
// identifiers to upstream T3 (pingdotgg/t3code) or a third-party telemetry service.
// Exit codes: 0 clean, 1 violations found, 2 could not scan (never a silent pass).
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- A one-shot CI check; synchronous Node APIs keep it small.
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
  {
    name: "Connect setting enabled in the example environment",
    paths: /^\.env\.example$/,
    pattern:
      /^\s*(?:export\s+)?(?:(?:VITE_|EXPO_PUBLIC_)(?:T3CODE_)?|T3CODE_)(?:RELAY_URL|CLERK_\w+)\s*=/,
  },
  {
    name: "upstream team named as a recipient",
    paths: /^apps\/(?:web|mobile|mobile-nitro)\/src\//,
    pattern:
      /T3(?:[ -]Code)?[ -]?(?:team|팀|チーム|团队)|(?:équipe|equipo de|equipe do|zespoł(?:u|owi)|команде) T3\b/i,
  },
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

interface WorkflowJob {
  readonly condition: string;
  readonly needs: ReadonlyArray<string>;
}

function parseJobs(lines: ReadonlyArray<string>): Map<string, WorkflowJob> | null {
  const jobsStart = lines.findIndex((line) => /^jobs:\s*$/.test(line));
  if (jobsStart < 0) return null;
  const jobs = new Map<string, { condition: string; needs: string[] }>();
  let current: { condition: string; needs: string[] } | null = null;
  let block: "if" | "needs" | null = null;
  for (const line of lines.slice(jobsStart + 1)) {
    if (/^[A-Za-z]/.test(line)) break;
    const id = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line);
    if (id) {
      current = { condition: "", needs: [] };
      jobs.set(id[1]!, current);
      block = null;
      continue;
    }
    if (current === null) continue;
    const key = /^ {4}([A-Za-z_-]+):\s*(.*)$/.exec(line);
    if (key) {
      block = key[1] === "if" ? "if" : key[1] === "needs" ? "needs" : null;
      if (block === "if") current.condition = key[2]!.replace(/^[|>][-+]?$/, "");
      if (block === "needs") current.needs.push(...(key[2]!.match(/[A-Za-z0-9_-]+/g) ?? []));
    } else if (block === "if" && /^ {6}/.test(line)) {
      current.condition += ` ${line.trim()}`;
    } else if (block === "needs" && /^ {6}/.test(line)) {
      current.needs.push(...(line.match(/[A-Za-z0-9_-]+/g) ?? []));
    }
  }
  return jobs;
}

// True when every top-level `||` alternative of the condition satisfies `requires`.
function everyAlternative(condition: string, requires: (alternative: string) => boolean): boolean {
  const alternatives: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < condition.length; i += 1) {
    const char = condition[i];
    if (char === "(") depth += 1;
    else if (char === ")") depth -= 1;
    else if (depth === 0 && condition.startsWith("||", i)) {
      alternatives.push(condition.slice(start, i));
      start = i + 2;
    }
  }
  alternatives.push(condition.slice(start));
  return alternatives.every(requires);
}

// A workflow is exempt only when the text proves every job is skipped in this fork: each job either
// carries the gate in a job-level `if:` that every `||` branch requires, or waits on a proven-skipped
// job with no condition (default success()) or a condition whose every branch needs that job to have
// succeeded. A gate elsewhere in the text exempts nothing.
function isUpstreamOnlyWorkflow(lines: ReadonlyArray<string>): boolean {
  const jobs = parseJobs(lines);
  if (jobs === null || jobs.size === 0) return false;
  const skipped = new Set<string>();
  let changed = true;
  while (changed) {
    changed = false;
    for (const [id, job] of jobs) {
      if (skipped.has(id)) continue;
      const gated =
        job.condition !== "" &&
        everyAlternative(job.condition, (part) => part.includes(UPSTREAM_REPOSITORY_GATE));
      // The job's own condition cannot run it after a skipped dependency: it either has none
      // (default success()) or every branch needs a skipped dependency to have succeeded.
      const blocked =
        job.needs.some((need) => skipped.has(need)) &&
        (job.condition === "" ||
          everyAlternative(job.condition, (part) =>
            [...skipped].some((need) => part.includes(`needs.${need}.result == 'success'`)),
          ));
      if (gated || blocked) {
        skipped.add(id);
        changed = true;
      }
    }
  }
  return skipped.size === jobs.size;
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
