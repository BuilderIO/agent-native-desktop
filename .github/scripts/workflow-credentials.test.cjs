const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");

const { setMobileVersion } = require("./set-mobile-version.cjs");
const { RELEASE_PACKAGE_FILES, setReleaseVersion } = require("./set-release-version.cjs");

const read = (path) => readFileSync(join(__dirname, "..", path), "utf8");

function jobs(path) {
  const body = read(path).split(/^jobs:\n/m)[1];
  const found = {};
  for (const block of body.split(/^(?=  [\w-]+:\n)/m)) {
    const name = /^  ([\w-]+):\n/.exec(block)?.[1];
    if (name) found[name] = block;
  }
  return found;
}

const steps = (block) => block.split(/^ {4,6}- /m).slice(1);
const runsProjectCode = (block) =>
  /setup-vp@|setup-ci-deps|eas-local-build|expo-github-action|\b(?:vp|pnpm|npm|npx|eas) /.test(
    block,
  );

test("the web preview gives the Vercel token to the deploy step only, after an install without lifecycle scripts", () => {
  const deploy = jobs("workflows/web-preview.yml").deploy;
  assert.doesNotMatch(deploy.split(/^ {4}steps:\n/m)[0], /secrets\./);
  const withSecrets = steps(deploy).filter((step) => step.includes("secrets."));
  assert.equal(withSecrets.length, 1);
  assert.match(withSecrets[0], /name: Deploy preview/);
  assert.match(deploy, /run-install: \|\n {12}args:\n {14}- --ignore-scripts\n/);
});

const mobileWorkflows = [
  "workflows/mobile-eas-preview.yml",
  "workflows/mobile-eas-preview-build.yml",
  "workflows/mobile-eas-production.yml",
  "workflows/mobile-eas-production-build.yml",
  "workflows/mobile-nitro-cd.yml",
];

for (const path of mobileWorkflows) {
  test(`${path}: no job that installs or builds can push to the repository`, () => {
    for (const [name, block] of Object.entries(jobs(path))) {
      if (/^ {4}uses: /m.test(block)) continue;
      const writes = /contents: write|write-all|record-build-tag|create-github-app-token/.test(
        block,
      );
      assert.match(block, /^ {4}permissions:\n/m, `${name} declares its permissions`);
      assert.ok(!(writes && runsProjectCode(block)), `${name} holds a write token and runs code`);
    }
  });
}

test("jobs that push run this workflow's own actions", () => {
  for (const file of mobileWorkflows) {
    for (const [name, block] of Object.entries(jobs(file))) {
      if (!/contents: write|create-github-app-token/.test(block)) continue;
      const jobSteps = steps(block);
      const checkout = jobSteps.findIndex((step) => /^ +ref: .*\b(?:inputs|needs)\./m.test(step));
      if (checkout === -1) continue;
      const local = jobSteps.slice(checkout).filter((step) => /^ +uses: \.\//m.test(step));
      assert.equal(local.length, 0, `${file} ${name} runs a local action from another checkout`);
    }
  }
});

test("the team DMG queues whole runs: one runs, only the newest waits, none is cancelled", () => {
  const file = read("workflows/desktop-team-dmg.yml");
  const top = file.split(/^jobs:\n/m)[0];
  assert.ok(
    top.includes(
      "concurrency:\n  group: ${{ inputs.sign_anarlog && 'anarlog-sign' || 'desktop-team-dmg-run' }}-${{ github.ref }}\n  cancel-in-progress: false\n",
    ),
  );
  assert.doesNotMatch(file, /cancel-in-progress: true/);
  const all = jobs("workflows/desktop-team-dmg.yml");
  // Manual guest signing neither queues behind a release nor starts a Desktop build.
  assert.ok(all.editors.includes("if: ${{ !inputs.sign_anarlog }}"));
  const guest = all["sign-anarlog"];
  assert.match(guest, /github\.event_name == 'workflow_dispatch'/);
  assert.match(guest, /github\.ref == 'refs\/heads\/main' && inputs\.sign_anarlog/);
  assert.doesNotMatch(guest, /needs:|contents: write|create-github-app-token/);
  // Builds queue with their run, so one commit never ships Apple silicon while Intel is replaced.
  for (const name of ["arm64", "intel", "linux", "windows", "editors"]) {
    assert.doesNotMatch(all[name], /concurrency:/, name);
  }
  // A publish group must differ from the run group, or its job would wait on its own run.
  for (const name of ["publish", "attach-intel", "publish-linux", "publish-windows"]) {
    const group = /concurrency: (\S+)/.exec(all[name])[1];
    assert.notEqual(group, "desktop-team-dmg-run-${{ github.ref }}", name);
  }
  // Windows build configures the public update feed and publish-windows installs no project code.
  assert.match(
    all.windows,
    /T3CODE_DESKTOP_UPDATE_REPOSITORY:\s*BuilderIO\/agent-native-desktop-releases/,
  );
  assert.ok(
    !runsProjectCode(all["publish-windows"]),
    "publish-windows holds a write token and runs code",
  );
  assert.match(all["publish-windows"], /assemble-team-windows\.mjs/);
  assert.match(all["publish-windows"], /attach-windows-team-release\.sh/);
  // An older run that finishes late still cannot replace a newer published build.
  assert.match(file, /published_build > current_build/);
});

test("team sync retries incomplete PR reads but never repeats a merge or dispatch", () => {
  const script = jobs("workflows/sync-main-into-team-dmg.yml").sync.split("        run: |\n")[1];
  const sha = "a".repeat(40);
  const run = (scenario) => {
    const { status, stdout } = spawnSync(
      "bash",
      [
        "-c",
        `
        exec 3>&1
        attempt=1
        sleep() { attempt=$((attempt + 1)); }
        incomplete() { echo "unexpected end of JSON input" >&2; return 1; }
        gh() {
          case "$2" in
            */compare/*) echo 1 ;;
            */pulls[?]*) echo 42 ;;
            */pulls/42)
              echo read >&3
              case "$SCENARIO" in
                recover) if [ "$attempt" = 1 ]; then incomplete; return 1; fi ;;
                exhausted) incomplete; return 1 ;;
                denied) echo "HTTP 403" >&2; return 1 ;;
              esac
              echo "true $SHA" ;;
            */pulls/42/merge)
              echo merge >&3
              if [ "$SCENARIO" = write ]; then incomplete; return 1; fi
              echo "$SHA" ;;
            run) echo dispatch >&3 ;;
            *) exit 1 ;;
          esac
        }
        ${script}`,
      ],
      {
        encoding: "utf8",
        env: {
          PATH: process.env.PATH,
          GITHUB_REPOSITORY: "example/repo",
          SHA: sha,
          SCENARIO: scenario,
        },
      },
    );
    return [status === 0, stdout.match(/^(read|merge|dispatch)$/gm)];
  };

  assert.deepEqual(run("recover"), [true, ["read", "read", "merge", "dispatch"]]);
  assert.deepEqual(run("exhausted"), [false, Array(30).fill("read")]);
  assert.deepEqual(run("denied"), [false, ["read"]]);
  assert.deepEqual(run("write"), [false, ["read", "merge"]]);
});

test("desktop checkout retries transient failures three times, always for the pinned commit", () => {
  const checkout = steps(jobs("workflows/desktop-team-dmg.yml").arm64)
    .find((step) => step.includes("name: Checkout"))
    .split("        run: |\n")[1];
  const sha = "a".repeat(40);
  // The fetch runs inside command substitution, so its counter would be lost
  // in the subshell; the sleep stub runs in the outer shell and advances the
  // index into the injected failures. A missing entry recovers.
  const attempt = (failures, runner = "macOS") => {
    const { status, stdout } = spawnSync(
      "bash",
      [
        "-c",
        `
      exec 3>&1
      index=0
      sleep() { index=$((index + 1)); echo "delay $1" >&3; }
      timeout() {
        echo "limit $1 $2" >&3
        shift 2
        "$@"
      }
      git() {
        case " $* " in
          *" fetch "*)
            echo "fetch \${!#}" >&3
            name="FAILURE$index"
            failure=\${!name:-}
            if [[ -z "$failure" ]]; then return 0; fi
            if [[ "$failure" == "deadline" ]]; then return 124; fi
            printf '%s\\n' "$failure" >&2
            return 128 ;;
          *" checkout "*) echo checkout >&3 ;;
        esac
      }
      ${checkout}`,
      ],
      {
        encoding: "utf8",
        env: {
          PATH: process.env.PATH,
          GITHUB_SERVER_URL: "file:///unused",
          GITHUB_REPOSITORY: "fixture",
          GITHUB_SHA: sha,
          RUNNER_OS: runner,
          TOKEN: "",
          ...Object.fromEntries(failures.map((failure, i) => [`FAILURE${i}`, failure])),
        },
      },
    );
    return [status === 0, stdout.trim().split("\n")];
  };
  const fetchLine = `fetch ${sha}`;
  const interrupted =
    "error: RPC failed; curl 56 Recv failure: Operation timed out\nfatal: protocol error: bad pack header";
  const connectTimeout =
    "Failed to connect to github.com port 443 after 75005 ms: Connection timed out";
  const stalled =
    "fatal: unable to access 'https://github.com/': Operation too slow. Less than 1000 bytes/sec transferred the last 60 seconds";
  const authDenied = "fatal: Authentication failed";
  const badRef = "fatal: remote error: not our ref";
  // A successful first fetch checks out the pinned commit at once.
  assert.deepEqual(attempt([]), [true, [fetchLine, "checkout"]]);
  // One transient failure retries once after 5s.
  assert.deepEqual(attempt([interrupted]), [true, [fetchLine, "delay 5", fetchLine, "checkout"]]);
  // Git ends a stalled connection itself, and that counts as transient.
  assert.match(checkout, /-c http\.lowSpeedLimit=1000 -c http\.lowSpeedTime=60 fetch /);
  assert.deepEqual(attempt([stalled]), [true, [fetchLine, "delay 5", fetchLine, "checkout"]]);
  // A silent timeout on Linux leaves time for the same pinned fetch to recover.
  const bounded = ["limit --kill-after=10s 150s", fetchLine];
  assert.deepEqual(attempt(["deadline"], "Linux"), [
    true,
    [...bounded, "delay 5", ...bounded, "checkout"],
  ]);
  assert.deepEqual(attempt(["deadline", "deadline", "deadline"], "Linux"), [
    false,
    [...bounded, "delay 5", ...bounded, "delay 15", ...bounded],
  ]);
  assert.deepEqual(attempt([authDenied], "Linux"), [false, bounded]);
  assert.deepEqual(attempt([], "Windows"), [true, [fetchLine, "checkout"]]);
  // The incident sequence: interrupted pack, then connection timeout, then success.
  assert.deepEqual(attempt([interrupted, connectTimeout]), [
    true,
    [fetchLine, "delay 5", fetchLine, "delay 15", fetchLine, "checkout"],
  ]);
  // Persistent transient failure stops after three attempts and never checks out.
  assert.deepEqual(attempt([interrupted, interrupted, interrupted]), [
    false,
    [fetchLine, "delay 5", fetchLine, "delay 15", fetchLine],
  ]);
  // Permanent failures fail immediately, even after a transient one.
  assert.deepEqual(attempt([authDenied]), [false, [fetchLine]]);
  assert.deepEqual(attempt([badRef]), [false, [fetchLine]]);
  assert.deepEqual(attempt([interrupted, authDenied]), [false, [fetchLine, "delay 5", fetchLine]]);
  assert.deepEqual(attempt([interrupted, badRef]), [false, [fetchLine, "delay 5", fetchLine]]);
});

test("release deploys give the Vercel token to the deploy step only", () => {
  const all = jobs("workflows/release.yml");
  for (const name of ["build_web", "build_marketing"]) {
    assert.doesNotMatch(all[name].split(/^ {4}steps:\n/m)[0], /secrets\.VERCEL/);
    const withToken = steps(all[name]).filter((step) => step.includes("secrets.VERCEL_TOKEN"));
    assert.equal(withToken.length, 1);
    assert.match(withToken[0], /name: Build staged deployment/);
  }
});

test("the version override token covers this repository only", () => {
  const { version, production } = jobs("workflows/mobile-eas-production.yml");
  const mint = steps(version).find((step) => step.includes("create-github-app-token"));
  assert.doesNotMatch(mint, /^\s+(?:owner|repositories):/m);
  assert.match(mint, /^\s+permission-contents: write$/m);
  assert.doesNotMatch(production, /RELEASE_APP|create-github-app-token/);
});

test("the release version bump is pushed by a job that installs nothing, with a token for this repository only", () => {
  const { finalize } = jobs("workflows/release.yml");
  const mint = steps(finalize).find((step) => step.includes("create-github-app-token"));
  assert.doesNotMatch(mint, /^\s+(?:owner|repositories):/m);
  assert.match(mint, /^\s+permission-contents: write$/m);
  assert.ok(!runsProjectCode(finalize), "finalize holds a write token and runs code");
  assert.match(finalize, /run: node \.github\/scripts\/set-release-version\.cjs /);
});

const forkPreview = jobs("workflows/mobile-eas-preview-fork.yml");
const forkPreviewScript = (id) =>
  new (Object.getPrototypeOf(async () => {}).constructor)(
    "github",
    "context",
    "core",
    steps(forkPreview.request)
      .find((step) => step.startsWith(`id: ${id}\n`))
      .split(/^ {10}script: \|\n/m)[1]
      .split(/^ {0,11}\S/m)[0]
      .replace(/^ {12}/gm, ""),
  );
const consume = forkPreviewScript("consume");
const pin = forkPreviewScript("pin");
const forkPreviewEnvironment = /^ {10}ENVIRONMENT: (\S+)$/m.exec(forkPreview.request)[1];

test("a fork preview is requested by a job that reads no secrets and checks out nothing", () => {
  const { request } = forkPreview;
  assert.doesNotMatch(request, /secrets\.|actions\/checkout|^ {4}environment:/m);
  assert.ok(!runsProjectCode(request), "request runs project code");
  assert.match(request, /^ {6}sha: \$\{\{ steps\.pin\.outputs\.sha \}\}$/m);
  const pinStep = steps(request).find((step) => step.startsWith("id: pin\n"));
  assert.match(pinStep, /^ {8}if: steps\.consume\.outputs\.consumed == 'true'$/m);
});

test("every fork preview job that reads a secret or runs the PR's code waits in the environment and builds the requested commit", () => {
  const { request: _request, comment, ...gated } = forkPreview;
  assert.deepEqual(Object.keys(gated), ["preview", "android-build", "ios-build"]);
  for (const [name, block] of Object.entries(gated)) {
    assert.match(block, /^ {4}needs: (?:request|\[request, preview\])$/m, name);
    assert.ok(
      block.includes(`\n    environment:\n      name: ${forkPreviewEnvironment}\n`),
      `${name} waits in ${forkPreviewEnvironment}`,
    );
    assert.doesNotMatch(block, /github\.event\.pull_request\.head/, name);
    const refs = Array.from(block.matchAll(/^ {10}ref: (.+)$/gm), (match) => match[1]);
    assert.deepEqual(refs, ["${{ needs.request.outputs.sha }}"], name);
    const jobSteps = steps(block);
    assert.match(jobSteps[0], /^name: Confirm the PR is still open\n/, name);
    assert.ok(jobSteps.findIndex((step) => /secrets\.|actions\/checkout/.test(step)) > 0, name);
  }
  assert.match(gated.preview, /^ {4}if: needs\.request\.outputs\.sha != ''$/m);
  assert.doesNotMatch(comment, /secrets\.|^ +ref: |github\.event\.pull_request\.head/m);
});

async function runPin(environment, sha = "a".repeat(40)) {
  const outputs = {};
  const written = { comments: [], summary: "", failed: "" };
  await pin(
    {
      async request(route, params) {
        assert.equal(route, "GET /repos/{owner}/{repo}/environments/{environment_name}");
        assert.equal(params.environment_name, forkPreviewEnvironment);
        if (!environment) throw Object.assign(new Error("missing"), { status: 404 });
        return { data: environment };
      },
      rest: { issues: { createComment: async ({ body }) => written.comments.push(body) } },
    },
    {
      repo: { owner: "example", repo: "app" },
      serverUrl: "https://github.example",
      runId: 99,
      payload: { sender: { login: "labeler" }, pull_request: { number: 7, head: { sha } } },
    },
    {
      setFailed: (message) => (written.failed = message),
      setOutput: (name, value) => (outputs[name] = value),
      summary: {
        addRaw(text) {
          written.summary += text;
          return this;
        },
        async write() {},
      },
    },
  );
  return { outputs, ...written };
}

test("a fork preview request names the commit where the reviewer reads it", async () => {
  process.env.ENVIRONMENT = forkPreviewEnvironment;
  const sha = "a".repeat(40);
  const reviewers = { type: "required_reviewers", reviewers: [{ type: "Team" }] };
  const named = await runPin({ protection_rules: [{ type: "branch_policy" }, reviewers] });
  assert.deepEqual(named.outputs, { sha });
  assert.equal(named.failed, "");
  assert.deepEqual(named.comments, [named.summary]);
  assert.ok(named.summary.includes(`https://github.example/example/app/pull/7/commits/${sha}`));
  assert.ok(named.summary.includes("https://github.example/example/app/actions/runs/99"));
  // Quoted, or YAML would end the title at the " #".
  assert.match(
    read("workflows/mobile-eas-preview-fork.yml"),
    /^run-name: "\$\{\{ .*format\('Mobile preview of #\{0\} at \{1\}', github\.event\.pull_request\.number, github\.event\.pull_request\.head\.sha\) \|\| '' \}\}"$/m,
  );
});

test("a fork preview request builds nothing unless the environment has required reviewers", async () => {
  process.env.ENVIRONMENT = forkPreviewEnvironment;
  for (const environment of [
    undefined,
    {},
    { protection_rules: [] },
    { protection_rules: [{ type: "branch_policy" }, { type: "wait_timer", wait_timer: 5 }] },
    { protection_rules: [{ type: "required_reviewers", reviewers: [] }] },
  ]) {
    const refused = await runPin(environment);
    assert.deepEqual([refused.outputs, refused.comments, refused.summary], [{}, [], ""]);
    assert.match(refused.failed, /no required reviewers/);
  }
  const noCommit = await runPin(
    { protection_rules: [{ type: "required_reviewers", reviewers: [{ type: "User" }] }] },
    "main",
  );
  assert.deepEqual([noCommit.outputs, noCommit.comments], [{}, []]);
  assert.match(noCommit.failed, /no head commit/);
});

async function runConsume(permission, removeStatus, removed = []) {
  const outputs = {};
  await consume(
    {
      rest: {
        repos: {
          async getCollaboratorPermissionLevel({ username }) {
            assert.equal(username, "labeler");
            if (permission === undefined) throw Object.assign(new Error("denied"), { status: 403 });
            return { data: { permission } };
          },
        },
        issues: {
          async removeLabel(params) {
            if (removeStatus) throw Object.assign(new Error("gone"), { status: removeStatus });
            removed.push(params.name);
          },
        },
      },
    },
    {
      repo: { owner: "example", repo: "app" },
      payload: {
        sender: { login: "labeler" },
        label: { name: "deploy" },
        pull_request: { number: 7 },
      },
    },
    { info() {}, warning() {}, setOutput: (name, value) => (outputs[name] = value) },
  );
  return { outputs, removed };
}

for (const [permission, consumed] of [
  ["admin", "true"],
  ["maintain", "true"],
  ["write", "true"],
  ["triage", "false"],
  ["read", "false"],
  ["none", "false"],
]) {
  test(`a fork preview label from ${permission} access is removed and ${consumed === "true" ? "builds" : "builds nothing"}`, async () => {
    assert.deepEqual(await runConsume(permission), {
      outputs: { consumed },
      removed: ["deploy"],
    });
  });
}

test("a version override rewrites only the app version", () => {
  const config = read("../apps/mobile/app.config.ts");
  const next = setMobileVersion(config, "9.8.7");
  assert.match(next, /^ {2}version: repoEnv\.T3CODE_MOBILE_VERSION \?\? "9\.8\.7",$/m);
  assert.equal(setMobileVersion(next, "9.8.7"), next);
  assert.deepEqual(
    next.split("\n").filter((line, index) => line !== config.split("\n")[index]).length,
    1,
  );
  for (const version of ["", "1", "1.2.3.4", "1.2-beta", '1.2", extra: "x']) {
    assert.throws(() => setMobileVersion(config, version), /two or three dot-separated integers/);
  }
  assert.throws(() => setMobileVersion("export default {};", "1.2.3"), /Could not update/);
});

test("a release version bump rewrites only the version of each release manifest", () => {
  const listed = /releasePackageFiles = \[\n([^\]]+)\]/.exec(
    read("../scripts/lib/tagged-source-version.ts"),
  )[1];
  assert.deepEqual(
    RELEASE_PACKAGE_FILES,
    Array.from(listed.matchAll(/"([^"]+)"/g), (m) => m[1]),
  );
  for (const file of RELEASE_PACKAGE_FILES) {
    const manifest = read(`../${file}`);
    const next = setReleaseVersion(manifest, "98.7.6");
    assert.equal(JSON.parse(next).version, "98.7.6");
    assert.deepEqual(
      { ...JSON.parse(next), version: "" },
      { ...JSON.parse(manifest), version: "" },
    );
    assert.equal(setReleaseVersion(next, "98.7.6"), next);
    assert.deepEqual(
      next.split("\n").filter((line, index) => line !== manifest.split("\n")[index]).length,
      1,
    );
  }
  for (const version of ["", "1", "1.2", "v1.2.3", '1.2.3", "x": "y']) {
    assert.throws(() => setReleaseVersion('{\n  "version": "1.0.0"\n}\n', version), /Invalid/);
  }
  assert.equal(
    setReleaseVersion('{\n  "version": "1.0.0"\n}\n', "1.2.3-rc.1"),
    '{\n  "version": "1.2.3-rc.1"\n}\n',
  );
  assert.throws(() => setReleaseVersion('{\n  "name": "x"\n}\n', "1.2.3"), /exactly one/);
});

test("Windows signing requires a verified team release and a complete configuration", () => {
  const { signingMode } = require("./team-dmg-windows-signing.cjs");
  const { windows } = jobs("workflows/desktop-team-dmg.yml");
  const credentialSteps = steps(windows).filter((step) => step.includes("secrets.AZURE_"));
  assert.equal(credentialSteps.length, 1);
  const [build] = credentialSteps;
  assert.match(build, /name: Build and verify the Windows installer/);
  assert.match(windows, /\*verify-team-source\n + - name: Allow signing/);
  assert.match(
    windows,
    /github.repository == 'BuilderIO\/agent-native-desktop' && github.ref == 'refs\/heads\/team-dmg' && \(github.event_name == 'push' \|\| github.event_name == 'workflow_dispatch'\) && !inputs.background_proof/,
  );
  const config = {};
  for (const line of build.split("\n").filter((line) => line.includes("secrets.AZURE_"))) {
    const match = line.match(
      /^ +(AZURE_\w+): \$\{\{ steps.trusted.outputs.release == 'true' && secrets\.\1 \|\| '' \}\}$/,
    );
    assert.ok(match, line);
    config[match[1]] = "synthetic";
  }
  assert.equal(Object.keys(config).length, 7);
  assert.equal(signingMode({}), "unsigned");
  assert.throws(() => signingMode(config), /certificate subject/);
  config.AZURE_TRUSTED_SIGNING_PUBLISHER_NAME = "CN=Example, O=Example";
  assert.equal(signingMode(config), "signed");
  for (const key of Object.keys(config)) {
    for (const value of ["", "  "]) {
      assert.throws(() => signingMode({ ...config, [key]: value }), new RegExp(key));
    }
  }
});

test("signed Windows updates trust exactly the installer publisher", () => {
  const { verifyPublisher } = require("./team-dmg-windows-signing.cjs");
  const subject = 'CN="Example, Inc.", O=Example';
  verifyPublisher(`publisherName:\n  - '${subject}'\n`, subject);
  for (const raw of [
    "provider: github",
    "publisherName: []",
    "publisherName: [other]",
    `publisherName: ['${subject}', other]`,
  ]) {
    assert.throws(() => verifyPublisher(raw, subject), /publisher/);
  }
});
