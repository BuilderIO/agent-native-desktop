import { describe, expect, it } from "vite-plus/test";

import { proofProjectActivationRequest, proofProjectRoot } from "./proofProject";

const dir = "/tmp/qa-project";
const fs = {
  realpathSync: (path: string) => path,
  statSync: () => ({ isDirectory: () => true }),
};

describe("proofProjectRoot", () => {
  it("is null when no proof launch asked for a project", () => {
    expect(proofProjectRoot(["--agent-native-verify"], fs)).toBeNull();
  });

  it("returns the validated absolute directory", () => {
    expect(proofProjectRoot([`--agent-native-proof-project=${dir}`], fs)).toBe(dir);
  });

  it("fails closed on a relative, trailing-slash or empty value", () => {
    expect(() => proofProjectRoot(["--agent-native-proof-project=relative/path"], fs)).toThrow();
    expect(() => proofProjectRoot(["--agent-native-proof-project=/tmp/dir/"], fs)).toThrow();
    expect(() => proofProjectRoot(["--agent-native-proof-project="], fs)).toThrow();
  });

  it("fails closed on a duplicate flag", () => {
    expect(() =>
      proofProjectRoot(
        [`--agent-native-proof-project=/tmp/a`, `--agent-native-proof-project=/tmp/b`],
        fs,
      ),
    ).toThrow("Duplicate proof project");
  });

  it("fails closed when the path is missing, not a directory or a symlink", () => {
    const missing = {
      realpathSync: (path: string) => path,
      statSync: () => {
        throw new Error("ENOENT");
      },
    };
    expect(() => proofProjectRoot([`--agent-native-proof-project=${dir}`], missing)).toThrow();
    const notDir = {
      realpathSync: (p: string) => p,
      statSync: () => ({ isDirectory: () => false }),
    };
    expect(() => proofProjectRoot([`--agent-native-proof-project=${dir}`], notDir)).toThrow();
    const symlink = {
      realpathSync: () => "/tmp/elsewhere",
      statSync: () => ({ isDirectory: () => true }),
    };
    expect(() => proofProjectRoot([`--agent-native-proof-project=${dir}`], symlink)).toThrow(
      "non-symlink",
    );
  });
});

describe("proofProjectActivationRequest", () => {
  it("builds the open-workspace request the renderer already handles", () => {
    expect(proofProjectActivationRequest("proof-project-0", "/tmp/project", "darwin")).toEqual({
      version: 1,
      requestId: "proof-project-0",
      type: "open-workspace",
      workspaceRoot: "/tmp/project",
      platform: "darwin",
    });
  });

  it("names the windows platform the way the request schema does", () => {
    expect(proofProjectActivationRequest("id", "/tmp/project", "win32").platform).toBe("windows");
  });
});
