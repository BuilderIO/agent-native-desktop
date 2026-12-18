import reviewProgress from "../mods/github-desktop/review-progress/mod.json" with { type: "json" };
import prChecklist from "../mods/github-desktop/github-desktop-pr-checklist/mod.json" with { type: "json" };
import askAgent from "../mods/github-desktop/ask-agent/mod.json" with { type: "json" };
import reviewSince from "../mods/github-desktop/review-since/mod.json" with { type: "json" };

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
  readonly agentBridge?: { readonly name: string; readonly sha256: string };
  readonly optionalPatches: readonly {
    readonly id: string;
    readonly needsBridge?: boolean;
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
      name: "002-rebrand-and-gates.patch",
      sha256: "fa2c1065fb2ec5c7738b53d331d3ec2d8e19f869e718fac0023b3b30be3a793f",
    },
  ],
  agentBridge: {
    name: "001-agent-bridge.patch",
    sha256: "2cea848b6fe4f0e7181dd215b419e4eb2539ec7e2f58385597eefb7907111804",
  },
  optionalPatches: [
    {
      id: reviewProgress.id,
      name: reviewProgress.id + "/changes.patch",
      title: reviewProgress.title,
      description: reviewProgress.description,
      sha256: "17f64aabc93a357e82e12262111fc06b8ed2f2f61c98fa415bcdce8e3c67cc6b",
    },
    {
      id: askAgent.id,
      name: askAgent.id + "/changes.patch",
      title: askAgent.title,
      description: askAgent.description,
      needsBridge: true,
      sha256: "532dea0f8ff048c23fde4adf59c1e2980ddfb8adc40b6fd00b023fb0fa375d13",
    },
    {
      id: reviewSince.id,
      name: reviewSince.id + "/changes.patch",
      title: reviewSince.title,
      description: reviewSince.description,
      needsBridge: true,
      sha256: "d6fe0a98c858443626a5313362e358f10dfd4d49ef147822953fae139c4c9a3c",
    },
    {
      id: prChecklist.id,
      name: prChecklist.id + "/changes.patch",
      title: prChecklist.title,
      description: prChecklist.description,
      sha256: "532371a3e2831c89ce37c5ff1074d26d5be33576c7389630269fa833fa728c4d",
    },
  ],
  editableRoots: [
    "app/src/ui/",
    "app/styles/",
    "app/src/lib/review-progress/",
    "app/src/lib/pr-checklist/",
  ],
};
