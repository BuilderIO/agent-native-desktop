# Synthetic loopback fixture

Implements the CRM and Tasks paths used by `agent-native/shell/appProfile.ts` at `http://127.0.0.1:4173`. It stores only synthetic contacts/tasks in a local JSON file, supports create/list/delete, sets a synthetic account marker in localStorage and a readable SameSite cookie, and clears both on logout. `/redirect-off-origin` returns a redirect to `https://example.com/` for policy inspection; do not follow it in the browser.

## Launch

From the proof clone, use Node 26 and the isolated runner with a dedicated data path:

```sh
AN_FIXTURE_DATA="$PWD/.tmp/t3-fixture/records.json" node agent-native/fixture/server.ts
```

If the proof's isolated `run.py` wraps commands, invoke this exact Node command through that runner so its HOME/cache isolation is retained. This fixture has no packages or install step. Stop the foreground server with Ctrl-C when explicitly launched.

## Assertions and cleanup

Open `/apps/crm` or `/apps/tasks`; verify the page reports `synthetic-only` and `cookie: true`, then create a record and confirm it appears in the list and in the data file. Delete that record using its displayed ID; verify it disappears and the file contains no matching row. Click Log out and verify the page says `Logged out`, `Cookie cleared: true`, and DevTools shows the localStorage marker absent. Logout clears browser identity state; it does not erase records. Delete only the fixture-owned data file (`.tmp/t3-fixture/records.json`) after stopping the server to reset all fixture data. Do not navigate the off-origin redirect route.

## Inventory and status

- `agent-native/fixture/server.ts` — standalone Node 26 TypeScript loopback server.
- `agent-native/fixture/REPORT.md` — launch, assertions, cleanup.

Server and browser were not started for this slice. No upstream, package, lock, or shell files were changed.
