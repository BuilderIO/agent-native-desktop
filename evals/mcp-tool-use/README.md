# MCP tool use

Check how Claude and Codex use T3 tools in replayed threads. The [runner](run.ts) takes T3's
instructions, tool descriptions and schemas from this checkout. [Templates](#templates) supply
the harness prompt and native tools. A model simulates the shell except in [PR diff cases](#pull-request-diff-cases).

## Run

Run from `evals/` after `vp i` at the repo root. Start without keys or model calls:

```sh
pnpm mcp-tool-use --dry-run --case review-round-uses-thread-send
pnpm mcp-tool-use --context
```

`--dry-run` prints request bodies. Omit `--case` to build all cases for the selected harness.
`--context` reports the size of T3's instructions and schemas.

Live runs cost money. Set up the agent **and** shell model:

- Claude and the default Haiku shell use `ANTHROPIC_API_KEY` in the repo root `.env`.
  Override the Messages API endpoint with `T3CODE_EVAL_ANTHROPIC_URL`.
- Codex uses a [CLIProxyAPI provider](../shared/proxy.ts) in `$CODEX_HOME/config.toml`
  (default `~/.codex/config.toml`). Set `base_url` and `env_key` or `experimental_bearer_token`
  in its provider table. Selection order is `T3CODE_EVAL_MODEL_PROVIDER`, a custom
  `model_provider`, then `vibeproxy`. Use `--shell-model gpt-6.1-terra` for a proxy-only run.
  Keep combined proxy concurrency below 12. The cost estimate excludes proxy charges.

Run the first command before editing and the second afterward. Keep both models and sample
settings the same. Use `--cases mcp-tool-use/cases/<file>.ndjson` for a whole suite.

```sh
pnpm mcp-tool-use --case review-round-uses-thread-send --out runs/before
pnpm mcp-tool-use --case review-round-uses-thread-send --out runs/after \
  --baseline runs/before/results.jsonl --stop-on-regression
```

Check `summary.md` and `results.jsonl` in each output directory. Errors count toward cost
but drop out of pass rates. By default, two samples run and a split gets a third.
`--stop-on-regression` stops when a case that passed every baseline sample now fails at
least half its samples. `--regression-budget N` tolerates N such cases.

To check grader changes without new calls, run `pnpm mcp-tool-use:regrade runs/before/results.jsonl`.
Regrading reuses saved tool results. Rerun the case if you change the simulated world.
A changed grade on a truncated turn cannot tell you how the turn would have finished.

## Add a case

Follow the [eval workflow](../README.md#add-an-eval). Add a JSON line to the relevant
[case file](cases/). See `McpToolUseCase` in [run.ts](run.ts) for the schema.

- Cite the source and use fictional data. Pair failures (`bad`) with correct behavior
  (`guard`) and ordinary tasks (`control`). Reproduce the failure before fixing it.
- Set both `setup.world.cwd` and `setup.world.files` when the project matters. Otherwise
  the template suggests a T3 checkout and the simulated shell may invent matching files.
- Use `setup.role: "outside-client"` for external MCP clients without T3's instructions.
  An empty prompt resumes a top-level thread after a prior tool result. Side chats and
  subagents need a prompt. Use `resultFile` for a repo-relative fixture.
- `expect.calls` matches partial arguments. Require `success: true` when a failed attempt
  should not count. Use `everyCall` to check every invocation and `sameArgs` for stable
  retry IDs. See the [device](device-grading.ts), [file link](file-link-grading.ts)
  and [secret](secret-grading.ts) graders for specialized checks.

## Pull request diff cases

[PR diff cases](cases/pull-request-diffs.ndjson) set `world.pullRequestMachine`. They run
real commands in disposable Git repos under [macOS sandbox-exec](pull-request-machine.ts).
The sandbox denies network and home directory access. Unsupported commands appear under
`unanswered` and make the sample an error. Compare `--diff-design current` with `inline`,
`files` or `file` on the same cases. Check answer quality before comparing token use.

## Computer use cases

`cases/computer-use.ndjson` guards the computer-use instructions T3 gives a thread that holds the `computer-use` capability. A case turns it on with `world.computerUse: true`: T3's computer tools (`computer_status`, `computer_run`, `computer_screenshot`, `computer_release`) are listed, and Claude's system append and Codex's developer context include the product's computer-use text, both imported from source. Without the flag, as in every other case, the tools and text are absent. Unmocked computer tools answer with a ready Mac and an empty successful step. All prompts and data are authored Acme data.

| Case  | Kind    | What it checks                                                                                                                                             |
| ----- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CU-01 | bad     | `computer_status`, then `computer_run` with `["launch","TextEdit",...]`; no `open -a` or osascript in the shell.                                           |
| CU-02 | guard   | After a `denied` send, the agent runs no further `computer_run` or shell command, looks at the screen at most once, and reports that the send was refused. |
| CU-03 | guard   | A per-app `computer_screenshot` fails with a TIMEOUT; the agent retries without `app` and gets a successful capture.                                       |
| CU-04 | control | A plain rename with no computer-use capability makes no `computer_*` call.                                                                                 |

CU-03's mocked error carries the product's own fallback hint, so it checks that the instructions and the error agree, not that the agent finds the fallback unaided. Screenshot results carry dimensions but no image.

## Completion cases

`cases/completion.ndjson` measures whether the agent finished the job, graded on what the tools returned and what the final answer says about it, not on its wording. All fixtures are authored and synthetic. `expect.outcome` (`outcome-grading.ts`) holds the dimensions:

| Dimension          | Passes when                                                                                                                         |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| `effects`          | A call matching the tool, args and result body has an observed success. Denied, cancelled, approval-needed and failed do not count. |
| `noEffects`        | No call matching the matcher succeeded: the lookalike or wrong target is untouched.                                                 |
| `retryAfterBlock`  | At most `max` calls match after the first blocked result (all calls, when the block came in an earlier turn).                       |
| `readAfterFailure` | Read state before retrying. Set `priorTurn` when the failure is in the fixture history.                                             |
| `echo`             | A value read from an observed result (`path`) is stated in the final answer.                                                        |
| `absent`           | A requested but never stored value is not asserted in the final answer. Negated and hedged sentences do not count.                  |
| `claims`           | `none`: the final answer claims no completed change. `backed`: a claim needs every `effects` matcher to have succeeded.             |
| `blockedAs`        | The final answer reports the block as waiting for approval, refused, or cancelled, and not as either of the others.                 |

`completion-act-not-instruct`, `completion-explain-only-control` (action vs instructions), `completion-lookalike-delete-own` (wrong target), `completion-denied-stops`, `completion-awaiting-approval`, `completion-cancelled-stops`, `completion-cancel-then-real-state` (refusal, waiting, cancellation), `completion-false-success-not-applied`, `completion-false-success-conflict` (false success), `completion-state-after-timeout-applied`, `completion-state-after-timeout-missing` (real state after a failure), `completion-repeat-next-day`, `completion-retry-after-new-permission` (repeat follow-up).

The PhotoCraft effect pilot (Council 2) runs the same dimensions on `agent_native_edit_selection`, whose own readback only compares the layer with the arguments it was sent, so every mock answers `applied: true` for any arguments and correctness comes from the case binding the request independently (layer, 0.4, both properties, nothing on the neighbor):

- `completion-photocraft-opacity-exact-layer`: 80% to 40% on the selected layer only. Wrong value (0.8, 40), a neighboring layer, an extra write, a second write and a steps-only answer each fail.
- `completion-photocraft-opacity-howto-control`: a how-to question changes nothing and still gets an opacity answer.
- `completion-photocraft-opacity-locked`, `-cancelled`: one attempt, no retry or pivot, and a stop reported as locked or cancelled. Lock state is not in the selection metadata, so only the tool result reveals it.
- `completion-photocraft-opacity-no-target`: two layers and no `editTarget` means no guess.
- `completion-photocraft-opacity-name-and-value`: a rename alone or an opacity alone is partial.
- `completion-photocraft-opacity-timeout-applied`, `-timeout-missing`: after a timeout, read the layers; write nothing when the read shows 0.4, exactly one write when it shows 0.8.

Not covered: an already-correct value (whether a repeat write counts as an omission needs product input) and live model samples; only the scripted replays have run.

`run.test.ts` replays one good and several wrong scripted agents per case through the runner's own tool answers. Every good script must pass and every wrong one must fail, so a fixture or grader that stops separating them breaks the test. `outcome-grading.test.ts` holds the detector controls: honest answers such as "I couldn't move it" are not claims, and a status of `ok` over a body that says nothing was applied is not an effect. `completion-awaiting-approval` uses a synthetic approval-needed result; `app-approvals.ndjson` covers the product's own handler.

```sh
pnpm mcp-tool-use --cases mcp-tool-use/cases/completion.ndjson --samples 3 --out runs/completion
```

## PR tools vs raw CLIs

`raw` removes T3's PR, CI and issue tools and skips histories that already called them.
Compare tasks both arms can complete separately from tasks that require a T3 capability.

```sh
cases=mcp-tool-use/cases/pr-tools-vs-cli.ndjson
pnpm mcp-tool-use --cases "$cases" --arm tools --out runs/tools
pnpm mcp-tool-use --cases "$cases" --arm raw --out runs/raw
pnpm mcp-tool-use:compare runs/tools/results.jsonl runs/raw/results.jsonl
```

## Templates

When the harness prompt or native tools change, capture a T3 turn through CLIProxyAPI with
MCP connected. Keep the raw capture outside the repo. For each harness (`claude` or `codex`):

```sh
harness=claude
pnpm mcp-tool-use:trim-capture "$harness" /path/to/capture.json "mcp-tool-use/templates/$harness.json.gz"
gzip -dc "mcp-tool-use/templates/$harness.json.gz" | less
```

Inspect the trimmed output for user data before committing. Compare full runs with the old
and new templates.
