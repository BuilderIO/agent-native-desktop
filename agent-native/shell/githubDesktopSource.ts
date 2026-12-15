// Pinned upstream for Agent Native Git, the unofficial GitHub Desktop fork. The revision is
// a full commit id; the patch hashes cover the exact bytes shipped in agent-native/mods.
export interface GithubDesktopSourceSpec {
  readonly id: "agent-native-git";
  readonly name: string;
  readonly upstream: string;
  readonly version: string;
  readonly revision: string;
  readonly license: "MIT";
  readonly bundleId: string;
  readonly productName: string;
  /** Majors the fork's install scripts were run on. Newer ones hang its Playwright postinstall. */
  readonly nodeMajors: readonly number[];
  readonly bridgeEnv: "AGENT_NATIVE_BRIDGE_DIR";
  readonly patches: readonly { readonly name: string; readonly sha256: string }[];
}

export const githubDesktopSource: GithubDesktopSourceSpec = {
  id: "agent-native-git",
  name: "Agent Native Git",
  upstream: "https://github.com/desktop/desktop",
  version: "4.0.0",
  revision: "0f104a1856ec3006c763802ce5cc4fb24d7628a0",
  license: "MIT",
  bundleId: "com.agentnative.git",
  productName: "Agent Native Git",
  nodeMajors: [22, 24],
  bridgeEnv: "AGENT_NATIVE_BRIDGE_DIR",
  patches: [
    {
      name: "001-agent-bridge.patch",
      sha256: "9ebb417ab0629d8890af1bc19fb51051fa1540b68292cb82addfc672a5f5a301",
    },
    {
      name: "002-rebrand-and-gates.patch",
      sha256: "fa2c1065fb2ec5c7738b53d331d3ec2d8e19f869e718fac0023b3b30be3a793f",
    },
  ],
};
