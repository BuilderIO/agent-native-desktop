# Result: agent-native-desktop#517

- **PR**: https://github.com/BuilderIO/agent-native-desktop/pull/517
- **Branch**: `fix/codex-keeps-view-1119` -> `main`
- **Fix commit**: `9377bcb5fce5fc281bf379763f50b34a316e14f0` (`test(server): refresh replay fixtures for updated agent_native_apps instructions`)
- **Merge SHA**: `8f27bcdf7fac16f2d0cd00d393702bdad5a0ad0a`

## Cause
PR #517 updated `AGENT_NATIVE_APPS_INSTRUCTIONS` in `packages/provider-core/src/server/runtimeInstructions.ts`, leaving 9 recorded deterministic replay transcript fixtures (8 Muse transcripts and `kiro_model_switch/kiro_transcript.ndjson`) with the previous `<agent_native_apps>` block in their `expect_outbound` frames.

## Changes
- Updated the `<agent_native_apps>` block in all 9 affected replay transcript fixtures to match `AGENT_NATIVE_APPS_INSTRUCTIONS` without loosening any matchers or skipping tests:
  - `apps/server/src/orchestration-v2/testkit/fixtures/kiro_model_switch/kiro_transcript.ndjson`
  - `apps/server/src/orchestration-v2/testkit/fixtures/simple/muse_transcript.ndjson`
  - `apps/server/src/orchestration-v2/testkit/fixtures/subagent_v2/muse_transcript.ndjson`
  - `apps/server/src/orchestration-v2/testkit/fixtures/multi_turn/muse_transcript.ndjson`
  - `apps/server/src/orchestration-v2/testkit/fixtures/muse_permission/muse_transcript.ndjson`
  - `apps/server/src/orchestration-v2/testkit/fixtures/muse_subagent_approval/muse_transcript.ndjson`
  - `apps/server/src/orchestration-v2/testkit/fixtures/muse_subagent_interrupt/muse_transcript.ndjson`
  - `apps/server/src/orchestration-v2/testkit/fixtures/muse_workflow/muse_transcript.ndjson`
  - `apps/server/src/orchestration-v2/testkit/fixtures/turn_interrupt/muse_transcript.ndjson`

## Verification
- Local: `vp test run apps/server/src/orchestration-v2/testkit/MuseReplayFixtures.integration.test.ts apps/server/src/orchestration-v2/testkit/KiroReplayFixtures.integration.test.ts` — 2 files, 24/24 tests passed.
- Local: `vp run check:changed` — lint, knip, graphql, typecheck (28 packages), and 7 test files (174 tests) passed.
- CI: All checks green on `9377bcb5fce5fc281bf379763f50b34a316e14f0` (`Lint`, `Build and Typecheck`, `Typecheck (server, web)`, `Test`, `Test Web 1-4`, `Test Server 1-8`, `Check`), then squash-merged into `main` as `8f27bcdf7fac16f2d0cd00d393702bdad5a0ad0a`.
