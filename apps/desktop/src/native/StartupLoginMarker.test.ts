import { afterEach, expect, it, vi } from "vite-plus/test";
// oxlint-disable effecttsgo/node-builtin-import -- These adapter tests exercise real filesystem modes, failed replacements and completed writes before the OS callback.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeCrypto from "node:crypto";
import { persistStartupLoginMarker } from "./StartupLoginMarker.ts";
import { resolveStartupLogin, STARTUP_LOGIN_SAVE_FAILED } from "./StartupLoginDefault.ts";

vi.mock("node:fs", { spy: true });
vi.mock("node:crypto", { spy: true });
const realFS = await vi.importActual<typeof NodeFS>("node:fs");
const realCrypto = await vi.importActual<typeof NodeCrypto>("node:crypto");
afterEach(() => {
  vi.mocked(NodeFS.fsyncSync).mockReset().mockImplementation(realFS.fsyncSync);
  vi.mocked(NodeFS.closeSync).mockReset().mockImplementation(realFS.closeSync);
  vi.mocked(NodeCrypto.randomUUID).mockReset().mockImplementation(realCrypto.randomUUID);
});

function directory(run: (root: string) => void) {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "startup-login-test-"));
  // Only this test's freshly allocated, bounded fixture directory is disposable.
  if (
    NodePath.dirname(root) !== NodeOS.tmpdir() ||
    !NodePath.basename(root).startsWith("startup-login-test-")
  )
    throw new Error("Unexpected startup fixture location");
  try {
    run(root);
  } finally {
    NodeFS.rmSync(root, { recursive: true });
  }
}

it("persists a private first-launch marker before enabling startup through the production adapter", () => {
  directory((root) => {
    const file = NodePath.join(root, "state", "first-launch.json");
    let enabled = false;
    const enable = vi.fn(() => {
      expect(JSON.parse(NodeFS.readFileSync(file, "utf8"))).toEqual({
        version: "test-version",
        launchAtLogin: true,
      });
      expect(NodeFS.statSync(file).mode & 0o777).toBe(0o600);
      expect(NodeFS.statSync(NodePath.dirname(file)).mode & 0o777).toBe(0o700);
      enabled = true;
    });
    const result = resolveStartupLogin({
      provenance: "fresh",
      isPackaged: true,
      read: () => enabled,
      persistMarker: (value) => persistStartupLoginMarker(file, "test-version", value),
      enable,
    });
    expect(result).toEqual({ enabled: true, status: { state: "enabled" } });
    expect(enable).toHaveBeenCalledOnce();
    expect(NodeFS.readdirSync(NodePath.dirname(file))).toEqual(["first-launch.json"]);
  });
});

it("does not adopt or remove an exclusive temporary-name collision", () => {
  directory((root) => {
    const file = NodePath.join(root, "first-launch.json");
    const id = "00000000-0000-4000-8000-000000000001";
    const collision = NodePath.join(root, `.first-launch.json.${id}.tmp`);
    NodeFS.writeFileSync(file, "previous");
    NodeFS.writeFileSync(collision, "another write");
    vi.mocked(NodeCrypto.randomUUID).mockReturnValueOnce(id);
    expect(() => persistStartupLoginMarker(file, "test-version", true)).toThrow();
    expect(NodeFS.readFileSync(file, "utf8")).toBe("previous");
    expect(NodeFS.readFileSync(collision, "utf8")).toBe("another write");
  });
});

it("keeps the old marker and originating error when the temporary file cannot be flushed", () => {
  directory((root) => {
    const file = NodePath.join(root, "first-launch.json");
    NodeFS.writeFileSync(file, "previous");
    const failure = new Error("save failed");
    vi.mocked(NodeFS.fsyncSync).mockImplementationOnce(() => {
      throw failure;
    });
    expect(() => persistStartupLoginMarker(file, "test-version", true)).toThrow(failure);
    expect(NodeFS.readFileSync(file, "utf8")).toBe("previous");
    expect(NodeFS.readdirSync(root)).toEqual(["first-launch.json"]);
  });
});

it("fails closed after a directory flush failure and preserves a later external disable", () => {
  directory((root) => {
    const file = NodePath.join(root, "first-launch.json");
    const flush = realFS.fsyncSync;
    vi.mocked(NodeFS.fsyncSync).mockImplementation((fd) => {
      if (NodeFS.fstatSync(fd).isDirectory()) throw new Error("directory flush failed");
      flush(fd);
    });
    const enable = vi.fn();
    expect(
      resolveStartupLogin({
        provenance: "fresh",
        isPackaged: true,
        read: () => false,
        persistMarker: (value) => persistStartupLoginMarker(file, "test-version", value),
        enable,
      }),
    ).toEqual({ enabled: false, status: { state: "error", message: STARTUP_LOGIN_SAVE_FAILED } });
    expect(enable).not.toHaveBeenCalled();
    expect(JSON.parse(NodeFS.readFileSync(file, "utf8")).launchAtLogin).toBe(true);
    const persistMarker = vi.fn();
    expect(
      resolveStartupLogin({
        provenance: "existing",
        isPackaged: true,
        read: () => false,
        persistMarker,
        enable,
      }),
    ).toEqual({ enabled: false, status: { state: "disabled" } });
    expect(enable).not.toHaveBeenCalled();
    expect(persistMarker).not.toHaveBeenCalled();
  });
});

it("never retries a close that released its descriptor before reporting a failure", () => {
  directory((root) => {
    const file = NodePath.join(root, "first-launch.json");
    const close = realFS.closeSync;
    const failure = new Error("close failed after release");
    vi.mocked(NodeFS.closeSync).mockImplementationOnce((fd) => {
      close(fd);
      throw failure;
    });
    expect(() => persistStartupLoginMarker(file, "test-version", true)).toThrow(failure);
    expect(NodeFS.closeSync).toHaveBeenCalledOnce();
    expect(NodeFS.readdirSync(root)).toEqual([]);
  });
});

it("preserves an existing marker and removes its own temporary file when replacement fails", () => {
  directory((root) => {
    const file = NodePath.join(root, "first-launch.json");
    NodeFS.mkdirSync(file);
    NodeFS.writeFileSync(NodePath.join(file, "existing"), "preserved");
    expect(() => persistStartupLoginMarker(file, "test-version", true)).toThrow();
    expect(NodeFS.readFileSync(NodePath.join(file, "existing"), "utf8")).toBe("preserved");
    expect(NodeFS.readdirSync(root)).toEqual(["first-launch.json"]);
  });
});

it("does not register startup when the real marker directory cannot be created", () => {
  directory((root) => {
    const parent = NodePath.join(root, "blocked");
    NodeFS.writeFileSync(parent, "preserved");
    const enable = vi.fn();
    expect(
      resolveStartupLogin({
        provenance: "fresh",
        isPackaged: true,
        read: () => false,
        persistMarker: (value) =>
          persistStartupLoginMarker(
            NodePath.join(parent, "first-launch.json"),
            "test-version",
            value,
          ),
        enable,
      }),
    ).toEqual({ enabled: false, status: { state: "error", message: STARTUP_LOGIN_SAVE_FAILED } });
    expect(enable).not.toHaveBeenCalled();
    expect(NodeFS.readFileSync(parent, "utf8")).toBe("preserved");
  });
});

it("atomically replaces an old marker with a private complete record", () => {
  directory((root) => {
    const file = NodePath.join(root, "first-launch.json");
    NodeFS.writeFileSync(file, "old", { mode: 0o644 });
    persistStartupLoginMarker(file, "new-version", false);
    expect(JSON.parse(NodeFS.readFileSync(file, "utf8"))).toEqual({
      version: "new-version",
      launchAtLogin: false,
    });
    expect(NodeFS.statSync(file).mode & 0o777).toBe(0o600);
    expect(NodeFS.readdirSync(root)).toEqual(["first-launch.json"]);
  });
});
