import { expect, it, vi } from "vite-plus/test";
import { discoverWorkspace } from "./workspaceConnection";
import { connectWorkspace, removeConnectedWorkspace } from "./connectedWorkspaces";

const origin = "https://workspace.example";
const card = {
  name: "Example workspace",
  url: `${origin}/dispatch/_agent-native/a2a`,
  capabilities: { connect: {} },
};

it("normalizes the URL, probes its card and preserves the origin for the initial sign-in pane", async () => {
  const probe = vi.fn(async () => card);
  vi.stubGlobal("desktopBridge", { hostedWorkspaces: { probe } });
  try {
    const workspace = await discoverWorkspace("workspace.example/some/path?query=1");
    expect(probe).toHaveBeenCalledWith(origin);
    expect(workspace).toMatchObject({
      origin,
      displayName: "Example workspace",
      apps: [{ appId: "dispatch", origin, startPath: "/dispatch" }],
    });
    connectWorkspace(workspace);
    await expect(discoverWorkspace(origin)).rejects.toMatchObject({ code: "duplicate" });
    expect(probe).toHaveBeenCalledTimes(1);
    probe.mockResolvedValueOnce({
      name: "Dispatch",
      url: "https://agent-workspace.builder.io/dispatch/_agent-native/a2a",
      capabilities: { connect: true },
    });
    const builder = await discoverWorkspace("https://agent-workspace.builder.io");
    expect(builder).toMatchObject({
      origin: "https://agent-workspace.builder.io",
      displayName: "agent-workspace.builder.io",
      apps: [{ appId: "dispatch", displayName: "Dispatch", startPath: "/dispatch" }],
    });
  } finally {
    removeConnectedWorkspace(origin);
    vi.unstubAllGlobals();
  }
});

it("rejects invalid URLs and built-in Labs before attempting a probe", async () => {
  const probe = vi.fn();
  vi.stubGlobal("desktopBridge", { hostedWorkspaces: { probe } });
  try {
    for (const input of ["", "ftp://workspace.example", "https://person:secret@workspace.example"])
      await expect(discoverWorkspace(input)).rejects.toMatchObject({ code: "invalid-url" });
    await expect(discoverWorkspace("labs.agent-native.com/dispatch")).rejects.toMatchObject({
      code: "built-in",
    });
    expect(probe).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("distinguishes unreachable workspaces from invalid agent cards", async () => {
  const probe = vi.fn(async (): Promise<unknown> => card);
  vi.stubGlobal("desktopBridge", { hostedWorkspaces: { probe } });
  try {
    probe.mockRejectedValueOnce(new Error("network"));
    await expect(discoverWorkspace(origin)).rejects.toMatchObject({ code: "unreachable" });
    for (const invalid of [
      null,
      {},
      { ...card, capabilities: {} },
      { ...card, url: "https://other.example/dispatch/_agent-native/a2a" },
      { ...card, url: `${origin}/other` },
    ]) {
      probe.mockResolvedValueOnce(invalid);
      await expect(discoverWorkspace(origin)).rejects.toMatchObject({ code: "not-workspace" });
    }
  } finally {
    vi.unstubAllGlobals();
  }
});
