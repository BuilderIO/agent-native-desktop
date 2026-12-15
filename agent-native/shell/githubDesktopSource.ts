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
  /**
   * Reviewed patches that are never part of the Store install. They are applied to the editable
   * source only when the person turns the mod on, and shown in the reviewed diff like any edit.
   */
  readonly optionalPatches: readonly {
    readonly id: string;
    readonly name: string;
    readonly title: string;
    readonly description: string;
    readonly sha256: string;
  }[];
  /** Source folders an edit may touch. Main process, build scripts and package files are not editable. */
  readonly editableRoots: readonly string[];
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
  optionalPatches: [
    {
      id: "review-progress",
      name: "003-review-progress.patch",
      title: "Review progress",
      description:
        "Mark changed files reviewed, jump to the next unreviewed one, and see a file go back to unreviewed when it changes again.",
      sha256: "17f64aabc93a357e82e12262111fc06b8ed2f2f61c98fa415bcdce8e3c67cc6b",
    },
  ],
  editableRoots: ["app/src/ui/", "app/styles/", "app/src/lib/review-progress/"],
};
