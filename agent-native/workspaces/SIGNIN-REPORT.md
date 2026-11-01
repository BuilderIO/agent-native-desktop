# Workspace sign-in implementation report

## Result

Incomplete. The eight catalog entries already existed in `agent-native/shell/appProfile.ts`. No per-workspace Electron partition or per-guest origin enforcement was implemented, and the existing CRM partition was not changed or copied. The requested all-eight sign-in, O4 integration, zero-thread runtime acceptance, and desktop verification remain outstanding. Do not treat the prototype below as a production broker.

## Work performed

- Added `agent-native/workspaces/desktopExchange.ts`, an **unwired prototype** of a per-connection adapter for the existing `/_agent-native/auth/desktop-exchange` endpoint. It keys state by normalized authority and stable workspace ID, sends the verifier in the header, uses an injected connection-specific session, and requires an injected workspace identity verifier before exposing identity. It does not copy or export cookies, tokens, or profiles and ignores the exchange response's email and token. Logout aborts an in-flight operation and clears the injected session.
- Added `agent-native/workspaces/desktopExchange.test.ts`, with isolated fake-server tests for two authorities using the same workspace/account, account change, logout, unavailable verification, and in-flight revocation.
- The prototype is not connected to the app and does not implement the complete `Broker` interface's server-owned session/run/target authorization. It needs further review and tests before integration, including strict validation of a successful exchange payload and concurrency around repeated logout. It must not be used for privileged grants in its present form.

## Evidence and prerequisites

- `r11-cookie-scope.json` metadata reports CRM cookies are host-only. Sharing a jar does not authenticate the other beta hosts. No live runtime, account, credential, environment file, cookie value, or profile was accessed.
- Labs `packages/desktop-app/src/main/desktop-identity.ts` polls the authority's exchange with `flow_id` and `X-Agent-Native-Desktop-Verifier`. Labs `packages/core/src/server/auth.ts` redeems the one-time exchange and returns a token/email while setting a framework cookie for that authority. This alone does not verify a stable workspace ID, account epoch, revocation generation, or authorization for a target app and does not issue cross-host app sessions. A trusted authority endpoint/adapter supplying those facts and a server-issued exchange or equivalent for each target host is required; no endpoint deployment or existing production capability was verified. Do not infer these from catalog IDs or matching email.
- Existing `BrowserSession.ts` associates one origin with a session and `DesktopWindow.ts` assumes CRM. Changing only the partition key to workspace scope would conflate origins. A safe implementation needs a trusted guest-to-origin binding established at attachment, enforced for each navigation and popup, including unknown guest IDs and lifecycle cleanup, before sharing a session. The existing CRM partition can only be reused if it can be safely mapped to the intended workspace without conflating an unrelated connection; this was not established.
- The existing browser request handler denies foreign subframes without invoking the fatal main-frame reporter; this behavior was not changed. No UI files were edited.

## Checks

- `node --test agent-native/workspaces/desktopExchange.test.ts agent-native/workspaces/workspaces.test.ts`: 8 passed. One initial invocation failed before execution because the local Node strip-only loader rejected a TypeScript parameter property; this was corrected.
- `vp test run agent-native/shell/appProfile.test.ts agent-native/auth/policy.test.ts apps/desktop/src/preview/BrowserSession.test.ts apps/desktop/src/window/DesktopWindow.test.ts`: could not start, `vp: command not found`.
- `vp run --filter @t3tools/desktop typecheck`: could not start, `vp: command not found`.
- No GUI, real accounts, live authentication/SSO calls, deployments, or Git mutations were performed. The required `git fetch origin main` failed because `.git/FETCH_HEAD` is read-only in the sandbox; the existing `origin/main` reference reports zero commits behind, but its freshness is unverified. Existing dirty and untracked peer files were preserved.

## Remaining work

Implement and test guest-scoped navigation and popup policy for all eight fixed origins with per-workspace partitions, preserve the old CRM partition only when safe, implement the real verified authority/workspace/account integration and cross-host issuance when available, and exercise the zero-thread flow and desktop runtime under the user's stated restrictions. Validate the adapter's complete response and logout concurrency semantics before using it. Run all requested tests and desktop typecheck in an environment with `vp` available; root must separately verify current R11 login/runtime when authorized.
