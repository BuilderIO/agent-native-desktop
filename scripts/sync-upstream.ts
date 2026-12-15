// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalConsole:off - A standalone CI script that shells out to git and gh.
// Merges upstream into a dated sync branch and opens one PR, or aborts and updates one
// conflict tracking issue. Never rebases or force-pushes; git config is per command only.
// Usage: node scripts/sync-upstream.ts --upstream <url> [--base main] [--max-behind-hours 24] [--dry-run]
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";

export const ISSUE_TITLE = "Upstream sync conflicts";
const ISSUE_BODY_LIMIT = 60_000;

export type Decision = { kind: "noop" } | { kind: "clean" } | { kind: "conflict"; files: string[] };

/**
 * `mergeSucceeded` is git's exit status; `unmerged` is what the index still
 * holds afterwards. A failed merge with an empty index is not a clean merge: git
 * refused before touching anything (dirty tree, untracked file in the way).
 */
export function decide(input: {
  upstreamContained: boolean;
  mergeSucceeded?: boolean | undefined;
  unmerged?: string[] | undefined;
}): Decision {
  if (input.upstreamContained) return { kind: "noop" };
  if (input.mergeSucceeded === undefined || input.unmerged === undefined) {
    throw new Error("decide: a merge result is required when upstream is not contained");
  }
  if (input.unmerged.length > 0) return { kind: "conflict", files: input.unmerged };
  if (!input.mergeSucceeded) {
    throw new Error("git merge failed without leaving unmerged paths; see the log above");
  }
  return { kind: "clean" };
}

/**
 * Hours since the oldest upstream commit that base does not have yet, or 0 when base has
 * them all. `oldestMissingCommitSeconds` is the committer time of the oldest missing commit on
 * upstream's first-parent history, `null` for none.
 */
export function hoursBehind(oldestMissingCommitSeconds: number | null, now: Date): number {
  if (oldestMissingCommitSeconds === null) return 0;
  return Math.max(0, (now.getTime() / 1000 - oldestMissingCommitSeconds) / 3600);
}

/**
 * Why this run must fail, or `null` when it may pass. Only "upstream is already in base"
 * passes without a PR: a conflict fails even though it filed the tracking issue, and base
 * that has stayed behind upstream past the limit fails whatever this run did, so an open
 * sync PR that never lands cannot look healthy forever.
 */
export function syncFailure(input: {
  decision: Decision;
  hoursBehind: number;
  maxBehindHours: number;
}): string | null {
  const reasons: string[] = [];
  if (input.decision.kind === "conflict") {
    reasons.push(
      `merging upstream conflicts in ${input.decision.files.length} file(s); see the "${ISSUE_TITLE}" issue`,
    );
  }
  if (input.hoursBehind > input.maxBehindHours) {
    reasons.push(
      `base is ${Math.floor(input.hoursBehind)}h behind upstream (limit ${input.maxBehindHours}h)`,
    );
  }
  return reasons.length === 0 ? null : `Upstream sync failed: ${reasons.join("; ")}.`;
}

export type Landing = "land" | "wait" | "blocked";

interface CheckEntry {
  status?: string | null;
  conclusion?: string | null;
  state?: string | null;
}

/**
 * Whether an open sync PR may be merged: only when it is mergeable and every check has
 * finished green. Pending checks wait; a failing check or a conflict leaves it open.
 * An empty rollup is "wait": no checks yet is not green.
 */
export function landing(input: {
  mergeable: string;
  isDraft: boolean;
  checks: readonly CheckEntry[];
}): Landing {
  if (input.isDraft || input.mergeable === "CONFLICTING") return "blocked";
  if (input.checks.length === 0) return "wait";
  let pending = false;
  for (const check of input.checks) {
    if (check.state !== undefined && check.state !== null) {
      if (check.state === "SUCCESS") continue;
      if (check.state === "PENDING" || check.state === "EXPECTED") pending = true;
      else return "blocked";
      continue;
    }
    if (check.status !== "COMPLETED") {
      pending = true;
      continue;
    }
    if (!["SUCCESS", "SKIPPED", "NEUTRAL"].includes(check.conclusion ?? "")) return "blocked";
  }
  if (pending || input.mergeable !== "MERGEABLE") return "wait";
  return "land";
}

/** Paths from `git ls-files -u -z` (one entry per conflict stage), deduplicated. */
export function parseUnmerged(lsFilesZ: string): string[] {
  const paths = new Set<string>();
  for (const entry of lsFilesZ.split("\0")) {
    const tab = entry.indexOf("\t");
    if (tab >= 0) paths.add(entry.slice(tab + 1));
  }
  return [...paths].sort();
}

export function syncDate(now: Date): string {
  return now.toISOString().slice(0, 10);
}

/** First `<prefix>-<date>[-n]` that no remote branch already uses. */
export function branchName(prefix: string, date: string, existing: Iterable<string>): string {
  const taken = new Set(existing);
  const base = `${prefix}-${date}`;
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
  }
}

export interface Range {
  upstreamRef: string;
  upstreamSha: string;
  mergeBase: string;
  target: string;
  commits: number;
}

export function prTitle(date: string): string {
  return `Sync upstream ${date}`;
}

export function prBody(range: Range, filesChanged: number): string {
  return [
    `Merges \`${range.upstreamRef}\` (${range.commits} new commits, ${filesChanged} files) into \`${range.target}\`.`,
    "",
    `Upstream range: \`${range.mergeBase.slice(0, 12)}..${range.upstreamSha.slice(0, 12)}\``,
    "",
    "Opened by the scheduled upstream sync. Land it with a merge commit, not a squash or rebase, so the next sync starts from the shared history.",
  ].join("\n");
}

/** The tip already failed. Probe first-parent snapshots without mutating the checkout.
 * Conflicts can disappear in later commits. We only promise a verified prefix, not the longest one. */
export function mergeBatch(commits: readonly string[], clean: (sha: string) => boolean) {
  if (commits.length === 0) throw new Error("No upstream commits to inspect");
  let low = 0;
  let high = commits.length;
  while (high - low > 1) {
    const mid = Math.floor((high + low) / 2);
    if (clean(commits[mid - 1]!)) low = mid;
    else high = mid;
  }
  return { through: commits[low - 1], next: commits[low]! };
}

function cleanTree(sha: string) {
  const probe = NodeChildProcess.spawnSync("git", ["merge-tree", "--write-tree", "HEAD", sha], {
    stdio: ["ignore", "ignore", "inherit"],
  });
  if (probe.error) throw probe.error;
  if (probe.status !== 0 && probe.status !== 1) throw new Error("Could not inspect upstream merge");
  return probe.status === 0;
}

export function issueBody(
  range: Range,
  files: string[],
  runUrl?: string,
  batch?: ReturnType<typeof mergeBatch>,
): string {
  const head = [
    `Merging \`${range.upstreamRef}\` into \`${range.target}\` conflicts in **${files.length}** file(s). The full merge was aborted.`,
    "",
    `Upstream range: \`${range.mergeBase.slice(0, 12)}..${range.upstreamSha.slice(0, 12)}\` (${range.commits} commits)`,
    ...(runUrl ? ["", `Run: ${runUrl}`] : []),
    "",
    ...(batch?.through
      ? [
          `Clean batch through \`${batch.through}\`. Check the existing sync PR before starting another repair.`,
          "",
        ]
      : []),
    batch
      ? `Next conflicting snapshot is \`${batch.next}\`. After any open batch lands, fetch upstream and run \`git merge --no-ff ${batch.next}\` in a fresh worktree. Resolve the conflicts, preserve fork behavior, run the affected tests and open one sync PR. Land with a merge commit.`
      : "Resolve the open sync PR in its worktree and land with a merge commit.",
    "This issue stays open until the upstream tip is in the base branch.",
    "",
    "Conflicting files:",
    "",
  ].join("\n");
  const lines: string[] = [];
  let size = head.length + 10;
  for (const [i, file] of files.entries()) {
    const line = `- \`${file}\``;
    if (size + line.length + 1 > ISSUE_BODY_LIMIT) {
      lines.push(`- …and ${files.length - i} more (full list in the run summary)`);
      break;
    }
    lines.push(line);
    size += line.length + 1;
  }
  return `${head}${lines.join("\n")}\n`;
}

interface Options {
  upstream: string;
  upstreamBranch: string;
  base: string;
  prefix: string;
  maxBehindHours: number;
  dryRun: boolean;
}

export function parseArgs(argv: string[]): Options {
  const options: Options = {
    upstream: "",
    upstreamBranch: "main",
    base: "main",
    prefix: "sync/upstream",
    maxBehindHours: 24,
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => {
      const next = argv[++i];
      if (next === undefined || next.startsWith("--")) throw new Error(`${arg} needs a value`);
      return next;
    };
    if (arg === "--upstream") options.upstream = value();
    else if (arg === "--upstream-branch") options.upstreamBranch = value();
    else if (arg === "--base") options.base = value();
    else if (arg === "--prefix") options.prefix = value();
    else if (arg === "--max-behind-hours") {
      const hours = Number(value());
      if (!Number.isFinite(hours) || hours <= 0) {
        throw new Error("--max-behind-hours needs a positive number");
      }
      options.maxBehindHours = hours;
    } else if (arg === "--dry-run") options.dryRun = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!options.upstream) throw new Error("--upstream is required");
  return options;
}

const GIT_CONFIG = [
  "-c",
  "rerere.enabled=true",
  "-c",
  "rerere.autoUpdate=true",
  "-c",
  "user.name=github-actions[bot]",
  "-c",
  "user.email=41898282+github-actions[bot]@users.noreply.github.com",
];

function run(
  cmd: string,
  args: string[],
  opts: {
    allowFail?: boolean;
    input?: string | undefined;
    env?: NodeJS.ProcessEnv | undefined;
  } = {},
) {
  try {
    const stdout = NodeChildProcess.execFileSync(cmd, args, {
      encoding: "utf8",
      input: opts.input,
      env: opts.env,
      maxBuffer: 256 * 1024 * 1024,
      stdio: ["pipe", "pipe", "inherit"],
    });
    return { ok: true, stdout };
  } catch (error) {
    if (!opts.allowFail) throw error;
    const stdout = (error as { stdout?: string }).stdout ?? "";
    return { ok: false, stdout };
  }
}

const git = (args: string[], opts?: { allowFail?: boolean }) =>
  run("git", [...GIT_CONFIG, ...args], opts);
const gh = (args: string[], input?: string) => run("gh", args, { input }).stdout;
// The app installation may lack issue access, so issue calls use the workflow token when it is passed.
const ghIssue = (args: string[], input?: string) =>
  run("gh", args, { input, env: issueEnv() }).stdout;

function issueEnv(): NodeJS.ProcessEnv {
  const token = process.env.GH_ISSUES_TOKEN;
  return token ? { ...process.env, GH_TOKEN: token } : process.env;
}

function say(text: string) {
  console.log(text);
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary) NodeFS.appendFileSync(summary, `${text}\n`);
}

function openSyncPr(prefix: string, base: string) {
  const prs = JSON.parse(
    gh([
      "pr",
      "list",
      "--state",
      "open",
      "--base",
      base,
      "--limit",
      "100",
      "--json",
      "number,headRefName,isCrossRepository",
    ]),
  ) as { number: number; headRefName: string; isCrossRepository: boolean }[];
  return prs.find(
    (pr) => pr.isCrossRepository === false && pr.headRefName.startsWith(`${prefix}-`),
  );
}

function openTrackingIssue() {
  const issues = JSON.parse(
    ghIssue([
      "issue",
      "list",
      "--state",
      "open",
      "--limit",
      "100",
      "--search",
      `"${ISSUE_TITLE}" in:title`,
      "--json",
      "number,title",
    ]),
  ) as { number: number; title: string }[];
  return issues.find((issue) => issue.title === ISSUE_TITLE);
}

function remoteBranches(prefix: string): string[] {
  return git(["ls-remote", "--heads", "origin", `${prefix}-*`])
    .stdout.split("\n")
    .map((line) => line.split("\t")[1]?.replace("refs/heads/", ""))
    .filter((name): name is string => Boolean(name));
}

/** Keeps the open sync PR and tells people: the tracking issue lists the files to resolve. */
function reportBaseConflict(
  pr: { number: number; headRefName: string },
  base: string,
  files: string[],
  runUrl: string | undefined,
) {
  const body = [
    `Open sync PR #${pr.number} (\`${pr.headRefName}\`) no longer merges with \`${base}\` in **${files.length}** file(s). Nothing was merged or force-pushed; the PR stays open.`,
    "",
    "```",
    ...files,
    "```",
    "",
    `Resolve by merging \`${base}\` into \`${pr.headRefName}\` and pushing; the scheduled job then lands the PR once it is green.${runUrl ? ` ${runUrl}` : ""}`,
    "",
  ].join("\n");
  const issue = openTrackingIssue();
  if (issue) ghIssue(["issue", "edit", String(issue.number), "--body-file", "-"], body);
  else ghIssue(["issue", "create", "--title", ISSUE_TITLE, "--body-file", "-"], body);
}

/** Merges the open sync PR with a merge commit once it is green. Returns whether it landed. */
function landIfGreen(prNumber: number): boolean {
  const view = JSON.parse(
    gh([
      "pr",
      "view",
      String(prNumber),
      "--json",
      "headRefOid,mergeable,isDraft,statusCheckRollup",
    ]),
  ) as {
    headRefOid: string;
    mergeable: string;
    isDraft: boolean;
    statusCheckRollup: CheckEntry[];
  };
  const verdict = landing({
    mergeable: view.mergeable,
    isDraft: view.isDraft,
    checks: view.statusCheckRollup,
  });
  if (verdict !== "land") {
    say(`Sync PR #${prNumber} is not landing yet (${verdict}); leaving it open.`);
    return false;
  }
  gh(["pr", "merge", String(prNumber), "--merge", "--match-head-commit", view.headRefOid]);
  say(`Merged sync PR #${prNumber} (${view.headRefOid.slice(0, 12)}) with a merge commit.`);
  return true;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const decision = sync(options);
  // Measured after sync() so a sync PR it just landed counts.
  const upstreamRef = `refs/remotes/upstream-sync/${options.upstreamBranch}`;
  git([
    "fetch",
    "--no-tags",
    "origin",
    `+refs/heads/${options.base}:refs/remotes/origin/${options.base}`,
  ]);
  const oldest = git([
    "log",
    "--format=%ct",
    // First parent: when each commit reached upstream main, not when a merged branch began.
    "--first-parent",
    "--reverse",
    `refs/remotes/origin/${options.base}..${upstreamRef}`,
  ]).stdout.split("\n")[0];
  const behind = hoursBehind(oldest ? Number(oldest) : null, new Date());
  say(`Base is ${behind.toFixed(1)}h behind upstream (limit ${options.maxBehindHours}h).`);
  const failure = syncFailure({
    decision,
    hoursBehind: behind,
    maxBehindHours: options.maxBehindHours,
  });
  if (failure) {
    // PRs exercise the script against live history. Only the scheduled and manual
    // runs own upstream freshness. All unexpected git and script errors still fail.
    if (options.dryRun && process.env.GITHUB_EVENT_NAME === "pull_request") {
      say(`::warning::${failure}`);
      return;
    }
    say(`::error::${failure}`);
    throw new Error(failure);
  }
}

function sync(options: Options): Decision {
  const { base, prefix, dryRun } = options;
  const upstreamRef = `refs/remotes/upstream-sync/${options.upstreamBranch}`;
  git(["fetch", "--no-tags", "origin", `+refs/heads/${base}:refs/remotes/origin/${base}`]);
  git([
    "fetch",
    "--no-tags",
    options.upstream,
    `+refs/heads/${options.upstreamBranch}:${upstreamRef}`,
  ]);

  let pr = openSyncPr(prefix, base);
  if (pr && !dryRun && landIfGreen(pr.number)) {
    pr = undefined;
    git(["fetch", "--no-tags", "origin", `+refs/heads/${base}:refs/remotes/origin/${base}`]);
  }
  const target = `origin/${base}`;
  if (pr) {
    git([
      "fetch",
      "--no-tags",
      "origin",
      `+refs/heads/${pr.headRefName}:refs/remotes/origin/${pr.headRefName}`,
    ]);
  }
  const upstreamSha = git(["rev-parse", upstreamRef]).stdout.trim();
  const upstreamContained = git(["merge-base", "--is-ancestor", upstreamRef, target], {
    allowFail: true,
  }).ok;
  const date = syncDate(new Date());
  const runUrl = process.env.GITHUB_RUN_ID
    ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`
    : undefined;

  let mergeSucceeded: boolean | undefined;
  let unmerged: string[] | undefined;
  let range: Range | undefined;
  if (!upstreamContained) {
    git(["checkout", "--quiet", "--detach", target]);
    if (pr) {
      // Never change a branch under review or restart its checks when upstream moves.
      const result = git(["merge", "--no-ff", "--no-commit", `origin/${pr.headRefName}`], {
        allowFail: true,
      });
      const stuck = parseUnmerged(git(["ls-files", "-u", "-z"]).stdout);
      if (git(["rev-parse", "-q", "--verify", "MERGE_HEAD"], { allowFail: true }).ok)
        git(["merge", "--abort"]);
      const existing = decide({
        upstreamContained: false,
        mergeSucceeded: result.ok,
        unmerged: stuck,
      });
      if (existing.kind === "conflict" && !dryRun) reportBaseConflict(pr, base, stuck, runUrl);
      say(`Leaving sync PR #${pr.number} unchanged until it lands.`);
      return existing;
    }
    range = {
      upstreamRef: `${options.upstream} ${options.upstreamBranch}`,
      upstreamSha,
      mergeBase: git(["merge-base", "HEAD", upstreamRef]).stdout.trim(),
      target: base,
      commits: Number(git(["rev-list", "--count", `HEAD..${upstreamRef}`]).stdout.trim()),
    };
    mergeSucceeded = git(["merge", "--no-ff", "--no-commit", upstreamRef], {
      allowFail: true,
    }).ok;
    unmerged = parseUnmerged(git(["ls-files", "-u", "-z"]).stdout);
  }
  const decision = decide({ upstreamContained, mergeSucceeded, unmerged });

  if (decision.kind === "noop") {
    say(
      `No-op: ${options.upstream} ${options.upstreamBranch} (${upstreamSha.slice(0, 12)}) is already in ${target}.`,
    );
    const issue = !dryRun && openTrackingIssue();
    if (issue) {
      ghIssue([
        "issue",
        "close",
        String(issue.number),
        "--comment",
        `Upstream is merged into \`${base}\`; closing.${runUrl ? ` ${runUrl}` : ""}`,
      ]);
    }
    return decision;
  }
  if (!range) throw new Error("sync: no merge range for a merge that ran");
  const { mergeBase } = range;

  if (decision.kind === "conflict") {
    git(["merge", "--abort"]);
    say(
      `Conflict: ${decision.files.length} file(s) conflict merging ${range.commits} upstream commits (${mergeBase.slice(0, 12)}..${upstreamSha.slice(0, 12)}).`,
    );
    say(["", "```", ...decision.files, "```"].join("\n"));
    const commits = git(["rev-list", "--first-parent", "--reverse", `HEAD..${upstreamRef}`])
      .stdout.trim()
      .split("\n")
      .filter(Boolean);
    const batch = mergeBatch(commits, cleanTree);
    say(`Next conflicting snapshot: ${batch.next}. Clean batch: ${batch.through ?? "none"}.`);
    if (dryRun) return decision;
    try {
      const body = issueBody(range, decision.files, runUrl, batch);
      const issue = openTrackingIssue();
      if (issue) {
        ghIssue(["issue", "edit", String(issue.number), "--body-file", "-"], body);
        say(`Updated tracking issue #${issue.number}.`);
      } else {
        const url = ghIssue(
          ["issue", "create", "--title", ISSUE_TITLE, "--body-file", "-"],
          body,
        ).trim();
        say(`Opened tracking issue ${url}.`);
      }
    } catch (error) {
      // The conflict list above is already in the run summary; say why no issue carries it.
      say(
        `::error::Could not file the conflict tracking issue; the conflicting files are listed above.`,
      );
      throw error;
    }
    if (!batch.through) return decision;
    // Re-run the selected merge normally. Never commit a probe tree or a partial index.
    git(["merge", "--no-ff", "--no-commit", batch.through]);
    range.upstreamSha = batch.through;
    range.commits = Number(git(["rev-list", "--count", `HEAD..${batch.through}`]).stdout);
  }

  // rerere may have staged a replayed resolution; refuse to commit markers.
  const markers = git(["diff", "--cached", "--check"], { allowFail: true });
  if (!markers.ok && /conflict marker/.test(markers.stdout)) {
    git(["merge", "--abort"]);
    throw new Error(`Staged files still contain conflict markers:\n${markers.stdout}`);
  }
  const files = git(["diff", "--cached", "--name-only", "-z", "HEAD"])
    .stdout.split("\0")
    .filter(Boolean).length;
  say(`Clean merge: ${range.commits} upstream commits, ${files} files.`);
  if (dryRun) {
    git(["merge", "--abort"]);
    return decision;
  }
  git([
    "commit",
    "--quiet",
    "--no-edit",
    "-m",
    `Merge upstream ${options.upstreamBranch} (${range.commits} commits)`,
  ]);
  const branch = branchName(prefix, date, remoteBranches(prefix));
  git(["push", "origin", `HEAD:refs/heads/${branch}`]);
  const title = prTitle(date);
  const body = prBody(range, files);
  const url = gh(
    ["pr", "create", "--base", base, "--head", branch, "--title", title, "--body-file", "-"],
    body,
  ).trim();
  say(`Opened ${url}.`);
  return decision;
}

if (import.meta.main) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
