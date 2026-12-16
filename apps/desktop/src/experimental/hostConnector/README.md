# Experimental local Desktop connector

Opt-in, macOS only. One stdio MCP server talks to a running Desktop over an owner-only Unix socket scoped to its launcher root. There is no network listener. The MCP TypeScript SDK has exercised this connection. Compatibility with Claude Desktop itself is unverified.

## Setup

1. Start Desktop with `AGENT_NATIVE_DESKTOP_MCP=claude-desktop` and the app launcher on. For testing, isolate it with `T3CODE_HOME` and `AGENT_NATIVE_PROFILE_ROOT`. The launcher root is then `$T3CODE_HOME/userdata/launcher-packages`.
2. With Node.js 22 or newer, print the settings for that exact profile. Adjust the app path if necessary.

   ```sh
   connector="/Applications/Agent-Native.app/Contents/Resources/agent-native-mcp.mjs"
   root="${T3CODE_HOME:?Set the test profile first}/userdata/launcher-packages"
   node "$connector" --launcher-root "$root" --print-manifests
   ```

   The packaged connector only accepts Claude Desktop over stdio. Printing the manifest writes no settings or grants. Its `snippet` uses absolute paths so it works without your shell's `PATH`. For a source build, replace `node "$connector"` with `node apps/desktop/src/experimental/hostConnector/cli.ts --desktop` and keep the checkout in place.

3. To allow a launcher package, grant access to its exact catalog ID in a terminal. For example, `node "$connector" --launcher-root "$root" --grant figcraft` gives read access only. Wildcards and unknown IDs are refused. Add `--scopes launch,modify` only if needed. Desktop asks on this Mac before each download, update, open, change and undo.

For the experimental inline FigCraft view, add `--experimental-figcraft-view` when printing the manifest and include `embed` in the app's scopes. A compatible MCP Apps host can load a saved edition into a temporary canvas. Edits stay in that view. Closing it discards the document.

## Connected workspace Notes

With the local connector enabled, open Notes in a connected workspace and call `app_list_tools` with `appId` set to `notes`. Use `app_call_tool` with the returned target for the listed reads. `list-notes` takes no arguments. `get-note` takes an `id`. Both require a current read-only declaration. Sensitive actions, changes and tools requiring approval are unavailable through this path.

Desktop uses the selected workspace's existing connection. It never starts a sign-in or creates a launcher grant for Notes. Switching away from Notes stops access. Disconnecting or replacing the connection invalidates the previous target. Discover the tools again after reconnecting.

## Revoking launcher grants

`--revoke <appId>` removes one app and `--revoke-all` removes every grant. `--list-grants` shows what is active. Desktop rereads the grants on every request, including for connected clients. Revocation prevents further reads but cannot recall local copies already delivered. Grant management is never exposed as an MCP tool.
