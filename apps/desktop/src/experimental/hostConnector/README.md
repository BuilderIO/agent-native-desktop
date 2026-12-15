# Experimental local Desktop connector

Opt-in, macOS only. One stdio MCP server talks to a running Desktop over an owner-only Unix socket scoped to its launcher root. There is no network listener. Compatibility with Claude Desktop itself is unverified. The tested client is the MCP TypeScript SDK over stdio.

## Setup

1. Start Desktop with `AGENT_NATIVE_DESKTOP_MCP=claude-desktop` and the app launcher on. For testing, isolate it with `T3CODE_HOME` and `AGENT_NATIVE_PROFILE_ROOT`. The launcher root is then `$T3CODE_HOME/userdata/launcher-packages`.
2. Run the CLI from a source checkout that will stay in place. The packaged app does not include it. Grant exact apps from a terminal. `read` is always included. Other scopes are `launch`, `modify` and `embed`. Wildcards and unknown ids are refused.

   ```sh
   node apps/desktop/src/experimental/hostConnector/cli.ts --desktop --launcher-root <root> --grant figcraft --scopes launch,modify
   ```

3. Print the client config with `--print-manifests`. It uses an absolute Node path because GUI apps on macOS start servers without your shell's `PATH`.

Desktop still asks on this Mac before each download, update, open, change and undo.

## Revoking

`--revoke <appId>` removes one app and `--revoke-all` removes every grant. `--list-grants` shows what is active. Desktop rereads the grants on every request, so revocation applies immediately, including to a connected client. Grant management is never exposed as an MCP tool.
