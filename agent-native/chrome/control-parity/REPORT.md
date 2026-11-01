# C2 real-browser comparison: incomplete

No winner is selected. The supplied isolated Chromium endpoint was reachable: a connection probe created a fresh context, loaded synthetic HTML, read its title, closed the context and disconnected. Chromium reported version 156.0.8078.4. No normal profile, GUI, extension installation, credentials, real account, code port, dependency installation, Git mutation, push or deployment was used.

Two implementation attempts were made and stopped under the requested two-failure limit. Neither produced a completed comparison receipt:

1. The first run reached the reviewed candidate's disallowed-origin command through the actual labs bridge. The bridge returned `INVALID_COMMAND`, but an unhandled rejection terminated Node before results were saved. This demonstrates a harness failure, not a complete origin-safety result.
2. After handling the pending rejection, the second run logged `Probe install failed: Uncaught` from Nanobrowser's `ProbeClient.#create`, then did not finish. It was interrupted. Row results were buffered and were not written, so no completed task effect or timing is claimed. The cause of the probe failure and the operation that stalled have not been isolated.

The connection probe closed its context and connection explicitly. Both failed comparison processes terminated; the second did not reach its explicit `finally` cleanup. Remote context disposal after that interruption has not been independently verified. Root owns the browser server and its shutdown.

## Artifacts and scope

- `real-browser.ts`: executable experimental harness, using the staged pinned candidate implementations and labs bridge, a synthetic loopback HTTP fixture, Playwright CDP sessions and a fresh browser context. It contains candidate task calls and intended per-row CDP commands, timing and page-effect capture. It is **not yet a passing or complete harness**: rows are buffered until the end, handler execution can hang, and the Nanobrowser probe install failed. Its Nanobrowser bridge adapter is fixture glue rather than a production integration; the shim only models a main frame and rejects no child session explicitly, so it cannot establish frame or redirect parity.
- `real-attempts.json`: factual connection and failed-attempt evidence. No successful `real-result.json` exists.
- `fixture.ts`, `result.json`, `exploratory-result.json` and `README.md`: earlier fake-host and bridge evidence, retained as historical results. Their limitations remain as documented there.
- `../control-comparison.json`: remains incomplete, with no winner and updated blocker.

Run the experimental harness only with a private synthetic Playwright endpoint in the supplied endpoint file, the staged sources and existing workspace dependencies. It reads the endpoint without printing it:

```sh
/Users/steve/Projects/builder/agent-native/framework/node_modules/.bin/tsx agent-native/chrome/control-parity/real-browser.ts
```

Before another comparison attempt, diagnose the probe-install exception, make per-row evidence durable and bound handler execution while ensuring context and connection cleanup even on failure. Then exercise and verify the common observe, click, type, navigate, background-tab, scroll and stop effects, exact-origin veto including redirects, bounded observations, rejection of agent JavaScript, lease authentication and revocation for each candidate. Report unsupported capabilities and measure comparable commands and latency. The current run does not establish any of those criteria for either candidate, and therefore does not support selecting one or deciding which Nanobrowser pieces remain.
