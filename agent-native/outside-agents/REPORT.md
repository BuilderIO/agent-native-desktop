# OA0/OA1 bounded implementation report

## Scope and evidence

Labs inspected read-only at `c11def21ec6f59c3e5a0d5c226e428d9782f7a7e`. `INVENTORY.md` records the actual search, credential, grants, Jev, plugin generation, execution and evaluation seams. Implemented a standalone task-ranking adapter, not a host integration: typed caller context and statuses, authenticated injected grant and rank boundaries, pre-ranking filtering, output ID intersection and deduplication, bounded ranking with abort, degraded baseline, and an injected execution-time authorization boundary. No discovery tool was added. Untasked search is explicitly the host's existing path. No dependencies, licenses, labs files, shared seams, accounts or credentials were changed or accessed.

Changed paths (all under owned directory):

- `agent-native/outside-agents/adapter.ts`
- `agent-native/outside-agents/adapter.test.ts`
- `agent-native/outside-agents/INVENTORY.md`
- `agent-native/outside-agents/REPORT.md`

## Verification

- `node --test agent-native/outside-agents/adapter.test.ts` — exit 0, 7 behavioral tests passed: grant-before-rank, forged and duplicate IDs, all degraded statuses, missing context and failed grants, no-match, revocation/wrong workspace at dispatch, thrown ranker, and real timeout/abort fallback. Node v24.14.0. Synthetic fakes only; no live Jev call.
- Workspace `git rev-list --count HEAD..origin/main` — exit 128 because this proof checkout has no origin/main; user explicitly prohibits git mutation, so no fetch was attempted. Existing unrelated staged and unstaged work was preserved.
- One read-only `rg` inventory command included an incorrect path (`server/agent-chat/agent-chat-plugin.ts`) and exited 2; corrected location is `server/agent-chat-plugin.ts:2346`. This was a research typo, not an implementation or verification failure.

## Exact smallest Root/labs wiring proposal

1. In labs `packages/core/src/agent/tool-search.ts`, add optional `task` to the existing schema. When absent, run the existing search exactly as before. For task mode construct candidates with globally unique opaque IDs and explicit valid `use`/callability from the existing scoped action registry and authorized skill/memory/app sources; keep original search output semantics needed to load schemas. Adapt existing tool-search baseline to the granted set (current baseline is tool-only; define mixed-kind behavior explicitly).
2. At `packages/core/src/mcp/build-server.ts:470`, route the connector's overriding `run` through the same task-mode function while retaining `advertisable(advertised)` and `filterActionsForAgentDiscovery`. Connect the host-authenticated caller context (authority, workspace, account epoch, session, run, target and revocation generation); if any is unavailable, return typed `unavailable` with no candidates. Never accept those fields from tool arguments. Install a grant boundary that checks every kind against that exact caller/workspace, intersecting app candidates with `listGrantedDispatchMcpApps` and actions with actual current grants and connector visibility. Fail closed if those APIs cannot establish the authority.
3. Bind rank to `getJevContextCredentials` using the authenticated request owner and request org scope, then `rankJevCandidatesWithStatus` with the passed abort signal, timeout <= 750 ms and remaining overall budget. The framework resolver and Builder gateway auth are the credential path; do not read a key in the adapter. Translate only the adapter's granted candidate IDs/descriptions to Jev and map statuses without renaming failures. Keep the complete request under 1300 ms, including baseline and host candidate/grant construction; the standalone adapter bounds only its asynchronous grant and rank steps.
4. At each actual action, app open, and resource-read dispatch, use current authenticated authority and recheck workspace, account epoch, run, target, revocation and grant immediately with dispatch. Bind `executeAuthorized` to that guard; the callback alone cannot provide atomicity across independent services. Existing `resolveGrantedDispatchMcpApp` is a relevant app guard, not proof that all kinds are covered. Test cancellation/logout, stale grant, account switch and cross-workspace races in the real host. Do not trust recommendation fields as authorization.
5. Update existing `agent-mcp-metadata.ts` instructions for optional task only after host wiring; run labs connector and tool-search behavioral tests. OA3 mixed-kind accuracy and per-host proof remain separate. Do not change plugin hosted default until its deployment dependency is satisfied.

## Follow-up slice: full O24 caller context and host bridge

The adapter's caller context was replaced with the full O24 `CallerContext` shape
(connection, identity, environment, session, thread, run, target, generation) so it can
never be mistaken for an authorization boundary over an abbreviated authority/workspace
snapshot. `complete()` now validates every field, requires the hosted/local-private kind,
and requires connection and identity to agree on authority and workspace. An abbreviated
context is rejected before any grant or rank.

`host.ts` adds the host entry point and boundary wiring: `rankForCredential` resolves the
credential through a `TrustedContextSource` (structurally `TrustedCallerSource`) and
`createHostBoundaries` revalidates that source before grant/rank and again around
execution, failing closed with `ContextNotCurrent`. No runtime dependency is imported, so
the integrator can pass the real runtime source directly.

Changed paths: `agent-native/outside-agents/{adapter.ts,adapter.test.ts,host.ts,host.test.ts,DESIGN-OA7.md,HANDOFF.md,REPORT.md}`.

Verification: `node --test agent-native/outside-agents/adapter.test.ts agent-native/outside-agents/host.test.ts agent-native/outside-agents/host-receipts.test.ts`
— exit 0, 16 tests pass. `host.test.ts` was written first against the old adapter and
failed with `unavailable` and `Authenticated caller context unavailable`; it passes after
the context change. No live Jev call, real target host, provider credential or account was
used. `DESIGN-OA7.md` is a design only and does not ship before OA3.

## Limitations

No host invokes this adapter yet; no claim of integrated OA1, host authorization, app opening, rank quality or working real Jev. Injected boundaries must validate the entire caller context and guarantee execution-time authorization; TypeScript cannot enforce that. `callable`, `reason` and `use` are host-supplied and require accurate derivation; no host-specific use mapping is implemented. A grant failure returns no fallback because unfiltered fallback would leak data. A genuine Jev `no-match` returns an empty ranked result. Baseline is injected, not an implementation of BM25, and synchronous baseline/candidate construction cannot be preempted by this adapter. Deadline uses wall-clock and abort is cooperative for external calls. Current tests do not prove these host-level properties. No citation verifier was created: the track's prescribed `.mjs` conflicts with the execution contract's no-mjs-source rule; inventory cites inspected locations instead.
