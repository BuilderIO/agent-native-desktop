# OA7 design: one per-turn relevance step inside T3's own agent

Status: design only. OA7 must not ship until OA3 records a real go on the labs side
(task mode beats BM25, or an explicit opt-in decision). This note fixes the insertion
point and the wiring request so the integrator can land it in one place when OA3 passes.

## Why one point, not per adapter

T3 builds provider instructions in each adapter today: Codex through
`buildCodexAdditionalContext` (`apps/server/src/provider/CodexDeveloperInstructions.ts:53`),
and the Cursor, ACP, Muse, OpenCode adapters through `buildRuntimeInstructions` and the
`T3_CODE_ORCHESTRATION_SECTIONS` from
`packages/provider-core/src/server/orchestrationInstructions.ts`. Editing every adapter
would add one upstream path each and drift. OA7 therefore adds nothing to a provider
package; it runs once in the server's turn path and hands the adapters an already-built
instruction section, exactly as they already receive the runtime and tool sections.

## Insertion point

`ProviderTurnStartService` (`apps/server/src/orchestration-v2/ProviderTurnStartService.ts`)
already assembles `turnInput` for a run and already carries the resolved run identity.
The one new step runs there, after the run is authenticated and before `turnInput` is
sent:

1. Take the current user prompt text for the turn.
2. Resolve the O24 context for this run from the same trusted source the native toolkit
   uses (`createProviderSource` -> `ServerCallerSource` -> `CallerContext`, see
   `apps/server/src/agent-native/bridge.ts:20`). The context is host-owned; no model or
   adapter field supplies it.
3. Build the candidate list for this turn: the provider's available tools (the same
   catalog the MCP server scopes to advertised actions), plus granted apps
   (`listGrantedDispatchMcpApps`), plus the workspace's skills and memory. Candidate
   `use` values are derived from the same registry the connector already uses, never
   from free text.
4. Call the ranking adapter through `rankForCredential` in
   `agent-native/outside-agents/host.ts` with that context, the prompt, and host-owned
   grant/rank/BM25 ports.
5. Append one instruction section built from the result. Every item carries `kind`,
   `name`, `reason`, `use` and `callable`; the section header carries
   `ranking: jev|bm25` and `status`, so a degraded answer is never presented as ranked.
   With no credentials or on timeout, the section is BM25 results with the matching
   status, or omitted.

The adapter revalidates the credential against the trusted source before grant/rank and
again around execution, so a context revoked or switched mid-turn cannot act on stale
recommendations. The launch is what executes an app/tool; a recommendation's fields are
never authorization.

## Gating and stop conditions

- One feature flag, default off, bound to the same settings section as the native
  approval toggle. Off means no task-mode call and no added instructions.
- Ship only after OA3 passes. If OA3 misses its bar, keep the flag off and task mode
  stays behind an explicit `task` argument on the connector, per OA1.
- No Jev credential: report `unavailable` and either omit the section or use BM25 with
  the degraded label. Never label BM25 as `jev`.
- Median task-mode latency above 1.5 s on the connector tier: lower the deadline and
  document the BM25 default (track risk, already recorded).
- No new upstream path beyond the single server call site; the provider packages and
  `ChatView.tsx`/`Sidebar.tsx` are untouched.

## What the integrator must do

1. After OA3 passes, add the single call in `ProviderTurnStartService` and route the
   section into the existing per-adapter instruction assembly. Reference this file in the
   ledger; the call site is the only upstream edit.
2. Wire `HostPorts` to real sources: `grantedIds` from the connector grant list and
   `listGrantedDispatchMcpApps`, `rank` to the labs task-mode function (OA1) with the
   provider credential and the 750 ms/1300 ms deadlines, `bm25` to the existing search.
3. Reuse the existing feature flag/settings mount, not a second one.

## Not measured

No ranking call, latency, token cost or live host was exercised from this track. OA3
owns those receipts. This note is a design and a wiring request, not a completeness claim.
