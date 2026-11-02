# Outside agents handoff

## Root/integrator wiring request (O24 boundary)

The task-ranking adapter now consumes the **full authenticated O24 `CallerContext`**
structurally identical to `@agent-native/runtime/core` (connection, identity, environment,
session, thread, run, target, generation). The earlier abbreviated context was documented
as "not an O24 authorization boundary"; that defect is fixed in `adapter.ts`, and an
abbreviated context is now rejected as `unavailable` before any grant or rank.

`host.ts` is the host entry point. It takes the real `TrustedCallerSource` and credential,
revalidates the credential against that source before grant/rank and again around
execution, and fails closed with `ContextNotCurrent` on revocation or account/run/target/
generation change. The source and result shapes are structurally compatible with the
runtime, so no runtime import is needed:

```ts
import { rankForCredential } from "<track>/agent-native/outside-agents/host.ts";
const result = await rankForCredential({
  source: providerSource,        // createProviderSource(...) / ServerCallerSource
  credential: bearer,            // the provider request credential, never model text
  task: userPromptText,
  candidates: hostBuiltCandidates,
  ports: { grantedIds, rank, bm25 }, // host-owned, from labs OA1
});
```

Still missing, and root-owned: the live server/main transport that binds a real provider
request to `ServerCallerSource`, and the labs task-mode rank port (OA1). Until those land,
`rankForCredential` returns typed `unavailable` when the source cannot resolve the
credential; no access or provider behavior is claimed.

## OA7

`DESIGN-OA7.md` names the single server-owned per-turn insertion point in
`ProviderTurnStartService` and the wiring. It must not land before OA3 passes. No provider
package or `ChatView.tsx`/`Sidebar.tsx` edit is requested from this track for OA7.

## Unchanged ownership

Labs OA1–OA3 are owned by labs-oa in the framework repo. OA4 waits for the labs Dispatch
deployment; OA5–OA6 follow it. OA6's validator (`host-receipts.ts`) checks declared fields
only and is not independent host evidence; a receipt may not say `inline` without the MCP
App resource in the transcript.
