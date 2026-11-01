# Historical investigation

This report records earlier incomplete attempts. The current selection and fresh receipt are in [DECISION.md](DECISION.md).

# Control comparison: no winner

The reviewed core fails the predeclared redirect criterion. On a real isolated headless Chromium 156.0.8078.4, a navigation to the granted origin's `/redirect` caused a second loopback server on a different port to receive one request. `Page.navigate` returned successfully. Subsequent URL revalidation cannot retract that request. This needs network-stage redirect enforcement before the reviewed core can meet the bar. The other candidate's URL policy matches hostnames and subdomains without restricting the port, so its native policy also does not meet the exact-origin requirement. Its real navigation row stalled in this adapter, so the policy finding is source evidence, not a completed network receipt.

The fixture uses the actual pinned source and actual reviewed loopback bridge. The Nanobrowser adapter invokes its session behind the bridge, but does not implement or prove a production lease binding. The synthetic tab and CDP adapter models only the main frame. No transport-authentication or revocation claim is made for that candidate. Earlier bridge tests remain in the preceding research directory, but are not counted as this comparison's results.

| Row                                 | Reviewed                                                                 | Nanobrowser                                                       |
| ----------------------------------- | ------------------------------------------------------------------------ | ----------------------------------------------------------------- |
| identity, observe                   | pass: attached and observed                                              | pass: shared/listed and observed                                  |
| click, type                         | pass: result changed and input became hello                              | pass: same effects                                                |
| scroll                              | pass: 500px after settling                                               | pass: 500px after settling                                        |
| navigate, background tab, stop      | call/effect observed; active state and detach need independent assertion | not established: navigation stalled, subsequent rows invalid      |
| direct origin veto                  | pass for localhost vs 127.0.0.1                                          | unsupported in this run; policy accepts same host at another port |
| redirect                            | fail: other-port server received a request                               | untested                                                          |
| bounds                              | pass for one requested node                                              | untested                                                          |
| no caller JS                        | unverified: unknown-command response must be asserted                    | untested                                                          |
| lease authentication and revocation | unverified in fresh run                                                  | unsupported by adapter                                            |

`partial.json` records the initial rows through the stall; the row timeout did not bound the later effect capture, so the process was interrupted. `progress.json` records a separate reviewed-only run, including the redirect. `result.json` came from an interrupted exploratory run and its later rows are invalid. Raw `ok` flags indicate call return, not criterion success. These files preserve observed evidence, not a complete pass/fail suite. The harness was adapted from the prior experiment rather than independently rebuilt; it does not satisfy the requested fresh-harness standard. Each successful timing in these runs includes an intentional 150ms settling delay; it is not a clean latency comparison.

Pins: reviewed `c11def21ec6f59c3e5a0d5c226e428d9782f7a7e` (staged `browser-control.ts` SHA-256 `772644f838b15782bda7c69fec9a8abd6295de168699ef08f136aa78cebead04`); Nanobrowser `19dc8e8a9be6ed06c0ef9ec7de8d84bf6a88c458` (staged core compared recursively with that checkout, no differences). Browser and synthetic servers were launched locally; no normal profile or real account was used. Processes owned by these runs were stopped.

Recommendation: do not port either as the selected control layer yet. The reviewed core remains a reasonable starting point only after redirect enforcement and a complete independently asserted comparison, including real task-lease auth and revocation, succeeds. The WXT skeleton and permission split are the identified Nanobrowser pieces retained separately; this test does not justify retaining its control layer.

## Experimental guarded port

An experimental reviewed-core port in `../control/` installs a CDP Fetch document-request guard and creates the background tab blank before attaching and navigating. `guarded-redirect.json` records a rerun in which the other-port server received zero redirect requests. This is not a safe winner: `popup-failure.json` records a click that caused `window.open` to reach the other-port server even with `Target.setAutoAttach` configured to pause new page targets. The port therefore must not be integrated. This shows CDP attachment to the controlled tab did not cover that new target in this test. The rest of the lease, race, and real-extension lifecycle bar remains unverified. The raw command success flag on the popup row is not a safety pass.
